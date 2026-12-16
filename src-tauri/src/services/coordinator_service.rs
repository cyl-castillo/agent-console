//! The project's coordinator: an ordinary CLI session in the terminal, on
//! the engine the human already uses, that can see the rest of the
//! project's work through the console's MCP server — under its own name.
//!
//! What it may do is decided here and enforced on the server, not in a
//! prompt: its identity ([`CALLER`]) is confined to [`TOOLS`], a read-and-
//! navigate subset of `console_mcp::TOOL_NAMES`. It reads the console's
//! state, the sessions and what each one did, the memory and the ledger; it
//! cannot open a session, type into one, review or decline. Starting work
//! stays the human's gesture. Every tool call lands in the ledger under
//! `agent:project-coordinator`.
//!
//! The session reaches the server through a config file this module writes
//! in the console's data dir. The terminal only ever types a constant: the
//! file's path travels in the PTY's environment ([`MCP_ENV`]), never in the
//! command line, so no path of the machine is interpolated into a shell.
//!
//! Engine parity: Claude only (`--mcp-config <file>`). Codex takes MCP
//! servers as inline `-c` overrides and OpenCode from its own config; neither
//! has a launch flag that reads a file, so the chooser says the option is not
//! available for them instead of offering it.

use std::path::{Path, PathBuf};

use serde_json::json;

use crate::error::{AppError, AppResult};
use crate::services::persistence;

/// The identity the coordinator acts under. Reserved: the console server
/// confines any caller with this name to [`TOOLS`], so claiming it from
/// outside can only narrow what an agent may do.
pub const CALLER: &str = "project-coordinator";

/// The coordinator's tools. Lockstep with `COORDINATOR_TOOLS` in hook-bridge
/// (what it is shown); this list is what the app accepts.
pub const TOOLS: &[&str] = &[
    "console_state",
    "list_actions",
    "invoke_action",
    "list_sessions",
    "session_events",
    "memory_search",
    "ledger_verify",
    "verification_status",
];

/// The PTY environment variable that holds the config file's path.
/// Lockstep with `COORDINATOR_MCP_ENV` in `src/agents/profiles.ts`.
pub const MCP_ENV: &str = "AGENT_CONSOLE_COORDINATOR_MCP";

/// The server's name in the engine's config: its tools show up as
/// `mcp__agent_console__<tool>`.
const SERVER_NAME: &str = "agent_console";

/// Whether `caller` may call `tool`: everyone but the coordinator is
/// governed by the server's other rules; the coordinator only by [`TOOLS`].
pub fn tool_allowed(caller: &str, tool: &str) -> bool {
    caller != CALLER || TOOLS.contains(&tool)
}

/// The config document a coordinator session loads: one server, the
/// console's, as the hook-bridge sidecar under the coordinator's name.
pub fn config_json(bridge: &Path, project_root: &str) -> String {
    json!({
        "mcpServers": {
            SERVER_NAME: {
                "command": bridge.to_string_lossy(),
                "args": ["console-mcp", "--project", project_root, "--caller", CALLER],
            }
        }
    })
    .to_string()
}

fn config_dir() -> AppResult<PathBuf> {
    let dir = dirs::data_local_dir()
        .ok_or_else(|| AppError::Other("no data_local dir".into()))?
        .join("agent-console")
        .join("coordinator");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Write (or refresh) the project's coordinator config and return its path.
/// One file per project, named by the project's stable key; written through
/// a temp file and a rename, so a session never reads half of it.
pub fn prepare(bridge: &Path, project_root: &str) -> AppResult<PathBuf> {
    let key = persistence::project_file_key(project_root);
    let name = format!("{}.json", key.trim_end_matches(".jsonl"));
    let path = config_dir()?.join(name);
    persistence::write_atomic(&path, config_json(bridge, project_root).as_bytes())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::{assistant_service, console_mcp};

    #[test]
    fn the_coordinator_is_confined_to_its_tools_and_nobody_else_is() {
        for tool in console_mcp::TOOL_NAMES {
            assert!(tool_allowed("some-agent", tool));
        }
        for tool in ["send_prompt", "new_session", "decline", "request_review"] {
            assert!(!tool_allowed(CALLER, tool), "{tool} must stay out");
        }
        for tool in TOOLS {
            assert!(tool_allowed(CALLER, tool));
            assert!(
                console_mcp::TOOL_NAMES.contains(tool),
                "{tool} is not a console tool"
            );
        }
        // Two reserved names, two lists: neither opens the other's door.
        assert_ne!(CALLER, assistant_service::CALLER);
    }

    #[test]
    fn the_config_names_the_bridge_the_project_and_the_coordinator() {
        let doc: serde_json::Value = serde_json::from_str(&config_json(
            Path::new("/opt/Agent Console/hook-bridge"),
            "/home/u/my \"proj\"",
        ))
        .unwrap();
        let server = &doc["mcpServers"]["agent_console"];
        assert_eq!(server["command"], "/opt/Agent Console/hook-bridge");
        assert_eq!(
            server["args"],
            json!([
                "console-mcp",
                "--project",
                "/home/u/my \"proj\"",
                "--caller",
                "project-coordinator"
            ])
        );
    }

    /// One fn: the data dir is process-wide state.
    #[test]
    fn prepare_writes_one_file_per_project_and_refreshes_it() {
        let _env = crate::test_support::lock_env();
        let tmp = std::env::temp_dir().join(format!("ac-coordinator-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::set_var("XDG_DATA_HOME", &tmp);
        let a = prepare(Path::new("/bin/bridge-1"), "/home/u/a").unwrap();
        let b = prepare(Path::new("/bin/bridge-1"), "/home/u/b").unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with(&tmp));
        assert_eq!(a.extension().and_then(|e| e.to_str()), Some("json"));
        let again = prepare(Path::new("/bin/bridge-2"), "/home/u/a").unwrap();
        assert_eq!(a, again);
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&a).unwrap()).unwrap();
        assert_eq!(
            doc["mcpServers"]["agent_console"]["command"],
            "/bin/bridge-2"
        );
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
