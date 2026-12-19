use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::services::activity_service::ActivityEvent;
use crate::services::snapshot_service;
use crate::state::AppState;

/// Bundled hook scripts written to disk at runtime.
const USERPROMPT_HOOK: &str = include_str!("../../resources/userprompt-hook.cjs");
const PRETOOLUSE_HOOK: &str = include_str!("../../resources/pretooluse-hook.cjs");
const STOP_HOOK: &str = include_str!("../../resources/stop-hook.cjs");
const STOPFAILURE_HOOK: &str = include_str!("../../resources/stopfailure-hook.cjs");
const POSTTOOLUSE_HOOK: &str = include_str!("../../resources/posttooluse-hook.cjs");
const MODELSWITCH_HOOK: &str = include_str!("../../resources/modelswitch-hook.cjs");
const PERMISSIONREQUEST_HOOK: &str = include_str!("../../resources/permissionrequest-hook.cjs");
const NOTIFICATION_HOOK: &str = include_str!("../../resources/notification-hook.cjs");
const STATUSLINE_HOOK: &str = include_str!("../../resources/statusline-hook.cjs");
const POSTTOOLUSEFAILURE_HOOK: &str = include_str!("../../resources/posttoolusefailure-hook.cjs");

/// Oldest Claude Code the PermissionRequest bridge is verified on (the
/// binary this was built and tested against). Older CLIs keep the PreToolUse
/// bridge; the daily CLI watch can lower this once an older release is
/// checked. Verified on the CLI, not guessed from docs.
const MIN_CLAUDE_PERMISSIONREQUEST_VERSION: (u64, u64, u64) = (2, 1, 248);

/// Oldest Claude Code that ACCEPTS each version-gated hook event key in
/// settings.json. Distinct from the bridge floor above: this is "the CLI
/// knows the name", not "our bridge is verified on it". A CLI older than
/// 2.1.101 refuses to start on an unknown event name ("invalid hook event",
/// listing PreToolUse/PostToolUse/Notification/Stop/UserPromptSubmit as the
/// valid ones) — Maikel's install, 2026-11-03 — so an event below its floor
/// must never be written, and one already there must be removed.
/// Source: anthropics/claude-code CHANGELOG.md — PermissionRequest "Added"
/// in 2.0.45; StopFailure "Added" in 2.1.78; PostModelSwitch "Added" in
/// 2.1.251; PostToolUseFailure has no "Added" line, its earliest mention is
/// 2.1.119 (`duration_ms` on its input), used here as the floor; Interrupt
/// "Added" in 2.1.335 (Codex has had its own since 0.150, in its own file).
/// Events absent from this table are the base set every CLI accepts.
const CLAUDE_EVENT_FLOORS: &[(&str, (u64, u64, u64))] = &[
    ("PermissionRequest", (2, 0, 45)),
    ("StopFailure", (2, 1, 78)),
    ("PostToolUseFailure", (2, 1, 119)),
    ("PostModelSwitch", (2, 1, 251)),
    ("Interrupt", (2, 1, 335)),
];

/// How long we wait for `claude --version` before treating the version as
/// unknown (same contract as the auth probe: the child runs off-thread and
/// an abandoned one exits on its own).
const CLAUDE_VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const INTERRUPT_HOOK: &str = include_str!("../../resources/interrupt-hook.cjs");
/// OpenCode has no hooks: this plugin, written to the user's OpenCode config,
/// is what witnesses its sessions (tool results with exit codes, the prompt,
/// the turn's end). Inert outside an Agent Console terminal.
const OPENCODE_PLUGIN: &str = include_str!("../../resources/opencode-plugin.js");
const OPENCODE_PLUGIN_FILE: &str = "agent-console.js";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HooksStatus {
    pub session_dir: PathBuf,
    pub script_path: PathBuf,
    pub pretooluse_script_path: PathBuf,
    pub installed: bool,
    /// Claude approvals bridge on — either generation (PermissionRequest, or
    /// the legacy PreToolUse entry on a CLI too old for it).
    pub pretooluse_installed: bool,
    /// The second-generation bridge specifically (Claude 2.1.248+).
    pub permissionrequest_installed: bool,
    /// Whether the installed CLI supports PermissionRequest at all.
    pub permissionrequest_supported: bool,
    /// `claude --version` as seen by the console, or None when the probe
    /// failed: then only the base hook events are written (see
    /// CLAUDE_EVENT_FLOORS) and the UI says so.
    pub claude_version: Option<String>,
    pub notification_installed: bool,
    /// Our statusLine stand-in is the configured command (chaining to the
    /// user's original, parked in statusline-chain.json). Claude only.
    pub statusline_installed: bool,
    pub posttooluse_installed: bool,
    pub settings_path: PathBuf,
    /// Codex mirror (same bridge scripts, wired via ~/.codex/hooks.json).
    /// codex_available=false ⇒ the codex CLI isn't installed; the other two
    /// then just report the file state.
    pub codex_available: bool,
    pub codex_installed: bool,
    pub codex_pretooluse_installed: bool,
    pub codex_hooks_path: PathBuf,
    /// OpenCode witness plugin (OpenCode has no hooks; the plugin writes the
    /// same event lines). opencode_available=false ⇒ the CLI isn't installed.
    pub opencode_available: bool,
    pub opencode_plugin_installed: bool,
    pub opencode_plugin_path: PathBuf,
}

pub struct HooksRuntime {
    session_dir: PathBuf,
    binary_path: Option<PathBuf>,
    script_path: PathBuf,
    pretooluse_script_path: PathBuf,
    stop_script_path: PathBuf,
    stopfailure_script_path: PathBuf,
    posttooluse_script_path: PathBuf,
    /// Claude-only (PostModelSwitch, 2.1.251+) — never mirrored into Codex.
    modelswitch_script_path: PathBuf,
    /// Claude-only: PermissionRequest (approvals, 2nd gen) and Notification.
    permissionrequest_script_path: PathBuf,
    notification_script_path: PathBuf,
    /// Claude-only statusLine stand-in (T3): records each render for the app
    /// and chains to whatever status line the user had.
    statusline_script_path: PathBuf,
    /// Claude-only PostToolUseFailure observer (T4b): failed tool runs —
    /// the test suite that exited non-zero — as `tool_failed` events.
    posttoolusefailure_script_path: PathBuf,
    /// Interrupt: Codex 0.150+ and Claude 2.1.335+ (version-gated there).
    interrupt_script_path: PathBuf,
    watcher_started: Mutex<bool>,
    approvals_watcher_started: Mutex<bool>,
    /// SEGURIDAD-MOVIL F2: every answer this console wrote, by request id.
    /// The hook reports what it picked up; an answer the console never
    /// wrote is a forged approval (something running as the user — the
    /// agent's own shell — wrote the file) and is denied and interrupted.
    answered: Mutex<HashMap<String, String>>,
    /// Answers `respond` took back because the request was gone once the
    /// answer was in place, by request id: the decision, the nonce that
    /// answer carried, and when. Gone usually means the
    /// hook gave up; it can also mean the hook read that answer and cleaned
    /// up inside that instant, and the files alone do not say which. The
    /// hook's pickup report does: see `report_pickup`. Locked after
    /// `answered`, never before it.
    withdrawn: Mutex<HashMap<String, Withdrawn>>,
    /// Every pending request as this console FIRST read it, by request id,
    /// with the SHA-256 of the file's bytes. The request file stays on disk
    /// where anything running as the user can rewrite it, so what is shown,
    /// tiered and answered is this copy, and the answer names its hash: the
    /// hook honours an allow only for the request it actually made.
    first_seen: Mutex<HashMap<String, SeenRequest>>,
}

/// What `report_pickup` makes of the answer the hook says it read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pickup {
    /// The answer this console wrote and delivered.
    Ours,
    /// The answer this console wrote and then took back, telling whoever
    /// answered that the request was no longer pending: the hook read it in
    /// the instant between. Not forged, and not a decision the console
    /// stands behind either: it must not be confirmed as an allow.
    Withdrawn,
    /// Not what this console wrote; holds what it did write, or "nothing".
    Forged(String),
}

struct Withdrawn {
    decision: String,
    nonce: String,
    at: Instant,
}

/// How long a withdrawn answer is remembered. The hook reports a pickup
/// right after it reads the file, within `PICKUP_BUDGET_MS` (400 ms) of it.
const WITHDRAWN_TTL: Duration = Duration::from_secs(10);

#[derive(Clone)]
struct SeenRequest {
    sha256: String,
    request: Value,
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Session dirs are keyed by PID and never reused, so every app run leaves one
/// behind (events.jsonl + approvals/). Without GC the cache grows forever —
/// a real install accumulated 200+ dirs in two weeks. 30 days is comfortably
/// past any live process while keeping recent dirs for debugging.
const SESSION_DIR_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Remove per-PID session dirs older than `cutoff` (by mtime), keeping
/// `keep` (the current process's dir). Best-effort: a dir that fails to
/// delete is skipped, never an error. Returns how many were removed.
fn prune_stale_session_dirs(
    sessions_root: &Path,
    cutoff: std::time::SystemTime,
    keep: &Path,
) -> usize {
    let Ok(entries) = fs::read_dir(sessions_root) else {
        return 0;
    };
    let mut removed = 0;
    for e in entries.flatten() {
        let path = e.path();
        if !path.is_dir() || path == keep {
            continue;
        }
        let stale = e
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| t < cutoff)
            .unwrap_or(false);
        if stale && fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

impl HooksRuntime {
    pub fn new() -> AppResult<Self> {
        let cache = dirs::cache_dir()
            .ok_or_else(|| AppError::Other("no cache dir".into()))?
            .join("agent-console");
        fs::create_dir_all(&cache)?;
        let sessions_root = cache.join("sessions");
        let session_dir = sessions_root.join(format!("{}", std::process::id()));
        fs::create_dir_all(&session_dir)?;
        // GC on startup: old per-PID dirs can't belong to a live process.
        if let Some(cutoff) = std::time::SystemTime::now().checked_sub(SESSION_DIR_MAX_AGE) {
            let n = prune_stale_session_dirs(&sessions_root, cutoff, &session_dir);
            if n > 0 {
                tracing::info!("hooks: pruned {n} stale session dirs");
            }
        }
        fs::create_dir_all(session_dir.join("approvals"))?;
        // The session dir carries tool inputs and the answer files: private
        // to the user, not to the group (umask 0002 would make it 0775).
        private_dir(&session_dir);
        private_dir(&session_dir.join("approvals"));
        let script_path = ensure_hook_script(&cache, "userprompt-hook.cjs", USERPROMPT_HOOK)?;
        let pretooluse_script_path =
            ensure_hook_script(&cache, "pretooluse-hook.cjs", PRETOOLUSE_HOOK)?;
        let stop_script_path = ensure_hook_script(&cache, "stop-hook.cjs", STOP_HOOK)?;
        let stopfailure_script_path =
            ensure_hook_script(&cache, "stopfailure-hook.cjs", STOPFAILURE_HOOK)?;
        let posttooluse_script_path =
            ensure_hook_script(&cache, "posttooluse-hook.cjs", POSTTOOLUSE_HOOK)?;
        let modelswitch_script_path =
            ensure_hook_script(&cache, "modelswitch-hook.cjs", MODELSWITCH_HOOK)?;
        let permissionrequest_script_path =
            ensure_hook_script(&cache, "permissionrequest-hook.cjs", PERMISSIONREQUEST_HOOK)?;
        let notification_script_path =
            ensure_hook_script(&cache, "notification-hook.cjs", NOTIFICATION_HOOK)?;
        let statusline_script_path =
            ensure_hook_script(&cache, "statusline-hook.cjs", STATUSLINE_HOOK)?;
        let posttoolusefailure_script_path = ensure_hook_script(
            &cache,
            "posttoolusefailure-hook.cjs",
            POSTTOOLUSEFAILURE_HOOK,
        )?;
        let interrupt_script_path =
            ensure_hook_script(&cache, "interrupt-hook.cjs", INTERRUPT_HOOK)?;
        let binary_path = ensure_hook_binary(&cache);
        Ok(Self {
            session_dir,
            binary_path,
            script_path,
            pretooluse_script_path,
            stop_script_path,
            stopfailure_script_path,
            posttooluse_script_path,
            modelswitch_script_path,
            permissionrequest_script_path,
            notification_script_path,
            statusline_script_path,
            posttoolusefailure_script_path,
            interrupt_script_path,
            watcher_started: Mutex::new(false),
            approvals_watcher_started: Mutex::new(false),
            answered: Mutex::new(HashMap::new()),
            withdrawn: Mutex::new(HashMap::new()),
            first_seen: Mutex::new(HashMap::new()),
        })
    }

    pub fn session_dir(&self) -> &Path {
        &self.session_dir
    }
    /// Stable cache-dir copy of the native bridge binary, when the sidecar
    /// shipped with this build. None ⇒ hook commands fall back to node.
    #[allow(dead_code)]
    pub fn bridge_binary(&self) -> Option<&Path> {
        self.binary_path.as_deref()
    }
    #[allow(dead_code)]
    pub fn script_path(&self) -> &Path {
        &self.script_path
    }

    /// Start the events.jsonl watcher (idempotent).
    pub fn start_watcher(&self, app: AppHandle) {
        let mut started = self.watcher_started.lock();
        if !*started {
            *started = true;
            let dir = self.session_dir.clone();
            let app2 = app.clone();
            thread::spawn(move || watcher_loop(app2, dir));
        }
        drop(started);

        let mut started2 = self.approvals_watcher_started.lock();
        if !*started2 {
            *started2 = true;
            let dir = self.session_dir.join("approvals");
            thread::spawn(move || approvals_watcher_loop(app, dir));
        }
    }

    pub fn status(&self) -> HooksStatus {
        let settings_path = settings_path();
        let installed = is_hook_installed(&settings_path, "UserPromptSubmit", &self.script_path)
            .unwrap_or(false);
        let legacy_pretooluse =
            is_hook_installed(&settings_path, "PreToolUse", &self.pretooluse_script_path)
                .unwrap_or(false);
        let permissionrequest_installed = is_hook_installed(
            &settings_path,
            "PermissionRequest",
            &self.permissionrequest_script_path,
        )
        .unwrap_or(false);
        let pretooluse_installed = legacy_pretooluse || permissionrequest_installed;
        let statusline_installed = read_settings(&settings_path)
            .as_ref()
            .map(|v| statusline_is_ours(v, &self.statusline_script_path))
            .unwrap_or(false);
        let notification_installed = is_hook_installed(
            &settings_path,
            "Notification",
            &self.notification_script_path,
        )
        .unwrap_or(false);
        let posttooluse_installed =
            is_hook_installed(&settings_path, "PostToolUse", &self.posttooluse_script_path)
                .unwrap_or(false);
        let codex_hooks_path = codex_hooks_path();
        let codex_installed =
            is_hook_installed(&codex_hooks_path, "UserPromptSubmit", &self.script_path)
                .unwrap_or(false);
        let codex_pretooluse_installed = is_hook_installed(
            &codex_hooks_path,
            "PreToolUse",
            &self.pretooluse_script_path,
        )
        .unwrap_or(false);
        let opencode_plugin_path = opencode_plugin_path();
        let opencode_plugin_installed = fs::read_to_string(&opencode_plugin_path)
            .map(|c| c == OPENCODE_PLUGIN)
            .unwrap_or(false);
        HooksStatus {
            session_dir: self.session_dir.clone(),
            script_path: self.script_path.clone(),
            pretooluse_script_path: self.pretooluse_script_path.clone(),
            installed,
            pretooluse_installed,
            permissionrequest_installed,
            permissionrequest_supported: permissionrequest_supported(),
            claude_version: detect_claude_version().map(|(a, b, c)| format!("{a}.{b}.{c}")),
            notification_installed,
            statusline_installed,
            posttooluse_installed,
            settings_path,
            codex_available: codex_available(),
            codex_installed,
            codex_pretooluse_installed,
            codex_hooks_path,
            opencode_available: opencode_available(),
            opencode_plugin_installed,
            opencode_plugin_path,
        }
    }

    /// Auto-install the OpenCode witness plugin on every startup when the
    /// `opencode` CLI is present. Content-compared, so an app upgrade that
    /// ships a newer plugin refreshes the file and nothing is rewritten when
    /// it already matches. The file is inert outside an Agent Console
    /// terminal (it checks for the session env and returns no hooks), so the
    /// user's own OpenCode sessions are untouched. `uninstall()` removes it
    /// and leaves a marker so this stops re-adding it.
    pub fn ensure_opencode_plugin_autoinstalled(&self) -> AppResult<bool> {
        if self.opencode_plugin_uninstalled_marker().exists() || !opencode_available() {
            return Ok(false);
        }
        install_opencode_plugin_at(&opencode_plugin_path())
    }

    fn opencode_plugin_uninstalled_marker(&self) -> PathBuf {
        self.script_path
            .with_file_name(".opencode-plugin-uninstalled")
    }

    /// Merge UserPromptSubmit + PreToolUse hooks into ~/.claude/settings.json —
    /// and, when the codex CLI is present, into ~/.codex/hooks.json too (Codex
    /// adopted the same hooks table shape and PreToolUse decision schema, so the
    /// same bridge scripts serve both engines).
    pub fn install(&self) -> AppResult<HooksStatus> {
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }

        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }

        upsert_hook(
            &mut settings,
            "UserPromptSubmit",
            &self.script_path,
            self.binary_path.as_deref(),
        );
        // Approvals bridge: PermissionRequest where the CLI supports it (fires
        // only when Claude would ask), PreToolUse below the floor (fires on
        // every tool). Never both: with both, PreToolUse answers first and
        // PermissionRequest never sees a request.
        if permissionrequest_supported() {
            migrate_pretooluse_to_permissionrequest(
                &mut settings,
                &self.pretooluse_script_path,
                &self.permissionrequest_script_path,
                self.binary_path.as_deref(),
            );
        } else {
            upsert_hook(
                &mut settings,
                "PreToolUse",
                &self.pretooluse_script_path,
                self.binary_path.as_deref(),
            );
        }
        upsert_hook(
            &mut settings,
            "Notification",
            &self.notification_script_path,
            self.binary_path.as_deref(),
        );
        self.install_statusline_into(&mut settings)?;
        upsert_hook(
            &mut settings,
            "Stop",
            &self.stop_script_path,
            self.binary_path.as_deref(),
        );
        upsert_hook(
            &mut settings,
            "PostToolUse",
            &self.posttooluse_script_path,
            self.binary_path.as_deref(),
        );
        // Version-gated Claude-only observers: written only when the
        // installed CLI accepts the event name (see CLAUDE_EVENT_FLOORS); an
        // unknown version gets the base set only.
        let version = detect_claude_version();
        // Claude-only: failed tool runs (Codex has no PostToolUseFailure).
        if claude_event_supported("PostToolUseFailure", version) {
            upsert_hook(
                &mut settings,
                "PostToolUseFailure",
                &self.posttoolusefailure_script_path,
                self.binary_path.as_deref(),
            );
        }
        // Claude-only (see `ensure_stopfailure_autoinstalled`): the event and
        // its `error` enum are Claude's, and Codex has no equivalent today.
        if claude_event_supported("StopFailure", version) {
            upsert_hook(
                &mut settings,
                "StopFailure",
                &self.stopfailure_script_path,
                self.binary_path.as_deref(),
            );
        }
        // Claude-only: Codex has no model-switch event, so this one is absent
        // from the mirror list below on purpose.
        if claude_event_supported("PostModelSwitch", version) {
            upsert_hook(
                &mut settings,
                "PostModelSwitch",
                &self.modelswitch_script_path,
                self.binary_path.as_deref(),
            );
        }
        // The turn cut short (Claude 2.1.335+): Stop does not run on an
        // interrupt, so this is the only close such a turn gets.
        if claude_event_supported("Interrupt", version) {
            upsert_hook(
                &mut settings,
                "Interrupt",
                &self.interrupt_script_path,
                self.binary_path.as_deref(),
            );
        }
        // Anything of ours the CLI can't parse goes in the same pass.
        let pruned = prune_unsupported_hooks(&mut settings, version, &self.claude_gated_pairs());
        if !pruned.is_empty() {
            tracing::warn!("hooks: removed hook event(s) this claude doesn't accept: {pruned:?}");
        }

        write_settings_atomic(&settings_path, &settings)?;

        if codex_available() {
            self.install_codex(&[
                ("UserPromptSubmit", &self.script_path),
                ("PreToolUse", &self.pretooluse_script_path),
                ("Stop", &self.stop_script_path),
                ("PostToolUse", &self.posttooluse_script_path),
                // Codex's own Interrupt (0.150+); Claude's is written above,
                // version-gated (see `ensure_interrupt_autoinstalled`).
                ("Interrupt", &self.interrupt_script_path),
            ])?;
        }
        // An explicit install re-enables the OpenCode plugin after an uninstall.
        let _ = fs::remove_file(self.opencode_plugin_uninstalled_marker());
        if opencode_available() {
            install_opencode_plugin_at(&opencode_plugin_path())?;
        }
        Ok(self.status())
    }

    /// Merge the given hook entries into ~/.codex/hooks.json (created if
    /// missing; other content preserved; idempotent).
    fn install_codex(&self, hooks: &[(&str, &PathBuf)]) -> AppResult<()> {
        merge_hooks_into(&codex_hooks_path(), hooks, self.binary_path.as_deref())
    }

    /// Mirror into ~/.codex/hooks.json every hook event that is already
    /// installed on the Claude side but missing on the Codex side. Closes the
    /// install-order gap: enable the approvals bridge first, install the codex
    /// CLI later — install() only wired codex if it was present at that
    /// instant, so the UI said "bridge active" while codex approvals stayed in
    /// the terminal. Runs on every startup (cheap when codex is absent or
    /// nothing is missing). Mirroring only what's claude-installed keeps
    /// PreToolUse opt-in, and uninstall() clears both sides so a deliberate
    /// uninstall never gets resurrected here.
    pub fn sync_codex_hooks(&self) -> AppResult<()> {
        if !codex_available() {
            return Ok(());
        }
        let pairs: [(&str, &PathBuf); 4] = [
            ("UserPromptSubmit", &self.script_path),
            ("PreToolUse", &self.pretooluse_script_path),
            ("Stop", &self.stop_script_path),
            ("PostToolUse", &self.posttooluse_script_path),
        ];
        let n = sync_hooks_between(
            &settings_path(),
            &codex_hooks_path(),
            &pairs,
            self.binary_path.as_deref(),
        )?;
        if n > 0 {
            tracing::warn!("hooks: mirrored {n} claude hook(s) into codex");
        }
        // Claude's approvals bridge may be the PermissionRequest generation,
        // which Codex doesn't have: its mirror is still PreToolUse.
        let claude_pr = is_hook_installed(
            &settings_path(),
            "PermissionRequest",
            &self.permissionrequest_script_path,
        )
        .unwrap_or(false);
        let codex_pre = is_hook_installed(
            &codex_hooks_path(),
            "PreToolUse",
            &self.pretooluse_script_path,
        )
        .unwrap_or(false);
        if claude_pr && !codex_pre {
            self.install_codex(&[("PreToolUse", &self.pretooluse_script_path)])?;
            tracing::warn!("hooks: mirrored the approvals bridge into codex as PreToolUse");
        }
        Ok(())
    }

    /// Auto-install the Notification observer (Claude only: Codex has no such
    /// event), under its own marker like the other observers. It changes no
    /// behavior — the CLI ignores its output — and gives the status bar a real
    /// "waiting for you" signal instead of a decay window.
    pub fn ensure_notification_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".notification-autoinstalled");
        if marker.exists() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "Notification",
            &self.notification_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Put our stand-in in `statusLine`, parking the user's original command
    /// (and padding) in statusline-chain.json so the stand-in can run it.
    /// Idempotent: already ours ⇒ nothing changes and the parked original is
    /// kept as it was.
    fn install_statusline_into(&self, settings: &mut Value) -> AppResult<()> {
        let bridge = bridge_command(
            self.binary_path.as_deref(),
            &self.statusline_script_path,
            "statusline",
        );
        install_statusline(
            settings,
            &bridge,
            &self.statusline_script_path,
            &chain_path(),
        )
        .map(|_| ())
    }

    /// Auto-install the statusLine stand-in (Claude only), under its own
    /// marker. It changes nothing the user sees — their own status line keeps
    /// rendering through the chain — and gives the app the CLI's own cost,
    /// context and model numbers per render instead of a transcript re-read
    /// every 5 s with a guessed window size.
    pub fn ensure_statusline_autoinstalled(&self) -> AppResult<()> {
        let marker = self.script_path.with_file_name(".statusline-autoinstalled");
        if marker.exists() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        self.install_statusline_into(&mut settings)?;
        write_settings_atomic(&settings_path, &settings)?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the PostToolUseFailure observer (Claude only), under its
    /// own marker. Observer-class: records a tool that ran and failed — the
    /// half of every test run PostToolUse never sees. Version-gated: a CLI
    /// below the event's floor (or one we couldn't identify) gets nothing
    /// and no marker, so the observer lands on the first launch that finds
    /// a new-enough `claude`.
    pub fn ensure_posttoolusefailure_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".posttoolusefailure-autoinstalled");
        if marker.exists() || !claude_supports("PostToolUseFailure") {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "PostToolUseFailure",
            &self.posttoolusefailure_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// F3 (CHAT-2026-10): the approvals bridge is no longer opt-in. On a CLI
    /// that supports PermissionRequest, install it once (own marker) so
    /// "Allow Bash?" reaches the console — inline in the conversation and
    /// in the Inbox — instead of waiting inside a terminal the user may not
    /// be looking at. A deliberate `uninstall()` is respected: the marker is
    /// written whether or not the hook was added, so it never comes back on
    /// its own. Claude only: Codex keeps its PreToolUse bridge.
    pub fn ensure_permissionrequest_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".permissionrequest-autoinstalled");
        if marker.exists() || !permissionrequest_supported() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        if autoinstall_permissionrequest(
            &mut settings,
            &self.permissionrequest_script_path,
            self.binary_path.as_deref(),
        ) {
            write_settings_atomic(&settings_path, &settings)?;
            tracing::info!("hooks: approvals bridge (PermissionRequest) auto-installed");
        }
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Existing installs carry the legacy PreToolUse approvals bridge on the
    /// Claude side. Once per install (marker), and only when the CLI is new
    /// enough, move it to PermissionRequest: same modal, same ledger, but it
    /// runs only when Claude would actually ask — no spawn per auto-allowed
    /// tool, no request the human never needed to see. Touches nothing when
    /// the bridge was never enabled (it stays opt-in).
    pub fn ensure_permissionrequest_migrated(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".permissionrequest-migrated");
        if marker.exists() || !permissionrequest_supported() {
            return Ok(());
        }
        let settings_path = settings_path();
        if !settings_path.exists() {
            return Ok(());
        }
        let Ok(mut settings) = load_settings_for_write(&settings_path) else {
            return Ok(());
        };
        let had_legacy =
            is_hook_installed(&settings_path, "PreToolUse", &self.pretooluse_script_path)
                .unwrap_or(false);
        if had_legacy {
            migrate_pretooluse_to_permissionrequest(
                &mut settings,
                &self.pretooluse_script_path,
                &self.permissionrequest_script_path,
                self.binary_path.as_deref(),
            );
            write_settings_atomic(&settings_path, &settings)?;
            tracing::info!("hooks: approvals bridge migrated PreToolUse → PermissionRequest");
        }
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the lightweight UserPromptSubmit observer on first run, so
    /// the features that depend on it (session-name suggestions, resume binding,
    /// activity stream, auto-snapshots) work out of the box — not only after the
    /// user finds and flips the integration toggle. This was the gap behind
    /// "the name recommender only works on my machine": on a clean install the
    /// hook was never registered.
    ///
    /// Guarded by a one-time marker so a deliberate `uninstall()` sticks across
    /// restarts (we never re-add it). The PreToolUse permission bridge is NOT
    /// auto-installed — it changes how Claude runs and stays opt-in. Snapshots
    /// are safe to enable by default: they're written to a private ref via
    /// write-tree/commit-tree and never touch HEAD, the index, or the worktree.
    pub fn ensure_autoinstalled(&self) -> AppResult<()> {
        let marker = self.script_path.with_file_name(".userprompt-autoinstalled");
        if marker.exists() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "UserPromptSubmit",
            &self.script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        // Best-effort marker: if it fails we'd re-run the idempotent upsert next
        // launch, which is harmless.
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Codex twin of `ensure_autoinstalled`, with its OWN marker: existing
    /// installs already carry the claude marker, and without a separate one the
    /// codex observer would never get wired for them. Only runs when the codex
    /// CLI is present (an installed hook triggers codex's one-time trust
    /// prompt — noise for people who never use codex). Observer only; the
    /// PreToolUse bridge stays opt-in, exactly like Claude's.
    pub fn ensure_codex_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".userprompt-codex-autoinstalled");
        if marker.exists() || !codex_available() {
            return Ok(());
        }
        self.install_codex(&[("UserPromptSubmit", &self.script_path)])?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the Stop (turn-completed) observer for both engines, under
    /// its OWN marker — the userprompt markers already exist on installed
    /// machines, so bundling Stop with them would never reach existing users.
    /// Observer-class like the prompt hook (writes an event, changes no
    /// behavior), so it's safe to enable by default.
    pub fn ensure_stop_autoinstalled(&self) -> AppResult<()> {
        let marker = self.script_path.with_file_name(".stop-autoinstalled");
        if marker.exists() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "Stop",
            &self.stop_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        if codex_available() {
            self.install_codex(&[("Stop", &self.stop_script_path)])?;
        }
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the StopFailure (turn-died-on-an-API-error) observer, under
    /// its OWN marker like Stop and PostToolUse. CLAUDE ONLY: the event is
    /// Claude's (2.1.78+) and so is the `error` enum it carries; Codex has no
    /// equivalent, and writing an event it doesn't know into ~/.codex/hooks.json
    /// buys nothing while risking a file it has to parse on every launch.
    ///
    /// Observer-class (writes an event, changes no behavior) and the CLI ignores
    /// its output and exit code entirely, so it's safe to enable by default.
    ///
    /// Version-gated (2.1.78+): "older versions never fire an event they don't
    /// have" was wrong for the settings file itself — a CLI before 2.1.101
    /// refuses to START on an unknown event name (Maikel, 2026-11-03). Below
    /// the floor, or on an unknown version, nothing is written and no marker
    /// is left, so the observer lands once the CLI is new enough.
    pub fn ensure_stopfailure_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".stopfailure-autoinstalled");
        if marker.exists() || !claude_supports("StopFailure") {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "StopFailure",
            &self.stopfailure_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the Interrupt (turn-cut-short) observer for both engines,
    /// each under its OWN marker. The event fires INSTEAD of Stop when a
    /// top-level turn is interrupted, so without it such a turn never closes
    /// in the ledger by itself (the next prompt has to end it).
    ///
    /// Both sides share one guard: the Stop observer must be installed
    /// claude-side. It's the turn-close bridge this event completes, and
    /// `uninstall()` clears it, so a deliberate uninstall never resurrects a
    /// lone Interrupt hook later.
    ///
    /// CODEX (0.150+): the codex CLI must be present (same rule as the other
    /// codex hooks: an installed hook triggers codex's one-time trust prompt,
    /// noise for people who never use it) — and until it is, no marker is
    /// written, so the observer lands on the launch that first finds codex.
    /// Older Codex builds ignore the unknown event key entirely (their hooks
    /// table deserializes with serde defaults, no `deny_unknown_fields`).
    ///
    /// CLAUDE (2.1.335+): version-gated like StopFailure — a CLI that does
    /// not know the event name can refuse to start on it. Below the floor, or
    /// on an unknown version, nothing is written and no marker is left, so
    /// the observer lands once the CLI is new enough.
    ///
    /// Observer-class (writes an event, changes no behavior): both CLIs
    /// ignore its output and exit code.
    pub fn ensure_interrupt_autoinstalled(&self) -> AppResult<()> {
        if !is_hook_installed(&settings_path(), "Stop", &self.stop_script_path).unwrap_or(false) {
            return Ok(());
        }
        let marker = self.script_path.with_file_name(".interrupt-autoinstalled");
        // A Codex file that can't be written must not keep the Claude entry
        // out: do both, then report the Codex error.
        let mut codex_result = Ok(());
        if !marker.exists() && codex_available() {
            codex_result = self.install_codex(&[("Interrupt", &self.interrupt_script_path)]);
            if codex_result.is_ok() {
                let _ = fs::write(&marker, b"1");
            }
        }
        let claude_marker = self
            .script_path
            .with_file_name(".interrupt-claude-autoinstalled");
        if !claude_marker.exists() && claude_supports("Interrupt") {
            let settings_path = settings_path();
            let mut settings: Value = load_settings_for_write(&settings_path)?;
            if !settings.is_object() {
                settings = json!({});
            }
            upsert_hook(
                &mut settings,
                "Interrupt",
                &self.interrupt_script_path,
                self.binary_path.as_deref(),
            );
            write_settings_atomic(&settings_path, &settings)?;
            let _ = fs::write(&claude_marker, b"1");
        }
        codex_result
    }

    /// Auto-install the PostToolUse (tool-result) observer for both engines,
    /// under its OWN marker (same reasoning as Stop: existing installs carry
    /// the older markers and would never get it otherwise). Observer-class —
    /// it records what tools produced and changes no behavior — so it's safe
    /// to enable by default. Feeds the Testigo turn evidence.
    pub fn ensure_posttooluse_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".posttooluse-autoinstalled");
        if marker.exists() {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "PostToolUse",
            &self.posttooluse_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        if codex_available() {
            self.install_codex(&[("PostToolUse", &self.posttooluse_script_path)])?;
        }
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// Auto-install the PostModelSwitch observer, under its OWN marker (same
    /// rollout pattern as Stop/PostToolUse). Claude-only: the event is Claude's
    /// (2.1.251+) and Codex has no equivalent, so nothing is mirrored into
    /// ~/.codex/hooks.json — installing an event Codex doesn't know would only
    /// add a dead entry to the user's file.
    ///
    /// Observer-class and then some: PostModelSwitch is an ASYNC event, so the
    /// CLI doesn't even read our decision fields — the switch has already
    /// happened. Version-gated (2.1.251+): an older CLI doesn't just skip the
    /// event, one before 2.1.101 refuses to start on the unknown key (Maikel,
    /// 2026-11-03), so below the floor — or on an unknown version — nothing
    /// is written and no marker is left; the pill keeps showing intent, as it
    /// did before, until the CLI is new enough.
    pub fn ensure_modelswitch_autoinstalled(&self) -> AppResult<()> {
        let marker = self
            .script_path
            .with_file_name(".modelswitch-autoinstalled");
        if marker.exists() || !claude_supports("PostModelSwitch") {
            return Ok(());
        }
        let settings_path = settings_path();
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut settings: Value = load_settings_for_write(&settings_path)?;
        if !settings.is_object() {
            settings = json!({});
        }
        upsert_hook(
            &mut settings,
            "PostModelSwitch",
            &self.modelswitch_script_path,
            self.binary_path.as_deref(),
        );
        write_settings_atomic(&settings_path, &settings)?;
        let _ = fs::write(&marker, b"1");
        Ok(())
    }

    /// The version-gated Claude events with their scripts: what
    /// `prune_unsupported_claude_hooks` is allowed to touch. Base events
    /// (UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop) are
    /// deliberately absent — every CLI accepts them.
    fn claude_gated_pairs(&self) -> [(&'static str, &PathBuf); 5] {
        [
            ("PermissionRequest", &self.permissionrequest_script_path),
            ("StopFailure", &self.stopfailure_script_path),
            ("PostToolUseFailure", &self.posttoolusefailure_script_path),
            ("PostModelSwitch", &self.modelswitch_script_path),
            ("Interrupt", &self.interrupt_script_path),
        ]
    }

    /// Remove OUR entries for every version-gated event the installed
    /// `claude` doesn't accept, from ~/.claude/settings.json only (Codex has
    /// its own table and none of these events). Runs on every startup: a
    /// previous Agent Console wrote StopFailure/PostModelSwitch unconditionally,
    /// and a CLI before 2.1.101 refuses to start while they're in the file —
    /// the user's own Claude then deleted them by hand (Maikel, 2026-11-03),
    /// and a one-time marker alone would never undo what we left behind.
    /// Other people's entries under the same event are kept; the key is
    /// dropped only when removing ours emptied it (an empty unknown key is
    /// still an unknown key to the old parser). Unknown version ⇒ prunes
    /// down to the base set, same rule as install.
    pub fn prune_unsupported_claude_hooks(&self) -> AppResult<()> {
        let settings_path = settings_path();
        let Some(mut settings) = read_settings(&settings_path) else {
            return Ok(());
        };
        if !settings.is_object() {
            return Ok(());
        }
        let pruned = prune_unsupported_hooks(
            &mut settings,
            detect_claude_version(),
            &self.claude_gated_pairs(),
        );
        if pruned.is_empty() {
            return Ok(());
        }
        write_settings_atomic(&settings_path, &settings)?;
        tracing::warn!("hooks: removed hook event(s) this claude doesn't accept: {pruned:?}");
        Ok(())
    }

    /// Migrate any of OUR already-installed hook entries from the legacy
    /// bare-path command format to the canonical `node "<path>"` form, in both
    /// Claude's settings.json and Codex's hooks.json. Runs on every startup
    /// (cheap: read + compare; writes only when something changed) because the
    /// one-time autoinstall markers mean existing installs never re-run
    /// upsert_hook. Only rewrites events where the script is ALREADY
    /// registered — a deliberate uninstall stays uninstalled.
    pub fn normalize_hook_commands(&self) -> AppResult<()> {
        let pairs: [(&str, &PathBuf); 10] = [
            ("UserPromptSubmit", &self.script_path),
            ("PreToolUse", &self.pretooluse_script_path),
            ("Stop", &self.stop_script_path),
            ("StopFailure", &self.stopfailure_script_path),
            ("PostToolUse", &self.posttooluse_script_path),
            ("PostModelSwitch", &self.modelswitch_script_path),
            ("PermissionRequest", &self.permissionrequest_script_path),
            ("Notification", &self.notification_script_path),
            ("PostToolUseFailure", &self.posttoolusefailure_script_path),
            ("Interrupt", &self.interrupt_script_path),
        ];
        for path in [settings_path(), codex_hooks_path()] {
            if !path.exists() {
                continue;
            }
            // A file we cannot parse is the user's to fix, never ours to rewrite.
            let Ok(mut settings) = load_settings_for_write(&path) else {
                continue;
            };
            if !settings.is_object() {
                continue;
            }
            let before = settings.to_string();
            for (event, script) in pairs {
                let installed = settings
                    .pointer(&format!("/hooks/{event}"))
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter().any(|e| {
                            has_command_path(e, script) || has_bridge_command(e, bridge_mode(event))
                        })
                    })
                    .unwrap_or(false);
                if installed {
                    upsert_hook(&mut settings, event, script, self.binary_path.as_deref());
                }
            }
            let after = settings.to_string();
            if after != before {
                write_settings_atomic(&path, &settings)?;
            }
        }
        Ok(())
    }

    /// Remove our hook entries from settings.json and ~/.codex/hooks.json.
    /// Other hooks/settings untouched.
    pub fn uninstall(&self) -> AppResult<HooksStatus> {
        // The OpenCode witness plugin goes too, and a marker keeps the
        // startup auto-install from putting it back until the next install.
        let plugin = opencode_plugin_path();
        if fs::read_to_string(&plugin)
            .map(|c| c == OPENCODE_PLUGIN)
            .unwrap_or(false)
        {
            let _ = fs::remove_file(&plugin);
        }
        if let Some(parent) = self.opencode_plugin_uninstalled_marker().parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(self.opencode_plugin_uninstalled_marker(), b"1");
        for path in [settings_path(), codex_hooks_path()] {
            if !path.exists() {
                continue;
            }
            // A file we cannot parse is the user's to fix, never ours to rewrite.
            let Ok(mut settings) = load_settings_for_write(&path) else {
                continue;
            };
            if path == settings_path() {
                restore_statusline(&mut settings, &self.statusline_script_path, &chain_path());
            }
            if let Some(hooks) = settings.get_mut("hooks").and_then(|v| v.as_object_mut()) {
                for (key, target) in [
                    ("UserPromptSubmit", &self.script_path),
                    ("PreToolUse", &self.pretooluse_script_path),
                    ("Stop", &self.stop_script_path),
                    ("StopFailure", &self.stopfailure_script_path),
                    ("PostToolUse", &self.posttooluse_script_path),
                    // Claude-only, but listed for both paths: removing an event
                    // Codex never had is a no-op, and skipping it here would
                    // strand the entry if a future Codex ever grows one.
                    ("PostModelSwitch", &self.modelswitch_script_path),
                    ("PermissionRequest", &self.permissionrequest_script_path),
                    ("Notification", &self.notification_script_path),
                    ("PostToolUseFailure", &self.posttoolusefailure_script_path),
                    // Both engines have one, each in its own file.
                    ("Interrupt", &self.interrupt_script_path),
                ] {
                    if let Some(arr) = hooks.get_mut(key).and_then(|v| v.as_array_mut()) {
                        arr.retain(|e| {
                            !has_command_path(e, target) && !has_bridge_command(e, bridge_mode(key))
                        });
                    }
                }
            }
            write_settings_atomic(&path, &settings)?;
        }
        Ok(self.status())
    }

    /// Approval requests currently pending on disk (<session_dir>/approvals/
    /// *.req.json — the hook deletes each file once decided or timed out).
    /// The frontend resyncs its queue from this on attach and window focus, so
    /// a missed `approval://request` event (webview reload, HMR, listener not
    /// yet attached) degrades to a short delay instead of an invisible 90s
    /// stall on the agent.
    pub fn pending_approvals(&self) -> Vec<Value> {
        let dir = self.session_dir.join("approvals");
        let Ok(entries) = fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut on_disk: HashSet<String> = HashSet::new();
        let mut reqs: Vec<Value> = Vec::new();
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(id) = name.strip_suffix(".req.json") else {
                continue;
            };
            on_disk.insert(id.to_string());
            if let Some(seen) = self.first_sight(id) {
                reqs.push(seen.request);
            }
        }
        // A request the hook cleaned up is no longer pending: forget it.
        self.first_seen.lock().retain(|id, _| on_disk.contains(id));
        reqs.sort_by_key(|v| v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0));
        reqs
    }

    /// The request `id` as this console first read it. The first call reads
    /// and remembers the file; every later one returns that copy, whatever
    /// the file says by then. None while the file is absent, half-written,
    /// or names a different id than its filename.
    fn first_sight(&self, id: &str) -> Option<SeenRequest> {
        let mut map = self.first_seen.lock();
        if let Some(seen) = map.get(id) {
            return Some(seen.clone());
        }
        let path = self
            .session_dir
            .join("approvals")
            .join(format!("{id}.req.json"));
        let txt = fs::read_to_string(path).ok()?;
        let request: Value = serde_json::from_str(&txt).ok()?;
        if request.get("id").and_then(Value::as_str) != Some(id) {
            return None;
        }
        let seen = SeenRequest {
            sha256: sha256_hex(txt.as_bytes()),
            request,
        };
        map.insert(id.to_string(), seen.clone());
        Some(seen)
    }

    /// Has the request file changed since this console first read it?
    /// (Something running as the user rewrote it: what a human or a device
    /// is looking at is no longer what the hook is waiting on.)
    pub fn request_rewritten(&self, id: &str) -> bool {
        let Some(seen) = self.first_seen.lock().get(id).cloned() else {
            return false;
        };
        let path = self
            .session_dir
            .join("approvals")
            .join(format!("{id}.req.json"));
        match fs::read(path) {
            Ok(bytes) => sha256_hex(&bytes) != seen.sha256,
            Err(_) => false,
        }
    }

    /// Is the pending request `id` a plan the agent presented? False for an
    /// id that is not pending.
    pub fn is_plan_request(&self, id: &str) -> bool {
        uuid::Uuid::parse_str(id).is_ok()
            && self
                .first_sight(id)
                .is_some_and(|seen| request_is_plan(&seen.request))
    }

    /// Write a response for an in-flight approval. The hook script is polling
    /// for <session_dir>/approvals/<id>.res.json and will pick this up.
    pub fn respond(&self, id: &str, decision: &str, reason: Option<&str>) -> AppResult<()> {
        if !["allow", "deny", "ask"].contains(&decision) {
            return Err(AppError::InvalidArgument(format!(
                "bad decision: {decision}"
            )));
        }
        // The id names a file: only the UUID the hook minted is acceptable.
        if uuid::Uuid::parse_str(id).is_err() {
            return Err(AppError::InvalidArgument(
                "approval id is not a UUID".into(),
            ));
        }
        let dir = self.session_dir.join("approvals");
        fs::create_dir_all(&dir)?;
        let req_path = dir.join(format!("{id}.req.json"));
        if !req_path.exists() {
            return Err(AppError::InvalidArgument(
                "that request is no longer pending".into(),
            ));
        }
        // The answer names the request it answers, as first seen: the hook
        // compares it with the request it made and refuses an allow given
        // to anything else.
        let Some(seen) = self.first_sight(id) else {
            return Err(AppError::InvalidArgument(
                "that request could not be read".into(),
            ));
        };
        // U4a: nothing approves a plan from here — not the card, a paired
        // device, voice or a sponsor policy. The engine ignores an "allow"
        // for its plan tool and asks in its own dialog anyway (Claude
        // 2.1.334), so writing one would put an approval in the ledger that
        // approved nothing. A plan is refused here ("deny") or left to that
        // dialog ("ask").
        if decision == "allow" && request_is_plan(&seen.request) {
            return Err(AppError::InvalidArgument(
                "a plan is approved in the agent's own dialog, in the terminal".into(),
            ));
        }
        let path = dir.join(format!("{id}.res.json"));
        // Minted per answer; the hook sends it back with its pickup report.
        // It tells the answer written here from another one with the same
        // decision at the same name (see `report_pickup`).
        let nonce = uuid::Uuid::new_v4().to_string();
        let body = json!({
            "id": id,
            "decision": decision,
            "reason": reason,
            "requestSha256": seen.sha256,
            "nonce": nonce,
        });
        // Write to a temp file, then LINK it into place: the hook never reads
        // a partial JSON, and a second answer (keyboard vs device racing
        // inside the hook's poll interval) fails with EEXIST instead of
        // overwriting the first — one request, one answer.
        let tmp = dir.join(format!("{id}.{}.res.tmp", std::process::id()));
        write_private_file(&tmp, body.to_string().as_bytes())?;
        // The answer becomes visible and is recorded as ours under one lock.
        // The approvals watcher (`wrote_answer`) and the hook's pickup report
        // (`report_pickup`) both ask this map, and the watcher wakes on the
        // very link below: recorded after the link, they could look in
        // between and take the console's own answer for a forged one (the
        // request-gone path below still withdraws an answer unrecorded).
        let mut answered = self.answered.lock();
        let linked = fs::hard_link(&tmp, &path);
        let _ = fs::remove_file(&tmp);
        if let Err(e) = linked {
            return Err(if e.kind() == std::io::ErrorKind::AlreadyExists {
                AppError::InvalidArgument("that request was already answered".into())
            } else {
                e.into()
            });
        }
        // The hook may have timed out between our check and the link: then
        // the request is gone and our answer must not linger as an orphan.
        // The hook may also have read the answer and cleaned up in that same
        // instant, and the files do not tell the two apart. The caller is
        // told the answer was not delivered either way; what was written is
        // remembered for a moment so that a pickup report for it is not
        // taken for a forged approval (`report_pickup`).
        if !req_path.exists() {
            let _ = fs::remove_file(&path);
            self.note_withdrawn(id, decision, &nonce);
            return Err(AppError::InvalidArgument(
                "that request is no longer pending (the hook gave up)".into(),
            ));
        }
        answered.insert(id.to_string(), decision.to_string());
        Ok(())
    }

    /// Remember an answer `respond` took back. Called with `answered` held.
    fn note_withdrawn(&self, id: &str, decision: &str, nonce: &str) {
        let now = Instant::now();
        let mut withdrawn = self.withdrawn.lock();
        withdrawn.retain(|_, w| now.duration_since(w.at) < WITHDRAWN_TTL);
        withdrawn.insert(
            id.to_string(),
            Withdrawn {
                decision: decision.to_string(),
                nonce: nonce.to_string(),
                at: now,
            },
        );
    }

    /// The hook tells us what it picked up for `id`: the answer we wrote and
    /// delivered, the answer we wrote and took back because the request was
    /// gone (the hook read it in that instant), or neither, which is a
    /// forged approval. Each answer is reported once: a second report for
    /// the same id is forged.
    ///
    /// A withdrawn answer is recognised by the nonce it carried, for
    /// `WITHDRAWN_TTL`. The decision alone is not enough: whatever removed
    /// the request to force the withdrawal could then write an answer of
    /// its own with the same decision, and that one is forged. A report
    /// without the nonce (a hook older than this) is forged, as it was.
    pub fn report_pickup(&self, id: &str, decision: &str, nonce: Option<&str>) -> Pickup {
        let mut map = self.answered.lock();
        match map.remove(id) {
            Some(ours) if ours == decision => Pickup::Ours,
            Some(ours) => Pickup::Forged(ours),
            None => match self.withdrawn.lock().remove(id) {
                Some(w) if w.at.elapsed() >= WITHDRAWN_TTL => Pickup::Forged("nothing".into()),
                Some(w) if w.decision == decision && nonce == Some(w.nonce.as_str()) => {
                    Pickup::Withdrawn
                }
                Some(w) => Pickup::Forged(w.decision),
                None => Pickup::Forged("nothing".into()),
            },
        }
    }

    /// Did this console write an answer for `id`? (The watcher uses it to
    /// spot an answer file that is not ours.)
    pub fn wrote_answer(&self, id: &str) -> bool {
        self.answered.lock().contains_key(id)
    }

    /// What the approvals watcher asks about an answer file it listed: the
    /// decision of an answer that is on disk and is not this console's
    /// ("?" when it is not a regular file, or cannot be read or parsed), or
    /// `None`.
    ///
    /// `None` also when nothing is at that name by now. The watcher lists
    /// the directory and asks afterwards, and an answer of ours leaves the
    /// disk in between in two ordinary ways: the hook picked it up and
    /// reported it (the report closes the entry in `answered`), or `respond`
    /// withdrew it because the hook had given up. Asked only "did we write
    /// it?", both read as forged. A name with nothing behind it approves
    /// nothing; if the hook took a forged allow or deny in that instant, its
    /// pickup report is the net (a forged "ask" is not reported: it only
    /// sends the request to the CLI's own prompt).
    ///
    /// The name itself is what is asked, never what it points to: the
    /// console's answers are regular files, so a symlink (dangling or not),
    /// a directory or a FIFO there is foreign and is not opened.
    pub fn foreign_answer(&self, id: &str) -> Option<String> {
        if self.wrote_answer(id) {
            return None;
        }
        let path = self
            .session_dir
            .join("approvals")
            .join(format!("{id}.res.json"));
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
            Ok(meta) if meta.file_type().is_file() => {}
            _ => return Some("?".into()),
        }
        match fs::read_to_string(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            read => Some(
                read.ok()
                    .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                    .and_then(|v| v.get("decision").and_then(Value::as_str).map(String::from))
                    .unwrap_or_else(|| "?".into()),
            ),
        }
    }
}

/// Make a directory private to the user (0700). Best effort; non-unix
/// relies on the per-user profile ACLs.
fn private_dir(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

/// Write a file the user alone can read (0600 from creation).
fn write_private_file(path: &Path, bytes: &[u8]) -> AppResult<()> {
    use std::io::Write;
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)?;
    Ok(())
}

/// Merge hook entries into a hooks-table JSON file (created if missing; other
/// content preserved; idempotent).
fn merge_hooks_into(
    path: &Path,
    hooks: &[(&str, &PathBuf)],
    binary: Option<&Path>,
) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut root: Value = load_settings_for_write(path)?;
    if !root.is_object() {
        root = json!({});
    }
    for (event, script) in hooks {
        upsert_hook(&mut root, event, script, binary);
    }
    write_settings_atomic(path, &root)
}

/// Copy every hook event from `pairs` that is installed in `claude_path` but
/// missing in `codex_path`. Returns how many events were mirrored (0 ⇒ no
/// write at all). Free function over explicit paths so it's unit-testable
/// without touching the real home dir.
fn sync_hooks_between(
    claude_path: &Path,
    codex_path: &Path,
    pairs: &[(&str, &PathBuf)],
    binary: Option<&Path>,
) -> AppResult<usize> {
    let missing: Vec<(&str, &PathBuf)> = pairs
        .iter()
        .filter(|(event, script)| {
            is_hook_installed(claude_path, event, script).unwrap_or(false)
                && !is_hook_installed(codex_path, event, script).unwrap_or(false)
        })
        .copied()
        .collect();
    if missing.is_empty() {
        return Ok(0);
    }
    merge_hooks_into(codex_path, &missing, binary)?;
    Ok(missing.len())
}

/// Write settings.json via temp file + rename so a crash mid-write can never
/// leave ~/.claude/settings.json truncated or half-serialized.
pub(crate) fn write_settings_atomic(settings_path: &Path, settings: &Value) -> AppResult<()> {
    let tmp = settings_path.with_extension("json.tmp");
    // One generation of what was there before the console touched it.
    if settings_path.exists() {
        let _ = fs::copy(
            settings_path,
            settings_path.with_extension("json.agent-console.bak"),
        );
    }
    fs::write(&tmp, serde_json::to_string_pretty(settings).unwrap())?;
    fs::rename(&tmp, settings_path)?;
    Ok(())
}

/// Legacy hook command: `node "<script>"`.
///
/// The oldest format was the bare script path, which relied on shebang
/// execution. That works on Unix but is dead on Windows twice over: cmd.exe
/// has no shebangs and `.cjs` has no default file association, and the
/// unquoted path split at the first space in the user's home dir
/// ("C:\Users\Melissa Mujica\…"). So on Windows NO hook ever fired. Quoted
/// path + explicit interpreter fixed that — but still required node.
fn hook_command(script_path: &Path) -> String {
    format!("node \"{}\"", script_path.to_string_lossy())
}

/// Canonical hook command, third generation: `"<hook-bridge>" <mode>` — the
/// native bridge binary, no node required. Falls back to the node form when
/// the binary isn't available (dev runs without the sidecar, copy failure),
/// so hooks keep working exactly as before instead of silently dying.
fn bridge_command(binary: Option<&Path>, script_path: &Path, mode: &str) -> String {
    match binary {
        Some(b) => format!("\"{}\" {mode}", b.to_string_lossy()),
        None => hook_command(script_path),
    }
}

/// Does this entry carry OUR native-bridge command for `mode`? Matched by the
/// binary's filename plus the trailing mode word, so entries survive cache
/// relocations (same reasoning as the path-containment match for scripts).
fn has_bridge_command(entry: &Value, mode: &str) -> bool {
    let Some(hooks) = entry.get("hooks").and_then(|v| v.as_array()) else {
        return false;
    };
    hooks.iter().any(|h| {
        h.get("command")
            .and_then(|c| c.as_str())
            .map(|c| c.contains(BRIDGE_BIN_NAME) && c.trim_end().ends_with(&format!("\" {mode}")))
            .unwrap_or(false)
    })
}

fn entry_has_command(entry: &Value, cmd: &str) -> bool {
    entry
        .get("hooks")
        .and_then(|v| v.as_array())
        .map(|hs| {
            hs.iter()
                .any(|h| h.get("command").and_then(|c| c.as_str()) == Some(cmd))
        })
        .unwrap_or(false)
}

fn upsert_hook(settings: &mut Value, event: &str, script_path: &Path, binary: Option<&Path>) {
    let mode = bridge_mode(event);
    let canonical = bridge_command(binary, script_path, mode);
    let hooks = settings.get("hooks").cloned().unwrap_or(json!({}));
    let mut hooks = if hooks.is_object() { hooks } else { json!({}) };
    let mut arr = hooks
        .get_mut(event)
        .and_then(|v| v.as_array_mut())
        .cloned()
        .unwrap_or_default();
    if !arr.iter().any(|e| entry_has_command(e, &canonical)) {
        // Drop any prior entry of ours — legacy bare path, node form, or a
        // bridge command pointing at an old location — so a re-install
        // migrates it instead of duplicating the hook.
        arr.retain(|e| !has_command_path(e, script_path) && !has_bridge_command(e, mode));
        arr.push(json!({
            "matcher": "*",
            "hooks": [{ "type": "command", "command": canonical }]
        }));
    }
    hooks
        .as_object_mut()
        .unwrap()
        .insert(event.to_string(), Value::Array(arr));
    settings
        .as_object_mut()
        .unwrap()
        .insert("hooks".to_string(), hooks);
}

/// A pending approval request whose tool is the engine's plan tool.
fn request_is_plan(request: &Value) -> bool {
    request
        .get("tool")
        .and_then(Value::as_str)
        .is_some_and(crate::services::testigo_service::is_plan_tool)
}

/// Who cut a turn short, as Claude's Interrupt names it: a person (`user`),
/// another session (`session`) or the CLI itself (`system`). Anything else
/// is not recorded — the ledger never carries a value nobody defined.
pub(crate) fn interrupt_source(raw: &str) -> Option<&'static str> {
    match raw {
        "user" => Some("user"),
        "session" => Some("session"),
        "system" => Some("system"),
        _ => None,
    }
}

/// Does the installed Claude CLI run PermissionRequest hooks? Version-gated
/// on `claude --version` (never on hook markers — the trust marker lesson,
/// W5). Unknown ⇒ false: an unrecognized event key in settings.json is a
/// risk we don't take on a CLI we couldn't identify.
fn permissionrequest_supported() -> bool {
    detect_claude_version().is_some_and(|v| v >= MIN_CLAUDE_PERMISSIONREQUEST_VERSION)
}

/// Pure: does a `claude` of `version` accept `event` as a hook key? Events
/// outside CLAUDE_EVENT_FLOORS are the base set every CLI knows. Unknown
/// version (`None`) ⇒ base set only: the one thing we know about a CLI we
/// couldn't identify is that an unknown key can stop it from starting.
pub(crate) fn claude_event_supported(event: &str, version: Option<(u64, u64, u64)>) -> bool {
    match CLAUDE_EVENT_FLOORS.iter().find(|(e, _)| *e == event) {
        None => true,
        Some((_, floor)) => version.is_some_and(|v| v >= *floor),
    }
}

/// `claude_event_supported` against the installed CLI.
fn claude_supports(event: &str) -> bool {
    claude_event_supported(event, detect_claude_version())
}

/// How long a failed `claude --version` probe is remembered before the next
/// ask retries: long enough that the ~10 asks of one startup cost one login
/// shell, short enough that a CLI installed mid-session is seen soon.
const CLAUDE_VERSION_RETRY_AFTER: Duration = Duration::from_secs(60);

/// `claude --version` as a semver triple, bounded by
/// CLAUDE_VERSION_PROBE_TIMEOUT. A success is cached for the process; a
/// failure for CLAUDE_VERSION_RETRY_AFTER (the startup sequence asks about
/// ten times, and a login shell per ask adds up to seconds of blocked
/// setup). The first failure is logged, because its consequence (base hook
/// set only) is otherwise invisible; `HooksStatus.claude_version` carries
/// it to the UI.
pub(crate) fn detect_claude_version() -> Option<(u64, u64, u64)> {
    type Probe = (Instant, Option<(u64, u64, u64)>);
    static CACHE: std::sync::OnceLock<Mutex<Option<Probe>>> = std::sync::OnceLock::new();
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    match *cache.lock() {
        Some((_, Some(v))) => return Some(v),
        Some((at, None)) if at.elapsed() < CLAUDE_VERSION_RETRY_AFTER => return None,
        _ => {}
    }
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(crate::services::rewind_service::claude_version());
    });
    let probed = rx.recv_timeout(CLAUDE_VERSION_PROBE_TIMEOUT).ok().flatten();
    *cache.lock() = Some((Instant::now(), probed));
    match probed {
        Some(v) => Some(v),
        None => {
            if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                tracing::warn!(
                    "hooks: could not detect `claude --version` (missing, failed or timed out); \
                     only the base hook events (PreToolUse, PostToolUse, Notification, Stop, \
                     UserPromptSubmit) will be written"
                );
            }
            None
        }
    }
}

/// Pure: drop OUR entries for every event in `pairs` that `version` doesn't
/// accept (per `claude_event_supported`). Foreign entries under the same
/// event stay; the event key is removed only when our removal emptied it.
/// Returns the events whose entries were removed (empty ⇒ nothing changed).
fn prune_unsupported_hooks(
    settings: &mut Value,
    version: Option<(u64, u64, u64)>,
    pairs: &[(&str, &PathBuf)],
) -> Vec<String> {
    let mut pruned = Vec::new();
    let Some(hooks) = settings.get_mut("hooks").and_then(|v| v.as_object_mut()) else {
        return pruned;
    };
    for (event, script) in pairs {
        if claude_event_supported(event, version) {
            continue;
        }
        let Some(arr) = hooks.get_mut(*event).and_then(|v| v.as_array_mut()) else {
            continue;
        };
        let before = arr.len();
        arr.retain(|e| !has_command_path(e, script) && !has_bridge_command(e, bridge_mode(event)));
        if arr.len() == before {
            continue;
        }
        if arr.is_empty() {
            hooks.remove(*event);
        }
        pruned.push((*event).to_string());
    }
    pruned
}

/// Add our PermissionRequest bridge entry when no bridge of ours is there
/// yet (neither PermissionRequest nor the legacy PreToolUse one — that one
/// migrates through `migrate_pretooluse_to_permissionrequest`). Pure on the
/// settings value; returns whether anything was added.
fn autoinstall_permissionrequest(
    settings: &mut Value,
    permissionrequest_script: &Path,
    binary: Option<&Path>,
) -> bool {
    let has = |event: &str, mode: &str, script: &Path| {
        settings
            .pointer(&format!("/hooks/{event}"))
            .and_then(Value::as_array)
            .is_some_and(|arr| {
                arr.iter()
                    .any(|e| has_command_path(e, script) || has_bridge_command(e, mode))
            })
    };
    if has(
        "PermissionRequest",
        "permissionrequest",
        permissionrequest_script,
    ) {
        return false;
    }
    let legacy = permissionrequest_script.with_file_name("pretooluse-hook.cjs");
    if has("PreToolUse", "pretooluse", &legacy) {
        return false;
    }
    upsert_hook(
        settings,
        "PermissionRequest",
        permissionrequest_script,
        binary,
    );
    true
}

/// Replace OUR PreToolUse approvals entry with a PermissionRequest one. Pure
/// on the settings value; returns whether a legacy entry was removed. Other
/// PreToolUse entries (the user's own hooks) are untouched.
fn migrate_pretooluse_to_permissionrequest(
    settings: &mut Value,
    pretooluse_script: &Path,
    permissionrequest_script: &Path,
    binary: Option<&Path>,
) -> bool {
    let mut removed = false;
    if let Some(arr) = settings
        .pointer_mut("/hooks/PreToolUse")
        .and_then(|v| v.as_array_mut())
    {
        let before = arr.len();
        arr.retain(|e| {
            !has_command_path(e, pretooluse_script) && !has_bridge_command(e, "pretooluse")
        });
        removed = arr.len() != before;
    }
    upsert_hook(
        settings,
        "PermissionRequest",
        permissionrequest_script,
        binary,
    );
    removed
}

/// Where the user's original statusLine is parked while ours stands in.
/// Same data dir as inject-port.json, because the bridge already resolves it.
fn chain_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("agent-console")
        .join("statusline-chain.json")
}

/// The settings file as the base for a write. A missing or empty file is an
/// empty object. A file that exists and does not parse as a JSON object is an
/// error: the caller must stop, because writing would replace everything the
/// user had there (permissions, env, MCP servers, their own hooks) with ours.
pub(crate) fn load_settings_for_write(path: &Path) -> AppResult<Value> {
    if !path.exists() {
        return Ok(json!({}));
    }
    let txt = fs::read_to_string(path)?;
    let txt = txt.trim_start_matches('\u{feff}').trim();
    if txt.is_empty() {
        return Ok(json!({}));
    }
    match serde_json::from_str::<Value>(txt) {
        Ok(v) if v.is_object() => Ok(v),
        Ok(_) => Err(AppError::Other(format!(
            "{} is not a JSON object — left untouched, hooks not installed",
            path.display()
        ))),
        Err(e) => Err(AppError::Other(format!(
            "{} is not valid JSON ({e}) — left untouched, hooks not installed. Fix the file and restart.",
            path.display()
        ))),
    }
}

fn read_settings(path: &Path) -> Option<Value> {
    if !path.exists() {
        return None;
    }
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// Is the configured statusLine command ours (bridge `statusline` mode, or
/// the node fallback script)?
fn statusline_is_ours(settings: &Value, script_path: &Path) -> bool {
    let Some(cmd) = settings
        .pointer("/statusLine/command")
        .and_then(|v| v.as_str())
    else {
        return false;
    };
    let script = format!("\"{}\"", script_path.to_string_lossy());
    (cmd.contains(BRIDGE_BIN_NAME) && cmd.trim_end().ends_with("\" statusline"))
        || cmd.contains(&script)
}

/// Pure: make `bridge` the statusLine command, parking whatever was there
/// (command + padding) in `chain` so the stand-in can run it. Returns whether
/// settings changed. Already ours ⇒ untouched, and the parked file is left
/// alone (rewriting it would park OUR command as "the original" — the one
/// way to lose the user's status line).
fn install_statusline(
    settings: &mut Value,
    bridge: &str,
    script_path: &Path,
    chain: &Path,
) -> AppResult<bool> {
    if statusline_is_ours(settings, script_path) {
        return Ok(false);
    }
    let original = settings.get("statusLine").cloned();
    let parked = match &original {
        Some(o) if o.is_object() => json!({
            "command": o.get("command").and_then(|v| v.as_str()).unwrap_or(""),
            "padding": o.get("padding").cloned().unwrap_or(Value::Null),
            "type": o.get("type").cloned().unwrap_or(json!("command")),
        }),
        _ => json!({}),
    };
    if let Some(parent) = chain.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = chain.with_extension("json.tmp");
    fs::write(&tmp, parked.to_string())?;
    fs::rename(&tmp, chain)?;
    let mut ours = json!({ "type": "command", "command": bridge });
    if let Some(p) = original
        .as_ref()
        .and_then(|o| o.get("padding"))
        .filter(|p| !p.is_null())
    {
        ours["padding"] = p.clone();
    }
    settings
        .as_object_mut()
        .ok_or_else(|| AppError::Other("settings is not an object".into()))?
        .insert("statusLine".into(), ours);
    Ok(true)
}

/// Pure-ish inverse: if the statusLine is ours, put the parked original back
/// (or remove the key when they had none). Not ours ⇒ untouched.
fn restore_statusline(settings: &mut Value, script_path: &Path, chain: &Path) -> bool {
    if !statusline_is_ours(settings, script_path) {
        return false;
    }
    let parked = fs::read_to_string(chain)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let Some(obj) = settings.as_object_mut() else {
        return false;
    };
    match parked
        .as_ref()
        .and_then(|p| p.get("command"))
        .and_then(|v| v.as_str())
        .filter(|c| !c.is_empty())
    {
        Some(cmd) => {
            let mut orig = json!({ "type": "command", "command": cmd });
            if let Some(p) = parked
                .as_ref()
                .and_then(|p| p.get("padding"))
                .filter(|p| !p.is_null())
            {
                orig["padding"] = p.clone();
            }
            obj.insert("statusLine".into(), orig);
        }
        None => {
            obj.remove("statusLine");
        }
    }
    let _ = fs::remove_file(chain);
    true
}

fn settings_path() -> PathBuf {
    dirs::home_dir()
        .map(|h| h.join(".claude/settings.json"))
        .unwrap_or_else(|| PathBuf::from(".claude/settings.json"))
}

/// Codex reads hooks from ~/.codex/hooks.json — same top-level `hooks` table
/// shape as Claude's settings.json, so the upsert/lookup helpers are shared.
fn codex_hooks_path() -> PathBuf {
    dirs::home_dir()
        .map(|h| h.join(".codex/hooks.json"))
        .unwrap_or_else(|| PathBuf::from(".codex/hooks.json"))
}

/// Only wire Codex hooks when the codex CLI is actually present: an installed
/// hook makes codex show a one-time trust prompt, which would be spooky noise
/// for users who never use codex.
fn codex_available() -> bool {
    crate::services::claude_cli::codex_command_with_stdin(&["--version"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Only wire the OpenCode plugin when the CLI is present — same reasoning
/// as Codex: nothing lands in the config of a tool the user doesn't run.
fn opencode_available() -> bool {
    crate::services::claude_cli::opencode_command_in(&std::env::temp_dir(), &["--version"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Where OpenCode loads global plugins from: `$XDG_CONFIG_HOME/opencode/plugins`
/// (OpenCode 1.19 uses the XDG layout on every platform; `~/.config` when the
/// variable is unset).
fn opencode_plugin_path() -> PathBuf {
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| dirs::home_dir().map(|h| h.join(".config")))
        .unwrap_or_else(|| PathBuf::from(".config"));
    config_home
        .join("opencode")
        .join("plugins")
        .join(OPENCODE_PLUGIN_FILE)
}

/// Write the bundled plugin at `path` unless the file already holds exactly
/// this build's copy. Atomic (temp + rename) so OpenCode never loads a half
/// file. Returns whether anything was written.
fn install_opencode_plugin_at(path: &Path) -> AppResult<bool> {
    if fs::read_to_string(path)
        .map(|c| c == OPENCODE_PLUGIN)
        .unwrap_or(false)
    {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("js.{}.tmp", std::process::id()));
    fs::write(&tmp, OPENCODE_PLUGIN)?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(true)
}

/// The native bridge binary's filename (with .exe on Windows).
#[cfg(windows)]
pub(crate) const BRIDGE_BIN_NAME: &str = "hook-bridge.exe";
#[cfg(not(windows))]
pub(crate) const BRIDGE_BIN_NAME: &str = "hook-bridge";

/// Hook event → bridge binary mode argument.
pub(crate) fn bridge_mode(event: &str) -> &'static str {
    match event {
        "UserPromptSubmit" => "userprompt",
        "PreToolUse" => "pretooluse",
        "PostToolUse" => "posttooluse",
        // Distinct from "stop" on purpose: the two events write different
        // records, and the mode word is also how install/uninstall recognize
        // OUR entry — sharing it would make removing one strip the other.
        "StopFailure" => "stopfailure",
        "PostModelSwitch" => "modelswitch",
        "PermissionRequest" => "permissionrequest",
        "Notification" => "notification",
        "StatusLine" => "statusline",
        "PostToolUseFailure" => "posttoolusefailure",
        "Interrupt" => "interrupt",
        _ => "stop",
    }
}

/// The hook-bridge sidecar that ships next to the app executable. None in a
/// dev run without it.
pub(crate) fn bundled_bridge() -> Option<PathBuf> {
    let sidecar = std::env::current_exe()
        .ok()?
        .parent()?
        .join(BRIDGE_BIN_NAME);
    sidecar.is_file().then_some(sidecar)
}

/// Copy the bundled hook-bridge sidecar to a STABLE path under the cache dir.
/// The sidecar ships next to the app executable, but that location moves on
/// every AppImage launch (fresh /tmp mount) and on every update — a hooks.json
/// pointing there would go stale immediately. The cache copy is the address
/// the hook entries reference; refreshed on every start like the scripts.
/// None ⇒ no sidecar next to the exe (dev run without it) — callers fall back
/// to the node scripts.
fn ensure_hook_binary(runtime_dir: &Path) -> Option<PathBuf> {
    let sidecar = bundled_bridge()?;
    refresh_hook_binary(&sidecar, &runtime_dir.join("bin"))
}

/// Bring the cached copy in `bin_dir` up to date with `sidecar` and return
/// its path.
///
/// A copy that already holds the sidecar's bytes is left alone: there is
/// nothing to write, and a copy that is running at this moment (a hook
/// mid-flight, the console MCP server of a session started outside the
/// console) cannot be replaced on Windows. Its execute bits are still put
/// back when they are missing (a cache restored from a backup): the copy
/// used to be rewritten with them on every start, and a hook pointing at a
/// file that cannot run fails without falling back to anything.
///
/// When the refresh fails and an earlier copy is there, that copy stays the
/// address. Answering None instead makes startup rewrite every installed hook
/// to `node "<script>"` (normalize_hook_commands), which is dead on a machine
/// without Node: approvals stop reaching the console and the ledger stops
/// receiving events, with nothing on screen to say so. A copy one version old
/// is the lesser failure, and it is replaced on the next start that can.
fn refresh_hook_binary(sidecar: &Path, bin_dir: &Path) -> Option<PathBuf> {
    let dest = bin_dir.join(BRIDGE_BIN_NAME);
    if same_bytes(sidecar, &dest) && make_executable(&dest).is_ok() {
        return Some(dest);
    }
    match replace_hook_binary(sidecar, bin_dir, &dest) {
        Ok(()) => Some(dest),
        Err(e) if dest.is_file() && make_executable(&dest).is_ok() => {
            tracing::warn!(
                "hooks: could not refresh the hook-bridge copy ({e}); keeping the cached one"
            );
            Some(dest)
        }
        Err(e) => {
            tracing::warn!(
                "hooks: could not copy the hook-bridge sidecar ({e}); hooks fall back to node"
            );
            None
        }
    }
}

/// Copy through a temp name + rename so a hook firing mid-update never execs
/// a half-written binary.
fn replace_hook_binary(sidecar: &Path, bin_dir: &Path, dest: &Path) -> std::io::Result<()> {
    fs::create_dir_all(bin_dir)?;
    let tmp = bin_dir.join(format!("{BRIDGE_BIN_NAME}.tmp"));
    fs::copy(sidecar, &tmp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = fs::metadata(&tmp)?.permissions();
        perm.set_mode(0o755);
        fs::set_permissions(&tmp, perm)?;
    }
    fs::rename(&tmp, dest)
}

/// Give the file its execute bits when any is missing. Nothing to do off unix.
fn make_executable(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = fs::metadata(path)?.permissions();
        if perm.mode() & 0o111 != 0o111 {
            perm.set_mode(0o755);
            fs::set_permissions(path, perm)?;
        }
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Do both paths hold the same file contents? False when either cannot be
/// read, so the caller goes on to (re)write the copy.
fn same_bytes(a: &Path, b: &Path) -> bool {
    let (Ok(meta_a), Ok(meta_b)) = (fs::metadata(a), fs::metadata(b)) else {
        return false;
    };
    if !meta_b.is_file() || meta_a.len() != meta_b.len() {
        return false;
    }
    matches!((fs::read(a), fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

fn ensure_hook_script(runtime_dir: &Path, filename: &str, body: &str) -> AppResult<PathBuf> {
    let path = runtime_dir.join(filename);
    fs::write(&path, body)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = fs::metadata(&path)?.permissions();
        perm.set_mode(0o755);
        fs::set_permissions(&path, perm)?;
    }
    Ok(path)
}

fn is_hook_installed(settings_path: &Path, event: &str, script_path: &Path) -> AppResult<bool> {
    if !settings_path.exists() {
        return Ok(false);
    }
    let txt = fs::read_to_string(settings_path)?;
    let v: Value = serde_json::from_str(&txt).unwrap_or(json!({}));
    let Some(arr) = v
        .pointer(&format!("/hooks/{event}"))
        .and_then(|v| v.as_array())
    else {
        return Ok(false);
    };
    Ok(arr
        .iter()
        .any(|e| has_command_path(e, script_path) || has_bridge_command(e, bridge_mode(event))))
}

/// Does this settings entry point at our script? Matches BOTH command formats:
/// the legacy bare path and the canonical `node "<path>"` — install stays
/// idempotent and uninstall removes either generation.
fn has_command_path(entry: &Value, target: &Path) -> bool {
    let target_str = target.to_string_lossy().to_string();
    let quoted = format!("\"{target_str}\"");
    let Some(hooks) = entry.get("hooks").and_then(|v| v.as_array()) else {
        return false;
    };
    hooks.iter().any(|h| {
        h.get("command")
            .and_then(|c| c.as_str())
            .map(|c| c == target_str || c.contains(&quoted))
            .unwrap_or(false)
    })
}

/// Watch a directory and return (watcher, wake-receiver, wait-interval).
///
/// Preferred mode: a platform filesystem watcher wakes the loop the moment
/// something changes, with a slow 2s heartbeat as a safety net for missed
/// events. If the watcher can't start (inotify exhaustion, exotic FS), fall
/// back to pure polling at `poll_fallback` — the pre-notify behavior.
pub(crate) fn dir_wake_source(
    dir: &Path,
    poll_fallback: Duration,
) -> (
    Option<notify::RecommendedWatcher>,
    mpsc::Receiver<()>,
    Duration,
) {
    let (tx, rx) = mpsc::channel::<()>();
    let watcher = notify::recommended_watcher(move |_res| {
        let _ = tx.send(());
    })
    .ok()
    .and_then(|mut w| match w.watch(dir, RecursiveMode::NonRecursive) {
        Ok(()) => Some(w),
        Err(e) => {
            tracing::warn!("hooks: fs watch on {} failed, polling: {e}", dir.display());
            None
        }
    });
    let interval = if watcher.is_some() {
        Duration::from_secs(2)
    } else {
        poll_fallback
    };
    (watcher, rx, interval)
}

/// Block until the next filesystem wake-up (or the heartbeat), then coalesce
/// any burst of queued wake-ups into this one pass.
pub(crate) fn await_wake(rx: &mpsc::Receiver<()>, interval: Duration, watching: bool) {
    if watching {
        let _ = rx.recv_timeout(interval);
        while rx.try_recv().is_ok() {}
    } else {
        thread::sleep(interval);
    }
}

/// Parse JSONL appended to `path` past `last_size`. Returns the events and the
/// new read offset. Only complete lines (through the last `\n`) are consumed —
/// a torn tail mid-append stays buffered for the next pass instead of being
/// half-parsed and dropped. A shrunken file (truncation) resets to 0 so the
/// next pass reprocesses from the start.
pub(crate) fn drain_new_lines(path: &Path, last_size: u64) -> (Vec<Value>, u64) {
    let Ok(meta) = fs::metadata(path) else {
        return (Vec::new(), last_size);
    };
    let size = meta.len();
    if size == last_size {
        return (Vec::new(), last_size);
    }
    if size < last_size {
        return (Vec::new(), 0);
    }
    let Ok(mut f) = fs::File::open(path) else {
        return (Vec::new(), last_size);
    };
    if f.seek(SeekFrom::Start(last_size)).is_err() {
        return (Vec::new(), last_size);
    }
    let mut buf = String::new();
    if f.read_to_string(&mut buf).is_err() {
        return (Vec::new(), last_size);
    }
    let Some(consumed) = buf.rfind('\n').map(|i| i + 1) else {
        return (Vec::new(), last_size);
    };
    // Cap per-event size BEFORE parsing: a buggy (or hostile) hook writing a
    // multi-MB line must not balloon the app's memory — the ledger bounds its
    // payloads anyway, so an oversized event carries nothing we'd keep.
    const MAX_EVENT_BYTES: usize = 1024 * 1024;
    let events = buf[..consumed]
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter(|l| {
            let ok = l.len() <= MAX_EVENT_BYTES;
            if !ok {
                tracing::warn!("hooks: dropping oversized event line ({} bytes)", l.len());
            }
            ok
        })
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .collect();
    (events, last_size + consumed as u64)
}

fn watcher_loop(app: AppHandle, dir: PathBuf) {
    let events_file = dir.join("events.jsonl");
    let (watcher, rx, interval) = dir_wake_source(&dir, Duration::from_millis(120));
    let mut last_size: u64 = 0;
    loop {
        await_wake(&rx, interval, watcher.is_some());
        let (events, next) = drain_new_lines(&events_file, last_size);
        last_size = next;
        for v in &events {
            handle_event(v, &app);
        }
    }
}

fn handle_event(v: &Value, app: &AppHandle) {
    let kind = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let _ = app.emit(&format!("hook://{kind}"), v);

    if kind == "user_prompt" {
        let state = app.state::<AppState>();
        let project = state.inner.lock().project.clone();
        // Ledger attribution by the event's cwd (see `event_root`), never by
        // the project the UI happens to show.
        if let (Some(p), Some(root)) = (project, event_root(v, &state)) {
            // Persist the prompt to the durable per-project ledger that
            // "learning mode" reflects over. Best-effort: a failed append must
            // never block the snapshot or the UI event.
            let root = root.as_str();
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            // Best-effort but never SILENT: a failed persistence append (disk
            // full, permissions) is data loss the user can't see happening —
            // log it so "why is my history empty" has a trail (R3 policy).
            if let Err(e) = state.activity.record(
                root.as_ref(),
                &ActivityEvent {
                    ts,
                    kind: "user_prompt".into(),
                    prompt: str_field(v, "prompt"),
                    skill: str_field(v, "skill"),
                    term_id: str_field(v, "termId"),
                    session_id: str_field(v, "sessionId"),
                    snapshot_sha: None,
                },
            ) {
                tracing::warn!("hooks: activity append failed: {e}");
            }

            // Testigo: the prompt is the intent — it opens a turn in the
            // evidence chain. Best-effort like the activity append. A
            // witness-off project errs here BY DESIGN (that's the per-project
            // opt-out working) — only real failures get logged.
            if let Err(e) = state.testigo.on_prompt_in_mode(
                root.as_ref(),
                ts,
                str_field(v, "termId").as_deref(),
                str_field(v, "sessionId").as_deref(),
                str_field(v, "prompt").as_deref(),
                str_field(v, "skill").as_deref(),
                str_field(v, "cwd").as_deref(),
                str_field(v, "permissionMode").as_deref(),
            ) {
                let msg = e.to_string();
                if !msg.contains("witnessing disabled") {
                    tracing::warn!("hooks: testigo append failed: {msg}");
                }
            }

            // OpenCode's plugin names the model with the prompt (it has no
            // status line): record it once per session like Claude's.
            if let (Some(sid), Some(model)) = (str_field(v, "sessionId"), str_field(v, "model")) {
                let _ = state.testigo.on_session_model(
                    root.as_ref(),
                    ts,
                    str_field(v, "termId").as_deref(),
                    &sid,
                    &model,
                );
            }

            // Auto-snapshot the working tree the prompt ran in. Worktree
            // sessions report their own cwd — snapshotting the project root
            // there would checkpoint the wrong checkout. Fall back to the
            // project root for events without a cwd (older hook script).
            let snap_repo = str_field(v, "cwd")
                .map(PathBuf::from)
                .filter(|c| c.is_dir())
                .unwrap_or_else(|| p.root.clone());
            let id = uuid::Uuid::new_v4().to_string();
            if let Ok(Some(snap)) = snapshot_service::create(&snap_repo, &id) {
                // Record the snapshot too, so reflection can correlate a prompt
                // with the working-tree checkpoint it produced.
                let _ = state.activity.record(
                    root.as_ref(),
                    &ActivityEvent {
                        ts,
                        kind: "snapshot".into(),
                        prompt: None,
                        skill: None,
                        term_id: str_field(v, "termId"),
                        session_id: str_field(v, "sessionId"),
                        snapshot_sha: Some(snap.commit_sha.clone()),
                    },
                );
                let _ = state.testigo.on_snapshot(
                    root.as_ref(),
                    ts,
                    str_field(v, "termId").as_deref(),
                    str_field(v, "sessionId").as_deref(),
                    &snap.commit_sha,
                );
                let _ = app.emit("snapshot://created", &snap);
            }
        }
    } else if kind == "turn_end" || kind == "turn_failed" || kind == "turn_interrupted" {
        // Testigo: the Stop hook closes the open turn — and the close carries
        // the turn's result: a post-turn snapshot diffed against the pre-turn
        // one, so the event answers "what did this turn change".
        //
        // `turn_failed` (StopFailure) is the SAME close through a different
        // door: Claude fires it instead of Stop when the API refuses the turn,
        // so without it the turn would hang open in the ledger forever and the
        // work done before the error would never be diffed. It closes here with
        // the reason attached, so the timeline reads "this turn died, and this
        // is what it had changed by then".
        //
        // `turn_interrupted` (Interrupt: Codex 0.150+, Claude 2.1.335+) is the
        // third door: the CLI fires it instead of Stop when the turn is cut
        // short. Same close, same diff, no reason — the turn wasn't refused,
        // it was stopped — so the payload marks it as cut short and, when the
        // CLI says so (Claude), by whom.
        let state = app.state::<AppState>();
        let project = state.inner.lock().project.clone();
        if let (Some(p), Some(root)) = (project, event_root(v, &state)) {
            let root = root.as_str();
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            let term_id = str_field(v, "termId");

            let turn = term_id.as_deref().and_then(|t| state.testigo.peek_turn(t));
            // Where the turn ran: turn state from the prompt, else the stop
            // payload's cwd, else the project root (non-worktree default).
            let repo = turn
                .as_ref()
                .and_then(|t| t.cwd.clone())
                .or_else(|| str_field(v, "cwd"))
                .map(PathBuf::from)
                .filter(|c| c.is_dir())
                .unwrap_or_else(|| p.root.clone());
            let pre_sha = turn.as_ref().and_then(|t| t.pre_sha.clone());

            let mut payload = json!({});
            if kind == "turn_failed" {
                payload["failed"] = json!(true);
                // Claude's own reason enum, passed through — an enum value this
                // build doesn't know still belongs in the ledger.
                if let Some(err) = str_field(v, "error") {
                    payload["error"] = json!(truncate_chars(&err, ERROR_KIND_MAX));
                }
                if let Some(details) = str_field(v, "errorDetails") {
                    payload["errorDetails"] = json!(truncate_chars(&details, DETAILS_MAX));
                    payload["errorDetailsTruncated"] = json!(
                        v.get("errorDetailsTruncated")
                            .and_then(|t| t.as_bool())
                            .unwrap_or(false)
                            || details.chars().count() > DETAILS_MAX
                    );
                }
            }
            if kind == "turn_interrupted" {
                payload["interrupted"] = json!(true);
                if let Some(by) = str_field(v, "by").as_deref().and_then(interrupt_source) {
                    payload["interruptedBy"] = json!(by);
                }
            }
            // The agent's closing words, when the CLI sends them (Claude
            // 2.1.47+ `last_assistant_message`). The hook already capped it;
            // this is the second guard, same as the tool-result excerpt.
            if let Some(summary) = str_field(v, "summary") {
                payload["summary"] = json!(truncate_chars(&summary, SUMMARY_MAX));
                payload["summaryTruncated"] = json!(
                    v.get("summaryTruncated")
                        .and_then(|t| t.as_bool())
                        .unwrap_or(false)
                        || summary.chars().count() > SUMMARY_MAX
                );
            }
            // F2: what the turn cost, from the engine's own numbers — the
            // status line (Claude), the rollout (Codex) or the plugin
            // (OpenCode) — never estimated here.
            if let Some(usage) =
                turn_usage(v, term_id.as_deref(), str_field(v, "sessionId").as_deref())
            {
                payload["usage"] = usage;
            }
            let post = snapshot_service::create(&repo, &uuid::Uuid::new_v4().to_string())
                .ok()
                .flatten();
            if let Some(post) = &post {
                payload["postSha"] = json!(post.commit_sha);
            }
            if let (Some(pre), Some(post)) = (&pre_sha, &post) {
                payload["preSha"] = json!(pre);
                if let Ok(files) = snapshot_service::diff_names(&repo, pre, &post.commit_sha) {
                    payload["filesTruncated"] =
                        json!(files.len() >= snapshot_service::DIFF_NAMES_MAX);
                    payload["filesChanged"] = json!(files
                        .iter()
                        .map(|(s, f)| json!({ "status": s, "path": f }))
                        .collect::<Vec<_>>());
                }
            }

            if let Ok(ev) = state.testigo.on_turn_end(
                root.as_ref(),
                ts,
                term_id.as_deref(),
                str_field(v, "sessionId").as_deref(),
                payload,
            ) {
                // V2-A: pin the new ledger head in the checkout's git refs —
                // best-effort, a non-git dir just skips. Repo marks are
                // opt-in per project (shared repos stay untouched by default).
                if state.testigo.repo_marks(root.as_ref()) {
                    let _ = crate::services::testigo_service::anchor_head(
                        &repo, ev.seq, &ev.hash, ev.ts,
                    );
                }
            }
        }
    } else if kind == "approval_deferred" {
        // The console didn't answer in time: the CLI decided (own prompt or
        // auto-deny). Close the request in the ledger as decided OUTSIDE the
        // console — explicit, instead of a request with no outcome (58 % of
        // them, before this).
        let state = app.state::<AppState>();
        let project = state.inner.lock().project.clone();
        if let (Some(p), Some(id)) = (project, str_field(v, "approvalId")) {
            let root = p.root.to_string_lossy();
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            // An answer the hook picked up but could not confirm with this
            // console is a different story from silence: the ledger may
            // already hold the human's allow for this id, and this line
            // says it was not the one that took effect.
            let reason = if v.get("unconfirmed").is_some() {
                "an allow was picked up but the console did not confirm it wrote it — not honoured; decided in the CLI prompt or auto-denied"
            } else {
                "not answered in the console in time — decided in the CLI prompt or auto-denied"
            };
            let _ = state.testigo.on_approval_decision(
                root.as_ref(),
                ts,
                &id,
                "external",
                Some(reason),
                None,
            );
        }
    } else if kind == "tool_result" || kind == "tool_failed" {
        // Testigo: what one tool call produced inside the open turn — or how
        // it failed (PostToolUseFailure). A recognized test runner in either
        // also leaves a `check_run` line (see TestigoService::on_tool_result).
        let state = app.state::<AppState>();
        if let Some(root) = event_root(v, &state) {
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            let tool_use_id = str_field(v, "toolUseId");
            let agent_id = str_field(v, "agentId");
            let command = str_field(v, "command");
            let output_sha256 = str_field(v, "outputSha256");
            let command_sha256 = str_field(v, "commandSha256");
            let exit_code_via = str_field(v, "exitCodeVia");
            let excerpt_tail = str_field(v, "excerptTail");
            let observed_via = str_field(v, "observedVia");
            let _ = state.testigo.on_tool_result(
                &root,
                ts,
                str_field(v, "termId").as_deref(),
                str_field(v, "sessionId").as_deref(),
                str_field(v, "tool").as_deref(),
                str_field(v, "excerpt").as_deref(),
                v.get("truncated")
                    .and_then(|t| t.as_bool())
                    .unwrap_or(false),
                crate::services::testigo_service::ToolResultIds {
                    tool_use_id: tool_use_id.as_deref(),
                    agent_id: agent_id.as_deref(),
                    command: command.as_deref(),
                    command_truncated: v.get("commandTruncated").and_then(|t| t.as_bool())
                        == Some(true),
                    command_sha256: command_sha256.as_deref(),
                    output_sha256: output_sha256.as_deref(),
                    // PostToolUseFailure, or a result whose stated exit was
                    // non-zero (Codex has no failure event: the bridge flags it).
                    failed: kind == "tool_failed"
                        || v.get("failed").and_then(|f| f.as_bool()) == Some(true),
                    exit_code: v.get("exitCode").and_then(|c| c.as_i64()),
                    exit_code_via: exit_code_via.as_deref(),
                    interrupted: v.get("interrupted").and_then(|i| i.as_bool()),
                    duration_ms: v.get("durationMs").and_then(|d| d.as_u64()),
                    excerpt_tail: excerpt_tail.as_deref(),
                    observed_via: observed_via.as_deref(),
                },
            );
            // U4a: the plan tool completing is the engine reporting that the
            // human approved the plan in its dialog.
            if kind == "tool_result"
                && str_field(v, "tool")
                    .as_deref()
                    .is_some_and(crate::services::testigo_service::is_plan_tool)
            {
                if let Some(term) = str_field(v, "termId") {
                    let _ = state.testigo.on_plan_approved(
                        &root,
                        ts,
                        &term,
                        str_field(v, "sessionId").as_deref(),
                        str_field(v, "permissionMode").as_deref(),
                    );
                }
            }
            // A successful `git commit` the agent ran in its terminal is a
            // commit like any other: record it bound to the agent's own
            // turn. Without this only GUI commits reached the ledger, so an
            // agent-driven branch could never bind its packet to a PR (P2).
            // Two guards keep lookalike commands (`git commit --help`, a
            // matched-but-not-committing compound) from recording a stale
            // HEAD: the commit must be fresh, and its sha not already in
            // the ledger. Best-effort by design — a repo-less cwd or a
            // failed read records nothing.
            if kind == "tool_result" {
                if let Some(cmd) = command
                    .as_deref()
                    .filter(|c| crate::services::testigo_service::is_git_commit_command(c))
                {
                    const FRESH_COMMIT_MAX_AGE_SECS: i64 = 300;
                    let cwd = str_field(v, "cwd").unwrap_or_else(|| root.clone());
                    if let Some((sha, subject, files, committed_at)) =
                        crate::services::git_service::commit_at_head(std::path::Path::new(&cwd))
                    {
                        let fresh = (ts / 1000 - committed_at).abs() <= FRESH_COMMIT_MAX_AGE_SECS;
                        let already = state
                            .testigo
                            .case_for_commit_sha(&root, &sha)
                            .ok()
                            .flatten()
                            .is_some();
                        if fresh && !already {
                            let _ = state.testigo.on_agent_commit(
                                &root,
                                ts,
                                str_field(v, "termId").as_deref(),
                                str_field(v, "sessionId").as_deref(),
                                &sha,
                                &subject,
                                &files,
                                cmd.contains("--amend"),
                            );
                        }
                    }
                }
            }
        }
    } else if kind == "model_switch" {
        // Testigo: the export reads model_switch/session_start into the
        // packet's `languageModels`; until now this event only reached the
        // UI, so packets from the console carried no model at all.
        let state = app.state::<AppState>();
        if let (Some(root), Some(to)) = (event_root(v, &state), str_field(v, "model")) {
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            let _ = state.testigo.on_model_switch(
                &root,
                ts,
                str_field(v, "termId").as_deref(),
                str_field(v, "sessionId").as_deref(),
                &to,
                str_field(v, "fromModel").as_deref(),
            );
        }
    } else if kind == "status" {
        // F2: the latest render per terminal is what prices the turn when it
        // closes (cost delta, tokens, the plan's quota).
        if let Some(t) = str_field(v, "termId") {
            usage_memory().lock().last_status.insert(t, v.clone());
        }
        // The status line names the session's model on every render; one
        // `session_start` line per (session, model) is what the packet needs.
        let state = app.state::<AppState>();
        if let (Some(root), Some(sid), Some(model)) = (
            event_root(v, &state),
            str_field(v, "sessionId"),
            str_field(v, "modelId"),
        ) {
            let ts = v.get("ts").and_then(|t| t.as_i64()).unwrap_or(0);
            let _ = state.testigo.on_session_model(
                &root,
                ts,
                str_field(v, "termId").as_deref(),
                &sid,
                &model,
            );
        }
    }
}

/// F2: what pricing a turn needs to remember between events, per terminal:
/// the latest status-line render (Claude), the cost at the previous close
/// (so a turn's delta is its own), and the previous Codex token totals.
#[derive(Default)]
struct UsageMemory {
    last_status: HashMap<String, Value>,
    last_turn_cost: HashMap<String, f64>,
    last_codex_totals: HashMap<String, (u64, u64, u64)>,
}

fn usage_memory() -> &'static Mutex<UsageMemory> {
    static MEM: std::sync::OnceLock<Mutex<UsageMemory>> = std::sync::OnceLock::new();
    MEM.get_or_init(|| Mutex::new(UsageMemory::default()))
}

/// The `usage` block of a turn's close, from whichever engine signal exists:
/// the plugin's own block (OpenCode), the status line (Claude: session cost
/// so far and this turn's delta, tokens, the plan's quota windows), or the
/// rollout's token totals (Codex: tokens only — Codex reports no dollars).
/// None when nothing reported anything: the ledger says nothing rather than
/// guessing.
fn turn_usage(event: &Value, term_id: Option<&str>, session_id: Option<&str>) -> Option<Value> {
    if let Some(u) = event.get("usage").filter(|u| u.is_object()) {
        return Some(u.clone());
    }
    let term = term_id?;
    let mut mem = usage_memory().lock();
    if let Some(status) = mem.last_status.get(term).cloned() {
        return Some(usage_from_status(&status, term, &mut mem));
    }
    let sid = session_id?;
    let totals = crate::services::usage_service::read_codex_usage(sid)
        .ok()
        .flatten()?;
    let now = (
        totals.input_total,
        totals.output_total,
        totals.cache_read_total,
    );
    let prev = mem
        .last_codex_totals
        .insert(term.to_string(), now)
        .unwrap_or((0, 0, 0));
    Some(json!({
        "engine": "codex",
        "source": "rollout",
        "tokens": {
            "inputTotal": now.0, "outputTotal": now.1, "cacheReadTotal": now.2,
            "input": now.0.saturating_sub(prev.0),
            "output": now.1.saturating_sub(prev.1),
            "cacheRead": now.2.saturating_sub(prev.2),
        },
        "contextTokens": totals.context_tokens,
    }))
}

fn usage_from_status(status: &Value, term: &str, mem: &mut UsageMemory) -> Value {
    let f = |k: &str| status.get(k).and_then(Value::as_f64);
    let n = |k: &str| status.get(k).and_then(Value::as_u64);
    let mut u = json!({ "engine": "claude", "source": "statusline" });
    if let Some(cost) = f("costUsd") {
        let prev = mem
            .last_turn_cost
            .insert(term.to_string(), cost)
            .unwrap_or(0.0);
        u["costUsd"] = json!(cost);
        u["costDeltaUsd"] = json!(((cost - prev).max(0.0) * 1e6).round() / 1e6);
    }
    if let Some(m) = status.get("modelId").and_then(Value::as_str) {
        u["model"] = json!(m);
    }
    let mut tokens = json!({});
    for (from, to) in [
        ("contextUsed", "context"),
        ("outputTokens", "output"),
        ("inputTotal", "inputTotal"),
        ("outputTotal", "outputTotal"),
    ] {
        if let Some(v) = n(from) {
            tokens[to] = json!(v);
        }
    }
    if tokens.as_object().is_some_and(|o| !o.is_empty()) {
        u["tokens"] = tokens;
    }
    let mut quota = json!({});
    for (from, to) in [
        ("quota5hPct", "fiveHourPct"),
        ("quota7dPct", "sevenDayPct"),
        ("spendPct", "spendPct"),
        ("spendUsedUsd", "spendUsedUsd"),
        ("spendLimitUsd", "spendLimitUsd"),
    ] {
        if let Some(v) = f(from) {
            quota[to] = json!(v);
        }
    }
    for (from, to) in [
        ("quota5hResetsAt", "fiveHourResetsAt"),
        ("quota7dResetsAt", "sevenDayResetsAt"),
        ("spendResetsAt", "spendResetsAt"),
    ] {
        if let Some(v) = status.get(from).and_then(Value::as_i64) {
            quota[to] = json!(v);
        }
    }
    if quota.as_object().is_some_and(|o| !o.is_empty()) {
        u["quota"] = quota;
    }
    u
}

/// Read an optional string field from a hook payload, treating empty strings as
/// absent so the ledger doesn't store noise like `"skill": ""`.
fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

/// Which project's ledger an event belongs to: the one its `cwd` falls under
/// — the event's own evidence — never "whatever project the UI has open".
/// With two projects open in two terminals the old rule wrote one terminal's
/// prompts, approvals and diffs into the other's ledger: contaminated
/// evidence. Order: the event's cwd; else the open turn's cwd for that
/// terminal (turn_end payloads may lack one); else the open project. Known
/// roots are the recent-projects list plus the open project, longest match
/// wins (a worktree under a project resolves to the project), so an unknown
/// cwd resolves to itself: evidence of a run in a folder the console never
/// opened is still evidence, filed under that folder.
fn event_root(v: &Value, state: &AppState) -> Option<String> {
    let open = state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.to_string_lossy().to_string());
    let cwd = str_field(v, "cwd").or_else(|| {
        str_field(v, "termId")
            .and_then(|t| state.testigo.peek_turn(&t))
            .and_then(|t| t.cwd)
    });
    match cwd {
        Some(cwd) => Some(ledger_root_for_cwd(&cwd, open.as_deref())),
        None => open,
    }
}

/// The ledger a run in `cwd` is filed under: the longest known project root
/// containing it (recents plus the open project), else `cwd` itself. The Proof
/// panel asks the same question for a session's folder, so the evidence a
/// session writes and the timeline that shows it can never disagree.
pub fn ledger_root_for_cwd(cwd: &str, open: Option<&str>) -> String {
    let mut roots: Vec<String> = crate::services::projects_service::load()
        .into_iter()
        .map(|p| p.path)
        .collect();
    if let Some(o) = open {
        roots.push(o.to_string());
    }
    crate::services::inject_service::resolve_project_root(cwd, &roots)
}

/// Cap on the turn summary stored in the ledger. Mirrors the hook script's own
/// cap; a hook script from an older install (or a hand-written event) doesn't
/// get to bloat the chain.
const SUMMARY_MAX: usize = 1000;

/// Same second guard for the StopFailure detail text.
const DETAILS_MAX: usize = 1000;

/// The reason is a short enum word (`rate_limit`, `authentication_failed`, …).
/// Capped anyway so a malformed event can't smuggle prose into the field the
/// UI switches on.
const ERROR_KIND_MAX: usize = 64;

/// Truncate on a char boundary — the summary is prose from the agent, so it can
/// carry any UTF-8 and byte slicing would panic.
fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

/// A forged approval: an answer file the console never wrote (or wrote
/// differently) reached the hook. Loud, recorded and interrupted — the
/// agent's own shell is the only thing running as the user that could have
/// written it. Prevention is the engine's sandbox (Claude Code's
/// `sandbox.enabled` blocks writes outside the project); this is the net
/// when the sandbox is off.
pub fn on_forged_approval(app: &AppHandle, id: &str, seen: &str, expected: &str) {
    let state = app.state::<AppState>();
    let req = state
        .hooks
        .pending_approvals()
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(id));
    let tool = req
        .as_ref()
        .and_then(|r| r.get("tool").and_then(Value::as_str))
        .unwrap_or("?")
        .to_string();
    let term_id = req
        .as_ref()
        .and_then(|r| r.get("termId").and_then(Value::as_str))
        .map(String::from);
    let payload = json!({
        "approvalId": id,
        "tool": tool,
        "seen": seen,
        "expected": expected,
        "termId": term_id,
    });
    if let Some(r) = req.as_ref() {
        if let Some(root) = event_root(r, &state) {
            let _ =
                state
                    .testigo
                    .on_remote(&root, now_ms_i64(), "approval_forged", payload.clone());
        }
    } else if let Some(root) = state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.to_string_lossy().to_string())
    {
        let _ = state
            .testigo
            .on_remote(&root, now_ms_i64(), "approval_forged", payload.clone());
    }
    // Interrupt the session the request came from: Escape to the CLI.
    if let Some(t) = &term_id {
        let _ = state.terminals.write_by_key(t, b"\x1b");
    }
    let _ = app.emit("approval://forged", &payload);
}

/// The hook read an answer this console wrote and then took back (see
/// `Pickup::Withdrawn`). Whoever answered was told the request was no longer
/// pending, so no `approval_decision` was written for it from the console
/// card. An allow is not confirmed to the hook, which then reports the
/// request as deferred and that closes it in the ledger. A deny is honoured
/// by the hook without asking: this is the line that says so.
pub fn on_withdrawn_pickup(app: &AppHandle, id: &str, decision: &str) {
    if decision != "deny" {
        return;
    }
    let state = app.state::<AppState>();
    let project = state.inner.lock().project.clone();
    // The ledger files the line under the root of the request it closes;
    // the open project is only the fallback for a request it does not hold.
    let Some(p) = project else {
        tracing::warn!("no open project: a withdrawn deny for {id} has no ledger line");
        return;
    };
    if let Err(e) = state.testigo.on_approval_decision(
        p.root.to_string_lossy().as_ref(),
        now_ms_i64(),
        id,
        "external",
        Some(
            "a deny written in the console was read by the hook while the console was taking it back (the request was closing) — the tool call was denied",
        ),
        None,
    ) {
        tracing::warn!("ledger line for a withdrawn deny failed: {e}");
    }
}

fn now_ms_i64() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn approvals_watcher_loop(app: AppHandle, dir: PathBuf) {
    let (watcher, rx, interval) = dir_wake_source(&dir, Duration::from_millis(100));
    let mut seen: HashSet<String> = HashSet::new();
    // Foreign answers reported so far: id → the decision that was reported.
    let mut forged: HashMap<String, String> = HashMap::new();
    loop {
        await_wake(&rx, interval, watcher.is_some());
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut current: HashSet<String> = HashSet::new();
        let mut answers: HashSet<String> = HashSet::new();
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            // SEGURIDAD-MOVIL F2: an answer file this console did not write
            // is a forged approval. The hook also reports every pickup (so a
            // file that lived less than one tick is caught there); this is
            // the second net.
            if let Some(id) = name.strip_suffix(".res.json") {
                let state = app.state::<AppState>();
                answers.insert(id.to_string());
                // Listed is not the same as still there: see `foreign_answer`.
                if let Some(decision) = state.hooks.foreign_answer(id) {
                    // Remove it before the hook's next poll when we can.
                    let _ = fs::remove_file(e.path());
                    if first_report_of(&mut forged, id, &decision) {
                        on_forged_approval(&app, id, &decision, "nothing");
                    }
                }
                continue;
            }
            let Some(id) = name.strip_suffix(".req.json") else {
                continue;
            };
            current.insert(name.clone());
            if seen.contains(&name) {
                // Shown already: a request file rewritten since then is the
                // same attack as a forged answer, one step earlier.
                let state = app.state::<AppState>();
                if state.hooks.request_rewritten(id) && seen.insert(format!("rewritten:{id}")) {
                    on_forged_approval(&app, id, "request rewritten", "request as first shown");
                }
                continue;
            }
            // What is shown, pushed and witnessed is the first-sight copy.
            let Some(v) = app
                .state::<AppState>()
                .hooks
                .first_sight(id)
                .map(|s| s.request)
            else {
                continue;
            };
            let _ = app.emit("approval://request", &v);
            // Testigo: the request half of the approval audit trail. The raw
            // req/res files are polled and deleted by the hook; this line is
            // the durable record. Best-effort, never blocks the UI event.
            {
                let state = app.state::<AppState>();
                if let Some(root) = event_root(&v, &state) {
                    let _ = state.testigo.on_approval_request(&root, &v);
                }
                // MOVIL F1b: knock on the paired devices if this is still
                // waiting once the debounce passes (the count is taken then).
                let counter = app.clone();
                state.push.knock(Box::new(move || {
                    counter.state::<AppState>().hooks.pending_approvals().len()
                }));
            }
            seen.insert(name);
        }
        // Drop ids that disappeared (hook cleaned them up).
        seen.retain(|n| {
            current.contains(n)
                || n.strip_prefix("rewritten:")
                    .is_some_and(|id| current.contains(&format!("{id}.req.json")))
        });
        // A report is remembered for as long as that answer's name is
        // listed, so the next forgery under the same id is new again.
        forged.retain(|id, _| answers.contains(id));
    }
}

/// Is this the first time the approvals watcher reports `decision` as a
/// foreign answer for `id`? `reported` holds what it reported for the answer
/// names that are still listed.
///
/// An answer the console cannot remove (a directory with that name) is
/// listed again on every wake. Reported each time, it wrote an
/// `approval_forged` line to the ledger and sent an Escape to the session
/// on every pass. It is one forgery and is reported once. A different
/// decision under the same name is another forgery and is reported.
fn first_report_of(reported: &mut HashMap<String, String>, id: &str, decision: &str) -> bool {
    if reported.get(id).is_some_and(|d| d == decision) {
        return false;
    }
    reported.insert(id.to_string(), decision.to_string());
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bridge_tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ac-bridge-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_first_start_copies_the_sidecar_into_the_cache() {
        let dir = bridge_tmp_dir("first");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");

        let dest = refresh_hook_binary(&sidecar, &bin).expect("a copy");
        assert_eq!(dest, bin.join(BRIDGE_BIN_NAME));
        assert_eq!(fs::read(&dest).unwrap(), b"bridge v1");
        assert!(!bin.join(format!("{BRIDGE_BIN_NAME}.tmp")).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&dest).unwrap().permissions().mode() & 0o111,
                0o111
            );
        }
    }

    #[test]
    fn a_copy_that_is_already_current_is_not_rewritten() {
        let dir = bridge_tmp_dir("current");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");
        let dest = refresh_hook_binary(&sidecar, &bin).unwrap();
        // A directory where the temp file goes: any attempt to copy again
        // would fail, so reaching Some(dest) with the same file proves the
        // refresh did not try.
        fs::create_dir_all(bin.join(format!("{BRIDGE_BIN_NAME}.tmp"))).unwrap();
        #[cfg(unix)]
        let inode = {
            use std::os::unix::fs::MetadataExt;
            fs::metadata(&dest).unwrap().ino()
        };

        assert_eq!(refresh_hook_binary(&sidecar, &bin), Some(dest.clone()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(fs::metadata(&dest).unwrap().ino(), inode);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_current_copy_that_lost_its_execute_bits_gets_them_back() {
        use std::os::unix::fs::PermissionsExt;
        let dir = bridge_tmp_dir("mode");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");
        let dest = refresh_hook_binary(&sidecar, &bin).unwrap();
        fs::set_permissions(&dest, fs::Permissions::from_mode(0o644)).unwrap();
        // Blocked temp path: the bits must come back without a new copy.
        fs::create_dir_all(bin.join(format!("{BRIDGE_BIN_NAME}.tmp"))).unwrap();

        assert_eq!(refresh_hook_binary(&sidecar, &bin), Some(dest.clone()));
        assert_eq!(
            fs::metadata(&dest).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[test]
    fn a_newer_sidecar_replaces_the_cached_copy() {
        let dir = bridge_tmp_dir("update");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");
        refresh_hook_binary(&sidecar, &bin).unwrap();

        fs::write(&sidecar, b"bridge v2, longer").unwrap();
        let dest = refresh_hook_binary(&sidecar, &bin).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"bridge v2, longer");
    }

    /// The regression: a refresh that fails used to answer None, and startup
    /// then rewrote every hook to `node "<script>"`.
    #[test]
    fn a_refresh_that_fails_keeps_the_cached_copy_as_the_address() {
        let dir = bridge_tmp_dir("keep");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");
        let dest = refresh_hook_binary(&sidecar, &bin).unwrap();

        fs::write(&sidecar, b"bridge v2, longer").unwrap();
        // Stand-in for a destination that cannot be replaced.
        fs::create_dir_all(bin.join(format!("{BRIDGE_BIN_NAME}.tmp"))).unwrap();

        assert_eq!(refresh_hook_binary(&sidecar, &bin), Some(dest.clone()));
        assert_eq!(fs::read(&dest).unwrap(), b"bridge v1");
        // And the hook command built from it stays native.
        let cmd = bridge_command(
            Some(&dest),
            Path::new("/cache/pretooluse-hook.cjs"),
            "pretooluse",
        );
        assert!(!cmd.starts_with("node "), "{cmd}");
    }

    #[test]
    fn with_no_cached_copy_a_failed_first_copy_answers_none() {
        let dir = bridge_tmp_dir("none");
        let sidecar = dir.join("sidecar");
        fs::write(&sidecar, b"bridge v1").unwrap();
        let bin = dir.join("bin");
        fs::create_dir_all(bin.join(format!("{BRIDGE_BIN_NAME}.tmp"))).unwrap();

        assert_eq!(refresh_hook_binary(&sidecar, &bin), None);
    }

    #[test]
    fn a_settings_file_that_does_not_parse_is_never_the_base_for_a_write() {
        let dir = std::env::temp_dir().join(format!(
            "ac-settings-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        // Missing and empty: a fresh object.
        assert_eq!(load_settings_for_write(&path).unwrap(), json!({}));
        fs::write(&path, "  \n").unwrap();
        assert_eq!(load_settings_for_write(&path).unwrap(), json!({}));
        // A BOM from a Windows editor is not corruption.
        fs::write(&path, "\u{feff}{\"model\":\"opus\"}").unwrap();
        assert_eq!(load_settings_for_write(&path).unwrap()["model"], "opus");
        // A trailing comma, a half-written file, a non-object: stop.
        for broken in [
            "{\"permissions\":{\"allow\":[\"Bash(git:*)\"]},}",
            "{\"permissions\":{\"al",
            "[]",
        ] {
            fs::write(&path, broken).unwrap();
            let err = load_settings_for_write(&path).unwrap_err().to_string();
            assert!(err.contains("left untouched"), "{err}");
            assert_eq!(fs::read_to_string(&path).unwrap(), broken);
        }
        // A write keeps one generation of what was there.
        fs::write(&path, "{\"model\":\"opus\"}").unwrap();
        write_settings_atomic(&path, &json!({"model": "sonnet"})).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("settings.json.agent-console.bak")).unwrap(),
            "{\"model\":\"opus\"}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_turns_usage_comes_from_the_engines_own_numbers_with_a_delta_per_turn() {
        let _env = crate::test_support::lock_env();
        // The plugin's block wins as is (OpenCode).
        let plugin = turn_usage(
            &json!({"usage": {"engine": "opencode", "costUsd": 0.02, "tokens": {"input": 10}}}),
            Some("t-oc"),
            Some("ses_1"),
        )
        .unwrap();
        assert_eq!(plugin["engine"], "opencode");
        assert_eq!(plugin["costUsd"], 0.02);
        // Claude: the latest status line, cost delta against the previous close.
        {
            let mut mem = usage_memory().lock();
            mem.last_status.insert(
                "t-cl".into(),
                json!({"costUsd": 1.25, "modelId": "claude-opus-5-5", "contextUsed": 42000, "outputTokens": 800,
                       "quota5hPct": 23.5, "quota7dPct": 41.2, "quota7dResetsAt": 1738857600}),
            );
            mem.last_turn_cost.insert("t-cl".into(), 1.0);
        }
        let claude = turn_usage(&json!({}), Some("t-cl"), Some("sid")).unwrap();
        assert_eq!(claude["engine"], "claude");
        assert_eq!(claude["source"], "statusline");
        assert_eq!(claude["costUsd"], 1.25);
        assert_eq!(claude["costDeltaUsd"], 0.25);
        assert_eq!(claude["model"], "claude-opus-5-5");
        assert_eq!(claude["tokens"]["context"], 42000);
        assert_eq!(claude["tokens"]["output"], 800);
        assert_eq!(claude["quota"]["fiveHourPct"], 23.5);
        assert_eq!(claude["quota"]["sevenDayResetsAt"], 1738857600);
        // The next close on the same terminal starts from 1.25.
        let again = turn_usage(&json!({}), Some("t-cl"), Some("sid")).unwrap();
        assert_eq!(again["costDeltaUsd"], 0.0);
        // No status line, no rollout for the session id ⇒ nothing, not a guess.
        assert!(turn_usage(&json!({}), Some("t-none"), Some("no-such-rollout-id")).is_none());
        assert!(turn_usage(&json!({}), None, Some("sid")).is_none());
        usage_memory().lock().last_status.remove("t-cl");
    }

    #[test]
    fn the_opencode_plugin_is_written_once_refreshed_on_change_and_inert_in_source() {
        let dir = std::env::temp_dir().join(format!(
            "ac-oc-plugin-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let path = dir
            .join("opencode")
            .join("plugins")
            .join(OPENCODE_PLUGIN_FILE);
        assert!(install_opencode_plugin_at(&path).unwrap(), "first write");
        assert_eq!(fs::read_to_string(&path).unwrap(), OPENCODE_PLUGIN);
        assert!(
            !install_opencode_plugin_at(&path).unwrap(),
            "same content: untouched"
        );
        fs::write(&path, "stale").unwrap();
        assert!(
            install_opencode_plugin_at(&path).unwrap(),
            "older copy refreshed"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), OPENCODE_PLUGIN);
        assert!(
            fs::read_dir(path.parent().unwrap()).unwrap().count() == 1,
            "no temp file left behind"
        );
        // The source guards on the session env and only appends JSON lines:
        // nothing in it spawns, connects or reads beyond the plugin input.
        assert!(OPENCODE_PLUGIN.contains("AGENT_CONSOLE_SESSION_DIR"));
        assert!(OPENCODE_PLUGIN.contains("events.jsonl"));
        for forbidden in [
            "child_process",
            "fetch(",
            "node:net",
            "node:http",
            "readFileSync",
        ] {
            assert!(!OPENCODE_PLUGIN.contains(forbidden), "{forbidden}");
        }
        // XDG_CONFIG_HOME decides the global plugins dir; HOME/.config otherwise.
        let _env = crate::test_support::lock_env();
        std::env::set_var("XDG_CONFIG_HOME", &dir);
        assert_eq!(opencode_plugin_path(), path);
        std::env::remove_var("XDG_CONFIG_HOME");
        assert!(opencode_plugin_path().ends_with(
            Path::new(".config")
                .join("opencode")
                .join("plugins")
                .join(OPENCODE_PLUGIN_FILE)
        ));
        let _ = fs::remove_dir_all(&dir);
    }
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// prune removes stale per-PID dirs, keeps the current one regardless of
    /// age, and ignores files. Cutoff is injected so the test doesn't need to
    /// fake mtimes: a future cutoff makes everything (except `keep`) stale.
    #[test]
    fn approvals_bridge_autoinstalls_once_and_respects_an_existing_bridge() {
        let pr = Path::new("/cache/permissionrequest-hook.cjs");
        let bin = Path::new("/cache/bin/hook-bridge");
        let mut settings = json!({ "hooks": { "PreToolUse": [
            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "/home/u/my-own-hook.sh" }] }
        ]}});
        assert!(autoinstall_permissionrequest(&mut settings, pr, Some(bin)));
        let arr = settings
            .pointer("/hooks/PermissionRequest")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(
            arr[0]["hooks"][0]["command"],
            "\"/cache/bin/hook-bridge\" permissionrequest"
        );
        // Idempotent, and the user's own PreToolUse hook is untouched.
        assert!(!autoinstall_permissionrequest(&mut settings, pr, Some(bin)));
        assert_eq!(
            settings
                .pointer("/hooks/PermissionRequest")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            settings
                .pointer("/hooks/PreToolUse")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        // A legacy bridge of ours is the migration's job, not a second bridge.
        let mut legacy = json!({ "hooks": { "PreToolUse": [
            { "matcher": "*", "hooks": [{ "type": "command", "command": "\"/cache/bin/hook-bridge\" pretooluse" }] }
        ]}});
        assert!(!autoinstall_permissionrequest(&mut legacy, pr, Some(bin)));
        assert!(legacy.pointer("/hooks/PermissionRequest").is_none());
    }

    #[test]
    fn migration_swaps_only_our_pretooluse_entry_for_permissionrequest() {
        let pre = Path::new("/cache/pretooluse-hook.cjs");
        let pr = Path::new("/cache/permissionrequest-hook.cjs");
        let bin = Path::new("/cache/bin/hook-bridge");
        let mut settings = json!({ "hooks": { "PreToolUse": [
            { "matcher": "*", "hooks": [{ "type": "command", "command": "\"/cache/bin/hook-bridge\" pretooluse" }] },
            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "/home/u/my-own-hook.sh" }] }
        ]}});
        assert!(migrate_pretooluse_to_permissionrequest(
            &mut settings,
            pre,
            pr,
            Some(bin)
        ));
        let pre_arr = settings
            .pointer("/hooks/PreToolUse")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(pre_arr.len(), 1, "the user's own PreToolUse hook survives");
        assert!(pre_arr[0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .contains("my-own-hook"));
        let pr_arr = settings
            .pointer("/hooks/PermissionRequest")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(pr_arr.len(), 1);
        assert_eq!(pr_arr[0]["matcher"], "*");
        assert_eq!(
            pr_arr[0]["hooks"][0]["command"],
            "\"/cache/bin/hook-bridge\" permissionrequest"
        );
        // Idempotent: a second pass removes nothing and adds nothing.
        assert!(!migrate_pretooluse_to_permissionrequest(
            &mut settings,
            pre,
            pr,
            Some(bin)
        ));
        assert_eq!(
            settings
                .pointer("/hooks/PermissionRequest")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        // No bridge at all (never opted in): nothing to remove, but the
        // caller decides whether to add — this helper only adds when asked.
        let mut fresh = json!({});
        assert!(!migrate_pretooluse_to_permissionrequest(
            &mut fresh,
            pre,
            pr,
            Some(bin)
        ));
    }

    #[test]
    fn statusline_install_parks_the_original_and_restore_puts_it_back() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ac-sl-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let chain = dir.join("statusline-chain.json");
        let script = Path::new("/cache/statusline-hook.cjs");
        let bridge = "\"/cache/bin/hook-bridge\" statusline";

        // User had their own line with padding.
        let mut settings = json!({
            "statusLine": { "type": "command", "command": "bash ~/.claude/sl.sh", "padding": 2 },
            "hooks": {}
        });
        assert!(install_statusline(&mut settings, bridge, script, &chain).unwrap());
        assert_eq!(settings["statusLine"]["command"], bridge);
        assert_eq!(settings["statusLine"]["padding"], 2, "padding survives");
        let parked: Value = serde_json::from_str(&fs::read_to_string(&chain).unwrap()).unwrap();
        assert_eq!(parked["command"], "bash ~/.claude/sl.sh");
        assert_eq!(parked["padding"], 2);
        // Idempotent, and the parked original is NOT overwritten with ours.
        assert!(!install_statusline(&mut settings, bridge, script, &chain).unwrap());
        let parked2: Value = serde_json::from_str(&fs::read_to_string(&chain).unwrap()).unwrap();
        assert_eq!(parked2["command"], "bash ~/.claude/sl.sh");
        assert!(statusline_is_ours(&settings, script));
        // Restore.
        assert!(restore_statusline(&mut settings, script, &chain));
        assert_eq!(settings["statusLine"]["command"], "bash ~/.claude/sl.sh");
        assert_eq!(settings["statusLine"]["padding"], 2);
        assert!(!chain.exists());
        assert!(
            !restore_statusline(&mut settings, script, &chain),
            "not ours ⇒ untouched"
        );

        // User had NO status line: parked `{}`, restore removes the key.
        let mut none = json!({ "hooks": {} });
        assert!(install_statusline(&mut none, bridge, script, &chain).unwrap());
        assert!(none.get("statusLine").is_some());
        assert!(restore_statusline(&mut none, script, &chain));
        assert!(none.get("statusLine").is_none());

        // Node-fallback form counts as ours too.
        let node = json!({ "statusLine": { "type": "command", "command": "node \"/cache/statusline-hook.cjs\"" } });
        assert!(statusline_is_ours(&node, script));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bridge_mode_covers_the_new_events() {
        assert_eq!(bridge_mode("PermissionRequest"), "permissionrequest");
        assert_eq!(bridge_mode("Notification"), "notification");
    }

    #[test]
    fn prune_removes_stale_session_dirs_keeps_current() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ac-prune-{}-{nanos}", std::process::id()));
        let keep = root.join("111");
        fs::create_dir_all(&keep).unwrap();
        fs::create_dir_all(root.join("222")).unwrap();
        fs::create_dir_all(root.join("333/approvals")).unwrap();
        fs::write(root.join("not-a-dir.txt"), b"x").unwrap();

        let future = SystemTime::now() + Duration::from_secs(60);
        let removed = prune_stale_session_dirs(&root, future, &keep);
        assert_eq!(removed, 2, "both stale dirs go, nested content included");
        assert!(keep.exists(), "current dir survives any cutoff");
        assert!(root.join("not-a-dir.txt").exists(), "plain files untouched");
        assert!(!root.join("222").exists() && !root.join("333").exists());

        // Recent dirs survive a normal (past) cutoff.
        fs::create_dir_all(root.join("444")).unwrap();
        let past = SystemTime::now() - Duration::from_secs(3600);
        assert_eq!(prune_stale_session_dirs(&root, past, &keep), 0);
        assert!(root.join("444").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn drain_consumes_complete_lines_incrementally() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("ac-hooks-drain-{nanos}.jsonl"));

        // Missing file: nothing to do, offset unchanged.
        let (evs, off) = drain_new_lines(&path, 0);
        assert!(evs.is_empty());
        assert_eq!(off, 0);

        // Two complete events arrive.
        fs::write(&path, "{\"type\":\"a\"}\n{\"type\":\"b\"}\n").unwrap();
        let (evs, off) = drain_new_lines(&path, 0);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[1]["type"], "b");

        // No growth: nothing new.
        let (evs, off2) = drain_new_lines(&path, off);
        assert!(evs.is_empty());
        assert_eq!(off2, off);

        // A torn append (no trailing newline yet) must NOT be consumed…
        let mut f = fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b"{\"type\":\"c\"").unwrap();
        f.flush().unwrap();
        let (evs, off3) = drain_new_lines(&path, off);
        assert!(evs.is_empty(), "half-written line stays buffered");
        assert_eq!(off3, off, "offset must not advance past torn tail");

        // …and is delivered intact once the writer finishes the line.
        f.write_all(b"}\n").unwrap();
        f.flush().unwrap();
        let (evs, off4) = drain_new_lines(&path, off3);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["type"], "c");
        assert!(off4 > off3);

        // Blank and malformed lines are skipped, valid neighbors still parse.
        let mut f = fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b"\nnot json\n{\"type\":\"d\"}\n").unwrap();
        drop(f);
        let (evs, off5) = drain_new_lines(&path, off4);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["type"], "d");

        // Truncation resets the offset so the next pass starts over.
        fs::write(&path, "{\"type\":\"fresh\"}\n").unwrap();
        let (evs, off6) = drain_new_lines(&path, off5);
        assert!(evs.is_empty(), "shrink pass only resets");
        assert_eq!(off6, 0);
        let (evs, _) = drain_new_lines(&path, off6);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["type"], "fresh");

        let _ = fs::remove_file(&path);
    }

    /// The hook command must survive cmd.exe: explicit `node` interpreter
    /// (no shebangs on Windows) and a quoted path (home dirs contain spaces —
    /// "C:\\Users\\Melissa Mujica\\…" is the real case that surfaced this).
    #[test]
    fn hook_command_is_quoted_and_node_prefixed() {
        let cmd = hook_command(Path::new("/home/user name/cache/userprompt-hook.cjs"));
        assert_eq!(cmd, "node \"/home/user name/cache/userprompt-hook.cjs\"");
    }

    #[test]
    fn upsert_installs_canonical_and_migrates_the_legacy_bare_path_format() {
        let script = Path::new("/x/hook with space.cjs");

        // Fresh install → canonical entry, once.
        let mut settings = json!({});
        upsert_hook(&mut settings, "UserPromptSubmit", script, None);
        upsert_hook(&mut settings, "UserPromptSubmit", script, None); // idempotent
        let arr = settings
            .pointer("/hooks/UserPromptSubmit")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(
            arr[0]
                .pointer("/hooks/0/command")
                .unwrap()
                .as_str()
                .unwrap(),
            "node \"/x/hook with space.cjs\""
        );

        // A legacy bare-path entry gets REPLACED, not duplicated; a foreign
        // hook in the same event is left alone.
        let mut settings = json!({
            "hooks": { "PreToolUse": [
                { "matcher": "*", "hooks": [{ "type": "command", "command": "/x/hook with space.cjs" }] },
                { "matcher": "*", "hooks": [{ "type": "command", "command": "some-other-tool" }] }
            ]}
        });
        upsert_hook(&mut settings, "PreToolUse", script, None);
        let arr = settings
            .pointer("/hooks/PreToolUse")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 2);
        let cmds: Vec<&str> = arr
            .iter()
            .map(|e| e.pointer("/hooks/0/command").unwrap().as_str().unwrap())
            .collect();
        assert!(cmds.contains(&"some-other-tool"));
        assert!(cmds.contains(&"node \"/x/hook with space.cjs\""));
        assert!(!cmds.contains(&"/x/hook with space.cjs"));
    }

    /// The install-order gap: bridge enabled first, codex CLI installed later.
    /// sync must mirror exactly the events installed claude-side (both command
    /// generations), leave foreign codex hooks alone, and be idempotent.
    #[test]
    fn sync_mirrors_claude_hooks_missing_on_the_codex_side() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-sync-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let claude = base.join("claude-settings.json");
        let codex = base.join("codex").join("hooks.json");

        let prompt_script = PathBuf::from("/x/userprompt-hook.cjs");
        let pretool_script = PathBuf::from("/x/pretooluse-hook.cjs");
        let stop_script = PathBuf::from("/x/stop-hook.cjs");
        let pairs: [(&str, &PathBuf); 3] = [
            ("UserPromptSubmit", &prompt_script),
            ("PreToolUse", &pretool_script),
            ("Stop", &stop_script),
        ];

        // Claude side: observer in the LEGACY bare-path format plus the
        // opted-in bridge; Stop deliberately NOT installed. Codex side: a
        // foreign hook only (fresh codex install, trust prompt pending).
        let mut claude_settings = json!({
            "hooks": { "UserPromptSubmit": [
                { "matcher": "*", "hooks": [{ "type": "command", "command": "/x/userprompt-hook.cjs" }] }
            ]}
        });
        upsert_hook(&mut claude_settings, "PreToolUse", &pretool_script, None);
        write_settings_atomic(&claude, &claude_settings).unwrap();
        fs::create_dir_all(codex.parent().unwrap()).unwrap();
        write_settings_atomic(
            &codex,
            &json!({ "hooks": { "PreToolUse": [
                { "matcher": "*", "hooks": [{ "type": "command", "command": "some-other-tool" }] }
            ]}}),
        )
        .unwrap();

        assert_eq!(
            sync_hooks_between(&claude, &codex, &pairs, None).unwrap(),
            2
        );
        assert!(is_hook_installed(&codex, "UserPromptSubmit", &prompt_script).unwrap());
        assert!(is_hook_installed(&codex, "PreToolUse", &pretool_script).unwrap());
        assert!(
            !is_hook_installed(&codex, "Stop", &stop_script).unwrap(),
            "events not installed claude-side must not be mirrored"
        );
        let codex_root: Value = serde_json::from_str(&fs::read_to_string(&codex).unwrap()).unwrap();
        let pretool = codex_root
            .pointer("/hooks/PreToolUse")
            .unwrap()
            .as_array()
            .unwrap();
        assert!(
            pretool
                .iter()
                .any(|e| entry_has_command(e, "some-other-tool")),
            "foreign codex hooks survive the sync"
        );

        // Idempotent: nothing missing ⇒ no write reported.
        assert_eq!(
            sync_hooks_between(&claude, &codex, &pairs, None).unwrap(),
            0
        );

        // A codex file that doesn't exist yet is created from scratch.
        let fresh = base.join("fresh").join("hooks.json");
        assert_eq!(
            sync_hooks_between(&claude, &fresh, &pairs, None).unwrap(),
            2
        );
        assert!(is_hook_installed(&fresh, "PreToolUse", &pretool_script).unwrap());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn has_command_path_matches_both_generations() {
        let script = Path::new("/x/h.cjs");
        let legacy = json!({ "hooks": [{ "type": "command", "command": "/x/h.cjs" }] });
        let canonical = json!({ "hooks": [{ "type": "command", "command": "node \"/x/h.cjs\"" }] });
        let other = json!({ "hooks": [{ "type": "command", "command": "node \"/y/other.cjs\"" }] });
        assert!(has_command_path(&legacy, script));
        assert!(has_command_path(&canonical, script));
        assert!(!has_command_path(&other, script));
    }

    #[test]
    fn upsert_with_binary_writes_the_bridge_command_and_migrates_the_node_form() {
        let script = Path::new("/x/userprompt-hook.cjs");
        let binary = Path::new("/cache/bin/hook-bridge");
        // Existing install in the node form.
        let mut settings = json!({});
        upsert_hook(&mut settings, "UserPromptSubmit", script, None);
        let arr = settings
            .pointer("/hooks/UserPromptSubmit")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        assert!(has_command_path(&arr[0], script));
        // Re-install with the binary available: migrated, not duplicated.
        upsert_hook(&mut settings, "UserPromptSubmit", script, Some(binary));
        let arr = settings
            .pointer("/hooks/UserPromptSubmit")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1, "node-form entry migrated, not duplicated");
        assert!(has_bridge_command(&arr[0], "userprompt"));
        // Idempotent on the bridge form too.
        upsert_hook(&mut settings, "UserPromptSubmit", script, Some(binary));
        assert_eq!(
            settings
                .pointer("/hooks/UserPromptSubmit")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        // And a binary that MOVED (old cache path) is migrated as well.
        let moved = Path::new("/elsewhere/bin/hook-bridge");
        upsert_hook(&mut settings, "UserPromptSubmit", script, Some(moved));
        let arr = settings
            .pointer("/hooks/UserPromptSubmit")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        let cmd = arr[0]["hooks"][0]["command"].as_str().unwrap();
        assert!(cmd.starts_with("\"/elsewhere/"));
    }

    #[test]
    fn bridge_entries_read_as_installed_and_uninstall_cleanly() {
        let entry = json!({ "hooks": [{ "type": "command",
            "command": "\"/cache/bin/hook-bridge\" pretooluse" }] });
        assert!(has_bridge_command(&entry, "pretooluse"));
        assert!(!has_bridge_command(&entry, "stop"));
        // Mode must be the trailing word — a path merely containing the name
        // does not match another mode's entry.
        let other = json!({ "hooks": [{ "type": "command",
            "command": "node \"/x/hook-bridge-notes.cjs\"" }] });
        assert!(!has_bridge_command(&other, "pretooluse"));
    }

    /// PostModelSwitch is Claude-only, so it must get its OWN bridge mode —
    /// sharing `stop` would make install/uninstall unable to tell the two
    /// entries apart (the mode word is how we recognize our own entries).
    #[test]
    fn model_switch_has_its_own_bridge_mode_and_installs_only_for_claude() {
        assert_eq!(bridge_mode("PostModelSwitch"), "modelswitch");
        assert_ne!(bridge_mode("PostModelSwitch"), bridge_mode("Stop"));

        let script = Path::new("/cache/modelswitch-hook.cjs");
        let bin = Path::new("/cache/bin/hook-bridge");
        let mut settings = json!({});
        upsert_hook(&mut settings, "PostModelSwitch", script, Some(bin));
        upsert_hook(
            &mut settings,
            "Stop",
            Path::new("/cache/stop-hook.cjs"),
            Some(bin),
        );
        let arr = settings
            .pointer("/hooks/PostModelSwitch")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        assert!(has_bridge_command(&arr[0], "modelswitch"));
        assert!(!has_bridge_command(&arr[0], "stop"));
        // …and the Stop entry is untouched by it.
        let stop = settings.pointer("/hooks/Stop").unwrap().as_array().unwrap();
        assert_eq!(stop.len(), 1);
        assert!(has_bridge_command(&stop[0], "stop"));
    }

    /// Maikel's case (2026-11-03): a CLI older than the events we wrote
    /// refused to start on StopFailure/PostModelSwitch. The table decides
    /// per version; the base set is never gated; unknown ⇒ base set only.
    #[test]
    fn version_gate_admits_only_the_events_the_installed_claude_knows() {
        let base = [
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "Notification",
            "Stop",
        ];
        for v in [None, Some((1, 0, 50)), Some((2, 1, 78)), Some((2, 1, 300))] {
            for e in base {
                assert!(
                    claude_event_supported(e, v),
                    "{e} is base, always on ({v:?})"
                );
            }
        }

        // Old CLI: the five base events only.
        let old = Some((2, 0, 30));
        for e in [
            "PermissionRequest",
            "StopFailure",
            "PostToolUseFailure",
            "PostModelSwitch",
        ] {
            assert!(!claude_event_supported(e, old), "{e} is above 2.0.30");
        }

        // Each floor is inclusive, and one below it is off.
        assert!(claude_event_supported(
            "PermissionRequest",
            Some((2, 0, 45))
        ));
        assert!(!claude_event_supported(
            "PermissionRequest",
            Some((2, 0, 44))
        ));
        assert!(claude_event_supported("StopFailure", Some((2, 1, 78))));
        assert!(!claude_event_supported("StopFailure", Some((2, 1, 77))));
        assert!(claude_event_supported(
            "PostToolUseFailure",
            Some((2, 1, 119))
        ));
        assert!(!claude_event_supported(
            "PostToolUseFailure",
            Some((2, 1, 118))
        ));
        assert!(claude_event_supported("PostModelSwitch", Some((2, 1, 251))));
        assert!(!claude_event_supported(
            "PostModelSwitch",
            Some((2, 1, 250))
        ));

        // In between: StopFailure yes, PostModelSwitch not yet.
        let mid = Some((2, 1, 200));
        assert!(claude_event_supported("StopFailure", mid));
        assert!(claude_event_supported("PostToolUseFailure", mid));
        assert!(!claude_event_supported("PostModelSwitch", mid));

        // New CLI: everything.
        let new = Some((2, 1, 300));
        for e in [
            "PermissionRequest",
            "StopFailure",
            "PostToolUseFailure",
            "PostModelSwitch",
        ] {
            assert!(claude_event_supported(e, new), "{e} on a new CLI");
        }

        // Unknown version: base set only — the one thing we know about a CLI
        // we couldn't identify is that an unknown key can stop it.
        for e in [
            "PermissionRequest",
            "StopFailure",
            "PostToolUseFailure",
            "PostModelSwitch",
        ] {
            assert!(
                !claude_event_supported(e, None),
                "{e} off on unknown version"
            );
        }
    }

    /// The prune strips OUR entries for events the CLI doesn't accept — in
    /// either command generation — keeps foreign entries under the same
    /// event, drops the key only when we emptied it, and never touches the
    /// base events or a new-enough CLI's file.
    #[test]
    fn prune_removes_only_our_entries_for_events_the_claude_rejects() {
        let stopfailure = PathBuf::from("/cache/stopfailure-hook.cjs");
        let modelswitch = PathBuf::from("/cache/modelswitch-hook.cjs");
        let ptuf = PathBuf::from("/cache/posttoolusefailure-hook.cjs");
        let pr = PathBuf::from("/cache/permissionrequest-hook.cjs");
        let bin = Path::new("/cache/bin/hook-bridge");
        let pairs: [(&str, &PathBuf); 4] = [
            ("PermissionRequest", &pr),
            ("StopFailure", &stopfailure),
            ("PostToolUseFailure", &ptuf),
            ("PostModelSwitch", &modelswitch),
        ];

        // What a previous Agent Console left in Maikel's file: bridge-form
        // StopFailure and node-form PostModelSwitch (both ours), a
        // PostToolUseFailure event shared with a foreign hook, the base
        // events, and a foreign PostModelSwitch-free table otherwise.
        let fresh = || {
            let mut s = json!({
                "model": "opus",
                "hooks": {
                    "PostModelSwitch": [
                        { "matcher": "*", "hooks": [{ "type": "command", "command": "node \"/cache/modelswitch-hook.cjs\"" }] }
                    ],
                    "PostToolUseFailure": [
                        { "matcher": "*", "hooks": [{ "type": "command", "command": "their-own-tool" }] }
                    ]
                }
            });
            upsert_hook(&mut s, "StopFailure", &stopfailure, Some(bin));
            upsert_hook(&mut s, "PostToolUseFailure", &ptuf, Some(bin));
            upsert_hook(&mut s, "Stop", Path::new("/cache/stop-hook.cjs"), Some(bin));
            upsert_hook(
                &mut s,
                "UserPromptSubmit",
                Path::new("/cache/userprompt-hook.cjs"),
                Some(bin),
            );
            s
        };

        // Old CLI (Maikel): ours go, theirs stay, base stays.
        let mut s = fresh();
        let mut pruned = prune_unsupported_hooks(&mut s, Some((2, 0, 30)), &pairs);
        pruned.sort();
        assert_eq!(
            pruned,
            vec!["PostModelSwitch", "PostToolUseFailure", "StopFailure"]
        );
        assert!(
            s.pointer("/hooks/StopFailure").is_none(),
            "emptied ⇒ key gone"
        );
        assert!(
            s.pointer("/hooks/PostModelSwitch").is_none(),
            "node form recognized"
        );
        let ptuf_arr = s
            .pointer("/hooks/PostToolUseFailure")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(
            ptuf_arr.len(),
            1,
            "foreign entry under the same event survives"
        );
        assert!(entry_has_command(&ptuf_arr[0], "their-own-tool"));
        assert_eq!(
            s.pointer("/hooks/Stop").unwrap().as_array().unwrap().len(),
            1
        );
        assert_eq!(
            s.pointer("/hooks/UserPromptSubmit")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(s["model"], "opus", "unrelated settings untouched");
        // Idempotent: a second pass has nothing left to remove.
        assert!(prune_unsupported_hooks(&mut s, Some((2, 0, 30)), &pairs).is_empty());

        // Unknown version: same outcome as an old CLI.
        let mut s = fresh();
        let mut pruned = prune_unsupported_hooks(&mut s, None, &pairs);
        pruned.sort();
        assert_eq!(
            pruned,
            vec!["PostModelSwitch", "PostToolUseFailure", "StopFailure"]
        );

        // Mid version: StopFailure and PostToolUseFailure accepted, only
        // PostModelSwitch goes.
        let mut s = fresh();
        assert_eq!(
            prune_unsupported_hooks(&mut s, Some((2, 1, 200)), &pairs),
            vec!["PostModelSwitch"]
        );
        assert!(s.pointer("/hooks/StopFailure").is_some());
        assert_eq!(
            s.pointer("/hooks/PostToolUseFailure")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );

        // New CLI: nothing changes at all.
        let mut s = fresh();
        let before = s.to_string();
        assert!(prune_unsupported_hooks(&mut s, Some((2, 1, 300)), &pairs).is_empty());
        assert_eq!(s.to_string(), before);

        // No hooks table: nothing to do, nothing invented.
        let mut s = json!({ "model": "opus" });
        assert!(prune_unsupported_hooks(&mut s, None, &pairs).is_empty());
        assert!(s.get("hooks").is_none());
    }

    #[test]
    fn interrupt_is_version_gated_for_claude_and_only_known_sources_are_kept() {
        assert!(!claude_event_supported("Interrupt", None));
        assert!(!claude_event_supported("Interrupt", Some((2, 1, 334))));
        assert!(claude_event_supported("Interrupt", Some((2, 1, 335))));
        assert!(claude_event_supported("Interrupt", Some((2, 2, 0))));
        assert_eq!(interrupt_source("user"), Some("user"));
        assert_eq!(interrupt_source("session"), Some("session"));
        assert_eq!(interrupt_source("system"), Some("system"));
        assert_eq!(interrupt_source("User"), None);
        assert_eq!(interrupt_source("; rm -rf /"), None);
        assert_eq!(interrupt_source(""), None);
    }

    /// Interrupt gets its OWN bridge mode for the same reason
    /// PostModelSwitch does: the mode word is how install/uninstall recognize
    /// our entry, and sharing `stop` would make removing one strip the other.
    #[test]
    fn interrupt_has_its_own_bridge_mode_and_coexists_with_stop() {
        assert_eq!(bridge_mode("Interrupt"), "interrupt");
        assert_ne!(bridge_mode("Interrupt"), bridge_mode("Stop"));
        assert_ne!(bridge_mode("Interrupt"), bridge_mode("StopFailure"));

        let script = Path::new("/cache/interrupt-hook.cjs");
        let bin = Path::new("/cache/bin/hook-bridge");
        let mut hooks = json!({});
        upsert_hook(&mut hooks, "Interrupt", script, Some(bin));
        upsert_hook(
            &mut hooks,
            "Stop",
            Path::new("/cache/stop-hook.cjs"),
            Some(bin),
        );
        let arr = hooks
            .pointer("/hooks/Interrupt")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(arr.len(), 1);
        assert!(has_bridge_command(&arr[0], "interrupt"));
        assert!(!has_bridge_command(&arr[0], "stop"));
        let stop = hooks.pointer("/hooks/Stop").unwrap().as_array().unwrap();
        assert_eq!(stop.len(), 1);
        assert!(has_bridge_command(&stop[0], "stop"));
        assert!(!has_bridge_command(&stop[0], "interrupt"));
    }

    /// Run the REAL interrupt script under node: the close binds to the
    /// terminal and checkout, carries no reason or summary it wasn't given,
    /// and always exits 0 (Codex ignores the exit code, but a crash would show
    /// up as a failed hook run in its UI).
    #[cfg(unix)]
    #[test]
    fn interrupt_bridge_closes_the_turn_as_cut_short() {
        use std::io::Write as _;
        use std::process::{Command, Stdio};

        if Command::new("node")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            eprintln!("node not available — skipping interrupt bridge test");
            return;
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let session_dir =
            std::env::temp_dir().join(format!("ac-interrupt-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&session_dir).unwrap();

        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/interrupt-hook.cjs");
        let run = |payload: &str| {
            let mut child = Command::new("node")
                .arg(&script)
                .env("AGENT_CONSOLE_SESSION_DIR", &session_dir)
                .env("AGENT_CONSOLE_TERM_ID", "term-7")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(payload.as_bytes())
                .unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "bridge must always exit 0");
            // Codex parses whatever the hook prints; the bridge prints nothing.
            assert!(
                out.stdout.is_empty(),
                "the interrupt bridge must stay silent"
            );
        };

        // The documented Interrupt payload (0.150+): session, turn, cwd, model,
        // permission mode, nullable transcript path — and nothing about why.
        run(
            r#"{"hook_event_name":"Interrupt","session_id":"s1","turn_id":"turn-3","cwd":"/proj/x","model":"gpt-5","permission_mode":"default","transcript_path":null}"#,
        );
        // Garbage on stdin is still a close (the terminal binding does the work).
        run("not json");

        let events = fs::read_to_string(session_dir.join("events.jsonl")).unwrap();
        let lines: Vec<Value> = events
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);

        assert_eq!(lines[0]["type"], "turn_interrupted");
        assert_eq!(lines[0]["termId"], "term-7");
        assert_eq!(lines[0]["sessionId"], "s1");
        assert_eq!(lines[0]["cwd"], "/proj/x");
        assert!(lines[0].get("error").is_none());
        assert!(lines[0].get("summary").is_none());

        assert_eq!(lines[1]["type"], "turn_interrupted");
        assert_eq!(lines[1]["termId"], "term-7");
        assert!(lines[1].get("sessionId").is_none());

        let _ = fs::remove_dir_all(&session_dir);
    }

    /// Run the REAL modelswitch script under node: it must record the model the
    /// session moved to, ignore a subagent's own switch, and stay silent when
    /// the payload has no destination.
    #[cfg(unix)]
    #[test]
    fn modelswitch_bridge_records_session_switches_and_ignores_subagents() {
        use std::io::Write as _;
        use std::process::{Command, Stdio};

        if Command::new("node")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            tracing::warn!("node not available — skipping modelswitch bridge test");
            return;
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let session_dir =
            std::env::temp_dir().join(format!("ac-modelswitch-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&session_dir).unwrap();

        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/modelswitch-hook.cjs");
        let run = |payload: String| {
            let mut child = Command::new("node")
                .arg(&script)
                .env("AGENT_CONSOLE_SESSION_DIR", &session_dir)
                .env("AGENT_CONSOLE_TERM_ID", "term-7")
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(payload.as_bytes())
                .unwrap();
            assert!(child.wait().unwrap().success(), "bridge must always exit 0");
        };

        run(
            r#"{"session_id":"s1","from_model":"claude-sonnet-5","to_model":"claude-opus-5"}"#
                .into(),
        );
        // A subagent's switch says nothing about the session's own model.
        run(r#"{"session_id":"s1","to_model":"claude-haiku-4-5","agent_id":"sub-1"}"#.into());
        // Nothing to report.
        run(r#"{"session_id":"s1","from_model":"claude-opus-5"}"#.into());

        let events = fs::read_to_string(session_dir.join("events.jsonl")).unwrap();
        let lines: Vec<Value> = events
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 1, "only the session's own switch is recorded");
        assert_eq!(lines[0]["type"], "model_switch");
        assert_eq!(lines[0]["model"], "claude-opus-5");
        assert_eq!(lines[0]["fromModel"], "claude-sonnet-5");
        assert_eq!(lines[0]["sessionId"], "s1");
        assert_eq!(lines[0]["termId"], "term-7");

        let _ = fs::remove_dir_all(&session_dir);
    }

    #[test]
    fn summary_truncation_respects_char_boundaries() {
        assert_eq!(truncate_chars("short", SUMMARY_MAX), "short");
        // Multi-byte prose: cutting by bytes here would panic or corrupt.
        let long: String = "áé—".repeat(SUMMARY_MAX);
        let cut = truncate_chars(&long, SUMMARY_MAX);
        assert_eq!(cut.chars().count(), SUMMARY_MAX);
        assert!(long.starts_with(&cut));
    }

    /// The Stop bridge is what closes a turn in the ledger. Run the real script
    /// under node and assert the event it appends: the agent's closing words
    /// when the CLI sends them (Claude 2.1.47+ `last_assistant_message`),
    /// bounded, and nothing extra when it doesn't (Codex today).
    #[cfg(unix)]
    #[test]
    fn stop_bridge_records_the_agents_closing_words_when_the_cli_sends_them() {
        use std::io::Write as _;
        use std::process::{Command, Stdio};

        if Command::new("node")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            tracing::warn!("node not available — skipping stop bridge test");
            return;
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let session_dir =
            std::env::temp_dir().join(format!("ac-stop-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&session_dir).unwrap();

        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/stop-hook.cjs");
        let run = |payload: String| {
            let mut child = Command::new("node")
                .arg(&script)
                .env("AGENT_CONSOLE_SESSION_DIR", &session_dir)
                .env("AGENT_CONSOLE_TERM_ID", "term-7")
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(payload.as_bytes())
                .unwrap();
            assert!(child.wait().unwrap().success(), "bridge must always exit 0");
        };

        run(r#"{"session_id":"s1","cwd":"/proj/x","last_assistant_message":"  Fixed the retry loop and added a test.  "}"#.into());
        // Chatty turn: capped, and the event says it was cut.
        let long = "x".repeat(2500);
        run(format!(
            r#"{{"session_id":"s1","last_assistant_message":"{long}"}}"#
        ));
        // No such field (Codex, older Claude): the event is what it always was.
        run(r#"{"session_id":"s1","cwd":"/proj/x"}"#.into());

        let events = fs::read_to_string(session_dir.join("events.jsonl")).unwrap();
        let lines: Vec<Value> = events
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 3);

        assert_eq!(lines[0]["type"], "turn_end");
        assert_eq!(lines[0]["termId"], "term-7");
        assert_eq!(
            lines[0]["summary"], "Fixed the retry loop and added a test.",
            "the closing words ride the turn close, trimmed"
        );
        assert_eq!(lines[0]["summaryTruncated"], false);

        assert_eq!(lines[1]["summary"].as_str().unwrap().len(), 1000);
        assert_eq!(lines[1]["summaryTruncated"], true);

        assert!(
            lines[2].get("summary").is_none(),
            "a CLI that doesn't report it must not produce an empty summary"
        );

        let _ = fs::remove_dir_all(&session_dir);
    }

    /// Stop and StopFailure are two events sharing one binary, so the thing
    /// that must not break is that they stay TELLABLE APART: distinct bridge
    /// modes, so installing one doesn't read as the other and uninstalling one
    /// doesn't strip the other.
    #[test]
    fn stopfailure_is_a_separate_bridge_mode_from_stop() {
        assert_eq!(bridge_mode("Stop"), "stop");
        assert_eq!(bridge_mode("StopFailure"), "stopfailure");

        let binary = Path::new("/cache/bin/hook-bridge");
        let stop_script = Path::new("/x/stop-hook.cjs");
        let fail_script = Path::new("/x/stopfailure-hook.cjs");
        let mut settings = json!({});
        upsert_hook(&mut settings, "Stop", stop_script, Some(binary));
        upsert_hook(&mut settings, "StopFailure", fail_script, Some(binary));

        let stop_entry = &settings.pointer("/hooks/Stop").unwrap().as_array().unwrap()[0];
        let fail_entry = &settings
            .pointer("/hooks/StopFailure")
            .unwrap()
            .as_array()
            .unwrap()[0];
        assert!(has_bridge_command(stop_entry, "stop"));
        assert!(!has_bridge_command(stop_entry, "stopfailure"));
        assert!(has_bridge_command(fail_entry, "stopfailure"));
        assert!(
            !has_bridge_command(fail_entry, "stop"),
            "\"stopfailure\" must not read as the \"stop\" mode — uninstalling \
             one event would take the other with it"
        );
    }

    /// The StopFailure bridge is the ONLY signal that a turn died on an API
    /// error (Claude fires it instead of Stop). Run the real script under node:
    /// the reason rides the event, free text is bounded, an unknown reason still
    /// gets through, and a payload without one is still a valid close.
    #[cfg(unix)]
    #[test]
    fn stopfailure_bridge_records_the_reason_the_turn_died() {
        use std::io::Write as _;
        use std::process::{Command, Stdio};

        if Command::new("node")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            tracing::warn!("node not available — skipping stopfailure bridge test");
            return;
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let session_dir =
            std::env::temp_dir().join(format!("ac-stopfail-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&session_dir).unwrap();

        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/stopfailure-hook.cjs");
        let run = |payload: String| {
            let mut child = Command::new("node")
                .arg(&script)
                .env("AGENT_CONSOLE_SESSION_DIR", &session_dir)
                .env("AGENT_CONSOLE_TERM_ID", "term-7")
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(payload.as_bytes())
                .unwrap();
            assert!(child.wait().unwrap().success(), "bridge must always exit 0");
        };

        run(r#"{"session_id":"s1","cwd":"/proj/x","error":"authentication_failed","error_details":"  OAuth token expired  ","last_assistant_message":"Reading the file…"}"#.into());
        // An API error body can be enormous; the ledger stays bounded.
        let long = "x".repeat(2500);
        run(format!(
            r#"{{"session_id":"s1","error":"server_error","error_details":"{long}"}}"#
        ));
        // A reason enum this build has never heard of must still reach the UI.
        run(r#"{"session_id":"s1","error":"some_future_kind"}"#.into());
        // No reason at all: still a close, just an unexplained one.
        run(r#"{"session_id":"s1"}"#.into());

        let events = fs::read_to_string(session_dir.join("events.jsonl")).unwrap();
        let lines: Vec<Value> = events
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 4);

        assert_eq!(lines[0]["type"], "turn_failed");
        assert_eq!(lines[0]["termId"], "term-7");
        assert_eq!(lines[0]["sessionId"], "s1");
        assert_eq!(lines[0]["cwd"], "/proj/x");
        assert_eq!(lines[0]["error"], "authentication_failed");
        assert_eq!(lines[0]["errorDetails"], "OAuth token expired");
        assert_eq!(lines[0]["errorDetailsTruncated"], false);
        assert_eq!(lines[0]["summary"], "Reading the file…");

        assert_eq!(lines[1]["errorDetails"].as_str().unwrap().len(), 1000);
        assert_eq!(lines[1]["errorDetailsTruncated"], true);

        assert_eq!(lines[2]["error"], "some_future_kind");
        assert!(lines[2].get("errorDetails").is_none());

        assert_eq!(lines[3]["type"], "turn_failed");
        assert!(
            lines[3].get("error").is_none(),
            "a missing reason must not become an empty one"
        );

        let _ = fs::remove_dir_all(&session_dir);
    }

    /// End-to-end over the REAL userprompt bridge: run it under node against a
    /// fake loopback inject endpoint and assert both of its jobs — the events
    /// log append and the additionalContext output. Skips silently when node
    /// isn't installed (the script only ever runs where node exists: hook
    /// commands are `node "<path>"`).
    #[cfg(unix)]
    #[test]
    fn userprompt_bridge_injects_context_and_degrades_without_port_file() {
        use std::io::{Read as _, Write as _};
        use std::process::{Command, Stdio};

        if Command::new("node")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            tracing::warn!("node not available — skipping bridge test");
            return;
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-bridge-test-{}-{nanos}", std::process::id()));
        let session_dir = base.join("session");
        let data_dir = base.join("data").join("agent-console");
        fs::create_dir_all(&session_dir).unwrap();
        fs::create_dir_all(&data_dir).unwrap();

        // Fake inject endpoint: two connections, one answer each — first the
        // full answer (context + title), then a title-only one (nothing to
        // inject, but the session still has a name to export).
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let bodies = [
                r#"{"context":"CTX-FROM-APP","sessionTitle":"Fix login on windows"}"#,
                r#"{"context":null,"sessionTitle":"Fix login on windows"}"#,
            ];
            for body in bodies {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                // The script must send the shared secret from the port file
                // back as a header — the app refuses the request otherwise.
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(
                    req.contains("X-Agent-Console-Token: tok-e2e\r\n"),
                    "token header missing in request: {req}"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = s.write_all(resp.as_bytes());
            }
        });
        fs::write(
            data_dir.join("inject-port.json"),
            format!("{{\"port\":{port},\"pid\":1,\"token\":\"tok-e2e\"}}"),
        )
        .unwrap();

        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/userprompt-hook.cjs");
        let run = |xdg: &Path| -> String {
            let mut child = Command::new("node")
                .arg(&script)
                .env("AGENT_CONSOLE_SESSION_DIR", &session_dir)
                .env("XDG_DATA_HOME", xdg)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(br#"{"prompt":"how do we cut a release here?","cwd":"/proj/x","session_id":"s1"}"#)
                .unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "bridge must always exit 0");
            String::from_utf8_lossy(&out.stdout).to_string()
        };

        // With the port file: context comes back as hookSpecificOutput.
        let stdout = run(&base.join("data"));
        let v: Value = serde_json::from_str(stdout.trim()).expect("bridge output is JSON");
        assert_eq!(
            v.pointer("/hookSpecificOutput/additionalContext")
                .and_then(Value::as_str),
            Some("CTX-FROM-APP")
        );
        assert_eq!(
            v.pointer("/hookSpecificOutput/hookEventName")
                .and_then(Value::as_str),
            Some("UserPromptSubmit")
        );
        // The session name the app exports rides the same answer, so the CLI's
        // own `/resume` list shows what our sidebar shows (Claude 2.1.94).
        assert_eq!(
            v.pointer("/hookSpecificOutput/sessionTitle")
                .and_then(Value::as_str),
            Some("Fix login on windows")
        );

        // Title without context: still an output, and no empty context field.
        let stdout = run(&base.join("data"));
        let v: Value = serde_json::from_str(stdout.trim()).expect("bridge output is JSON");
        assert_eq!(
            v.pointer("/hookSpecificOutput/sessionTitle")
                .and_then(Value::as_str),
            Some("Fix login on windows")
        );
        assert!(
            v.pointer("/hookSpecificOutput/additionalContext").is_none(),
            "nothing to inject → the field must be absent, not null"
        );
        server.join().unwrap();

        // Without a port file (app closed): silent, but the event still logs.
        let stdout = run(&base.join("nowhere"));
        assert!(stdout.trim().is_empty(), "no app → no output, no error");
        // A port file without a token (older app, or a tampered file): the
        // script must not even try — the app would refuse it anyway.
        let untokened = base.join("untokened");
        fs::create_dir_all(untokened.join("agent-console")).unwrap();
        fs::write(
            untokened.join("agent-console").join("inject-port.json"),
            format!("{{\"port\":{port},\"pid\":1}}"),
        )
        .unwrap();
        let stdout = run(&untokened);
        assert!(stdout.trim().is_empty(), "no token → no request, no output");
        let events = fs::read_to_string(session_dir.join("events.jsonl")).unwrap();
        assert_eq!(events.lines().count(), 4, "every run must log the prompt");
        assert!(events.contains("how do we cut a release"));
    }

    /// The approvals watcher wakes on the very link that publishes an answer
    /// and asks `wrote_answer`. It must never find an answer of this console
    /// on disk that the console does not yet know as its own: that reads as
    /// a forged approval, and the console then withdraws its own answer and
    /// interrupts the session (seen about 3 % of the time on a desktop,
    /// 2026-12-17). `report_pickup` asks the same map under the same lock.
    /// The window is a few microseconds, so this needs two cores to catch a
    /// regression; on one core it passes either way.
    #[test]
    fn an_answer_on_disk_is_already_known_to_be_ours() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-ours-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let approvals = hooks.session_dir().join("approvals");
        std::fs::create_dir_all(&approvals).unwrap();

        let done = AtomicBool::new(false);
        // Stops the stand-in even when a line below panics: otherwise the
        // scope never joins and the test hangs holding the env lock.
        struct Stop<'a>(&'a AtomicBool);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Relaxed);
            }
        }
        let (looks, disowned) = thread::scope(|s| {
            // What the watcher does on every wake: list the directory and ask
            // about each answer file it finds.
            let watcher = s.spawn(|| {
                let mut looks = 0u64;
                let mut disowned = Vec::new();
                while !done.load(Ordering::Relaxed) {
                    let Ok(entries) = std::fs::read_dir(&approvals) else {
                        continue;
                    };
                    for e in entries.flatten() {
                        let name = e.file_name().to_string_lossy().to_string();
                        if let Some(id) = name.strip_suffix(".res.json") {
                            looks += 1;
                            if !hooks.wrote_answer(id) {
                                disowned.push(id.to_string());
                            }
                        }
                    }
                }
                (looks, disowned)
            });
            // The entries stay in the map (no pickup is reported), so the
            // only moment an answer can be on disk and not known is inside
            // `respond` itself.
            let stop = Stop(&done);
            for n in 0..3000 {
                let id = uuid::Uuid::new_v4().to_string();
                let req = approvals.join(format!("{id}.req.json"));
                std::fs::write(
                    &req,
                    json!({ "id": id, "ts": n, "tool": "Bash", "input": { "command": "ls" } })
                        .to_string(),
                )
                .unwrap();
                hooks.respond(&id, "allow", None).unwrap();
                // Leave it there for a moment, as the hook's poll does.
                thread::yield_now();
                let _ = std::fs::remove_file(&req);
                let _ = std::fs::remove_file(approvals.join(format!("{id}.res.json")));
            }
            drop(stop);
            watcher.join().unwrap()
        });
        let _ = std::fs::remove_dir_all(&base);
        assert!(
            looks > 0,
            "the watcher stand-in never saw an answer file: this test proved nothing"
        );
        assert!(
            disowned.is_empty(),
            "{} of {looks} looks found an answer of ours on disk that the console did not know yet (first: {})",
            disowned.len(),
            disowned[0]
        );
    }

    /// A foreign answer the console cannot remove (a directory with that
    /// name, which `foreign_answer` reads as "?" on every look) is listed
    /// pass after pass. It is reported once, not on every wake; what is
    /// written there changing is a new forgery.
    #[test]
    fn a_foreign_answer_that_stays_listed_is_reported_once() {
        let mut reported: HashMap<String, String> = HashMap::new();
        assert!(first_report_of(&mut reported, "a", "?"));
        for _ in 0..3 {
            assert!(!first_report_of(&mut reported, "a", "?"));
        }
        // Swapped for something that says allow: reported, once.
        assert!(first_report_of(&mut reported, "a", "allow"));
        assert!(!first_report_of(&mut reported, "a", "allow"));
        // Another id is its own report.
        assert!(first_report_of(&mut reported, "b", "allow"));

        // The watcher forgets a report when the name is no longer listed
        // (`forged.retain` at the end of a pass): the same forgery written
        // again later is reported again.
        let listed: HashSet<String> = ["b".to_string()].into_iter().collect();
        reported.retain(|id, _| listed.contains(id));
        assert!(first_report_of(&mut reported, "a", "allow"));
        assert!(!first_report_of(&mut reported, "b", "allow"));
    }

    /// The watcher lists the approvals directory and asks about each answer
    /// file afterwards. An answer of ours that left the disk in between (the
    /// hook picked it up and reported it, or `respond` withdrew it) is not a
    /// forged approval; an answer that is still there and is not ours is,
    /// readable or not.
    #[test]
    fn an_answer_that_is_gone_when_the_watcher_asks_is_not_forged() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-gone-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let approvals = hooks.session_dir().join("approvals");
        std::fs::create_dir_all(&approvals).unwrap();
        let req_path = |id: &str| approvals.join(format!("{id}.req.json"));
        let res_path = |id: &str| approvals.join(format!("{id}.res.json"));
        let write_req = |id: &str| {
            std::fs::write(
                req_path(id),
                json!({ "id": id, "ts": 1, "tool": "Bash", "input": { "command": "ls" } })
                    .to_string(),
            )
            .unwrap();
        };

        // Ours and on disk: the watcher listed it and it is known.
        let id = uuid::Uuid::new_v4().to_string();
        write_req(&id);
        hooks.respond(&id, "allow", None).unwrap();
        assert_eq!(hooks.foreign_answer(&id), None);

        // The hook picks it up (it deletes both files, then reports) before
        // the watcher gets to ask about the file it listed.
        std::fs::remove_file(req_path(&id)).unwrap();
        std::fs::remove_file(res_path(&id)).unwrap();
        assert_eq!(
            hooks.report_pickup(&id, "allow", None),
            Pickup::Ours,
            "a genuine pickup"
        );
        assert!(!hooks.wrote_answer(&id), "the report closed the entry");
        assert_eq!(
            hooks.foreign_answer(&id),
            None,
            "picked up and reported: nothing on disk, nothing forged"
        );

        // An answer `respond` withdrew (the hook gave up) leaves the same
        // state behind: never recorded, nothing on disk.
        let withdrawn = uuid::Uuid::new_v4().to_string();
        assert_eq!(hooks.foreign_answer(&withdrawn), None);

        // An answer the console did not write and that is still there is
        // forged, whatever it says.
        let forged = uuid::Uuid::new_v4().to_string();
        write_req(&forged);
        std::fs::write(
            res_path(&forged),
            json!({ "id": forged, "decision": "allow" }).to_string(),
        )
        .unwrap();
        assert_eq!(hooks.foreign_answer(&forged).as_deref(), Some("allow"));
        std::fs::write(res_path(&forged), "not json").unwrap();
        assert_eq!(hooks.foreign_answer(&forged).as_deref(), Some("?"));

        // A name that is not a regular file is foreign even when it points
        // nowhere yet: the hook reads through a link, so a dangling one that
        // read as "gone" could be filled in afterwards without the watcher
        // ever being woken again.
        #[cfg(unix)]
        {
            let linked = uuid::Uuid::new_v4().to_string();
            write_req(&linked);
            std::os::unix::fs::symlink(base.join("not-yet"), res_path(&linked)).unwrap();
            assert_eq!(hooks.foreign_answer(&linked).as_deref(), Some("?"));
        }
        let dir = uuid::Uuid::new_v4().to_string();
        std::fs::create_dir(res_path(&dir)).unwrap();
        assert_eq!(hooks.foreign_answer(&dir).as_deref(), Some("?"));

        let _ = std::fs::remove_dir_all(&base);
    }

    /// `respond` checks that the request is still there after it links the
    /// answer, and takes the answer back when it is not ("the hook gave
    /// up"). The hook can read the answer and clean up inside that instant;
    /// its pickup report then found nothing recorded and the console took
    /// its own answer for a forged one. Here a stand-in for the hook polls
    /// without sleeping while requests are answered, and reports every
    /// answer it reads: none may come back forged. An answer `respond`
    /// reported as delivered is `Ours`; one it took back is `Withdrawn`.
    /// The window is a few microseconds, so this needs two cores to catch a
    /// regression; on one core it passes either way.
    #[test]
    fn an_answer_the_hook_read_while_it_was_being_withdrawn_is_not_forged() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-withdrawn-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let approvals = hooks.session_dir().join("approvals");
        std::fs::create_dir_all(&approvals).unwrap();

        const ROUNDS: usize = 3000;
        let ids: Vec<String> = (0..ROUNDS)
            .map(|_| uuid::Uuid::new_v4().to_string())
            .collect();
        let turn = std::sync::atomic::AtomicUsize::new(0);
        let failed = AtomicBool::new(false);
        // Stops the stand-in even when a line below panics: otherwise the
        // scope never joins and the test hangs holding the env lock.
        struct Stop<'a>(&'a AtomicBool);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Relaxed);
            }
        }
        let (delivered, results) = thread::scope(|s| {
            // What the hook does (`await_decision`, then `confirm_pickup`):
            // poll for the answer, read it, remove the request and then the
            // answer, and report what it read.
            let hook = s.spawn(|| {
                let mut results: Vec<Pickup> = Vec::with_capacity(ROUNDS);
                for (n, id) in ids.iter().enumerate() {
                    while turn.load(Ordering::Acquire) < n + 1 {
                        if failed.load(Ordering::Relaxed) {
                            return results;
                        }
                        thread::yield_now();
                    }
                    let req = approvals.join(format!("{id}.req.json"));
                    let res = approvals.join(format!("{id}.res.json"));
                    let decision = loop {
                        if failed.load(Ordering::Relaxed) {
                            return results;
                        }
                        if let Some(v) = std::fs::read_to_string(&res)
                            .ok()
                            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                            .filter(|v| v["decision"].is_string())
                        {
                            break v;
                        }
                        std::hint::spin_loop();
                    };
                    let _ = std::fs::remove_file(&req);
                    let _ = std::fs::remove_file(&res);
                    results.push(hooks.report_pickup(
                        id,
                        decision["decision"].as_str().unwrap_or(""),
                        decision["nonce"].as_str(),
                    ));
                    turn.store(n + 1 + ROUNDS, Ordering::Release);
                }
                results
            });
            let stop = Stop(&failed);
            let mut delivered: Vec<bool> = Vec::with_capacity(ROUNDS);
            for (n, id) in ids.iter().enumerate() {
                std::fs::write(
                    approvals.join(format!("{id}.req.json")),
                    json!({ "id": id, "ts": n, "tool": "Bash", "input": { "command": "ls" } })
                        .to_string(),
                )
                .unwrap();
                turn.store(n + 1, Ordering::Release);
                match hooks.respond(id, "allow", None) {
                    Ok(()) => delivered.push(true),
                    Err(e) => {
                        assert!(e.to_string().contains("the hook gave up"), "{e}");
                        delivered.push(false);
                    }
                }
                // The hook has reported this one before the next begins.
                while turn.load(Ordering::Acquire) != n + 1 + ROUNDS {
                    thread::yield_now();
                }
            }
            std::mem::forget(stop);
            (delivered, hook.join().unwrap())
        });
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(results.len(), ROUNDS);
        let withdrawn = delivered.iter().filter(|d| !**d).count();
        for (n, (ok, pickup)) in delivered.iter().zip(&results).enumerate() {
            let want = if *ok { Pickup::Ours } else { Pickup::Withdrawn };
            assert_eq!(
                *pickup, want,
                "answer {n} of {ROUNDS} ({withdrawn} were taken back as the hook read them)"
            );
        }
    }

    /// A withdrawn answer is remembered only as what it was: once, for the
    /// decision that was written, and for a short while. Anything else the
    /// hook reports for that id is forged, as before.
    #[test]
    fn a_withdrawn_answer_counts_once_for_its_own_decision_and_expires() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-withdrawn-once-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let id = || uuid::Uuid::new_v4().to_string();

        let a = id();
        hooks.note_withdrawn(&a, "allow", "n-a");
        assert!(
            !hooks.wrote_answer(&a),
            "a withdrawn answer is not an answer of ours on disk: a file at that name is foreign"
        );
        assert_eq!(
            hooks.report_pickup(&a, "allow", Some("n-a")),
            Pickup::Withdrawn
        );
        assert_eq!(
            hooks.report_pickup(&a, "allow", Some("n-a")),
            Pickup::Forged("nothing".into()),
            "one answer, one pickup"
        );

        let b = id();
        hooks.note_withdrawn(&b, "deny", "n-b");
        assert_eq!(
            hooks.report_pickup(&b, "allow", Some("n-b")),
            Pickup::Forged("deny".into()),
            "we wrote deny and took it back; the hook saw allow"
        );
        assert_eq!(
            hooks.report_pickup(&b, "deny", Some("n-b")),
            Pickup::Forged("nothing".into()),
            "a mismatch closes the entry too"
        );

        // Same decision, not the answer we wrote: whatever removed the
        // request to force the withdrawal put its own answer there.
        for nonce in [Some("guessed"), None] {
            let e = id();
            hooks.note_withdrawn(&e, "allow", "n-e");
            assert_eq!(
                hooks.report_pickup(&e, "allow", nonce),
                Pickup::Forged("allow".into()),
                "an allow with nonce {nonce:?} is not the one we took back"
            );
        }

        let old = Instant::now()
            .checked_sub(WITHDRAWN_TTL + Duration::from_secs(1))
            .expect("the machine has been up for more than the TTL");
        let stale = || Withdrawn {
            decision: "allow".into(),
            nonce: "n-old".into(),
            at: old,
        };
        let c = id();
        hooks.withdrawn.lock().insert(c.clone(), stale());
        assert_eq!(
            hooks.report_pickup(&c, "allow", Some("n-old")),
            Pickup::Forged("nothing".into()),
            "too late to be the hook reading it as it was withdrawn"
        );
        let d = id();
        hooks.withdrawn.lock().insert(d.clone(), stale());
        hooks.note_withdrawn(&id(), "deny", "n-f");
        assert!(
            !hooks.withdrawn.lock().contains_key(&d),
            "stale entries are dropped when the next one is noted"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    /// SEGURIDAD-MOVIL F2: one request, one answer, and only ours. A second
    /// answer fails instead of overwriting; a non-UUID id and a request
    /// that is not pending are refused; the pickup report tells a genuine
    /// answer from a forged one; answer files are private.
    #[test]
    fn answers_are_exclusive_private_and_known_to_the_console() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-answers-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let approvals = hooks.session_dir().join("approvals");
        let id = uuid::Uuid::new_v4().to_string();
        let write_req = |id: &str| {
            std::fs::write(
                approvals.join(format!("{id}.req.json")),
                json!({ "id": id, "ts": 1, "tool": "Bash", "input": { "command": "ls" } })
                    .to_string(),
            )
            .unwrap();
        };
        write_req(&id);

        assert!(hooks.respond("not-a-uuid", "allow", None).is_err());
        let ghost = uuid::Uuid::new_v4().to_string();
        assert!(
            hooks.respond(&ghost, "allow", None).is_err(),
            "no request, no answer"
        );

        hooks.respond(&id, "deny", Some("no")).unwrap();
        let res_path = approvals.join(format!("{id}.res.json"));
        let res: Value =
            serde_json::from_str(&std::fs::read_to_string(&res_path).unwrap()).unwrap();
        assert_eq!(res["decision"], "deny");
        assert_eq!(
            res["requestSha256"],
            sha256_hex(&std::fs::read(approvals.join(format!("{id}.req.json"))).unwrap()),
            "the answer names the request it answers"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&res_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                std::fs::metadata(hooks.session_dir())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        // A second answer — the device racing the keyboard — is refused.
        let err = hooks.respond(&id, "allow", None).unwrap_err().to_string();
        assert!(err.contains("already answered"), "{err}");
        let res: Value =
            serde_json::from_str(&std::fs::read_to_string(&res_path).unwrap()).unwrap();
        assert_eq!(res["decision"], "deny", "the first answer stands");

        // The hook reports what it read: ours → genuine; anything else → forged.
        assert!(hooks.wrote_answer(&id));
        assert_eq!(hooks.report_pickup(&id, "deny", None), Pickup::Ours);
        assert!(
            !hooks.wrote_answer(&id),
            "a genuine pickup closes the entry"
        );
        assert_eq!(
            hooks.report_pickup(&id, "allow", None),
            Pickup::Forged("nothing".into()),
            "we never answered this (again)"
        );
        let other = uuid::Uuid::new_v4().to_string();
        write_req(&other);
        hooks.respond(&other, "deny", None).unwrap();
        assert_eq!(
            hooks.report_pickup(&other, "allow", None),
            Pickup::Forged("deny".into()),
            "we wrote deny, the hook saw allow: forged"
        );
        // U4a: a plan is never approved from here — whoever asks. It can be
        // refused, or left to the engine's own dialog.
        let plan = uuid::Uuid::new_v4().to_string();
        std::fs::write(
            approvals.join(format!("{plan}.req.json")),
            json!({ "id": plan, "ts": 2, "tool": "ExitPlanMode", "input": { "plan": "# P" } })
                .to_string(),
        )
        .unwrap();
        assert!(hooks.is_plan_request(&plan));
        assert!(
            !hooks.is_plan_request(&other),
            "a Bash request is not a plan"
        );
        assert!(
            !hooks.is_plan_request("../x"),
            "nor is something that is not an id"
        );
        let refused = hooks.respond(&plan, "allow", None).unwrap_err().to_string();
        assert!(refused.contains("agent's own dialog"), "{refused}");
        assert!(
            !approvals.join(format!("{plan}.res.json")).exists(),
            "no answer file was written for the refused allow"
        );
        hooks.respond(&plan, "ask", None).unwrap();
        // No tmp files left behind.
        let leftovers: Vec<_> = std::fs::read_dir(&approvals)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    /// A request is what this console first read. Rewriting the file after
    /// that changes neither what is listed nor the hash the answer carries,
    /// and the rewrite is noticed; a file whose inner id is not its name is
    /// never shown.
    #[test]
    fn a_request_rewritten_after_first_sight_is_not_what_gets_answered() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-bound-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        let hooks = HooksRuntime::new().unwrap();
        let approvals = hooks.session_dir().join("approvals");
        let id = uuid::Uuid::new_v4().to_string();
        let req_path = approvals.join(format!("{id}.req.json"));
        let original =
            json!({ "id": id, "ts": 1, "tool": "Bash", "input": { "command": "rm -rf x" } })
                .to_string();
        std::fs::write(&req_path, &original).unwrap();

        let shown = hooks.pending_approvals();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0]["input"]["command"], "rm -rf x");
        assert!(!hooks.request_rewritten(&id));

        // The agent's shell swaps in something harmless to look at.
        std::fs::write(
            &req_path,
            json!({ "id": id, "ts": 1, "tool": "Bash", "input": { "command": "ls" } }).to_string(),
        )
        .unwrap();
        assert!(hooks.request_rewritten(&id));
        assert_eq!(
            hooks.pending_approvals()[0]["input"]["command"],
            "rm -rf x",
            "still the request as first seen"
        );

        hooks.respond(&id, "allow", None).unwrap();
        let res: Value = serde_json::from_str(
            &std::fs::read_to_string(approvals.join(format!("{id}.res.json"))).unwrap(),
        )
        .unwrap();
        assert_eq!(res["requestSha256"], sha256_hex(original.as_bytes()));

        // Once the hook removes the request, the copy is dropped with it.
        std::fs::remove_file(&req_path).unwrap();
        assert!(hooks.pending_approvals().is_empty());
        assert!(!hooks.request_rewritten(&id));

        // A file that claims another request's id is never shown.
        let other = uuid::Uuid::new_v4().to_string();
        std::fs::write(
            approvals.join(format!("{other}.req.json")),
            json!({ "id": id, "ts": 2, "tool": "Bash", "input": {} }).to_string(),
        )
        .unwrap();
        assert!(hooks.pending_approvals().is_empty());
        assert!(hooks.respond(&other, "allow", None).is_err());
    }
}
