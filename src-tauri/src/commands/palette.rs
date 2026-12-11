use std::path::PathBuf;

use tauri::State;

use crate::commands::project::readable_roots;
use crate::error::{AppError, AppResult};
use crate::services::{palette_service, path_guard};
use crate::state::AppState;

const DEFAULT_LIMIT: usize = 10_000;

#[tauri::command(async)]
pub fn palette_index_files(
    limit: Option<usize>,
    root: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<Vec<String>> {
    let cap = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 50_000);
    // The composer's `@file` asks for the checkout its session runs in (a
    // worktree, a linked folder): the paths it offers must exist where the
    // agent is. A root from the webview is data — confined to the same
    // folders the file tree may read.
    if let Some(root) = root {
        let root = path_guard::confine(&PathBuf::from(root), &readable_roots(&state)?)?;
        return Ok(palette_service::index_files(&root, cap));
    }
    let root = state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.clone())
        .ok_or_else(|| AppError::InvalidArgument("no project open".into()))?;
    Ok(palette_service::index_files(&root, cap))
}
