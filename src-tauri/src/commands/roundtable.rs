use std::path::PathBuf;

use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::services::roundtable_service::{
    self, ConnectorView, JobSettings, JobsBoard, PersistedRoom, RoomSummary, RoundtableConfig,
    ShareResult, SyncResult,
};
use crate::state::AppState;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Witness a human act on a room. Best-effort like every other ledger
/// write from a command: a project with witnessing off records nothing.
fn witness(
    state: &State<'_, AppState>,
    root: &str,
    id: &str,
    kind: &str,
    payload: serde_json::Value,
) {
    let _ = state
        .testigo
        .on_room(root, now_ms(), id, kind, "human", payload);
}

fn closed(id: &str, how: &str) -> serde_json::Value {
    serde_json::json!({ "roomId": id, "how": how })
}

/// The open project's root, or an error if none is open. Persisted rooms are
/// keyed by it, exactly as `roundtable_start` keys the live run.
fn project_root(state: &State<'_, AppState>) -> AppResult<String> {
    state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.display().to_string())
        .ok_or_else(|| AppError::Other("no project open".into()))
}

#[tauri::command(async)]
pub fn roundtable_start(
    app: AppHandle,
    state: State<'_, AppState>,
    config: RoundtableConfig,
) -> AppResult<String> {
    let repo = state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.clone())
        .ok_or_else(|| AppError::Other("no project open".into()))?;
    let root = repo.display().to_string();
    let witnessed = config.clone();
    let id = state.roundtable.start(app, repo, config)?;
    witness(
        &state,
        &root,
        &id,
        "room_started",
        roundtable_service::started_payload(&id, &witnessed),
    );
    Ok(id)
}

#[tauri::command]
pub fn roundtable_pause(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.roundtable.pause(&id)
}

#[tauri::command]
pub fn roundtable_resume(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.roundtable.resume(&id)
}

#[tauri::command]
pub fn roundtable_inject(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    message: String,
) -> AppResult<()> {
    state.roundtable.inject(&app, &id, message)
}

#[tauri::command]
pub fn roundtable_continue(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    extra: u32,
) -> AppResult<()> {
    state.roundtable.continue_run(&app, &id, extra)
}

#[tauri::command(async)]
pub fn roundtable_stop(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.roundtable.stop(&id)?;
    if let Ok(root) = project_root(&state) {
        witness(&state, &root, &id, "room_closed", closed(&id, "stopped"));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn roundtable_discard(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.roundtable.discard(&id)?;
    if let Ok(root) = project_root(&state) {
        witness(&state, &root, &id, "room_closed", closed(&id, "discarded"));
    }
    Ok(())
}

/// Share a working room with collaborators: push its `room/<id>` branch to the
/// shared remote and return an MR/PR link the human can hand to a colleague.
#[tauri::command(async)]
pub fn roundtable_share(state: State<'_, AppState>, id: String) -> AppResult<ShareResult> {
    state.roundtable.share(&id)
}

/// Sync a colleague's commits into a live working room: fetch its `room/<id>`
/// branch from the remote and merge them into the worktree so the next turn
/// builds on top. The inbound mirror of `roundtable_share`.
#[tauri::command(async)]
pub fn roundtable_sync(state: State<'_, AppState>, id: String) -> AppResult<SyncResult> {
    state.roundtable.sync(&id)
}

/// Persisted rooms for the open project (lightweight, for the sidebar list).
#[tauri::command(async)]
pub fn roundtable_list_rooms(state: State<'_, AppState>) -> AppResult<Vec<RoomSummary>> {
    let root = project_root(&state)?;
    state.roundtable.rooms().summaries(&root)
}

/// Full saved state of one room, for read-only re-hydration.
#[tauri::command(async)]
pub fn roundtable_get_room(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Option<PersistedRoom>> {
    let root = project_root(&state)?;
    state.roundtable.rooms().get(&root, &id)
}

/// Drop a saved room from this project's history. Idempotent.
#[tauri::command(async)]
pub fn roundtable_delete_room(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.rooms().delete_room(&root, &id)?;
    // The room's connector records (team, tasks, questions, reviews) go with it.
    state.connector.forget_job(&root, &id)
}

/// Rebuild a live run from a saved room so it can be continued (Fase B). Returns
/// the (unchanged) room id, now registered as a live run in the "awaiting" state.
#[tauri::command(async)]
pub fn roundtable_resume_room(state: State<'_, AppState>, id: String) -> AppResult<String> {
    let root = project_root(&state)?;
    let room: PersistedRoom = state
        .roundtable
        .rooms()
        .get(&root, &id)?
        .ok_or_else(|| AppError::NotFound(format!("saved room {id}")))?;
    state.roundtable.restore(PathBuf::from(&root), room)
}

/// The connector's view of a room: team, delegated tasks, questions to the
/// human and recorded reviews. Works for live and saved rooms alike (the
/// connector keys by project root + room id, not by live run).
#[tauri::command(async)]
pub fn roundtable_connector_state(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<ConnectorView> {
    let root = project_root(&state)?;
    roundtable_service::connector_view(&state.connector, &root, &id)
}

/// Answer an agent's `ask_user` question: by option id (`choice_id`) or with
/// free text (`body`). The room resumes with the asker's turn.
#[tauri::command(async)]
pub fn roundtable_answer_question(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    question_id: String,
    body: String,
    choice_id: Option<String>,
) -> AppResult<()> {
    state
        .roundtable
        .answer_question(&app, &id, &question_id, &body, choice_id.as_deref())?;
    if let Ok(root) = project_root(&state) {
        witness(
            &state,
            &root,
            &id,
            "room_answer",
            serde_json::json!({
                "roomId": id, "questionId": question_id, "choiceId": choice_id,
                "answer": crate::services::connector_service::excerpt(&body),
            }),
        );
    }
    Ok(())
}

/// Resolve a task an agent left waiting for approval (`create_task`).
/// Discarding closes it; approving starts it as a new job room with the same
/// team (see `spawn_followup`) and returns the record carrying that room's id.
#[tauri::command(async)]
pub fn roundtable_resolve_pending(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    pending_id: String,
    approve: bool,
) -> AppResult<crate::services::connector_service::PendingJob> {
    let root = project_root(&state)?;
    // Guard: the pending task must belong to this room.
    let belongs = state
        .connector
        .pending_jobs(&root, &id)?
        .iter()
        .any(|j| j.id == pending_id);
    if !belongs {
        return Err(AppError::NotFound(format!("pending task {pending_id}")));
    }
    if approve {
        let job = state.roundtable.spawn_followup(&app, &id, &pending_id)?;
        // The human's yes started a new room with the same team.
        if let Some(new_id) = &job.approved_job_id {
            witness(
                &state,
                &root,
                new_id,
                "room_started",
                serde_json::json!({
                    "roomId": new_id, "originRoomId": id, "pendingId": pending_id,
                    "proposedBy": job.creator,
                    "problem": crate::services::connector_service::excerpt(&job.instructions),
                }),
            );
        }
        return Ok(job);
    }
    state.connector.resolve_pending(&root, &pending_id, None)
}

/// OpenCode's live model catalog for the open project (`provider/model` ids).
#[tauri::command(async)]
pub fn opencode_models(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::services::opencode_service::OpencodeModel>> {
    let root = project_root(&state)?;
    crate::services::opencode_service::list_models(std::path::Path::new(&root))
}

// ----- Jobs board (port of ai-connector's job manager) -----

/// The project's jobs board: every job room with its column, plus the
/// `create_task` proposals awaiting approval.
#[tauri::command(async)]
pub fn jobs_board(state: State<'_, AppState>) -> AppResult<JobsBoard> {
    let root = project_root(&state)?;
    state.roundtable.jobs_board(&state.connector, &root)
}

/// Run a queued job now, ahead of the slot limit.
#[tauri::command(async)]
pub fn job_start_now(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.start_queued(&app, &root, &id)
}

/// Continue a job that needs attention (or start it if queued).
#[tauri::command(async)]
pub fn job_continue(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.continue_job(&app, &root, &id)
}

/// Close a job: stop it, free its slot, start the next queued one.
#[tauri::command(async)]
pub fn job_close(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.close_job(&app, &root, &id)?;
    witness(&state, &root, &id, "room_closed", closed(&id, "closed"));
    Ok(())
}

/// Reorder the queue: move a queued job one place up (earlier) or down.
#[tauri::command(async)]
pub fn job_move(app: AppHandle, state: State<'_, AppState>, id: String, up: bool) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.move_job(&app, &root, &id, up)
}

/// Jobs of this project that may run at once (1..=8).
#[tauri::command(async)]
pub fn jobs_set_parallel(
    app: AppHandle,
    state: State<'_, AppState>,
    parallel_jobs: u32,
) -> AppResult<()> {
    let root = project_root(&state)?;
    state
        .roundtable
        .set_job_settings(&app, &root, JobSettings { parallel_jobs })
}

/// Land a job waiting in `awaiting_confirmation`: fast-forward its base branch
/// to the merged, reviewed job branch and clean up the worktree.
#[tauri::command(async)]
pub fn job_confirm_landing(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<()> {
    let root = project_root(&state)?;
    state.roundtable.confirm_landing(&app, &root, &id)?;
    witness(&state, &root, &id, "room_closed", closed(&id, "landed"));
    Ok(())
}
