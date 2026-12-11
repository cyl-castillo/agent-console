use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::services::firewall_service::{self, FirewallStatus};
use crate::services::hooks_service::HooksStatus;
use crate::services::sandbox_service::{self, SandboxStatus};
use crate::state::AppState;

#[tauri::command(async)]
pub fn hooks_status(state: State<'_, AppState>) -> AppResult<HooksStatus> {
    Ok(state.hooks.status())
}

#[tauri::command(async)]
pub fn hooks_install(state: State<'_, AppState>) -> AppResult<HooksStatus> {
    state.hooks.install()
}

#[tauri::command(async)]
pub fn hooks_uninstall(state: State<'_, AppState>) -> AppResult<HooksStatus> {
    state.hooks.uninstall()
}

#[tauri::command]
pub fn hooks_start_watcher(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    state.hooks.start_watcher(app);
    Ok(())
}

#[tauri::command(async)]
pub fn approvals_pending(state: State<'_, AppState>) -> AppResult<Vec<serde_json::Value>> {
    Ok(state.hooks.pending_approvals())
}

#[tauri::command(async)]
pub fn approval_respond(
    id: String,
    decision: String,
    reason: Option<String>,
    policy: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<()> {
    // respond() refuses an "allow" for a plan (U4a) before anything is
    // recorded: the ledger line below is only written for an answer that
    // was delivered.
    state.hooks.respond(&id, &decision, reason.as_deref())?;
    // Testigo: the human half of the approval audit trail. The res file the
    // hook polls is deleted after pickup; this ledger line is what remains.
    // Best-effort: a ledger failure must never turn a granted approval into
    // an error toast.
    let project = state.inner.lock().project.clone();
    if let Some(p) = project {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let root = p.root.to_string_lossy();
        let _ = state.testigo.on_approval_decision(
            root.as_ref(),
            ts,
            &id,
            &decision,
            reason.as_deref(),
            policy.as_deref(),
        );
    }
    Ok(())
}

/// U4a: the human's answer to a plan the agent presented. The console can
/// refuse a plan (`reject`), refuse it because changes are coming as the
/// next prompt (`request_changes`), or leave it to the engine's own dialog
/// (`terminal`) — it cannot approve one: see `HooksService::respond`. The
/// ledger line is `plan_decision`; an approval given in the terminal is
/// recorded when the engine reports it.
#[tauri::command(async)]
pub fn plan_respond(id: String, decision: String, state: State<'_, AppState>) -> AppResult<()> {
    if !state.hooks.is_plan_request(&id) {
        return Err(crate::error::AppError::InvalidArgument(
            "that is not a pending plan".into(),
        ));
    }
    let (wire, reason) = match decision.as_str() {
        "reject" => (
            "deny",
            "The user rejected this plan in Agent Console. Stop here and wait for their next message.",
        ),
        "request_changes" => (
            "deny",
            "The user did not approve this plan in Agent Console and is sending what to change as their next message. Stop here and wait for it.",
        ),
        "terminal" => ("ask", "left to the agent's own dialog in the terminal"),
        other => {
            return Err(crate::error::AppError::InvalidArgument(format!(
                "bad plan decision: {other}"
            )))
        }
    };
    state.hooks.respond(&id, wire, Some(reason))?;
    let project = state.inner.lock().project.clone();
    if let Some(p) = project {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let root = p.root.to_string_lossy();
        // Best-effort, as for every approval: the answer already reached
        // the hook.
        let _ = if wire == "ask" {
            state
                .testigo
                .on_approval_decision(root.as_ref(), ts, &id, "ask", Some(reason), None)
        } else {
            state.testigo.on_plan_refused(
                root.as_ref(),
                ts,
                &id,
                decision == "request_changes",
                Some(reason),
            )
        };
    }
    Ok(())
}

/// SEGURIDAD-MOVIL F2: is the engine's sandbox on for this project? With
/// it on, the agent's shell cannot write the console's answer files, so a
/// forged approval is impossible rather than detected.
#[tauri::command(async)]
pub fn sandbox_status(project_root: String) -> AppResult<SandboxStatus> {
    Ok(sandbox_service::status(std::path::Path::new(&project_root)))
}

#[tauri::command(async)]
pub fn sandbox_enable(project_root: String) -> AppResult<SandboxStatus> {
    sandbox_service::enable(std::path::Path::new(&project_root))
}

/// Firewall mode: are the console's hooks and baseline policy installed in
/// Claude Code's managed settings, owned by the administrator, and what
/// this version would install? Read-only; installing is the user's action.
#[tauri::command(async)]
pub fn firewall_status() -> AppResult<FirewallStatus> {
    Ok(firewall_service::status())
}
