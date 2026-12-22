mod commands;
mod error;
mod services;
mod state;

use crate::state::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Logging first: everything below may fail, and the point of H3 is that
    // a failure leaves a line somewhere the user can find.
    let log_dir = services::diagnostics::init_logging();
    services::diagnostics::install_panic_hook();
    match &log_dir {
        Some(d) => tracing::info!(dir = %d.display(), "log file live"),
        None => tracing::warn!("no writable log dir — logging to stderr only"),
    }
    tauri::Builder::default()
        .manage(AppState::default())
        // MUST be the first plugin. A second launch (very common on Windows —
        // click the icon again) focuses the existing window instead of
        // spawning a rival instance whose stale close-time persist would
        // overwrite the real one's session history (#72 hazard class).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Start the events.jsonl watcher as soon as the app is up so
            // hook events arriving from any terminal session are observed.
            let state = app.state::<AppState>();
            // The ledger announces every appended line to the views.
            state.testigo.attach_app(app.handle().clone());
            state.hooks.start_watcher(app.handle().clone());
            // Start the scheduler tick loop: reconciles firings missed while the
            // app was closed, then runs due jobs on a calm poll. Suggest-only —
            // every job runs through plan-mode `claude`.
            state.scheduler.start(app.handle().clone());
            // Goal watch (experimental): a read-only pass over the ledgers of
            // projects that have an active goal. With no goal it reads one
            // small JSON file every few seconds and nothing else.
            state.watch.start_loop(app.handle().clone());
            // Register the lightweight UserPromptSubmit observer on first run so
            // session-name suggestions / resume binding / activity / snapshots
            // work without the user having to flip the integration toggle.
            if let Err(e) = state.hooks.ensure_autoinstalled() {
                tracing::warn!("hooks: auto-install failed: {e}");
            }
            // Codex twin (own marker; no-op when the codex CLI isn't installed).
            if let Err(e) = state.hooks.ensure_codex_autoinstalled() {
                tracing::warn!("hooks: codex auto-install failed: {e}");
            }
            // Turn-completed observer for both engines (own marker so it
            // reaches installs that predate it).
            if let Err(e) = state.hooks.ensure_stop_autoinstalled() {
                tracing::warn!("hooks: stop auto-install failed: {e}");
            }
            // Turn-died-on-an-API-error observer (Claude only), same rollout
            // pattern as Stop: without it a turn the API refused never closes.
            if let Err(e) = state.hooks.ensure_stopfailure_autoinstalled() {
                tracing::warn!("hooks: stopfailure auto-install failed: {e}");
            }
            // Tool-result observer (Testigo turn evidence), same rollout
            // pattern as Stop.
            if let Err(e) = state.hooks.ensure_posttooluse_autoinstalled() {
                tracing::warn!("hooks: posttooluse auto-install failed: {e}");
            }
            // Model-switch observer (Claude 2.1.251+): keeps the model pill on
            // what the agent actually runs, not on what we last asked for.
            if let Err(e) = state.hooks.ensure_modelswitch_autoinstalled() {
                tracing::warn!("hooks: modelswitch auto-install failed: {e}");
            }
            // Notification observer (Claude only): "waiting for you" as a real
            // signal from the CLI instead of a decay window.
            if let Err(e) = state.hooks.ensure_notification_autoinstalled() {
                tracing::warn!("hooks: notification auto-install failed: {e}");
            }
            // Approvals bridge, second generation: existing installs move their
            // PreToolUse entry to PermissionRequest once the CLI supports it.
            // F3: the approvals bridge is on by default where the CLI
            // supports PermissionRequest (own marker; uninstall sticks).
            if let Err(e) = state.hooks.ensure_permissionrequest_autoinstalled() {
                tracing::warn!("hooks: permissionrequest auto-install failed: {e}");
            }
            if let Err(e) = state.hooks.ensure_permissionrequest_migrated() {
                tracing::warn!("hooks: permissionrequest migration failed: {e}");
            }
            // statusLine stand-in (Claude only): the CLI's own cost/context/
            // model per render, chained to the user's existing status line.
            if let Err(e) = state.hooks.ensure_statusline_autoinstalled() {
                tracing::warn!("hooks: statusline auto-install failed: {e}");
            }
            // Failed tool runs (Claude only): the test suite that exited
            // non-zero is evidence too.
            if let Err(e) = state.hooks.ensure_posttoolusefailure_autoinstalled() {
                tracing::warn!("hooks: posttoolusefailure auto-install failed: {e}");
            }
            // Turn-cut-short observer (`Interrupt`: Codex 0.150+, Claude
            // 2.1.335+): without it an interrupted turn never closes in the
            // ledger by itself.
            if let Err(e) = state.hooks.ensure_interrupt_autoinstalled() {
                eprintln!("hooks: interrupt auto-install failed: {e}");
            }
            // OpenCode witness plugin (OpenCode has no hooks): tool results
            // with exit codes, the prompt and the turn's end, as event lines
            // the same watcher reads. Content-compared, refreshed on upgrade.
            if let Err(e) = state.hooks.ensure_opencode_plugin_autoinstalled() {
                tracing::warn!("hooks: opencode plugin auto-install failed: {e}");
            }
            // Hook events the installed `claude` doesn't accept (written by
            // an earlier Agent Console unconditionally) must go BEFORE the
            // normalization below re-upserts whatever is installed: a CLI
            // before 2.1.101 refuses to start while they're in the file.
            if let Err(e) = state.hooks.prune_unsupported_claude_hooks() {
                tracing::warn!("hooks: unsupported-event prune failed: {e}");
            }
            // Migrate legacy bare-path hook commands to `node "<path>"` on
            // installs that predate the format (on Windows the old format
            // never executed at all — no shebangs in cmd.exe, and the path
            // broke at the first space in the user's home dir).
            if let Err(e) = state.hooks.normalize_hook_commands() {
                tracing::warn!("hooks: command normalization failed: {e}");
            }
            // Codex installed AFTER hooks were wired claude-side (approvals
            // bridge included): mirror the missing events so the bridge state
            // shown in the UI is actually true for codex too.
            if let Err(e) = state.hooks.sync_codex_hooks() {
                tracing::warn!("hooks: codex sync failed: {e}");
            }
            // Memory-injection endpoint (loopback only): serves the prompt
            // hooks the memories relevant to what's being typed. Best-effort —
            // the app works fine without it.
            services::inject_service::start(app.handle().clone());
            // Jobs left running by a previous session need attention; queued
            // ones are picked up again. The connector must be up first.
            state.roundtable.recover_jobs(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::project::open_project,
            commands::project::read_tree,
            commands::project::current_project,
            commands::project::app_build_info,
            commands::project::read_file_text,
            commands::project::workspace_context,
            commands::terminal::term_spawn,
            commands::terminal::term_write,
            commands::terminal::term_resize,
            commands::terminal::term_kill,
            commands::terminal::term_save_paste_image,
            commands::terminal::term_agent_sessions,
            commands::git::git_status,
            commands::git::git_diff_file,
            commands::git::git_diff_turn_file,
            commands::git::git_revert_file,
            commands::git::git_stage_file,
            commands::git::git_unstage_file,
            commands::git::git_commit,
            commands::git::git_recent_messages,
            commands::git::git_head_message,
            commands::git::git_amend_commit,
            commands::git::git_file_log,
            commands::git::git_branches,
            commands::git::git_push,
            commands::git::git_pr_url,
            commands::git::git_attach_proof,
            commands::git::git_checkout_branch,
            commands::snapshot::snapshot_restore,
            commands::snapshot::snapshot_delete,
            commands::rewind::turn_rewind,
            commands::rewind::claude_session_exists,
            commands::worktree::worktree_create,
            commands::worktree::repos_in,
            commands::worktree::worktree_suggest_branch,
            commands::worktree::worktree_status,
            commands::worktree::worktree_merge,
            commands::worktree::worktree_discard,
            commands::worktree::worktree_list,
            commands::worktree::worktree_discard_merged,
            commands::worktree::worktree_overview,
            commands::worktree::worktree_setup_get,
            commands::worktree::worktree_setup_set,
            commands::worktree::set_active_repo,
            commands::session_folder::folder_pick,
            commands::session_folder::linked_folders_list,
            commands::session_folder::linked_folder_unlink,
            commands::session_folder::ledger_root_for,
            commands::worktree::worktree_prune_orphans,
            commands::preflight::preflight_check,
            commands::preflight::claude_auth_status,
            commands::projects::projects_recent,
            commands::projects::projects_last,
            commands::projects::projects_forget,
            commands::projects::projects_remember,
            commands::skills::skill_list,
            commands::skills::skill_read,
            commands::hooks::hooks_status,
            commands::hooks::hooks_install,
            commands::hooks::hooks_uninstall,
            commands::hooks::hooks_start_watcher,
            commands::hooks::sandbox_status,
            commands::hooks::sandbox_enable,
            commands::hooks::firewall_status,
            commands::hooks::approval_respond,
            commands::hooks::plan_respond,
            commands::permissions::permissions_snapshot,
            commands::permissions::permissions_add,
            commands::permissions::permissions_remove,
            commands::sessions::sessions_list,
            commands::sessions::sessions_save,
            commands::usage::session_usage,
            commands::advisor::advisor_analyze,
            commands::advisor::advisor_create_skill,
            commands::assistant::assistant_ask,
            commands::assistant::assistant_log_summary,
            commands::assistant::assistant_log_rate,
            commands::assistant::assistant_log_clear,
            commands::assistant::assistant_propose,
            commands::learning::learning_reflect,
            commands::learning::learning_curate,
            commands::learning::activity_list,
            commands::learning::learning_create_skill,
            commands::learning::learning_create_plugin,
            commands::learning::learning_save_memory,
            commands::learning::learning_apply_refactor,
            commands::learning::learning_apply_merge,
            commands::learning::learning_apply_archive,
            commands::vault::vault_list,
            commands::vault::vault_upsert,
            commands::vault::vault_delete,
            commands::vault::vault_get_value,
            commands::context::context_status,
            commands::context::context_read_md,
            commands::context::context_write_md,
            commands::context::context_open_md_externally,
            commands::context::context_generate_starter,
            commands::context::memory_list,
            commands::context::memory_read,
            commands::context::memory_delete,
            commands::palette::palette_index_files,
            commands::inject::memory_injection_enabled,
            commands::inject::memory_injection_set_enabled,
            commands::inject::memory_injection_recent,
            commands::inject::memory_feedback_stats,
            commands::inject::memory_feedback_set,
            commands::inject::memory_feedback_pin,
            commands::inject::memory_feedback_reset,
            commands::inject::flywheel_metrics,
            commands::inject::work_profile_get,
            commands::inject::work_profile_set,
            commands::learning::learning_apply_profile,
            commands::semantic::semantic_reindex,
            commands::semantic::semantic_search,
            commands::feedback::feedback_dev_enabled,
            commands::feedback::feedback_context,
            commands::feedback::feedback_submit,
            commands::diagnostics::diagnostics_bundle,
            commands::diagnostics::diagnostics_log_file,
            commands::jira::jira_status,
            commands::jira::jira_defaults,
            commands::jira::jira_switch,
            commands::jira::jira_forget,
            commands::jira::jira_connect,
            commands::jira::jira_disconnect,
            commands::jira::jira_list_issues,
            commands::jira::jira_log_work,
            commands::jira::jira_worklog_suggestion,
            commands::jira::jira_daily_digest,
            commands::jira::jira_log_day,
            commands::teams::teams_status,
            commands::teams::teams_begin_login,
            commands::teams::teams_poll_login,
            commands::teams::teams_cancel_login,
            commands::teams::teams_disconnect,
            commands::teams::teams_list_chats,
            commands::teams::teams_list_messages,
            commands::notes::notes_list,
            commands::notes::notes_save,
            commands::project::project_history_adoptable,
            commands::project::project_history_adopt,
            commands::trust::trust_status,
            commands::trust::trust_decide,
            commands::policy::policy_status,
            commands::policy::policy_save,
            commands::policy::policy_apply,
            commands::pr::pr_status,
            commands::pr::pr_autofix,
            commands::pr::pr_merge,
            commands::pr::pr_draft,
            commands::pr::pr_create,
            commands::pr::pr_redact,
            commands::pr::pr_checkouts,
            commands::remote::remote_status,
            commands::remote::remote_pairing_start,
            commands::remote::remote_pending,
            commands::remote::remote_approve,
            commands::remote::remote_reject,
            commands::remote::remote_devices,
            commands::remote::remote_revoke,
            commands::remote::remote_set_scope,
            commands::remote::remote_server_start,
            commands::remote::remote_server_stop,
            commands::remote::remote_lan_address,
            commands::fanout::fanout_start,
            commands::fanout::fanout_list,
            commands::fanout::fanout_get,
            commands::fanout::fanout_apply,
            commands::fanout::fanout_discard,
            commands::hooks::approvals_pending,
            commands::testigo::testigo_list,
            commands::testigo::testigo_tail,
            commands::testigo::testigo_verify,
            commands::testigo::testigo_link_case,
            commands::testigo::testigo_export,
            commands::testigo::testigo_export_preview,
            commands::testigo::testigo_export_aat,
            commands::testigo::testigo_verify_aat,
            commands::testigo::testigo_budget_event,
            commands::testigo::testigo_review_comments,
            commands::testigo::testigo_handoff,
            commands::testigo::testigo_compliance_pack,
            commands::review::review_turn,
            commands::identity::identity_card,
            commands::identity::identity_verify,
            commands::sponsor::sponsor_get,
            commands::sponsor::sponsor_set,
            commands::transcript::transcript_watch,
            commands::transcript::session_tasks,
            commands::transcript::transcript_unwatch,
            commands::harness_lab::harness_lab_get,
            commands::harness_lab::harness_lab_set_config,
            commands::harness_lab::harness_lab_set_heldout,
            commands::harness_lab::harness_lab_run,
            commands::review::review_decide,
            commands::review::verification_decide,
            commands::testigo::testigo_public_key,
            commands::testigo::testigo_signing_key_status,
            commands::testigo::testigo_signing_key_create,
            commands::testigo::testigo_get_settings,
            commands::testigo::testigo_set_settings,
            commands::plugins::plugins_list_installed,
            commands::plugins::plugins_list_available,
            commands::plugins::plugins_install,
            commands::plugins::plugins_update,
            commands::plugins::plugins_update_marketplaces,
            commands::mcp::mcp_list,
            commands::mcp::gh_auth_token,
            commands::mcp::mcp_add,
            commands::mcp::mcp_remove,
            commands::roundtable::roundtable_start,
            commands::roundtable::roundtable_pause,
            commands::roundtable::roundtable_resume,
            commands::roundtable::roundtable_inject,
            commands::roundtable::roundtable_continue,
            commands::roundtable::roundtable_stop,
            commands::roundtable::roundtable_discard,
            commands::roundtable::roundtable_share,
            commands::roundtable::roundtable_sync,
            commands::roundtable::roundtable_list_rooms,
            commands::roundtable::roundtable_get_room,
            commands::roundtable::roundtable_delete_room,
            commands::roundtable::roundtable_resume_room,
            commands::roundtable::roundtable_connector_state,
            commands::roundtable::roundtable_answer_question,
            commands::roundtable::roundtable_resolve_pending,
            commands::roundtable::jobs_board,
            commands::roundtable::job_start_now,
            commands::roundtable::job_continue,
            commands::roundtable::job_close,
            commands::roundtable::job_move,
            commands::roundtable::jobs_set_parallel,
            commands::roundtable::job_confirm_landing,
            commands::roundtable::opencode_models,
            commands::scheduler::scheduler_list,
            commands::scheduler::scheduler_create,
            commands::scheduler::scheduler_update,
            commands::scheduler::scheduler_delete,
            commands::scheduler::scheduler_set_enabled,
            commands::scheduler::scheduler_history,
            commands::scheduler::scheduler_is_paused,
            commands::scheduler::scheduler_set_paused,
            commands::scheduler::scheduler_fire_event,
            commands::scheduler::scheduler_run_now,
            commands::watch::watch_list,
            commands::watch::watch_start,
            commands::watch::watch_set_status,
            commands::watch::watch_delete,
            commands::watch::watch_set_alert_state,
            commands::watch::watch_evidence,
            commands::watch::watch_ask,
            commands::watch::watch_source,
            commands::console_mcp::console_reply,
            commands::console_mcp::console_mcp_config,
            commands::voice::voice_enable,
            commands::voice::voice_disable,
            commands::voice::voice_status,
            commands::voice::voice_ptt_start,
            commands::voice::voice_ptt_stop,
            commands::voice::voice_speak,
            commands::voice::voice_listen,
            commands::voice::voice_stop_speaking,
            commands::voice::voice_earcon,
            commands::workspace_archive::export_work,
            commands::workspace_archive::import_work_preview,
            commands::workspace_archive::import_work_apply,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// Public surface for the reference phone client (`phone-sim`) and any external
// implementation of the remote-decisions protocol (docs/pairing-protocol.md).
pub use crate::error::{AppError, AppResult};
pub use crate::services::remote_decisions::RemoteDecision;
pub use crate::services::transport::client as phone_protocol;
pub use crate::services::transport::{ClientMessage, ServerMessage};
pub use crate::services::ws::connect as ws_connect;

/// What a desktop-side simulator needs to stand in for the app: the listener,
/// the trust store and the decision handler contract. Used by the
/// `desktop-sim` binary (an executable responder for device implementers)
/// and nothing else; the app itself goes through `AppState`.
pub mod device_sim {
    pub use crate::services::paired_devices_service::{
        DeviceScope, PairedDevice, PairedDevicesService,
    };
    pub use crate::services::pairing_service::PairingService;
    pub use crate::services::push_service::PushSubscription;
    pub use crate::services::remote_decisions::{
        decision_from, DecisionHandler, RemoteDecision, RemoteSession,
    };
    pub use crate::services::transport::run_listener;
}

/// Test-only support shared across modules. Placed at the end of the crate so it
/// doesn't trip clippy's `items_after_test_module` (a cfg(test) module followed
/// by real items).
#[cfg(test)]
pub(crate) mod test_support {
    use parking_lot::{Mutex, MutexGuard};

    /// Serializes tests that mutate the process-global `XDG_DATA_HOME` (the
    /// persistence crash-safety tests in sessions/roundtable/activity all isolate
    /// their data dir that way). Without this they race: one test's set_var swaps
    /// the dir out from under another mid-assertion. Hold the guard for the whole
    /// test body. parking_lot does not poison, so a panic in one test does not
    /// cascade into the others still waiting on this lock.
    pub static ENV_LOCK: Mutex<()> = Mutex::new(());

    pub fn lock_env() -> MutexGuard<'static, ()> {
        ENV_LOCK.lock()
    }
}
