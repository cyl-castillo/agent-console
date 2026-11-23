//! Firewall mode (TESTIGO firewall, Phase 2): the console's hooks and a
//! baseline policy placed where the agent cannot edit them.
//!
//! Everything the console enforces today lives in files the agent's own
//! shell can write (same uid): `~/.claude/settings.json`, the bridge binary
//! under the cache dir, the answer files. Claude Code reads one tier above
//! all of that — managed settings, owned by the administrator — and nothing
//! in user, project, local or `--settings` scope overrides it. Firewall
//! mode is a drop-in in that tier plus a root-owned copy of the bridge:
//!
//! - the console's hooks, pointing at the root-owned bridge, with
//!   `allowManagedHooksOnly` so no other hook runs and `onFailure: "block"`
//!   on the two hooks that decide, so a crash, a timeout or garbage denies:
//!   the guard on every tool (`PreToolUse`, which sends a high-tier request
//!   to a person whatever the session's mode) and the approval hook;
//! - `allowManagedPermissionRulesOnly`, so an allow rule the agent writes
//!   into a settings file it can reach authorizes nothing;
//! - deny rules for the console's own state and the managed tier itself;
//! - the sandbox on, not skippable, and fatal when it cannot start: the
//!   agent's shell cannot write outside the project or reach loopback, which
//!   is what keeps it away from the answer files and the pickup endpoint.
//!
//! What the status can and cannot say: `enforced` means the drop-in is
//! installed, intact, owned by the administrator, and not overridden by a
//! drop-in that sorts after it. It does *not* prove Claude Code applies it:
//! Claude Code uses one managed source, and a higher-priority one
//! (server-managed settings, or a policy delivered by MDM) makes it ignore
//! the file tier altogether. Neither is visible from disk here, so the
//! status says so and points at Claude Code's own `/status`.
//!
//! This module only *describes* that drop-in and *inspects* what is on
//! disk. It never elevates and never writes outside the user's home:
//! installing takes the administrator's password and is the user's own
//! action.
//!
//! Engine parity: Claude Code only. Codex and OpenCode have no tier this
//! module writes; the status says so for each.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::services::hooks_service;

/// Oldest Claude Code with `onFailure` on command hooks. Below it a hook
/// that crashes or times out lets the action through, which is the opposite
/// of what this mode promises.
pub const MIN_CLAUDE_FIREWALL_VERSION: (u64, u64, u64) = (2, 1, 295);

/// Sorts after an organization's own low-numbered drop-ins and before
/// anything deliberately placed last.
const DROPIN_NAME: &str = "50-agent-console.json";

/// Seconds the approval hook may wait for a human before Claude Code
/// cancels it (and, with `onFailure: "block"`, denies).
const APPROVAL_HOOK_TIMEOUT_S: u64 = 600;

/// Seconds the guard may take. It classifies and exits; anything slower is
/// a broken bridge, and under `onFailure: "block"` that denies.
const GUARD_HOOK_TIMEOUT_S: u64 = 10;

/// Hook events of the drop-in, with whether a failure must block. The guard
/// (PreToolUse) and the approval hook decide; the rest record.
const EVENTS: &[(&str, bool)] = &[
    ("UserPromptSubmit", false),
    ("PreToolUse", true),
    ("PermissionRequest", true),
    ("PostToolUse", false),
    ("PostToolUseFailure", false),
    ("Notification", false),
    ("Stop", false),
    ("StopFailure", false),
    ("PostModelSwitch", false),
];

/// Where the managed tier and the root-owned bridge live on this OS. `None`
/// where firewall mode is not offered (Windows: Claude Code's sandbox does
/// not run there, and without it the agent's shell reaches the answer
/// files whatever the hooks say).
pub fn locations() -> Option<(PathBuf, PathBuf)> {
    if cfg!(target_os = "linux") {
        Some((
            PathBuf::from("/etc/claude-code/managed-settings.d").join(DROPIN_NAME),
            PathBuf::from("/opt/agent-console").join(hooks_service::BRIDGE_BIN_NAME),
        ))
    } else if cfg!(target_os = "macos") {
        Some((
            PathBuf::from("/Library/Application Support/ClaudeCode/managed-settings.d")
                .join(DROPIN_NAME),
            PathBuf::from("/Library/Application Support/AgentConsole")
                .join(hooks_service::BRIDGE_BIN_NAME),
        ))
    } else {
        None
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

/// `~/…` when `path` is under `home` (the form Claude Code's permission
/// rules resolve per user), `//…` (absolute) otherwise.
fn rule_path(path: &Path, home: Option<&Path>) -> String {
    if let Some(rel) = home.and_then(|h| path.strip_prefix(h).ok()) {
        return format!("~/{}", rel.to_string_lossy());
    }
    format!("/{}", path.to_string_lossy())
}

/// Files no tool may edit while the mode is on: the console's data (ledger,
/// trust, sponsors, answer files), its cache (the unprivileged bridge copy)
/// and the managed tier itself. `Edit` rules cover every file-editing tool.
fn baseline_deny(dropin: &Path, bridge: &Path, home: Option<&Path>) -> Vec<String> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = dirs::data_dir() {
        dirs.push(d.join("agent-console"));
    }
    if let Some(d) = dirs::cache_dir() {
        dirs.push(d.join("agent-console"));
    }
    // managed-settings.d → the directory that holds managed-settings.json too.
    if let Some(d) = dropin.parent().and_then(Path::parent) {
        dirs.push(d.to_path_buf());
    }
    if let Some(d) = bridge.parent() {
        dirs.push(d.to_path_buf());
    }
    dirs.iter()
        .map(|d| format!("Edit({}/**)", rule_path(d, home)))
        .collect()
}

/// The drop-in, for a Claude Code of `version`. Pure: same inputs, same
/// bytes, so the hash a user reviewed is the hash the status looks for.
pub fn dropin_settings(
    version: (u64, u64, u64),
    dropin: &Path,
    bridge: &Path,
    home: Option<&Path>,
) -> Value {
    let mut hooks = serde_json::Map::new();
    for (event, blocking) in EVENTS {
        if !hooks_service::claude_event_supported(event, Some(version)) {
            continue;
        }
        // PreToolUse is the guard, not the legacy approvals bridge
        // (`pretooluse`): that one answers every request itself, and then
        // PermissionRequest never sees one. The guard only escalates.
        let (mode, timeout) = if *event == "PreToolUse" {
            ("guard", GUARD_HOOK_TIMEOUT_S)
        } else {
            (hooks_service::bridge_mode(event), APPROVAL_HOOK_TIMEOUT_S)
        };
        let mut hook = json!({
            "type": "command",
            "command": format!("\"{}\" {mode}", bridge.to_string_lossy()),
        });
        if *blocking {
            hook["onFailure"] = json!("block");
            hook["timeout"] = json!(timeout);
        }
        hooks.insert(
            (*event).to_string(),
            json!([{ "matcher": "*", "hooks": [hook] }]),
        );
    }
    json!({
        "allowManagedHooksOnly": true,
        "allowManagedPermissionRulesOnly": true,
        "hooks": Value::Object(hooks),
        "permissions": {
            "deny": baseline_deny(dropin, bridge, home),
            "disableBypassPermissionsMode": "disable",
        },
        "sandbox": {
            "enabled": true,
            "allowUnsandboxedCommands": false,
            "failIfUnavailable": true,
        },
    })
}

/// The exact bytes to install: pretty JSON and a trailing newline.
pub fn render(settings: &Value) -> String {
    let mut s = serde_json::to_string_pretty(settings).unwrap_or_default();
    s.push('\n');
    s
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineCoverage {
    pub engine: String,
    pub covered: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FirewallStatus {
    /// `unsupported` · `off` · `enforced` · `drifted` · `unsafe`
    ///
    /// `unsafe` = files are there but someone other than the administrator
    /// can change them (or Claude Code cannot read them, which makes it
    /// start without the policy). `drifted` = safe to trust, but not what
    /// this version of the console would install, or a drop-in that sorts
    /// after it sets one of the locks to something else (or cannot be
    /// read). `enforced` = installed and intact on disk; whether Claude
    /// Code applies the file tier at all (no server-managed or MDM source
    /// above it) is not checked — the Claude note says how to confirm.
    pub state: String,
    /// Why, in sentences a person can act on. Empty when `enforced` or `off`.
    pub problems: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dropin_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bridge_path: Option<String>,
    /// What the console would install, and its hash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_sha256: Option<String>,
    pub engines: Vec<EngineCoverage>,
}

/// Said when the drop-in checks out. Only what was verified, and where to
/// verify the rest.
const CLAUDE_INTACT_NOTE: &str = "The managed-settings drop-in is installed and intact. Claude Code applies it unless a higher-priority managed source (server-managed settings or MDM) exists; run /status in Claude Code to confirm which one is in use.";

/// The single values the drop-in locks, as JSON pointers. A drop-in that
/// sorts later replaces a scalar (arrays such as deny rules and hooks are
/// merged, not replaced), so these are what a later file can undo.
const LOCKS: &[&str] = &[
    "/allowManagedHooksOnly",
    "/allowManagedPermissionRulesOnly",
    "/permissions/disableBypassPermissionsMode",
    "/sandbox/enabled",
    "/sandbox/allowUnsandboxedCommands",
    "/sandbox/failIfUnavailable",
];

/// Drop-ins in the same directory that sort after ours and undo one of the
/// [`LOCKS`], or that cannot be read or parsed (then what they set is
/// unknown, which is not "nothing").
fn later_dropin_problems(dropin: &Path, expected: &str) -> Vec<String> {
    let (Some(dir), Some(own)) = (dropin.parent(), dropin.file_name()) else {
        return Vec::new();
    };
    let own = own.to_string_lossy().to_string();
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            return vec![format!(
                "{}: {e}: cannot tell whether another drop-in overrides this one",
                dir.display()
            )]
        }
    };
    let mut later: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.ends_with(".json") && name > own {
                    later.push(name);
                }
            }
            Err(e) => out.push(format!(
                "{}: {e}: cannot tell whether another drop-in overrides this one",
                dir.display()
            )),
        }
    }
    later.sort();
    let ours: Value = serde_json::from_str(expected).unwrap_or(Value::Null);
    for name in later {
        let path = dir.join(&name);
        let theirs: Value = match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(v) => v,
                Err(e) => {
                    out.push(format!(
                        "{name} sorts after {own} and is not valid JSON ({e}): what it overrides is unknown"
                    ));
                    continue;
                }
            },
            Err(e) => {
                out.push(format!(
                    "{name} sorts after {own} and cannot be read ({e}): what it overrides is unknown"
                ));
                continue;
            }
        };
        if !theirs.is_object() {
            out.push(format!(
                "{name} sorts after {own} and is not a JSON object: what it overrides is unknown"
            ));
            continue;
        }
        // A parent replaced by something that is not an object takes every
        // lock under it along.
        for parent in ["permissions", "sandbox"] {
            if theirs.get(parent).is_some_and(|v| !v.is_object()) {
                out.push(format!(
                    "{name} sorts after {own} and replaces `{parent}` with something that is not an object"
                ));
            }
        }
        for lock in LOCKS {
            let Some(value) = theirs.pointer(lock) else {
                continue;
            };
            if Some(value) != ours.pointer(lock) {
                out.push(format!(
                    "{name} sorts after {own} and sets `{}` to {value}",
                    lock[1..].replace('/', ".")
                ));
            }
        }
    }
    out
}

fn engines(claude_covered: bool) -> Vec<EngineCoverage> {
    vec![
        EngineCoverage {
            engine: "claude".into(),
            covered: claude_covered,
            note: if claude_covered {
                CLAUDE_INTACT_NOTE.into()
            } else {
                "Not enforced.".into()
            },
        },
        EngineCoverage {
            engine: "codex".into(),
            covered: false,
            note: "Not supported: firewall mode writes no Codex policy. Codex sessions run with the hooks and rules in your home.".into(),
        },
        EngineCoverage {
            engine: "opencode".into(),
            covered: false,
            note: "Not supported: OpenCode has no sandbox and no managed tier.".into(),
        },
    ]
}

fn unsupported(reason: String) -> FirewallStatus {
    FirewallStatus {
        state: "unsupported".into(),
        problems: vec![reason],
        dropin_path: None,
        bridge_path: None,
        expected: None,
        expected_sha256: None,
        engines: engines(false),
    }
}

/// Symlinks one path may go through before the walk gives up (the kernel's
/// own limit is 40).
#[cfg(unix)]
const MAX_SYMLINK_HOPS: usize = 40;

/// Can anyone but `admin_uid` change `path` — by writing it, or by
/// replacing it through a directory between it and `anchor`? Also rejects
/// a symlink at `path` itself (its target is a second thing to trust).
///
/// The walk follows the path the way the kernel resolves it, one component
/// at a time: a symlinked directory on the way is allowed (some distros
/// link `/opt`), but the link must belong to the administrator and every
/// directory that leads to the link *and* to its target is audited. The
/// lexical parent of a link says nothing about who can replace what the
/// link points at.
#[cfg(unix)]
fn ownership_problems(path: &Path, anchor: &Path, admin_uid: u32) -> Vec<String> {
    use std::collections::VecDeque;
    use std::ffi::OsString;
    use std::os::unix::fs::MetadataExt;
    use std::path::Component;

    let mut out = Vec::new();
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => {
            out.push(format!("{} is a symlink", path.display()));
        }
        Ok(_) => {}
        Err(e) => {
            out.push(format!("{}: {e}", path.display()));
            return out;
        }
    }
    // The resolved names are compared against the anchor, so resolve it too.
    let anchor = std::fs::canonicalize(anchor).unwrap_or_else(|_| anchor.to_path_buf());
    let audit = |p: &Path, m: &std::fs::Metadata, out: &mut Vec<String>| {
        if !p.starts_with(&anchor) {
            return;
        }
        if m.uid() != admin_uid {
            out.push(format!(
                "{} is owned by uid {}, not the administrator",
                p.display(),
                m.uid()
            ));
        }
        // A symlink's own mode bits mean nothing; its owner and the
        // directory that holds it do.
        if !m.file_type().is_symlink() && m.mode() & 0o022 != 0 {
            out.push(format!(
                "{} is writable by its group or by everyone",
                p.display()
            ));
        }
    };

    let parts = |p: &Path| -> Vec<Option<OsString>> {
        // `None` = the root, `Some("..")` = up, `Some(name)` = down.
        p.components()
            .filter_map(|c| match c {
                Component::RootDir => Some(None),
                Component::ParentDir => Some(Some(OsString::from(".."))),
                Component::Normal(n) => Some(Some(n.to_os_string())),
                Component::CurDir | Component::Prefix(_) => None,
            })
            .collect()
    };
    let mut pending: VecDeque<Option<OsString>> = parts(path).into();
    let mut cur = PathBuf::new();
    let mut hops = 0usize;
    while let Some(part) = pending.pop_front() {
        let name = match part {
            None => {
                cur = PathBuf::from("/");
                if let Ok(m) = std::fs::symlink_metadata(&cur) {
                    audit(&cur, &m, &mut out);
                }
                continue;
            }
            Some(n) if n == ".." => {
                cur.pop();
                continue;
            }
            Some(n) => n,
        };
        let next = cur.join(&name);
        let meta = match std::fs::symlink_metadata(&next) {
            Ok(m) => m,
            Err(e) => {
                out.push(format!("{}: {e}", next.display()));
                return out;
            }
        };
        audit(&next, &meta, &mut out);
        if !meta.file_type().is_symlink() {
            cur = next;
            continue;
        }
        hops += 1;
        if hops > MAX_SYMLINK_HOPS {
            out.push(format!("{} goes through too many symlinks", path.display()));
            return out;
        }
        match std::fs::read_link(&next) {
            // Relative targets resolve from the directory holding the link
            // (`cur`); an absolute one restarts at the root.
            Ok(target) => {
                for p in parts(&target).into_iter().rev() {
                    pending.push_front(p);
                }
            }
            Err(e) => {
                out.push(format!("{}: {e}", next.display()));
                return out;
            }
        }
    }
    out
}

#[cfg(not(unix))]
fn ownership_problems(_path: &Path, _anchor: &Path, _admin_uid: u32) -> Vec<String> {
    Vec::new()
}

#[cfg(unix)]
fn world_readable(path: &Path, want_exec: bool) -> bool {
    use std::os::unix::fs::MetadataExt;
    let need = if want_exec { 0o005 } else { 0o004 };
    std::fs::metadata(path).is_ok_and(|m| m.mode() & need == need)
}

#[cfg(not(unix))]
fn world_readable(_path: &Path, _want_exec: bool) -> bool {
    true
}

/// What is installed, against what should be. `anchor` is where the
/// ownership walk stops (`/` in production) and `admin_uid` who may own the
/// files (0); both are parameters so a test can use a temp dir it owns.
pub fn inspect(
    dropin: &Path,
    bridge: &Path,
    expected: &str,
    bundled_bridge: Option<&Path>,
    anchor: &Path,
    admin_uid: u32,
) -> FirewallStatus {
    let mut status = FirewallStatus {
        state: "off".into(),
        problems: Vec::new(),
        dropin_path: Some(dropin.to_string_lossy().to_string()),
        bridge_path: Some(bridge.to_string_lossy().to_string()),
        expected: Some(expected.to_string()),
        expected_sha256: Some(sha256_hex(expected.as_bytes())),
        engines: engines(false),
    };
    if std::fs::symlink_metadata(dropin).is_err() {
        return status;
    }

    let mut unsafe_problems = ownership_problems(dropin, anchor, admin_uid);
    if !world_readable(dropin, false) {
        unsafe_problems.push(format!(
            "{} is not readable by every user: Claude Code starts without a policy it cannot read",
            dropin.display()
        ));
    }
    if std::fs::symlink_metadata(bridge).is_ok() {
        unsafe_problems.extend(ownership_problems(bridge, anchor, admin_uid));
        if !world_readable(bridge, true) {
            unsafe_problems.push(format!(
                "{} is not executable by every user",
                bridge.display()
            ));
        }
    }
    if !unsafe_problems.is_empty() {
        status.state = "unsafe".into();
        status.problems = unsafe_problems;
        return status;
    }

    let mut drift = Vec::new();
    match std::fs::read(dropin) {
        Ok(bytes) if bytes == expected.as_bytes() => {}
        Ok(_) => drift.push(format!(
            "{} is not what this version of Agent Console installs",
            dropin.display()
        )),
        Err(e) => drift.push(format!("{}: {e}", dropin.display())),
    }
    drift.extend(later_dropin_problems(dropin, expected));
    match std::fs::read(bridge) {
        Err(_) => drift.push(format!(
            "{} is missing: every approval would be denied",
            bridge.display()
        )),
        Ok(installed) => {
            // No bundled sidecar (a dev run) ⇒ nothing to compare against.
            if let Some(bundled) = bundled_bridge.and_then(|p| std::fs::read(p).ok()) {
                if sha256_hex(&installed) != sha256_hex(&bundled) {
                    drift.push(format!(
                        "{} is from another version of Agent Console",
                        bridge.display()
                    ));
                }
            }
        }
    }
    if drift.is_empty() {
        status.state = "enforced".into();
        status.engines = engines(true);
    } else {
        status.state = "drifted".into();
        status.problems = drift;
    }
    status
}

/// Firewall mode on this machine, for the installed Claude Code.
pub fn status() -> FirewallStatus {
    let Some((dropin, bridge)) = locations() else {
        return unsupported(
            "Firewall mode needs Claude Code's sandbox, which runs on Linux and macOS only.".into(),
        );
    };
    let Some(version) = hooks_service::detect_claude_version() else {
        return unsupported("Could not run `claude --version`.".into());
    };
    if version < MIN_CLAUDE_FIREWALL_VERSION {
        let (a, b, c) = MIN_CLAUDE_FIREWALL_VERSION;
        return unsupported(format!(
            "Claude Code {}.{}.{} lets an action through when a hook fails; firewall mode needs {a}.{b}.{c} or newer.",
            version.0, version.1, version.2
        ));
    }
    let home = dirs::home_dir();
    let expected = render(&dropin_settings(version, &dropin, &bridge, home.as_deref()));
    let bundled = hooks_service::bundled_bridge();
    inspect(
        &dropin,
        &bridge,
        &expected,
        bundled.as_deref(),
        Path::new("/"),
        0,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let d = std::env::temp_dir().join(format!("ac-firewall-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn settings() -> Value {
        dropin_settings(
            (2, 1, 330),
            Path::new("/etc/claude-code/managed-settings.d/50-agent-console.json"),
            Path::new("/opt/agent-console/hook-bridge"),
            Some(Path::new("/home/u")),
        )
    }

    #[test]
    fn the_dropin_locks_hooks_rules_bypass_and_sandbox() {
        let s = settings();
        assert_eq!(s["allowManagedHooksOnly"], true);
        assert_eq!(s["allowManagedPermissionRulesOnly"], true);
        assert_eq!(s["permissions"]["disableBypassPermissionsMode"], "disable");
        assert_eq!(s["sandbox"]["enabled"], true);
        assert_eq!(s["sandbox"]["allowUnsandboxedCommands"], false);
        assert_eq!(s["sandbox"]["failIfUnavailable"], true);
    }

    #[test]
    fn the_guard_and_the_approval_hook_block_on_failure_and_every_hook_is_the_root_owned_bridge() {
        let s = settings();
        let hooks = s["hooks"].as_object().unwrap();
        for (event, entries) in hooks {
            let hook = &entries[0]["hooks"][0];
            assert_eq!(entries[0]["matcher"], "*");
            let command = hook["command"].as_str().unwrap();
            assert!(
                command.starts_with("\"/opt/agent-console/hook-bridge\" "),
                "{event}"
            );
            match event.as_str() {
                // Every tool, before it runs: the guard, never the legacy
                // approvals bridge (which would answer in PermissionRequest's place).
                "PreToolUse" => {
                    assert_eq!(command, "\"/opt/agent-console/hook-bridge\" guard");
                    assert_eq!(hook["onFailure"], "block");
                    assert_eq!(hook["timeout"], 10);
                }
                "PermissionRequest" => {
                    assert_eq!(
                        command,
                        "\"/opt/agent-console/hook-bridge\" permissionrequest"
                    );
                    assert_eq!(hook["onFailure"], "block");
                }
                _ => assert!(hook.get("onFailure").is_none(), "{event} only records"),
            }
        }
        assert!(hooks.contains_key("PreToolUse"));
        assert!(hooks.contains_key("PermissionRequest"));
        assert!(hooks.contains_key("PostToolUse"));
    }

    #[test]
    fn the_console_state_and_the_managed_tier_are_denied_to_editing_tools() {
        let deny: Vec<String> = settings()["permissions"]["deny"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert!(
            deny.contains(&"Edit(//etc/claude-code/**)".to_string()),
            "{deny:?}"
        );
        assert!(
            deny.contains(&"Edit(//opt/agent-console/**)".to_string()),
            "{deny:?}"
        );
        assert!(deny
            .iter()
            .all(|r| r.starts_with("Edit(") && r.ends_with("/**)")));
        assert_eq!(
            rule_path(
                Path::new("/home/u/.local/share/agent-console"),
                Some(Path::new("/home/u"))
            ),
            "~/.local/share/agent-console"
        );
    }

    #[test]
    fn an_event_the_cli_does_not_know_is_left_out() {
        let old = dropin_settings(
            (2, 0, 0),
            Path::new("/etc/x/d/50.json"),
            Path::new("/opt/x/hook-bridge"),
            None,
        );
        let hooks = old["hooks"].as_object().unwrap();
        assert!(hooks.contains_key("Stop"));
        assert!(!hooks.contains_key("PermissionRequest"));
    }

    #[cfg(unix)]
    #[test]
    fn inspect_tells_off_enforced_drifted_and_unsafe_apart() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = temp();
        let me = std::fs::metadata(&root).unwrap().uid();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
        let dir = root.join("managed-settings.d");
        let opt = root.join("opt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&opt).unwrap();
        for d in [&dir, &opt] {
            std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let dropin = dir.join(DROPIN_NAME);
        let bridge = opt.join("hook-bridge");
        let bundled = root.join("bundled-bridge");
        std::fs::write(&bundled, b"bridge v2").unwrap();
        let expected = render(&settings());
        let look = |uid| inspect(&dropin, &bridge, &expected, Some(&bundled), &root, uid);

        assert_eq!(look(me).state, "off");

        std::fs::write(&dropin, &expected).unwrap();
        std::fs::set_permissions(&dropin, std::fs::Permissions::from_mode(0o644)).unwrap();
        let s = look(me);
        assert_eq!(s.state, "drifted", "{:?}", s.problems);
        assert!(s.problems[0].contains("missing"));

        std::fs::write(&bridge, b"bridge v2").unwrap();
        std::fs::set_permissions(&bridge, std::fs::Permissions::from_mode(0o755)).unwrap();
        let s = look(me);
        assert_eq!(s.state, "enforced", "{:?}", s.problems);
        assert!(s.engines.iter().any(|e| e.engine == "claude" && e.covered));
        assert!(s.engines.iter().all(|e| e.engine == "claude" || !e.covered));

        // The same files owned by someone who is not the administrator.
        let s = look(me.wrapping_add(1));
        assert_eq!(s.state, "unsafe");
        assert!(s.engines.iter().all(|e| !e.covered));

        // An old bridge after an update of the console.
        std::fs::write(&bridge, b"bridge v1").unwrap();
        assert_eq!(look(me).state, "drifted");
        std::fs::write(&bridge, b"bridge v2").unwrap();

        // One byte of the policy changed.
        std::fs::write(&dropin, expected.replace("\"disable\"", "\"allow\"")).unwrap();
        assert_eq!(look(me).state, "drifted");
        std::fs::write(&dropin, &expected).unwrap();

        // A directory on the way that others can write: the file can be swapped.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(look(me).state, "unsafe");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        // Unreadable by others: Claude Code would start without it.
        std::fs::set_permissions(&dropin, std::fs::Permissions::from_mode(0o600)).unwrap();
        let s = look(me);
        assert_eq!(s.state, "unsafe");
        assert!(s.problems.iter().any(|p| p.contains("not readable")));
        std::fs::set_permissions(&dropin, std::fs::Permissions::from_mode(0o644)).unwrap();

        // A symlink in place of the drop-in.
        let real = root.join("elsewhere.json");
        std::fs::write(&real, &expected).unwrap();
        std::fs::remove_file(&dropin).unwrap();
        std::os::unix::fs::symlink(&real, &dropin).unwrap();
        assert_eq!(look(me).state, "unsafe");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A drop-in that sorts later replaces single values: ours being
    /// byte-exact says nothing if `90-org.json` turns the sandbox off.
    #[cfg(unix)]
    #[test]
    fn a_later_dropin_that_undoes_a_lock_is_not_enforced() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = temp();
        let me = std::fs::metadata(&root).unwrap().uid();
        let mode = |p: &Path, m: u32| {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        };
        mode(&root, 0o755);
        let dir = root.join("managed-settings.d");
        let opt = root.join("opt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&opt).unwrap();
        mode(&dir, 0o755);
        mode(&opt, 0o755);
        let dropin = dir.join(DROPIN_NAME);
        let bridge = opt.join("hook-bridge");
        let expected = render(&settings());
        std::fs::write(&dropin, &expected).unwrap();
        mode(&dropin, 0o644);
        std::fs::write(&bridge, b"bridge").unwrap();
        mode(&bridge, 0o755);
        let look = || inspect(&dropin, &bridge, &expected, None, &root, me);
        let org = dir.join("90-org.json");
        let put = |body: &str| {
            std::fs::write(&org, body).unwrap();
            mode(&org, 0o644);
        };
        assert_eq!(look().state, "enforced");

        put(r#"{"sandbox":{"enabled":false}}"#);
        let s = look();
        assert_eq!(s.state, "drifted", "{:?}", s.problems);
        assert!(s.engines.iter().all(|e| !e.covered));
        assert!(
            s.problems
                .iter()
                .any(|p| p.contains("90-org.json") && p.contains("sandbox.enabled")),
            "{:?}",
            s.problems
        );

        put(
            r#"{"permissions":{"disableBypassPermissionsMode":"allow"},"allowManagedHooksOnly":false}"#,
        );
        let s = look();
        assert_eq!(s.state, "drifted");
        assert_eq!(s.problems.len(), 2, "{:?}", s.problems);

        // Unrelated keys, or the same values: nothing is undone.
        put(r#"{"env":{"FOO":"1"},"permissions":{"deny":["Read(//secrets/**)"]}}"#);
        let s = look();
        assert_eq!(s.state, "enforced", "{:?}", s.problems);
        put(
            r#"{"sandbox":{"enabled":true,"failIfUnavailable":true},"allowManagedHooksOnly":true}"#,
        );
        let s = look();
        assert_eq!(s.state, "enforced", "{:?}", s.problems);
        let note = &s
            .engines
            .iter()
            .find(|e| e.engine == "claude")
            .unwrap()
            .note;
        assert!(note.contains("/status") && note.contains("higher-priority"));

        // What cannot be parsed or read is reported, not skipped.
        put("{ not json");
        let s = look();
        assert_eq!(s.state, "drifted");
        assert!(s.problems[0].contains("90-org.json"), "{:?}", s.problems);
        put(r#"{"sandbox":false}"#);
        assert_eq!(look().state, "drifted");
        put("[]");
        assert_eq!(look().state, "drifted");
        std::fs::remove_file(&org).unwrap();
        std::fs::create_dir(&org).unwrap();
        let s = look();
        assert_eq!(s.state, "drifted");
        assert!(s.problems[0].contains("cannot be read"), "{:?}", s.problems);
        std::fs::remove_dir(&org).unwrap();

        // A drop-in that sorts before ours cannot replace our values, and a
        // file that is not `.json` is not a drop-in.
        std::fs::write(dir.join("10-org.json"), r#"{"sandbox":{"enabled":false}}"#).unwrap();
        std::fs::write(
            dir.join("90-org.json.bak"),
            r#"{"sandbox":{"enabled":false}}"#,
        )
        .unwrap();
        let s = look();
        assert_eq!(s.state, "enforced", "{:?}", s.problems);

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The bridge reached through a symlinked directory: the directories on
    /// the way to the link's *target* decide who can swap the file.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_directory_is_audited_along_its_target() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = temp();
        let me = std::fs::metadata(&root).unwrap().uid();
        let mode = |p: &Path, m: u32| {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        };
        mode(&root, 0o755);
        let dir = root.join("managed-settings.d");
        let outside = root.join("outside");
        let target = outside.join("target");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        for d in [&dir, &outside, &target] {
            mode(d, 0o755);
        }
        let link = root.join("opt-link");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let dropin = dir.join(DROPIN_NAME);
        let bridge = link.join("hook-bridge");
        let bundled = root.join("bundled-bridge");
        std::fs::write(&bundled, b"bridge v2").unwrap();
        let expected = render(&settings());
        std::fs::write(&dropin, &expected).unwrap();
        mode(&dropin, 0o644);
        std::fs::write(&bridge, b"bridge v2").unwrap();
        mode(&bridge, 0o755);
        let look = || inspect(&dropin, &bridge, &expected, Some(&bundled), &root, me);

        // A linked directory is not a problem by itself (some distros link /opt).
        let s = look();
        assert_eq!(s.state, "enforced", "{:?}", s.problems);

        // Anyone can rename `target` away and put their own in its place.
        mode(&outside, 0o777);
        let s = look();
        assert_eq!(s.state, "unsafe", "{:?}", s.problems);
        assert!(
            s.problems.iter().any(|p| p.contains("outside")),
            "{:?}",
            s.problems
        );
        mode(&outside, 0o755);

        // The link itself sits in a directory others can write: it can be
        // pointed somewhere else.
        let loose = root.join("loose");
        std::fs::create_dir_all(&loose).unwrap();
        mode(&loose, 0o777);
        let link2 = loose.join("opt-link");
        std::os::unix::fs::symlink(&target, &link2).unwrap();
        let bridge2 = link2.join("hook-bridge");
        let s = inspect(&dropin, &bridge2, &expected, Some(&bundled), &root, me);
        assert_eq!(s.state, "unsafe", "{:?}", s.problems);

        let _ = std::fs::remove_dir_all(&root);
    }
}
