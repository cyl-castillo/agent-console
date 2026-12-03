//! U4b: what an agent session delegated or left running — its subagents and
//! its background commands — read from the CLI's own transcript.
//!
//! Read-only, presentation only: the ledger stays the truth about what a
//! turn did. Claude only. Verified on Claude 2.1.334 with a real session
//! (`fixtures/transcripts/claude-2.1.334-agent-and-background.jsonl`):
//!
//! - a subagent is an `Agent` tool call. Its result carries `toolUseResult`:
//!   `status: "async_launched"` with an `agentId` when it runs in the
//!   background, or the finished run when it ran in the foreground;
//! - a background command is a `Bash` call with `run_in_background: true`;
//!   its result carries `backgroundTaskId`;
//! - either one ending is a `queue-operation` line whose content is a
//!   `<task-notification>` naming the tool call, with a `<status>`;
//! - `TaskStop` on a task id stops it.
//!
//! The same CLI has no task-list tool (no `TodoWrite`, no `TaskCreate`), and
//! Codex 0.173.0 has no `update_plan`: there is no agent to-do list to read,
//! from either. That is said in the UI, not papered over here.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::services::redact::redact_secrets;
use crate::services::rewind_service::{is_safe_session_id, locate_transcript};
use crate::services::transcript_service::iso_to_ms;

/// The most recent tasks kept: a long session can delegate hundreds of times
/// and the tab is a glance, not an archive.
pub const TASKS_CAP: usize = 200;
/// Titles and details are model- or command-derived text: bounded.
const TITLE_MAX: usize = 160;
const DETAIL_MAX: usize = 240;
/// A line longer than this is skipped without being held in memory (pasted
/// files, base64 images): nothing this reader looks for is that long.
const LINE_MAX: usize = 4 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTask {
    /// The tool call that started it (unique within the transcript).
    pub id: String,
    /// `subagent` or `command`.
    pub kind: &'static str,
    /// What the agent called it (the tool call's `description`).
    pub title: String,
    /// Subagent: its type. Command: the command line, secrets redacted.
    pub detail: String,
    /// `open` (no end recorded), `completed`, `failed`, `stopped`, or the
    /// CLI's own word when it is none of these.
    pub status: String,
    /// It was launched to run while the agent carried on.
    pub background: bool,
    pub started_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_ms: Option<i64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTasks {
    /// False when this engine's transcript is not read for tasks.
    pub supported: bool,
    /// Oldest first, the last `TASKS_CAP`.
    pub tasks: Vec<SessionTask>,
    /// Older tasks were dropped to fit the cap.
    pub truncated: bool,
}

impl SessionTasks {
    fn unsupported() -> Self {
        Self {
            supported: false,
            tasks: Vec::new(),
            truncated: false,
        }
    }
}

/// The tasks of one agent session. An engine other than Claude answers
/// `supported: false`; a Claude session with no transcript yet answers an
/// empty list.
pub fn for_session(engine: &str, session_id: &str) -> AppResult<SessionTasks> {
    if engine != "claude" {
        return Ok(SessionTasks::unsupported());
    }
    if !is_safe_session_id(session_id) {
        return Err(AppError::Other(format!("unsafe session id: {session_id}")));
    }
    match locate_transcript(session_id) {
        Ok(path) => read_file(&path),
        Err(_) => Ok(SessionTasks {
            supported: true,
            tasks: Vec::new(),
            truncated: false,
        }),
    }
}

fn read_file(path: &Path) -> AppResult<SessionTasks> {
    read_lines(BufReader::new(File::open(path)?), LINE_MAX)
}

/// Feed every line of `reader` no longer than `line_max` bytes to a reducer.
/// A longer line is never held in memory: it is read up to the limit and the
/// rest is consumed from the reader's own buffer until its newline.
fn read_lines<R: BufRead>(mut reader: R, line_max: usize) -> AppResult<SessionTasks> {
    let mut reducer = Reducer::default();
    let mut buf: Vec<u8> = Vec::new();
    loop {
        buf.clear();
        // Bytes, not `lines()`: a transcript line that is not UTF-8 must not
        // end the read.
        let read = (&mut reader)
            .take(line_max as u64 + 1)
            .read_until(b'\n', &mut buf)?;
        if read == 0 {
            break;
        }
        if buf.last() != Some(&b'\n') && buf.len() > line_max {
            skip_to_newline(&mut reader)?;
            continue;
        }
        let Ok(line) = std::str::from_utf8(&buf) else {
            continue;
        };
        reducer.feed(line);
    }
    Ok(reducer.finish())
}

/// Discard the rest of the current line without buffering it.
fn skip_to_newline<R: BufRead>(reader: &mut R) -> std::io::Result<()> {
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            return Ok(());
        }
        match chunk.iter().position(|b| *b == b'\n') {
            Some(i) => {
                reader.consume(i + 1);
                return Ok(());
            }
            None => {
                let n = chunk.len();
                reader.consume(n);
            }
        }
    }
}

#[derive(Default)]
struct Reducer {
    tasks: Vec<SessionTask>,
    /// tool_use id -> index in `tasks`.
    by_call: HashMap<String, usize>,
    /// The CLI's task id (agent id, background task id) -> index.
    by_task: HashMap<String, usize>,
    /// `TaskStop` tool_use id -> the task id it names.
    stops: HashMap<String, String>,
}

impl Reducer {
    /// One transcript line. Cheap test first: almost every line is prose or
    /// an ordinary tool call and is never parsed.
    fn feed(&mut self, line: &str) {
        let wanted = line.contains("\"Agent\"")
            || line.contains("run_in_background")
            || line.contains("task-notification")
            || line.contains("\"TaskStop\"")
            || (line.contains("tool_result")
                && (self.by_call.keys().any(|id| line.contains(id.as_str()))
                    || self.stops.keys().any(|id| line.contains(id.as_str()))));
        if !wanted {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return;
        };
        // A subagent's own lines are not this session's tasks.
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            return;
        }
        let ts = v
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(iso_to_ms)
            .unwrap_or(0);
        match v.get("type").and_then(Value::as_str) {
            Some("assistant") => self.on_assistant(&v, ts),
            Some("user") => self.on_user(&v, ts),
            Some("queue-operation")
                if v.get("operation").and_then(Value::as_str) == Some("enqueue") =>
            {
                if let Some(text) = v.get("content").and_then(Value::as_str) {
                    self.on_notification(text, ts);
                }
            }
            _ => {}
        }
    }

    fn on_assistant(&mut self, v: &Value, ts: i64) {
        let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) else {
            return;
        };
        for b in blocks {
            if b.get("type").and_then(Value::as_str) != Some("tool_use") {
                continue;
            }
            let (Some(id), Some(name)) = (
                b.get("id").and_then(Value::as_str),
                b.get("name").and_then(Value::as_str),
            ) else {
                continue;
            };
            let input = b.get("input").unwrap_or(&Value::Null);
            let text = |key: &str| input.get(key).and_then(Value::as_str).unwrap_or("");
            match name {
                "Agent" => self.start(SessionTask {
                    id: id.to_string(),
                    kind: "subagent",
                    title: bounded(text("description"), TITLE_MAX),
                    detail: bounded(text("subagent_type"), DETAIL_MAX),
                    status: "open".into(),
                    background: input.get("run_in_background").and_then(Value::as_bool)
                        == Some(true),
                    started_ms: ts,
                    ended_ms: None,
                }),
                "Bash" if input.get("run_in_background").and_then(Value::as_bool) == Some(true) => {
                    self.start(SessionTask {
                        id: id.to_string(),
                        kind: "command",
                        title: bounded(text("description"), TITLE_MAX),
                        // A command line is where a token ends up: the same
                        // rule as everything the ledger keeps.
                        detail: bounded(&redact_secrets(text("command")), DETAIL_MAX),
                        status: "open".into(),
                        background: true,
                        started_ms: ts,
                        ended_ms: None,
                    })
                }
                "TaskStop" => {
                    if let Some(task) = input.get("task_id").and_then(Value::as_str) {
                        self.stops.insert(id.to_string(), task.to_string());
                    }
                }
                _ => {}
            }
        }
    }

    fn start(&mut self, task: SessionTask) {
        if self.by_call.contains_key(&task.id) {
            return;
        }
        self.by_call.insert(task.id.clone(), self.tasks.len());
        self.tasks.push(task);
    }

    fn on_user(&mut self, v: &Value, ts: i64) {
        let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) else {
            // A plain-string user line can be the notification itself.
            if let Some(text) = v.pointer("/message/content").and_then(Value::as_str) {
                if v.pointer("/origin/kind").and_then(Value::as_str) == Some("task-notification") {
                    self.on_notification(text, ts);
                }
            }
            return;
        };
        let result = v.get("toolUseResult").unwrap_or(&Value::Null);
        for b in blocks {
            if b.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let Some(call) = b.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            let is_error = b.get("is_error").and_then(Value::as_bool) == Some(true);
            if let Some(task) = self.stops.remove(call) {
                if !is_error {
                    if let Some(&i) = self.by_task.get(&task) {
                        self.end(i, "stopped", ts);
                    }
                }
                continue;
            }
            let Some(&i) = self.by_call.get(call) else {
                continue;
            };
            if is_error {
                // Refused, interrupted or failed to launch: it never ran on.
                self.end(i, "failed", ts);
                continue;
            }
            let str_of = |key: &str| result.get(key).and_then(Value::as_str);
            match self.tasks[i].kind {
                "subagent" => {
                    if let Some(agent) = str_of("agentId") {
                        self.by_task.insert(agent.to_string(), i);
                    }
                    if str_of("status") == Some("async_launched")
                        || result.get("isAsync").and_then(Value::as_bool) == Some(true)
                    {
                        self.tasks[i].background = true;
                    } else {
                        // A foreground subagent: the result is its end.
                        let status = str_of("status").unwrap_or("completed").to_string();
                        self.end(i, &status, ts);
                    }
                }
                _ => {
                    if let Some(task) = str_of("backgroundTaskId") {
                        self.by_task.insert(task.to_string(), i);
                    }
                }
            }
        }
    }

    /// `<task-notification>`: the CLI saying a background task ended. The
    /// tags it writes first (`task-id`, `tool-use-id`, `status`) are read
    /// only from before `<summary>`, which quotes the task's description —
    /// text the model wrote.
    fn on_notification(&mut self, text: &str, ts: i64) {
        let Some(start) = text.find("<task-notification>") else {
            return;
        };
        let body = &text[start..];
        let head = &body[..body.find("<summary>").unwrap_or(body.len())];
        let Some(status) = tag(head, "status") else {
            return;
        };
        let index = tag(head, "tool-use-id")
            .and_then(|id| self.by_call.get(id).copied())
            .or_else(|| tag(head, "task-id").and_then(|id| self.by_task.get(id).copied()));
        if let Some(i) = index {
            self.end(i, status, ts);
        }
    }

    fn end(&mut self, i: usize, status: &str, ts: i64) {
        let task = &mut self.tasks[i];
        task.status = status_word(status);
        task.ended_ms = Some(ts);
    }

    fn finish(mut self) -> SessionTasks {
        let truncated = self.tasks.len() > TASKS_CAP;
        if truncated {
            self.tasks.drain(..self.tasks.len() - TASKS_CAP);
        }
        SessionTasks {
            supported: true,
            tasks: self.tasks,
            truncated,
        }
    }
}

/// The text of the first `<name>…</name>` in `s`.
fn tag<'a>(s: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let from = s.find(&open)? + open.len();
    let len = s[from..].find(&close)?;
    Some(s[from..from + len].trim())
}

/// A status as shown: the words this reader knows, or the CLI's own word if
/// it is a plain one; anything else is `ended`.
fn status_word(status: &str) -> String {
    match status {
        "completed" | "failed" | "stopped" => status.to_string(),
        "killed" | "cancelled" | "canceled" => "stopped".to_string(),
        "error" => "failed".to_string(),
        other
            if !other.is_empty()
                && other.len() <= 24
                && other.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_') =>
        {
            other.to_string()
        }
        _ => "ended".to_string(),
    }
}

/// One line, no control characters, at most `max` characters.
fn bounded(s: &str, max: usize) -> String {
    let clean: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let clean = clean.trim();
    if clean.chars().count() <= max {
        return clean.to_string();
    }
    let mut out: String = clean.chars().take(max).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn reduce(lines: &[String]) -> SessionTasks {
        let mut r = Reducer::default();
        for l in lines {
            r.feed(l);
        }
        r.finish()
    }

    /// The real transcript of a session that launched one subagent and one
    /// background command, both of which finished.
    #[test]
    fn a_real_session_yields_its_subagent_and_its_background_command() {
        let raw =
            include_str!("../../fixtures/transcripts/claude-2.1.334-agent-and-background.jsonl");
        let lines: Vec<String> = raw.lines().map(String::from).collect();
        let all = reduce(&lines);
        assert!(all.supported && !all.truncated);
        assert_eq!(all.tasks.len(), 2);
        let agent = &all.tasks[0];
        assert_eq!(agent.kind, "subagent");
        assert_eq!(agent.title, "Reply with hi");
        assert_eq!(agent.detail, "general-purpose");
        assert!(agent.background, "the CLI launched it async");
        assert_eq!(agent.status, "completed");
        assert!(agent.ended_ms.unwrap() > agent.started_ms);
        let cmd = &all.tasks[1];
        assert_eq!(cmd.kind, "command");
        assert_eq!(cmd.title, "Run sleep 25 in the background");
        assert_eq!(cmd.detail, "sleep 25");
        assert_eq!(cmd.status, "completed");
        assert!(cmd.ended_ms.unwrap() - cmd.started_ms >= 20_000);

        // Cut before the notifications: both are still open.
        let before: Vec<String> = lines
            .iter()
            .filter(|l| !l.contains("task-notification"))
            .cloned()
            .collect();
        let open = reduce(&before);
        assert_eq!(open.tasks.len(), 2);
        assert!(open
            .tasks
            .iter()
            .all(|t| t.status == "open" && t.ended_ms.is_none()));
    }

    fn tool_use(id: &str, name: &str, input: Value) -> String {
        json!({ "type": "assistant", "timestamp": "2026-12-03T10:00:00.000Z",
                "message": { "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] } })
        .to_string()
    }
    fn tool_result(id: &str, is_error: bool, result: Value) -> String {
        json!({ "type": "user", "timestamp": "2026-12-03T10:00:05.000Z", "toolUseResult": result,
                "message": { "content": [{ "type": "tool_result", "tool_use_id": id, "is_error": is_error }] } })
        .to_string()
    }
    fn notification(content: &str) -> String {
        json!({ "type": "queue-operation", "operation": "enqueue",
                "timestamp": "2026-12-03T10:01:00.000Z", "content": content })
        .to_string()
    }

    #[test]
    fn a_foreground_subagent_ends_with_its_result_and_a_refused_one_failed() {
        let done = reduce(&[
            tool_use(
                "toolu_a",
                "Agent",
                json!({ "description": "Look", "subagent_type": "Explore" }),
            ),
            tool_result(
                "toolu_a",
                false,
                json!({ "status": "completed", "agentId": "a1" }),
            ),
        ]);
        assert_eq!(done.tasks[0].status, "completed");
        assert!(!done.tasks[0].background);
        let refused = reduce(&[
            tool_use("toolu_b", "Agent", json!({ "description": "Look" })),
            tool_result("toolu_b", true, Value::Null),
        ]);
        assert_eq!(refused.tasks[0].status, "failed");
    }

    #[test]
    fn only_background_shell_commands_are_tasks_and_their_secrets_are_redacted() {
        let out = reduce(&[
            tool_use(
                "toolu_1",
                "Bash",
                json!({ "command": "ls", "description": "List" }),
            ),
            tool_use(
                "toolu_2",
                "Bash",
                json!({ "command": "curl -H 'Authorization: Bearer sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' https://x",
                        "description": "Fetch\nit", "run_in_background": true }),
            ),
        ]);
        assert_eq!(out.tasks.len(), 1);
        assert_eq!(
            out.tasks[0].title, "Fetch it",
            "control characters never reach the UI"
        );
        assert!(
            !out.tasks[0].detail.contains("sk-ant-api03"),
            "{}",
            out.tasks[0].detail
        );
    }

    #[test]
    fn a_stop_and_a_failure_are_told_apart_and_a_forged_status_is_not_read() {
        let bg = |id: &str| {
            tool_use(
                id,
                "Bash",
                json!({ "command": "sleep 9", "run_in_background": true }),
            )
        };
        let out = reduce(&[
            bg("toolu_1"),
            tool_result("toolu_1", false, json!({ "backgroundTaskId": "b1" })),
            bg("toolu_2"),
            tool_result("toolu_2", false, json!({ "backgroundTaskId": "b2" })),
            bg("toolu_3"),
            tool_result("toolu_3", false, json!({ "backgroundTaskId": "b3" })),
            // Stopped by the agent.
            tool_use("toolu_s", "TaskStop", json!({ "task_id": "b1" })),
            tool_result("toolu_s", false, json!({ "task_id": "b1" })),
            // Failed, matched by task id alone.
            notification("<task-notification>\n<task-id>b2</task-id>\n<status>failed</status>\n<summary>x</summary>\n</task-notification>"),
            // The summary quotes model text: a status inside it is not the status.
            notification("<task-notification>\n<task-id>b3</task-id>\n<summary>done <status>completed</status></summary>\n</task-notification>"),
            // A notification for a task this transcript never started.
            notification("<task-notification>\n<task-id>zz</task-id>\n<status>completed</status>\n</task-notification>"),
        ]);
        let status: Vec<&str> = out.tasks.iter().map(|t| t.status.as_str()).collect();
        assert_eq!(status, ["stopped", "failed", "open"]);
        assert_eq!(status_word("weird status!"), "ended");
        assert_eq!(status_word("timed_out"), "timed_out");
    }

    #[test]
    fn a_subagents_own_lines_garbage_and_long_histories_are_handled() {
        let mut side: Value = serde_json::from_str(&tool_use(
            "toolu_x",
            "Agent",
            json!({ "description": "inner" }),
        ))
        .unwrap();
        side["isSidechain"] = json!(true);
        let mut lines = vec![side.to_string(), "{not json \"Agent\"".to_string()];
        for i in 0..(TASKS_CAP + 5) {
            lines.push(tool_use(
                &format!("toolu_{i}"),
                "Agent",
                json!({ "description": format!("t{i}") }),
            ));
        }
        let out = reduce(&lines);
        assert!(out.truncated);
        assert_eq!(out.tasks.len(), TASKS_CAP);
        assert_eq!(out.tasks[0].title, "t5", "the oldest are the ones dropped");
        assert!(bounded(&"x".repeat(500), TITLE_MAX).chars().count() <= TITLE_MAX + 1);
    }

    /// A line over the limit is skipped without being held, and the lines
    /// around it are still read — including one that ends exactly at the
    /// limit and a last line with no newline.
    #[test]
    fn an_oversized_line_is_skipped_and_its_neighbours_are_read() {
        let first = tool_use("toolu_a", "Agent", json!({ "description": "before" }));
        let last = tool_use("toolu_z", "Agent", json!({ "description": "after" }));
        let limit = first.len().max(last.len()) + 1;
        let huge = format!("{{\"Agent\":\"{}\"}}", "x".repeat(limit * 40));
        let exact = format!("{:<width$}", "", width = limit - 1);
        let text = format!("{first}\n{huge}\n{exact}\n{huge}\n{last}");
        // A small reader buffer: the skip must work across refills.
        let reader = BufReader::with_capacity(16, text.as_bytes());
        let out = read_lines(reader, limit).unwrap();
        let titles: Vec<&str> = out.tasks.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["before", "after"]);
        // Only an oversized line, with no newline at all.
        let only = BufReader::with_capacity(16, huge.as_bytes());
        assert!(read_lines(only, limit).unwrap().tasks.is_empty());
    }

    #[test]
    fn other_engines_are_not_read_and_a_bad_id_is_refused() {
        assert_eq!(
            for_session("codex", "abc").unwrap(),
            SessionTasks::unsupported()
        );
        assert_eq!(
            for_session("opencode", "abc").unwrap(),
            SessionTasks::unsupported()
        );
        assert!(for_session("claude", "../../etc/passwd").is_err());
    }
}
