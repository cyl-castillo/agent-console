use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::services::session_tasks::{self, SessionTasks};
use crate::state::AppState;

/// F5: follow the transcript the CLI writes for `session_id` (Claude's
/// `<session>.jsonl` or Codex's rollout) and stream `transcript://delta`
/// while the conversation shows it. Idempotent per session.
#[tauri::command(async)]
pub fn transcript_watch(
    session_id: String,
    engine: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> AppResult<()> {
    state.transcripts.watch(app, &session_id, &engine)
}

#[tauri::command(async)]
pub fn transcript_unwatch(session_id: String, state: State<'_, AppState>) -> AppResult<()> {
    state.transcripts.unwatch(&session_id);
    Ok(())
}

/// U4b: the subagents and background commands of an agent session, read
/// from the CLI's transcript. Read-only; Claude only (`supported: false`
/// for the other engines). Reads the whole file, so the caller asks when
/// the view is up and something happened — not on a timer.
#[tauri::command(async)]
pub fn session_tasks(session_id: String, engine: String) -> AppResult<SessionTasks> {
    session_tasks::for_session(&engine, &session_id)
}
