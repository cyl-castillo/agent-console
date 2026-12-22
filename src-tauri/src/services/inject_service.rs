//! Memory injection endpoint (E1 of the knowledge flywheel).
//!
//! A localhost-only HTTP listener that the UserPromptSubmit bridge scripts
//! call to fetch the memories/skills most relevant to the prompt being
//! submitted. The bridge merges the answer into the hook's
//! `hookSpecificOutput.additionalContext`, so the agent starts every turn
//! already knowing what this workspace has learned — for BOTH engines, since
//! Codex consumes the same hook schema.
//!
//! The same answer also carries the session title (Claude 2.1.94): the bridge
//! echoes it back as `hookSpecificOutput.sessionTitle`, so the name the user
//! chose in our sidebar is the name the CLI's own `/resume` list shows.
//!
//! Hard rules, in order of importance:
//! - Never slow a prompt down: every miss (toggle off, model not downloaded,
//!   no index, malformed request) answers "nothing" immediately. The bridge
//!   additionally guards with its own short timeout.
//! - Never do heavy work on the prompt path: strictly read-only over the
//!   existing semantic index; no model downloads, no reindexing.
//! - Never hide an injection: every served context is recorded and emitted to
//!   the GUI (`inject://done`) so the user can always see what the agent was
//!   fed.
//! - Loopback only (POLITICA: nothing listens outside 127.0.0.1).

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::services::corpus_feedback;
use crate::services::embedding_service::{self, model_ready, Embedder};
use crate::services::projects_service;
use crate::services::semantic_index::{self, SearchHit};
use crate::services::work_profile;
use crate::services::worktree_service;
use crate::state::AppState;

/// How many hits may be injected into one prompt. Deliberately small: the
/// point is a nudge in the right direction, not a memory dump.
const MAX_HITS: usize = 2;
/// Candidates fetched before outcome adjustment (E2): exclusions and nudges
/// are applied over this pool, THEN the top MAX_HITS survive — an excluded
/// doc must not occupy a slot a useful one could take.
const CANDIDATE_POOL: usize = 8;
/// A note is handed over only when two things hold. Measured with the real
/// model on this repository's own documents (see the ignored test
/// `real_model_gate_on_the_repository_docs`): a fixed cosine floor cannot do
/// this job — at the old 0.74 every prompt that reached this endpoint was
/// handed two notes, whatever it was about. (The hooks do not ask for prompts
/// under 12 characters, so an "ok" was spared by its length, not by the gate.)
///
/// First, the note is closer to the prompt than a sentence about nothing is
/// (`PromptHit::lift`).
const LIFT_MIN: f32 = 0.02;
/// Second, there is a reason to believe it is about the same thing and not
/// only in the same language or the same register: it holds the prompt's
/// distinctive words…
const COVERAGE_MIN: f32 = 0.5;
/// …or it stands clear of the best note that is not being handed over.
const LEAD_MIN: f32 = 0.03;
/// Cap on the injected block — context budget is the user's, not ours.
const MAX_CONTEXT_CHARS: usize = 1200;
/// Requests are one prompt + a couple of paths; anything bigger is not ours.
const MAX_BODY_BYTES: usize = 64 * 1024;
/// Socket read timeout: a stuck local client must not wedge the accept loop.
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// Header the hooks send the shared secret in (matched case-insensitively).
const TOKEN_HEADER: &str = "x-agent-console-token:";
/// Recent injections kept for the GUI ("what was the agent fed lately?").
const RECENT_CAP: usize = 20;

/// Per-process shared secret for the loopback endpoint. Written to the port
/// file (0600 on unix) next to the port; every hook reads both and sends the
/// token back as `X-Agent-Console-Token`. The listener is loopback-only, but
/// loopback is not "us": any local process — or a browser tab doing a
/// cross-origin POST to 127.0.0.1 — can reach it. The token turns "can open
/// a socket" into "can read the user's data dir", which is the boundary the
/// rest of the app already lives behind.
static TOKEN: std::sync::OnceLock<String> = std::sync::OnceLock::new();

fn token() -> &'static str {
    TOKEN.get_or_init(|| uuid::Uuid::new_v4().simple().to_string())
}

/// Constant-time equality so a wrong token costs the same as a right one.
fn token_matches(given: &str, expected: &str) -> bool {
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
/// Cap on an exported session title. The CLI shows it in one line of a list;
/// a Jira-seeded name can be much longer than that line.
const MAX_TITLE_CHARS: usize = 80;

// ---------------------------------------------------------------------------
// Settings: per-project on/off toggle. Default ON — the flywheel only spins
// if it runs by default — so the file stores the roots that opted OUT.
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InjectSettings {
    #[serde(default)]
    disabled_roots: Vec<String>,
}

fn settings_path() -> AppResult<PathBuf> {
    let dir = dirs::data_local_dir()
        .ok_or_else(|| AppError::Other("cannot resolve data dir".into()))?
        .join("agent-console");
    fs::create_dir_all(&dir)?;
    Ok(dir.join("memory-inject.json"))
}

fn load_settings() -> InjectSettings {
    let Ok(path) = settings_path() else {
        return InjectSettings::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return InjectSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_settings(s: &InjectSettings) -> AppResult<()> {
    let path = settings_path()?;
    let raw = serde_json::to_string_pretty(s).map_err(|e| AppError::Other(e.to_string()))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, raw)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

pub fn is_enabled(project_root: &str) -> bool {
    !load_settings()
        .disabled_roots
        .iter()
        .any(|r| r == project_root)
}

pub fn set_enabled(project_root: &str, enabled: bool) -> AppResult<()> {
    let mut s = load_settings();
    s.disabled_roots.retain(|r| r != project_root);
    if !enabled {
        s.disabled_roots.push(project_root.to_string());
    }
    save_settings(&s)
}

// ---------------------------------------------------------------------------
// Core: prompt → relevant context block.
// ---------------------------------------------------------------------------

/// Map a session cwd onto a known project root (longest match wins, so a
/// worktree under a project resolves to the project). Falls back to the cwd
/// itself — a project outside the recents list may still have an index.
pub fn resolve_project_root(cwd: &str, known_roots: &[String]) -> String {
    let norm = cwd.trim_end_matches(['/', '\\']);
    known_roots
        .iter()
        .map(|r| r.trim_end_matches(['/', '\\']))
        .filter(|r| {
            !r.is_empty()
                && (norm == *r
                    || norm
                        .strip_prefix(r)
                        .is_some_and(|rest| rest.starts_with(['/', '\\'])))
        })
        .max_by_key(|r| r.len())
        .unwrap_or(norm)
        .to_string()
}

/// `resolve_project_root`, plus the one case a path prefix cannot see: a git
/// worktree that lives outside its project's folder (a fan-out's under the
/// temp dir, one the user keeps beside the repository). Its sessions belong
/// to the project, so they read the project's memory and not an index of
/// their own that nobody ever built.
pub fn project_root_for(cwd: &str, known_roots: &[String]) -> String {
    let direct = resolve_project_root(cwd, known_roots);
    let trimmed = |r: &str| r.trim_end_matches(['/', '\\']).to_string();
    if known_roots.iter().any(|r| trimmed(r) == direct) {
        return direct;
    }
    let Some(main) = worktree_service::main_checkout_of(Path::new(cwd)) else {
        return direct;
    };
    known_roots
        .iter()
        .filter(|r| !r.trim().is_empty())
        .filter_map(|r| {
            let canon = fs::canonicalize(r).ok()?;
            main.starts_with(&canon)
                .then(|| (canon.components().count(), trimmed(r)))
        })
        .max_by_key(|(depth, _)| *depth)
        .map(|(_, root)| root)
        .unwrap_or(direct)
}

// ---------------------------------------------------------------------------
// Freshness: the index follows the notes without anyone pressing a button.
// ---------------------------------------------------------------------------

/// Shortest gap between two background checks of one project's index. A
/// check with nothing to do reads the notes and the skills and stops; this
/// keeps a burst of prompts from doing even that over and over.
const REFRESH_COOLDOWN_MS: u64 = 30_000;
/// Projects remembered by the gate before it forgets them all. A cwd outside
/// every known project is its own key, so the map is bounded by hand.
const REFRESH_GATE_CAP: usize = 256;

/// Decides whether a background check may start: one per project at a time,
/// and not again before the cooldown.
#[derive(Default)]
struct RefreshGate {
    last_ms: HashMap<String, u64>,
    running: std::collections::HashSet<String>,
}

impl RefreshGate {
    fn try_start(&mut self, root: &str, now_ms: u64) -> bool {
        if self.running.contains(root) {
            return false;
        }
        if let Some(last) = self.last_ms.get(root) {
            if now_ms.saturating_sub(*last) < REFRESH_COOLDOWN_MS {
                return false;
            }
        }
        if self.last_ms.len() >= REFRESH_GATE_CAP {
            self.last_ms.clear();
        }
        self.last_ms.insert(root.to_string(), now_ms);
        self.running.insert(root.to_string());
        true
    }

    fn finish(&mut self, root: &str) {
        self.running.remove(root);
    }
}

static REFRESH: Mutex<Option<RefreshGate>> = Mutex::new(None);

fn with_refresh_gate<T>(f: impl FnOnce(&mut RefreshGate) -> T) -> T {
    let mut guard = REFRESH.lock().unwrap_or_else(|p| p.into_inner());
    f(guard.get_or_insert_with(RefreshGate::default))
}

/// Bring a project's index up to date with its notes and skills, on a thread
/// of its own, after the prompt has been answered. A note written or edited
/// since the last pass (by the user, by an accepted suggestion, by the agent
/// itself) is retrievable from the next prompt on, and a project whose index
/// was never built gets one.
///
/// Same gates as the injection it serves: only for a project whose memory is
/// on and only with the model already on disk — this never downloads. It
/// uses its own embedder, so a long first build cannot hold the shared one
/// and make prompts time out.
fn refresh_index_soon(root: String) {
    if !is_enabled(&root) || !model_ready() {
        return;
    }
    if !with_refresh_gate(|g| g.try_start(&root, now_ms())) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("memory-index-refresh".into())
        .spawn({
            let root = root.clone();
            move || {
                let mut embedder = embedding_service::CandleEmbedder::new();
                match semantic_index::refresh_if_stale(&root, &mut embedder) {
                    Ok(Some(r)) => tracing::info!(
                        "inject: memory index refreshed ({} embedded, {} kept, {} dropped)",
                        r.indexed,
                        r.reused,
                        r.removed
                    ),
                    Ok(None) => {}
                    Err(e) => tracing::warn!("inject: memory index refresh failed: {e}"),
                }
                with_refresh_gate(|g| g.finish(&root));
            }
        });
    if spawned.is_err() {
        with_refresh_gate(|g| g.finish(&root));
    }
}

/// Render kept hits as the context block the agent will read. The stale-memory
/// caveat is part of the format on purpose: retrieved notes are background,
/// not authority.
fn build_context(hits: &[SearchHit]) -> Option<String> {
    if hits.is_empty() {
        return None;
    }
    let mut out = String::from(
        "Background notes retrieved from this workspace's Agent Console memory \
         (may be stale — verify against the current code before relying on them):",
    );
    for h in hits {
        let line = format!("\n- [{}] {}: {}", h.kind, h.title, h.snippet);
        if out.chars().count() + line.chars().count() > MAX_CONTEXT_CHARS {
            break;
        }
        out.push_str(&line);
    }
    Some(out)
}

/// What one served injection looked like — kept for the GUI and emitted as
/// the `inject://done` event payload.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectionRecord {
    pub ts_ms: u64,
    pub project_root: String,
    /// Head of the prompt that triggered the injection (identification, not
    /// surveillance — 80 chars is enough to recognize "which prompt was that").
    pub prompt_head: String,
    /// Terminal session the prompt came from, when the bridge knew it.
    pub term_id: Option<String>,
    pub hits: Vec<InjectedHit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectedHit {
    /// Corpus doc id ("memory:<file>", "skill:…") — what verdicts attach to.
    pub id: String,
    pub title: String,
    pub kind: String,
    pub score: f32,
}

static RECENT: Mutex<VecDeque<InjectionRecord>> = Mutex::new(VecDeque::new());

/// Terminal sessions that already received the work profile (E3). In-memory
/// on purpose: an app restart forgets — and re-serving once per app run is
/// the safe direction, since resumed sessions may have compacted it away.
static PROFILE_SERVED: Mutex<Option<std::collections::HashSet<String>>> = Mutex::new(None);

/// The profile block for this terminal, once per app run. None when the
/// terminal is unknown (can't dedupe → don't inject), already served, or the
/// profile has no meaningful content.
fn profile_block_for(term_id: &Option<String>) -> Option<String> {
    let term = term_id.as_deref()?;
    let excerpt = work_profile::injectable_excerpt()?;
    let mut guard = PROFILE_SERVED.lock().ok()?;
    let served = guard.get_or_insert_with(std::collections::HashSet::new);
    if !served.insert(term.to_string()) {
        return None;
    }
    Some(format!(
        "How this user works (their self-maintained Agent Console profile —          follow it unless they say otherwise):
{excerpt}"
    ))
}

#[cfg(test)]
fn reset_profile_served() {
    if let Ok(mut g) = PROFILE_SERVED.lock() {
        *g = None;
    }
}

// ---------------------------------------------------------------------------
// Session title export (Claude 2.1.94: `hookSpecificOutput.sessionTitle` on
// UserPromptSubmit). The name the user reads in our sidebar is the name they
// should find in `/resume` and `claude agents` — otherwise the same session
// has two identities depending on where you look at it from.
// ---------------------------------------------------------------------------

/// Titles already handed to a CLI, per terminal session. Keyed by term id →
/// the last title sent, so a rename in Agent Console travels once and a
/// `/rename` typed inside the CLI is not clobbered on every later prompt.
/// In-memory on purpose: an app restart re-sends once, which is the harmless
/// direction (the title is the one we'd set anyway).
///
/// The state is a value, not a global, so tests build their own instance and
/// never race each other through the process-wide `TITLE_SENT`.
#[derive(Debug, Default)]
struct TitleDedupe(Option<HashMap<String, String>>);

impl TitleDedupe {
    const fn new() -> Self {
        Self(None)
    }

    /// Gate a title behind "changed since the last one we sent for this
    /// terminal" — peek only, no marking. Marking is deferred to `mark_sent`
    /// AFTER the response is actually written: the hook aborts slow answers,
    /// and marking on serve would burn the one delivery forever without the
    /// CLI ever seeing it.
    fn pending(&self, term_id: &str, title: String) -> Option<String> {
        if self
            .0
            .as_ref()
            .and_then(|sent| sent.get(term_id))
            .is_some_and(|prev| prev == &title)
        {
            return None;
        }
        Some(title)
    }

    fn mark_sent(&mut self, term_id: &str, title: &str) {
        self.0
            .get_or_insert_with(HashMap::new)
            .insert(term_id.to_string(), title.to_string());
    }

    /// Peek + mark in one step — the atomic form the dedupe tests exercise.
    #[cfg(test)]
    fn send(&mut self, term_id: &str, title: String) -> Option<String> {
        let pending = self.pending(term_id, title)?;
        self.mark_sent(term_id, &pending);
        Some(pending)
    }
}

/// The process-wide dedupe the hook server consults. Tests never touch it.
static TITLE_SENT: Mutex<TitleDedupe> = Mutex::new(TitleDedupe::new());

/// The name of a terminal, when it is worth exporting. A default "shell N"
/// says nothing the CLI doesn't already know, and sending it would replace the
/// CLI's own generated title with noise — those stay home.
fn exportable_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.to_lowercase().strip_prefix("shell ") {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    // A title is one line: collapse any whitespace a pasted name carried in.
    let flat = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(flat.chars().take(MAX_TITLE_CHARS).collect())
}

/// Peek at the process-wide dedupe (see `TitleDedupe::pending`).
fn title_pending(term_id: &str, title: String) -> Option<String> {
    TITLE_SENT.lock().ok()?.pending(term_id, title)
}

/// Mark on the process-wide dedupe (see `TitleDedupe::mark_sent`).
fn mark_title_sent(term_id: &str, title: &str) {
    if let Ok(mut guard) = TITLE_SENT.lock() {
        guard.mark_sent(term_id, title);
    }
}

// ---------------------------------------------------------------------------
// Explain-simply mode: a per-session choice made in the composer. While it is
// on, every prompt of that session carries one constant instruction asking
// for a plain-words explanation. It rides this endpoint because the hook is
// the one place that reaches a running agent on every prompt without a
// relaunch — and because what is served here is already shown to the user
// and written to the ledger (`context_injected`).
// ---------------------------------------------------------------------------

/// Ledger / GUI id of the block served while the mode is on.
const EXPLAIN_ON_ID: &str = "mode:explain-simply";
/// Id of the one notice served after the mode is switched off.
const EXPLAIN_OFF_ID: &str = "mode:explain-simply-off";
/// `InjectedHit.kind` of both: not a corpus doc, so no verdicts, no usage
/// counts, no place in the flywheel curve.
const MODE_KIND: &str = "mode";

/// What the agent reads. A constant: nothing from the session, the prompt or
/// a model is ever interpolated into it.
const EXPLAIN_ON_TEXT: &str = "Explain-simply mode is on for this session (the user switched it on in Agent Console). Write your reply so that a curious ten-year-old could follow it: first say in plain words what the problem is and why it matters, then go step by step with short sentences, use an everyday comparison where it helps, and explain every technical term the first time it appears. Simplify the wording, never the facts: stay accurate and complete, and keep code, commands, file names and error messages exact. Do the work itself exactly as you otherwise would; this changes only how you explain it. Reply in the language the user writes in.";

const EXPLAIN_OFF_TEXT: &str = "Explain-simply mode is now off for this session (the user switched it off in Agent Console). From this reply on, go back to your normal way of explaining.";

/// Which terminals were last served the explain block. Kept so that switching
/// the mode off is said once: the earlier instructions stay in the
/// conversation, and without a word the agent would keep following them.
/// In-memory: after an app restart a switched-off session simply gets no
/// notice. A value, not a global, so tests build their own.
#[derive(Debug, Default)]
struct ExplainServed(Option<std::collections::HashSet<String>>);

impl ExplainServed {
    const fn new() -> Self {
        Self(None)
    }

    /// The block for this prompt, given the session's current choice.
    fn block(&mut self, term_id: &str, on: bool) -> Option<(InjectedHit, String)> {
        let served = self.0.get_or_insert_with(std::collections::HashSet::new);
        let (id, title, text) = if on {
            served.insert(term_id.to_string());
            (EXPLAIN_ON_ID, "Explain simply", EXPLAIN_ON_TEXT)
        } else if served.remove(term_id) {
            (EXPLAIN_OFF_ID, "Explain simply: off", EXPLAIN_OFF_TEXT)
        } else {
            return None;
        };
        Some((
            InjectedHit {
                id: id.into(),
                title: title.into(),
                kind: MODE_KIND.into(),
                score: 1.0,
            },
            text.to_string(),
        ))
    }
}

static EXPLAIN_SERVED: Mutex<ExplainServed> = Mutex::new(ExplainServed::new());

/// The persisted session a prompt came from, when the bridge knew its
/// terminal and the console still has it.
fn session_of(
    app: &tauri::AppHandle,
    cwd: &str,
    term_id: Option<&str>,
) -> Option<crate::services::sessions_service::PersistedSession> {
    let term_id = term_id?;
    let roots: Vec<String> = projects_service::load()
        .into_iter()
        .map(|p| p.path)
        .collect();
    let root = resolve_project_root(cwd, &roots);
    app.state::<crate::state::AppState>()
        .sessions
        .list(&root)
        .ok()?
        .into_iter()
        .find(|s| s.id == term_id)
}

/// The explain-mode block for this prompt, if the session has the mode on
/// (or just had it switched off).
fn explain_block(
    session: Option<&crate::services::sessions_service::PersistedSession>,
) -> Option<(InjectedHit, String)> {
    let session = session?;
    EXPLAIN_SERVED
        .lock()
        .ok()?
        .block(&session.id, session.explain == Some(true))
}

/// Look up what Agent Console calls this terminal and hand it back once.
/// Every miss (no term id, unknown session, default name, already sent)
/// answers None — the CLI then keeps whatever title it had.
fn session_title(
    session: Option<&crate::services::sessions_service::PersistedSession>,
) -> Option<String> {
    let session = session?;
    title_pending(&session.id, exportable_name(&session.name)?)
}

pub fn recent() -> Vec<InjectionRecord> {
    RECENT
        .lock()
        .map(|q| q.iter().cloned().collect())
        .unwrap_or_default()
}

fn remember(record: InjectionRecord) {
    if let Ok(mut q) = RECENT.lock() {
        q.push_front(record);
        q.truncate(RECENT_CAP);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn head(text: &str, cap: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cut: String = clean.chars().take(cap).collect();
    if clean.chars().count() > cap {
        cut.push('…');
    }
    cut
}

/// Answer a prompt against a project's index: search, keep what is about the
/// prompt, build the block. Pure over its inputs (embedder injected) so tests never need
/// the real model.
fn answer(
    project_root: &str,
    prompt: &str,
    embedder: &mut dyn Embedder,
) -> AppResult<(Vec<SearchHit>, Option<String>)> {
    let stats = corpus_feedback::stats(project_root);
    let mut hits =
        semantic_index::search_for_prompt(project_root, prompt, CANDIDATE_POOL, embedder)?;
    // Outcome signals (E2), injection-path only: drop docs the user has
    // repeatedly voted useless, nudge the rest by their verdict history —
    // bounded, so semantics still dominate (see corpus_feedback).
    hits.retain(|h| {
        !stats
            .get(&h.hit.id)
            .map(corpus_feedback::DocStats::excluded)
            .unwrap_or(false)
    });
    for h in &mut hits {
        if let Some(st) = stats.get(&h.hit.id) {
            h.rank += st.nudge();
        }
    }
    hits.sort_by(|a, b| {
        b.rank
            .partial_cmp(&a.rank)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    // The best note left out is what the kept ones must stand clear of; with
    // nothing left out, the background level itself (rank 0).
    let rest = hits.get(MAX_HITS).map(|h| h.rank).unwrap_or(0.0);
    hits.truncate(MAX_HITS);
    // Verdicts order the notes; they do not make an unrelated one relevant,
    // so the lift is read without the nudge.
    let kept: Vec<SearchHit> = hits
        .into_iter()
        .filter(|h| h.lift >= LIFT_MIN && (h.coverage >= COVERAGE_MIN || h.rank - rest >= LEAD_MIN))
        .map(|h| h.hit)
        .collect();
    let context = build_context(&kept);
    Ok((kept, context))
}

// ---------------------------------------------------------------------------
// HTTP plumbing. Hand-rolled on purpose: one POST route, loopback only, a
// controlled client (our own bridge script) — a full HTTP dependency would be
// more audit surface than parser.
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InjectRequest {
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    cwd: String,
    /// Terminal session that submitted the prompt (AGENT_CONSOLE_TERM_ID) —
    /// lets the GUI pin the injection chip to the exact session.
    #[serde(default)]
    term_id: Option<String>,
}

fn port_file_path() -> AppResult<PathBuf> {
    let dir = dirs::data_local_dir()
        .ok_or_else(|| AppError::Other("cannot resolve data dir".into()))?
        .join("agent-console");
    fs::create_dir_all(&dir)?;
    Ok(dir.join("inject-port.json"))
}

fn write_port_file(port: u16) -> AppResult<()> {
    let path = port_file_path()?;
    let raw = serde_json::json!({
        "port": port,
        "pid": std::process::id(),
        "token": token(),
    })
    .to_string();
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, raw)?;
    // The file now carries the secret: owner-only before it gets its final
    // name, so no reader ever sees a world-readable copy.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

/// The two things the loopback listener serves. Both are POSTed by our own
/// bridge binary with the same token; nothing else is routed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    /// UserPromptSubmit memory injection.
    Inject,
    /// One relayed MCP `tools/call` from `hook-bridge mcp` (connector).
    Mcp,
    /// One relayed `tools/call` from `hook-bridge console-mcp` (the console
    /// as a server an agent drives).
    Console,
    /// SEGURIDAD-MOVIL F2: the hook reports the answer it picked up; the
    /// console says whether it wrote it.
    ApprovalPickup,
}

/// Read one request: request line + headers, then exactly the body. Returns
/// the route and body for an authenticated `POST /inject` or `POST /mcp`
/// (token header matches `expected`, JSON content type); anything else is a
/// 404-worth of None. The content-type gate is the CSRF belt: a browser can
/// fire a cross-origin POST at loopback, but only as a "simple" request
/// (text/plain, no custom headers) — which never gets past either check.
fn read_request(stream: &mut TcpStream, expected_token: &str) -> Option<(Route, String)> {
    stream.set_read_timeout(Some(READ_TIMEOUT)).ok()?;
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    reader.read_line(&mut request_line).ok()?;
    let route = {
        let mut parts = request_line.split_whitespace();
        let is_post = parts.next() == Some("POST");
        match parts.next() {
            Some(p) if is_post && p.starts_with("/inject") => Some(Route::Inject),
            Some(p) if is_post && (p == "/mcp" || p.starts_with("/mcp?")) => Some(Route::Mcp),
            Some(p) if is_post && (p == "/console" || p.starts_with("/console?")) => {
                Some(Route::Console)
            }
            Some(p) if is_post && p == "/approval/pickup" => Some(Route::ApprovalPickup),
            _ => None,
        }
    };
    let mut content_length: usize = 0;
    let mut json_body = false;
    let mut authed = false;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(v) = lower
            .strip_prefix("content-length:")
            .map(str::trim)
            .and_then(|v| v.parse::<usize>().ok())
        {
            content_length = v;
        } else if let Some(v) = lower.strip_prefix("content-type:").map(str::trim) {
            json_body = v.starts_with("application/json");
        } else if let Some(v) = line
            .get(..TOKEN_HEADER.len())
            .filter(|h| h.eq_ignore_ascii_case(TOKEN_HEADER))
            .map(|_| line[TOKEN_HEADER.len()..].trim())
        {
            authed = token_matches(v, expected_token);
        }
    }
    let route = route?;
    if !authed || !json_body || content_length == 0 || content_length > MAX_BODY_BYTES {
        return None;
    }
    let mut body = vec![0u8; content_length];
    reader.read_exact(&mut body).ok()?;
    String::from_utf8(body).ok().map(|b| (route, b))
}

/// Returns whether the body reached the socket — a hook that already gave up
/// closes its end, and the failed write tells us the answer was NOT delivered.
fn respond_json(stream: &mut TcpStream, body: &str) -> bool {
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).is_ok()
}

/// The empty answer — what every gate and every error collapses to.
const NOTHING: &str = "{\"context\":null}";

/// Answer one relayed MCP tool call. The shape is the bridge's contract:
/// `{ok: true, result}` becomes the tool's text content, `{ok: false, error}`
/// an `isError` result the agent reads — never a transport failure, so a
/// refused call ("Prototype limit: ten pending tasks") stays actionable.
fn serve_mcp(stream: &mut TcpStream, app: &tauri::AppHandle, body: &str) {
    use crate::services::connector_service::{CallError, McpCall};
    let answer = match serde_json::from_str::<McpCall>(body) {
        Err(e) => serde_json::json!({ "ok": false, "error": format!("Invalid arguments: {e}") }),
        Ok(mut req) => {
            // OpenCode: one `opencode.json` entry serves every participant of a
            // folder, so the call names its session and we look the caller up.
            if req.caller.is_empty() {
                match crate::services::engine_runner::opencode_identity(
                    req.opencode_session.as_deref(),
                    &req.job,
                ) {
                    Some(id) => {
                        req.project = id.project;
                        req.job = id.job;
                        req.caller = id.caller;
                    }
                    None => {
                        respond_json(
                            stream,
                            &serde_json::json!({ "ok": false, "error": "The connector does not know which participant is calling (no caller and no registered OpenCode session)" }).to_string(),
                        );
                        return;
                    }
                }
            }
            let outcome = if req.name == "spawn_agent" {
                // The organizer grows its team inside the human's ceiling.
                // The console creates the agent under that policy, so the
                // line is the console's, and names the policy and who asked.
                let state = app.state::<AppState>();
                match state.roundtable.spawn_agent(
                    app,
                    &req.project,
                    &req.job,
                    &req.caller,
                    &req.arguments,
                ) {
                    Ok((agent, size, max_agents)) => {
                        let _ = state.testigo.on_room(
                            &req.project,
                            now_ms() as i64,
                            &req.job,
                            "agent_spawned",
                            "console",
                            serde_json::json!({
                                "roomId": req.job, "requestedBy": req.caller,
                                "participant": {
                                    "id": agent.id, "name": agent.name,
                                    "engine": agent.engine, "model": agent.model,
                                    "roles": agent.roles,
                                },
                                "agents": size,
                                "policy": { "maxAgents": max_agents, "setBy": "human" },
                            }),
                        );
                        Ok(serde_json::json!({
                            "id": agent.id, "name": agent.name, "role": agent.roles.first(),
                            "engine": agent.engine, "model": agent.model,
                            "agents": size, "max_agents": max_agents,
                        }))
                    }
                    Err(m) => Err(CallError::Tool(m)),
                }
            } else {
                app.state::<AppState>().connector.call(&req)
            };
            // An agent acting on a room is evidence, refused or not: who,
            // which tool, a short cut of its words. Reads leave no line.
            let refused_or_other = req.name != "spawn_agent" || outcome.is_err();
            if let Some(summary) = crate::services::connector_service::witness_summary(&req)
                .filter(|_| refused_or_other)
            {
                let mut payload = serde_json::json!({
                    "roomId": req.job, "tool": req.name, "summary": summary,
                    "ok": outcome.is_ok(),
                });
                if let Err(CallError::Tool(m)) = &outcome {
                    payload["error"] = serde_json::json!(m);
                }
                let _ = app.state::<AppState>().testigo.on_room(
                    &req.project,
                    now_ms() as i64,
                    &req.job,
                    "agent_action",
                    &format!("agent:{}", req.caller),
                    payload,
                );
            }
            match outcome {
                Ok(result) => {
                    let _ = app.emit(
                        "connector://call",
                        serde_json::json!({
                            "project": req.project, "job": req.job,
                            "caller": req.caller, "tool": req.name,
                        }),
                    );
                    serde_json::json!({ "ok": true, "result": result })
                }
                Err(CallError::Tool(m)) => serde_json::json!({ "ok": false, "error": m }),
                Err(CallError::Io(e)) => {
                    tracing::warn!("connector: {} failed: {e}", req.name);
                    serde_json::json!({ "ok": false, "error": format!("Connector unavailable: {e}") })
                }
            }
        }
    };
    respond_json(stream, &answer.to_string());
}

fn serve_console(stream: &mut TcpStream, app: &tauri::AppHandle, body: &str) {
    use crate::services::console_mcp::ConsoleCall;
    let answer = match serde_json::from_str::<ConsoleCall>(body) {
        Err(e) => serde_json::json!({ "ok": false, "error": format!("Invalid arguments: {e}") }),
        Ok(req) => match app.state::<AppState>().console_mcp.call(app, &req) {
            Ok(result) => serde_json::json!({ "ok": true, "result": result }),
            Err(m) => serde_json::json!({ "ok": false, "error": m }),
        },
    };
    respond_json(stream, &answer.to_string());
}

/// `{"id","decision","nonce"}` from the hook → `{"ok":true,"forged":bool}`. On a
/// forged answer the console records, interrupts and tells the hook to
/// deny instead.
///
/// An answer the console wrote and then took back gets
/// `{"ok":true,"withdrawn":true}`, with no `forged` member: the hook
/// honours an allow only on `"forged": false`, so that allow is not
/// honoured and the CLI asks in its own prompt. Nothing is interrupted.
fn serve_approval_pickup(stream: &mut TcpStream, app: &tauri::AppHandle, body: &str) {
    let v: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => {
            respond_json(stream, r#"{"ok":false}"#);
            return;
        }
    };
    let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
    let decision = v.get("decision").and_then(|x| x.as_str()).unwrap_or("");
    use crate::services::hooks_service::{self, Pickup};
    let nonce = v.get("nonce").and_then(|x| x.as_str());
    let answer = match app
        .state::<AppState>()
        .hooks
        .report_pickup(id, decision, nonce)
    {
        Pickup::Ours => serde_json::json!({ "ok": true, "forged": false }),
        Pickup::Withdrawn => {
            hooks_service::on_withdrawn_pickup(app, id, decision);
            serde_json::json!({ "ok": true, "withdrawn": true })
        }
        Pickup::Forged(expected) => {
            hooks_service::on_forged_approval(app, id, decision, &expected);
            serde_json::json!({ "ok": true, "forged": true })
        }
    };
    respond_json(stream, &answer.to_string());
}

fn serve_connection(stream: &mut TcpStream, app: &tauri::AppHandle) {
    let Some((route, body)) = read_request(stream, token()) else {
        respond_json(stream, NOTHING);
        return;
    };
    if route == Route::ApprovalPickup {
        serve_approval_pickup(stream, app, &body);
        return;
    }
    if route == Route::Mcp {
        serve_mcp(stream, app, &body);
        return;
    }
    if route == Route::Console {
        serve_console(stream, app, &body);
        return;
    }
    let Ok(req) = serde_json::from_str::<InjectRequest>(&body) else {
        respond_json(stream, NOTHING);
        return;
    };
    // Independent of injection: the title travels even when there is nothing
    // to inject (toggle off, no model, empty index).
    let session = session_of(app, &req.cwd, req.term_id.as_deref());
    let title = session_title(session.as_ref());
    // Not gated by the memory toggle either: the mode is the user's own
    // switch on this session.
    let mode = explain_block(session.as_ref());
    let term_id = req.term_id.clone();
    let delivered = match handle_and_render(&req.prompt, &req.cwd, req.term_id, mode) {
        Some((record, context)) => {
            let payload = serde_json::json!({
                "context": context,
                "hits": record.hits,
                "sessionTitle": title,
            })
            .to_string();
            remember(record.clone());
            // Park the doc ids for the prompt that is about to open its turn
            // (see TestigoService::pending_injections for why not "now").
            if let Some(t) = &term_id {
                let ids: Vec<String> = record.hits.iter().map(|h| h.id.clone()).collect();
                app.state::<AppState>().testigo.note_injection(t, ids);
            }
            let _ = app.emit("inject://done", &record);
            respond_json(stream, &payload)
        }
        None => {
            let payload = serde_json::json!({ "context": null, "sessionTitle": title }).to_string();
            respond_json(stream, &payload)
        }
    };
    // After the answer, never before it: the prompt does not wait for this.
    if !req.cwd.trim().is_empty() {
        let roots: Vec<String> = projects_service::load()
            .into_iter()
            .map(|p| p.path)
            .collect();
        refresh_index_soon(project_root_for(&req.cwd, &roots));
    }
    // Dedupe only counts a title as sent once it actually reached the hook —
    // an aborted (timed-out) socket keeps it eligible for the next prompt.
    if delivered {
        if let (Some(title), Some(term_id)) = (title, term_id) {
            mark_title_sent(&term_id, &title);
        }
    }
}

/// Full request handling: cheap local gates first (empty input, toggle,
/// model on disk), then one search. `None` — "inject nothing" — is the only
/// failure mode this endpoint has.
fn handle_and_render(
    prompt: &str,
    cwd: &str,
    term_id: Option<String>,
    mode: Option<(InjectedHit, String)>,
) -> Option<(InjectionRecord, String)> {
    if prompt.trim().is_empty() || cwd.trim().is_empty() {
        return None;
    }
    let roots: Vec<String> = projects_service::load()
        .into_iter()
        .map(|p| p.path)
        .collect();
    let root = project_root_for(cwd, &roots);
    let mut blocks: Vec<String> = Vec::new();
    let mut hits: Vec<InjectedHit> = Vec::new();
    // A session mode (explain simply) goes first and is served whatever the
    // project's memory toggle says.
    if let Some((hit, text)) = mode {
        hits.push(hit);
        blocks.push(text);
    }
    let memory = is_enabled(&root);
    // The work profile (E3) needs no embeddings — it serves even before the
    // model is downloaded, once per terminal per app run.
    let profile = if memory {
        profile_block_for(&term_id)
    } else {
        None
    };
    if let Some(profile) = profile {
        blocks.push(profile);
        hits.push(InjectedHit {
            id: "profile".into(),
            title: "work profile".into(),
            kind: "profile".into(),
            score: 1.0,
        });
    }
    // Semantic retrieval (E1/E2) only when the model is already local. The
    // shared embedder keeps the multi-second BERT load out of this path — a
    // fresh instance per request blew straight through the hook's 1.5s budget
    // (the hook timed out on EVERY prompt and injection silently never ran).
    if memory && model_ready() {
        if let Ok((kept, Some(context))) =
            embedding_service::with_shared_embedder(|e| answer(&root, prompt, e))
        {
            hits.extend(kept.iter().map(|h| InjectedHit {
                id: h.id.clone(),
                title: h.title.clone(),
                kind: h.kind.clone(),
                score: h.score,
            }));
            blocks.push(context);
        }
    }
    if blocks.is_empty() {
        return None;
    }
    let record = InjectionRecord {
        ts_ms: now_ms(),
        project_root: root,
        prompt_head: head(prompt, 80),
        term_id,
        hits,
    };
    // Durable injection log (E4): one line per served injection, feeding the
    // 30-day activity curve. Best-effort like everything on this path. A
    // session mode is not a memory: it stays out of the curve.
    let learned = record.hits.iter().filter(|h| h.kind != MODE_KIND).count();
    if learned > 0 {
        crate::services::flywheel::record_injection(
            &record.project_root,
            record.ts_ms,
            learned as u32,
        );
    }
    // Passive usage signal (E2): count corpus injections. The profile and a
    // session mode are not corpus docs — verdicts don't apply to them.
    corpus_feedback::record_injected(
        &record.project_root,
        &record
            .hits
            .iter()
            .filter(|h| h.kind != "profile" && h.kind != MODE_KIND)
            .map(|h| h.id.clone())
            .collect::<Vec<_>>(),
        record.ts_ms,
    );
    Some((record, blocks.join("\n\n")))
}

/// Bind the loopback listener on an ephemeral port, announce it in the port
/// file, and serve forever on a background thread. Failure to start is loud
/// in the log but never fatal to the app — injection is an enhancement.
pub fn start(app: tauri::AppHandle) {
    // Pre-load the shared embedder off the critical path: the first prompt of
    // the session should not be the one paying the model load. No-op (cheap
    // probe) when the model isn't downloaded yet.
    if model_ready() {
        std::thread::spawn(|| {
            let _ = embedding_service::with_shared_embedder(|e| e.warm());
        });
    }
    std::thread::spawn(move || {
        let listener = match TcpListener::bind(("127.0.0.1", 0)) {
            Ok(l) => l,
            Err(e) => {
                tracing::warn!("inject: cannot bind loopback listener: {e}");
                return;
            }
        };
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(e) => {
                tracing::warn!("inject: no local addr: {e}");
                return;
            }
        };
        if let Err(e) = write_port_file(port) {
            tracing::warn!("inject: cannot write port file: {e}");
            return;
        }
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            serve_connection(&mut stream, &app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The gate, measured with the real model on this repository's own
    /// documents as the notes. Prints one line per prompt; the asserts are
    /// loose on purpose — they catch a gate that stopped filtering or stopped
    /// finding, not a point of drift.
    /// `cargo test --release --lib real_model_gate -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_model_gate_on_the_repository_docs() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-real-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let prev = std::env::var("XDG_DATA_HOME").ok();
        std::env::set_var("XDG_DATA_HOME", &base);

        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let files = [
            ".claude/agents/enterprise-readiness-reviewer.md",
            ".claude/agents/finding-verifier.md",
            ".claude/agents/performance-reviewer.md",
            ".claude/agents/reliability-reviewer.md",
            ".claude/agents/security-reviewer.md",
            ".claude/agents/ux-a11y-reviewer.md",
            ".claude/skills/enterprise-review/SKILL.md",
            "CLAUDE.md",
            "CONTRIBUTING.md",
            "README.md",
            "TESTIGO.md",
            "docs/ACTIONS.md",
            "docs/ASSISTANT.md",
            "docs/LANDING_SHOTLIST.md",
            "docs/TEAMS_APP_REGISTRATION.md",
            "docs/WATCH.md",
            "docs/WINDOWS_SIGNING.md",
            "docs/aur-publish.md",
            "docs/pairing-protocol.md",
            "docs/snap-classic-request.md",
            "docs/threat-model-voice-companion.md",
        ];
        let docs: Vec<semantic_index::SourceDoc> = files
            .iter()
            .map(|f| semantic_index::SourceDoc {
                id: format!("memory:{f}"),
                kind: "memory".into(),
                title: f.to_string(),
                text: fs::read_to_string(repo.join(f))
                    .unwrap()
                    .chars()
                    .take(12_000)
                    .collect(),
            })
            .collect();
        // (prompt, a fragment of the file that answers it; "" = nothing does)
        let prompts: &[(&str, &str)] = &[
            ("how do I sign the Windows installer", "WINDOWS_SIGNING"),
            ("publicar el paquete en AUR", "aur-publish"),
            (
                "how does the phone pair with the desktop",
                "pairing-protocol",
            ),
            ("register the Teams app", "TEAMS_APP"),
            (
                "what screenshots do we need for the landing page",
                "LANDING",
            ),
            ("is every commit required to be signed off?", "C"),
            ("where do secrets have to be stored", "CLAUDE"),
            ("add a new tauri command", "CLAUDE"),
            ("can the scheduled agent merge its own PR", "CLAUDE"),
            ("what may the assistant do without asking", "ASSISTANT"),
            ("rename an action id in the palette", "ACTIONS"),
            ("threats of the voice companion microphone", "threat-model"),
            ("request classic confinement for the snap", "snap-classic"),
            ("review the app for accessibility problems", "ux-a11y"),
            ("check performance before the release", "performance"),
            ("qué registra el ledger por cada turno", "TESTIGO"),
            ("run the full pre-release review", "enterprise-review"),
            ("cómo firmo el instalador de windows", "WINDOWS_SIGNING"),
            ("el celular no se empareja con la compu", "pairing-protocol"),
            ("pin third-party GitHub Actions by SHA", "CLAUDE"),
            ("may I use git add -A here", "CLAUDE"),
            ("no usar colores hex nuevos en la interfaz", "CLAUDE"),
            ("which gates do I run after changing CSS", "CLAUDE"),
            ("certificate for code signing on windows", "WINDOWS_SIGNING"),
            ("QR code pairing handshake", "pairing-protocol"),
            (
                "what does the security reviewer look for",
                "security-reviewer",
            ),
            ("verify a finding before fixing it", "finding-verifier"),
            (
                "state that is lost on a crash, non-atomic writes",
                "reliability-reviewer",
            ),
            ("enable the experimental assistant", "ASSISTANT"),
            ("list of palette action ids for navigation", "ACTIONS"),
            ("teams manifest for the companion app", "TEAMS_APP"),
            ("snap store classic review", "snap-classic"),
            ("hero screenshot for the website", "LANDING"),
            ("DCO sign-off for contributions", "CONTRIBUTING"),
            // The first eight are under the hooks' 12-character minimum and
            // never reach the endpoint in the app; they are here to show the
            // gate does not depend on that.
            ("ok", ""),
            ("sí, seguí", ""),
            ("dale", ""),
            ("continue", ""),
            ("thanks", ""),
            ("hacelo", ""),
            ("ya está", ""),
            ("perfecto, gracias", ""),
            ("go on", ""),
            ("no, undo that", ""),
            ("what's next?", ""),
            ("resumime lo que hiciste", ""),
            ("show me the diff", ""),
            ("make it shorter", ""),
            ("fix the typo", ""),
            ("why is this failing?", ""),
            ("run the tests again", ""),
            ("translate this to French", ""),
            ("write a haiku about the sea", ""),
            ("write a poem about autumn", ""),
            ("what is the capital of France", ""),
            ("what time is it in Tokyo", ""),
            ("explain how TCP congestion control works", ""),
            ("explain monads", ""),
            ("how do I center a div", ""),
            ("kubernetes pod keeps restarting", ""),
            ("convert this csv to json", ""),
            ("best pizza dough recipe", ""),
            ("receta de milanesas a la napolitana", ""),
            ("cuánto es 17 por 23", ""),
        ];
        let root = "/proj/inject-real";
        let run = || {
            let mut emb = embedding_service::CandleEmbedder::new();
            semantic_index::reindex(root, &docs, &mut emb).unwrap();
            let (mut found, mut wrong, mut silent, mut noise) = (0, 0, 0, 0);
            let (mut with_answer, mut without) = (0, 0);
            for (prompt, want) in prompts {
                let (kept, _) = answer(root, prompt, &mut emb).unwrap();
                let names: Vec<&str> = kept.iter().map(|h| h.title.as_str()).collect();
                let verdict = if want.is_empty() {
                    without += 1;
                    if kept.is_empty() {
                        "quiet"
                    } else {
                        noise += 1;
                        "NOISE"
                    }
                } else {
                    with_answer += 1;
                    if kept.is_empty() {
                        silent += 1;
                        "silent"
                    } else if names.iter().any(|n| n.contains(want)) {
                        found += 1;
                        "found"
                    } else {
                        wrong += 1;
                        "WRONG"
                    }
                };
                println!("{verdict:7} {prompt}  ->  {names:?}");
            }
            println!(
                "with an answer: {found} found, {wrong} wrong, {silent} silent of {with_answer}; \
                 without: {noise} handed a note of {without}"
            );
            assert!(
                noise * 10 <= without,
                "too many prompts about nothing got a note"
            );
            assert!(found * 2 >= with_answer, "too few answers found");
            assert!(wrong * 4 <= with_answer, "too many wrong notes");
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        fs::remove_dir_all(&base).ok();
        if let Err(p) = result {
            std::panic::resume_unwind(p);
        }
    }

    #[test]
    fn refresh_gate_allows_one_run_per_project_and_waits_out_the_cooldown() {
        let mut g = RefreshGate::default();
        assert!(g.try_start("/p/a", 1_000));
        // Still running, and another project is independent.
        assert!(!g.try_start("/p/a", 1_001));
        assert!(g.try_start("/p/b", 1_001));
        g.finish("/p/a");
        // Done, but inside the cooldown.
        assert!(!g.try_start("/p/a", 1_000 + REFRESH_COOLDOWN_MS - 1));
        assert!(g.try_start("/p/a", 1_000 + REFRESH_COOLDOWN_MS));
    }

    #[test]
    fn a_worktree_outside_its_project_resolves_to_the_project() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-wt-{}-{nanos}", std::process::id()));
        let repo = base.join("app");
        let wt = base.join("elsewhere").join("app-wt-f1");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(wt.parent().unwrap()).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(&repo)
                .output()
                .unwrap();
            assert!(out.status.success(), "git {args:?}");
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "t@example.com"]);
        git(&["config", "user.name", "T"]);
        git(&["config", "commit.gpgsign", "false"]);
        git(&["commit", "-q", "--allow-empty", "-m", "seed"]);
        git(&["worktree", "add", "-q", "-b", "f1", wt.to_str().unwrap()]);

        let project = repo.to_string_lossy().to_string();
        let roots = vec![project.clone(), "/home/u/other".to_string()];
        let cwd = wt.join("src");
        fs::create_dir_all(&cwd).unwrap();
        assert_eq!(project_root_for(&cwd.to_string_lossy(), &roots), project);
        // A project the user does not have: the worktree stays its own key.
        let strangers = vec!["/home/u/other".to_string()];
        assert_eq!(
            project_root_for(&wt.to_string_lossy(), &strangers),
            wt.to_string_lossy()
        );
        // Inside a known project nothing changes.
        assert_eq!(project_root_for(&project, &roots), project);
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn resolves_cwd_to_longest_known_root() {
        let roots = vec![
            "/home/u/work".to_string(),
            "/home/u/work/app".to_string(),
            "/home/u/other".to_string(),
        ];
        // Exact match, subdir, worktree under the deeper root.
        assert_eq!(
            resolve_project_root("/home/u/work/app", &roots),
            "/home/u/work/app"
        );
        assert_eq!(
            resolve_project_root("/home/u/work/app/.worktrees/f1", &roots),
            "/home/u/work/app"
        );
        assert_eq!(
            resolve_project_root("/home/u/work/lib", &roots),
            "/home/u/work"
        );
        // Sibling with a shared name prefix must NOT match ("/home/u/work2").
        assert_eq!(
            resolve_project_root("/home/u/work2", &roots),
            "/home/u/work2"
        );
        // Unknown cwd falls back to itself (trailing slash normalized).
        assert_eq!(resolve_project_root("/tmp/x/", &roots), "/tmp/x");
    }

    #[test]
    fn context_block_labels_hits_and_respects_the_cap() {
        let hit = |title: &str, snippet: &str| SearchHit {
            id: format!("memory:{title}"),
            kind: "memory".into(),
            title: title.into(),
            snippet: snippet.into(),
            score: 0.9,
        };
        assert_eq!(build_context(&[]), None);
        let block = build_context(&[hit("release lessons", "verify assets before announcing")])
            .expect("some");
        assert!(block.contains("may be stale"), "{block}");
        assert!(block.contains("[memory] release lessons:"), "{block}");
        // A hit that would blow the cap is dropped, not truncated mid-line.
        let long = "x".repeat(MAX_CONTEXT_CHARS);
        let block = build_context(&[hit("a", "short"), hit("b", &long)]).expect("some");
        assert!(block.contains("[memory] a"), "{block}");
        assert!(!block.contains(&long), "oversized hit must be dropped");
        assert!(block.chars().count() <= MAX_CONTEXT_CHARS + 80);
    }

    #[test]
    fn answer_keeps_only_what_is_about_the_prompt_with_a_fake_embedder() {
        // Serial with other env-mutating tests.
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-test-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        // Orthogonal fake: docs embed to axis vectors, the query matches doc0.
        struct Fake;
        impl Embedder for Fake {
            fn embed_passages(&mut self, texts: &[String]) -> AppResult<Vec<Vec<f32>>> {
                Ok(texts
                    .iter()
                    .map(|t| {
                        if t.contains("release") {
                            vec![1.0, 0.0]
                        } else {
                            vec![0.0, 1.0]
                        }
                    })
                    .collect())
            }
            fn embed_query(&mut self, _text: &str) -> AppResult<Vec<f32>> {
                Ok(vec![1.0, 0.0])
            }
        }

        let root = "/proj/inject-answer";
        let docs = vec![
            crate::services::semantic_index::SourceDoc {
                id: "memory:release.md".into(),
                kind: "memory".into(),
                title: "release lessons".into(),
                text: "release pipeline lessons".into(),
            },
            crate::services::semantic_index::SourceDoc {
                id: "memory:other.md".into(),
                kind: "memory".into(),
                title: "unrelated".into(),
                text: "completely different topic".into(),
            },
        ];
        semantic_index::reindex(root, &docs, &mut Fake).unwrap();

        let (kept, context) = answer(root, "how do we release?", &mut Fake).unwrap();
        assert_eq!(
            kept.len(),
            1,
            "a doc no closer than the background must not be kept"
        );
        assert_eq!(kept[0].title, "release lessons");
        assert!(context.unwrap().contains("release lessons"));

        // E2 — exclusion: three unhelpful verdicts silence the doc entirely…
        for _ in 0..3 {
            crate::services::corpus_feedback::set_verdict(root, "memory:release.md", false)
                .unwrap();
        }
        let (kept, context) = answer(root, "how do we release?", &mut Fake).unwrap();
        assert!(kept.is_empty(), "excluded doc must not be injected");
        assert!(context.is_none());
        // …and rehabilitation brings it straight back.
        crate::services::corpus_feedback::reset_verdicts(root, "memory:release.md").unwrap();
        let (kept, _) = answer(root, "how do we release?", &mut Fake).unwrap();
        assert_eq!(kept.len(), 1);
    }

    #[test]
    fn answer_nudge_reorders_near_ties_only() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-nudge-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        // Two near-tied docs (cosine 1.0 vs ~0.996) and one clearly-worse
        // (~0.7 — inside the pool, far outside nudge range).
        struct Fake;
        impl Embedder for Fake {
            fn embed_passages(&mut self, texts: &[String]) -> AppResult<Vec<Vec<f32>>> {
                Ok(texts
                    .iter()
                    .map(|t| {
                        if t.contains("alpha") {
                            vec![1.0, 0.0]
                        } else if t.contains("beta") {
                            vec![0.996, 0.0893]
                        } else {
                            vec![0.7, 0.714]
                        }
                    })
                    .collect())
            }
            fn embed_query(&mut self, _text: &str) -> AppResult<Vec<f32>> {
                Ok(vec![1.0, 0.0])
            }
        }

        let root = "/proj/inject-nudge";
        let doc = |id: &str, text: &str| crate::services::semantic_index::SourceDoc {
            id: id.into(),
            kind: "memory".into(),
            title: id.into(),
            text: text.into(),
        };
        let docs = vec![
            doc("memory:alpha.md", "alpha"),
            doc("memory:beta.md", "beta"),
            doc("memory:far.md", "far away"),
        ];
        semantic_index::reindex(root, &docs, &mut Fake).unwrap();

        // Baseline: alpha wins the near-tie.
        let (kept, _) = answer(root, "q", &mut Fake).unwrap();
        assert_eq!(kept[0].id, "memory:alpha.md");

        // Two helpful votes on beta (+0.006) flip the ~0.004 gap…
        crate::services::corpus_feedback::set_verdict(root, "memory:beta.md", true).unwrap();
        crate::services::corpus_feedback::set_verdict(root, "memory:beta.md", true).unwrap();
        let (kept, _) = answer(root, "q", &mut Fake).unwrap();
        assert_eq!(kept[0].id, "memory:beta.md", "nudge breaks the near-tie");

        // …but even a saturated nudge can never lift the clearly-worse doc
        // (it sits at the background's level: no lift, whatever its votes).
        for _ in 0..20 {
            crate::services::corpus_feedback::set_verdict(root, "memory:far.md", true).unwrap();
        }
        let (kept, _) = answer(root, "q", &mut Fake).unwrap();
        assert!(
            kept.iter().all(|h| h.id != "memory:far.md"),
            "bounded nudge must never overturn a clear semantic gap"
        );
    }

    #[test]
    fn profile_injects_once_per_terminal_and_needs_real_content() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-profile-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);
        // Isolate the cache too: model_ready() must be deterministically false
        // so this test proves the profile ships WITHOUT the embedding model.
        std::env::set_var("XDG_CACHE_HOME", base.join("cache"));
        reset_profile_served();

        crate::services::work_profile::set("## Conventions\nCommit in English.\n").unwrap();

        let (record, ctx) = handle_and_render(
            "a prompt long enough to qualify",
            "/proj/p",
            Some("t1".into()),
            None,
        )
        .expect("first prompt of t1 gets the profile");
        assert_eq!(record.hits.len(), 1);
        assert_eq!(record.hits[0].kind, "profile");
        assert!(ctx.contains("How this user works"), "{ctx}");
        assert!(ctx.contains("Commit in English."), "{ctx}");

        assert!(
            handle_and_render(
                "another qualifying prompt here",
                "/proj/p",
                Some("t1".into()),
                None,
            )
            .is_none(),
            "same terminal: profile already served, nothing else to inject"
        );
        assert!(
            handle_and_render(
                "another qualifying prompt here",
                "/proj/p",
                Some("t2".into()),
                None,
            )
            .is_some(),
            "a different terminal gets its own copy"
        );
        assert!(
            handle_and_render("no terminal id at all here", "/proj/p", None, None).is_none(),
            "unknown terminal: can't dedupe, don't inject"
        );

        // Template-only profile injects nothing at all.
        reset_profile_served();
        crate::services::work_profile::set(crate::services::work_profile::PROFILE_TEMPLATE)
            .unwrap();
        assert!(handle_and_render(
            "a prompt long enough to qualify",
            "/proj/p",
            Some("t9".into()),
            None,
        )
        .is_none());

        // Explain-simply mode: served with nothing else to inject, and
        // served even where the project switched memory injection off.
        let mut served = ExplainServed::new();
        set_enabled("/proj/p", false).unwrap();
        let (record, ctx) = handle_and_render(
            "a prompt long enough to qualify",
            "/proj/p",
            Some("t9".into()),
            served.block("t9", true),
        )
        .expect("the mode alone is an injection");
        assert_eq!(record.hits.len(), 1);
        assert_eq!(record.hits[0].id, EXPLAIN_ON_ID);
        assert_eq!(ctx, EXPLAIN_ON_TEXT);
        set_enabled("/proj/p", true).unwrap();
    }

    #[test]
    fn explain_mode_is_served_while_on_and_says_once_that_it_went_off() {
        let mut served = ExplainServed::new();
        assert!(served.block("t1", false).is_none(), "never on: nothing");
        for _ in 0..2 {
            let (hit, text) = served.block("t1", true).expect("on: every prompt");
            assert_eq!(hit.id, EXPLAIN_ON_ID);
            assert_eq!(hit.kind, MODE_KIND);
            assert_eq!(text, EXPLAIN_ON_TEXT);
        }
        assert!(served.block("t2", false).is_none(), "another terminal");
        let (hit, text) = served.block("t1", false).expect("off: said once");
        assert_eq!(hit.id, EXPLAIN_OFF_ID);
        assert_eq!(text, EXPLAIN_OFF_TEXT);
        assert!(served.block("t1", false).is_none(), "and only once");
    }

    #[test]
    fn only_real_names_are_exportable_as_titles() {
        // Default names carry no information — the CLI's own title is better.
        assert_eq!(exportable_name("shell 1"), None);
        assert_eq!(exportable_name("  shell 12  "), None);
        assert_eq!(exportable_name("Shell 3"), None, "case is cosmetic");
        assert_eq!(exportable_name("   "), None);
        // A real name travels, flattened to the single line a title is.
        assert_eq!(
            exportable_name("Fix login on windows"),
            Some("Fix login on windows".into())
        );
        assert_eq!(
            exportable_name(" PROJ-42\n  worklog sync "),
            Some("PROJ-42 worklog sync".into())
        );
        // Names that only look default keep their meaning.
        assert_eq!(
            exportable_name("shell rewrite"),
            Some("shell rewrite".into())
        );
        assert_eq!(
            exportable_name("shell 3 cleanup"),
            Some("shell 3 cleanup".into())
        );
        // Oversized names are cut, never dropped.
        let long = "x".repeat(MAX_TITLE_CHARS + 40);
        assert_eq!(
            exportable_name(&long).map(|t| t.chars().count()),
            Some(MAX_TITLE_CHARS)
        );
    }

    #[test]
    fn a_title_is_sent_once_per_change_and_per_terminal() {
        // Own instance: this test shares nothing with the others, so it is
        // deterministic however the harness interleaves threads.
        let mut sent = TitleDedupe::new();
        assert_eq!(
            sent.send("t1", "Fix login".into()),
            Some("Fix login".into()),
            "first prompt of the session carries the name"
        );
        assert_eq!(
            sent.send("t1", "Fix login".into()),
            None,
            "unchanged: a /rename typed in the CLI must survive later prompts"
        );
        assert_eq!(
            sent.send("t1", "Fix login on windows".into()),
            Some("Fix login on windows".into()),
            "renamed in Agent Console: the new name travels"
        );
        assert_eq!(
            sent.send("t2", "Fix login".into()),
            Some("Fix login".into()),
            "dedupe is per terminal"
        );
    }

    #[test]
    fn an_undelivered_title_stays_eligible_for_the_next_prompt() {
        let mut sent = TitleDedupe::new();
        // Peek does not mark: a hook that times out before the response lands
        // must get the same title offered again on its next prompt.
        assert_eq!(
            sent.pending("t1", "Fix login".into()),
            Some("Fix login".into())
        );
        assert_eq!(
            sent.pending("t1", "Fix login".into()),
            Some("Fix login".into()),
            "not marked until delivery is confirmed"
        );
        // Only a confirmed write marks it sent.
        sent.mark_sent("t1", "Fix login");
        assert_eq!(sent.pending("t1", "Fix login".into()), None);
    }

    #[test]
    fn toggle_default_on_and_roundtrip() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-inject-settings-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        let root = "/proj/toggle";
        assert!(is_enabled(root), "default must be ON");
        set_enabled(root, false).unwrap();
        assert!(!is_enabled(root));
        assert!(is_enabled("/proj/other"), "off is per-project");
        set_enabled(root, true).unwrap();
        assert!(is_enabled(root));
    }

    #[test]
    fn read_request_extracts_post_body_and_rejects_the_rest() {
        // Loopback pair so the parser is exercised over a real TcpStream.
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();

        let send = |raw: &str| -> Option<(Route, String)> {
            let raw = raw.to_string();
            let t = std::thread::spawn(move || {
                let mut c = TcpStream::connect(addr).unwrap();
                c.write_all(raw.as_bytes()).unwrap();
                // Keep the socket open until the server side is done reading.
                let mut buf = [0u8; 1];
                let _ = c.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = c.read(&mut buf);
            });
            let (mut s, _) = listener.accept().unwrap();
            let out = read_request(&mut s, "sekrit");
            respond_json(&mut s, NOTHING);
            t.join().unwrap();
            out
        };

        let body = r#"{"prompt":"p","cwd":"/x"}"#;
        let auth = "X-Agent-Console-Token: sekrit\r\nContent-Type: application/json\r\n";
        let good = format!(
            "POST /inject HTTP/1.1\r\nHost: l\r\n{auth}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&good), Some((Route::Inject, body.to_string())));
        // Header names are case-insensitive; a charset suffix is still JSON.
        let odd_case = format!(
            "POST /inject HTTP/1.1\r\nx-agent-console-token: sekrit\r\ncontent-type: application/json; charset=utf-8\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&odd_case), Some((Route::Inject, body.to_string())));
        // The connector relay shares the listener, token and gates.
        let mcp = format!(
            "POST /mcp HTTP/1.1\r\nHost: l\r\n{auth}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&mcp), Some((Route::Mcp, body.to_string())));
        let mcp_prefix_only = format!(
            "POST /mcpx HTTP/1.1\r\nHost: l\r\n{auth}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&mcp_prefix_only), None);

        // Wrong path, wrong method, missing length: all read as None.
        assert_eq!(
            send(&format!(
                "POST /other HTTP/1.1\r\n{auth}Content-Length: 2\r\n\r\n{{}}"
            )),
            None
        );
        assert_eq!(send(&format!("GET /inject HTTP/1.1\r\n{auth}\r\n")), None);
        assert_eq!(send(&format!("POST /inject HTTP/1.1\r\n{auth}\r\n")), None);

        // No token, wrong token, or a browser-shaped "simple" POST
        // (text/plain, no custom header): refused before the body is read.
        let no_token = format!(
            "POST /inject HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&no_token), None);
        let wrong_token = format!(
            "POST /inject HTTP/1.1\r\nX-Agent-Console-Token: sekrit2\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&wrong_token), None);
        let text_plain = format!(
            "POST /inject HTTP/1.1\r\nX-Agent-Console-Token: sekrit\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(send(&text_plain), None);
    }

    #[test]
    fn token_compare_is_exact() {
        assert!(token_matches("abc", "abc"));
        assert!(!token_matches("abc", "abd"));
        assert!(!token_matches("ab", "abc"));
        assert!(!token_matches("", "abc"));
    }
}
