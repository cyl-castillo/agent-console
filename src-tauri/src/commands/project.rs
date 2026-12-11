use std::io::Read;
use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::services::path_guard;
use crate::services::project_manager::{self, FileNode, Project, WorkspaceContext};
use crate::state::AppState;

const FILE_READ_LIMIT: u64 = 1024 * 1024; // 1 MB

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: String,
    pub is_binary: bool,
    pub size_bytes: u64,
    pub truncated: bool,
}

#[tauri::command(async)]
pub fn open_project(
    path: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let path_buf = PathBuf::from(&path);
    let project = project_manager::open_project(&path_buf)?;
    {
        let mut s = state.inner.lock();
        s.project = Some(project.clone());
        // A stale worktree override from the previous project must never leak
        // into the new one's git/snapshot commands.
        s.active_repo = None;
    }
    // Record in recents — best effort, never fails the open.
    let _ = crate::services::projects_service::remember(&path_buf);
    // Retire snapshot pins nobody can reach for anymore. Opening a project is
    // the natural moment: once per project per app run, off every hot path, and
    // it's the point where we already know which checkout we're talking about.
    // The keep-set is computed here (it needs `state`, which isn't 'static) and
    // moved into the thread; failures are silent by design — an unswept repo is
    // a repo that keeps working.
    // Same key the ledger is written under (`project.root`), not the raw arg.
    let keep = state
        .testigo
        .live_snapshot_shas(&project.root.to_string_lossy());
    let sweep_repo = project.root.clone();
    std::thread::spawn(move || {
        if let Err(e) = crate::services::snapshot_service::sweep(
            &sweep_repo,
            &keep,
            crate::services::snapshot_service::SNAPSHOT_RETENTION_DAYS,
            now_unix(),
        ) {
            tracing::warn!("snapshot retention sweep: {e}");
        }
    });
    // Start the git filesystem watcher so the UI auto-refreshes Changes.
    state.git_watcher.watch(app, path_buf);
    Ok(project)
}

fn now_unix() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Roots a file-reading command may look under: the open project, the
/// active session's checkout, the project's registered worktrees and the
/// folders linked to it through the native picker. Nothing else — a path from
/// the webview is data, not authority.
pub(crate) fn readable_roots(state: &AppState) -> AppResult<Vec<PathBuf>> {
    let (root, active) = {
        let s = state.inner.lock();
        let root = s
            .project
            .as_ref()
            .map(|p| p.root.clone())
            .ok_or_else(|| AppError::InvalidArgument("no project open".into()))?;
        (root, s.active_repo.clone())
    };
    let mut roots = vec![root.clone()];
    roots.extend(active);
    if let Ok(list) = crate::services::worktree_service::list(&root) {
        roots.extend(list.into_iter().map(|e| PathBuf::from(e.path)));
    }
    // Folders the user picked for sessions of this project (native picker
    // only — see linked_folders_service).
    if let Ok(list) = crate::services::linked_folders_service::list(&root.to_string_lossy()) {
        roots.extend(list.into_iter().map(|f| PathBuf::from(f.path)));
    }
    Ok(roots)
}

#[tauri::command(async)]
pub fn read_tree(
    path: String,
    depth: Option<usize>,
    state: State<'_, AppState>,
) -> AppResult<FileNode> {
    let depth = depth.unwrap_or(3);
    let path = path_guard::confine(&PathBuf::from(path), &readable_roots(&state)?)?;
    project_manager::read_tree(&path, depth)
}

#[tauri::command]
pub fn current_project(state: State<'_, AppState>) -> Option<Project> {
    state.inner.lock().project.clone()
}

/// Build provenance baked in at compile time (see build.rs): commit (+dirty
/// marker), build timestamp, and whether this is a debug build. Ends the
/// "which binary am I actually running?" class of dev-loop confusion.
#[tauri::command]
pub fn app_build_info() -> serde_json::Value {
    serde_json::json!({
        "commit": env!("AC_BUILD_COMMIT"),
        "buildTimeSecs": env!("AC_BUILD_TIME").parse::<u64>().unwrap_or(0),
        "debug": cfg!(debug_assertions),
        // Running inside a snap (snapd sets $SNAP). The in-app updater must
        // stand down there: snapd auto-refreshes, and two updaters racing over
        // the same install is exactly the kind of silent breakage we hunt.
        "snap": std::env::var_os("SNAP").is_some(),
    })
}

#[tauri::command(async)]
pub fn workspace_context(state: State<'_, AppState>) -> AppResult<WorkspaceContext> {
    let root = state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.clone())
        .ok_or_else(|| AppError::InvalidArgument("no project open".into()))?;
    project_manager::workspace_context(&root)
}

/// Read a file for the Preview tab. Truncates to 1 MB and detects binaries
/// (null byte in the first 8 KB) so we never blast the webview with garbage.
#[tauri::command(async)]
pub fn read_file_text(path: String, state: State<'_, AppState>) -> AppResult<FileContent> {
    let p = path_guard::confine(&PathBuf::from(&path), &readable_roots(&state)?)?;
    if !p.is_file() {
        return Err(AppError::InvalidArgument(format!("not a file: {path}")));
    }
    let metadata = std::fs::metadata(&p)?;
    let size_bytes = metadata.len();
    let truncated = size_bytes > FILE_READ_LIMIT;
    let read_size = size_bytes.min(FILE_READ_LIMIT) as usize;

    let mut file = std::fs::File::open(&p)?;
    let mut buf = vec![0u8; read_size];
    file.read_exact(&mut buf)?;

    let probe = &buf[..buf.len().min(8192)];
    if probe.contains(&0) {
        return Ok(FileContent {
            content: String::new(),
            is_binary: true,
            size_bytes,
            truncated,
        });
    }
    match String::from_utf8(buf) {
        Ok(content) => Ok(FileContent {
            content,
            is_binary: false,
            size_bytes,
            truncated,
        }),
        Err(_) => Ok(FileContent {
            content: String::new(),
            is_binary: true,
            size_bytes,
            truncated,
        }),
    }
}

/// The histories no folder is using that this project could take over.
#[tauri::command(async)]
pub fn project_history_adoptable(
    project_root: String,
) -> crate::error::AppResult<crate::services::project_index::AdoptableHistories> {
    crate::services::project_index::adoptable(&project_root)
}

/// The human gives this project one of those histories. Witnessed as
/// `history_adopted` in the adopted ledger.
///
/// The adoption and the record it owes are saved together by
/// `project_index::adopt`. When the record cannot be written right now the
/// adoption still stands (it is already on disk), so this answers success
/// with `record_pending` saying why, for the dialog to show: an error here
/// would tell the person nothing happened.
#[tauri::command(async)]
pub fn project_history_adopt(
    project_root: String,
    key: String,
    state: tauri::State<'_, crate::state::AppState>,
) -> crate::error::AppResult<crate::services::project_index::AdoptableHistories> {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    crate::services::project_index::adopt(&project_root, &key, ts)?;
    let owed = state.testigo.on_history_adopted(&project_root, ts).err();
    if let Some(e) = &owed {
        tracing::warn!("testigo: history_adopted is owed, not written: {e}");
    }
    let mut out = crate::services::project_index::adoptable(&project_root)?;
    out.record_pending = owed.map(|e| e.to_string());
    Ok(out)
}
