use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::error::AppResult;
use crate::services::vault_service::{self, Scope, VaultEntryView};
use crate::state::AppState;

fn project_root(state: &AppState) -> Option<std::path::PathBuf> {
    state.inner.lock().project.as_ref().map(|p| p.root.clone())
}

/// The project vault's index is part of what the folder is trusted for, so
/// an edit from the Vault panel changes the trust state. Announced the way
/// `trust_decide` does, so the Inbox asks again instead of the terminals
/// quietly starting without the project's variables. Nothing is decided
/// here: the human still answers the card.
fn announce_trust(app: &AppHandle, state: &AppState, root: Option<&std::path::Path>) {
    let Some(root) = root else { return };
    let project = root.to_string_lossy().to_string();
    if let Ok(status) = state.trust.status(&project) {
        let _ = app.emit(
            "console://trust",
            &json!({ "project": project, "state": status.state }),
        );
    }
}

#[tauri::command(async)]
pub fn vault_list(state: State<'_, AppState>) -> AppResult<Vec<VaultEntryView>> {
    vault_service::list(project_root(&state).as_deref())
}

#[tauri::command(async)]
pub fn vault_upsert(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
    key: String,
    description: String,
    secret: bool,
    value: Option<String>,
) -> AppResult<VaultEntryView> {
    let root = project_root(&state);
    let in_project = scope == Scope::Project;
    let entry = vault_service::upsert(root.as_deref(), scope, key, description, secret, value)?;
    if in_project {
        announce_trust(&app, &state, root.as_deref());
    }
    Ok(entry)
}

#[tauri::command(async)]
pub fn vault_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
    key: String,
) -> AppResult<()> {
    let root = project_root(&state);
    let in_project = scope == Scope::Project;
    vault_service::delete(root.as_deref(), scope, &key)?;
    if in_project {
        announce_trust(&app, &state, root.as_deref());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn vault_get_value(state: State<'_, AppState>, scope: Scope, key: String) -> AppResult<String> {
    vault_service::get_value(project_root(&state).as_deref(), scope, &key)
}
