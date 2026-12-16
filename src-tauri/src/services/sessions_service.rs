use parking_lot::Mutex;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedSession {
    pub id: String,
    pub name: String,
    pub cwd: String,
    pub created_at_ms: u64,
    #[serde(default)]
    pub scrollback: String,
    /// Which coding agent this session launches ("claude" | "codex"). Absent =
    /// Claude (the default, and the only option before agent selection existed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// Agent-side session id (Claude or Codex — both emit it via the
    /// UserPromptSubmit hook); used to auto-resume the conversation when the
    /// user reactivates this terminal. The alias reads files persisted before
    /// the field was renamed from `claudeSessionId`; saving rewrites it.
    #[serde(
        default,
        alias = "claudeSessionId",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_session_id: Option<String>,
    /// True once the rename suggestion has been offered for this session, so
    /// we don't re-suggest on every subsequent prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_suggested: Option<bool>,
    /// Archived sessions live in the sidebar's History section instead of the
    /// main list. Hidden, never auto-deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    /// Last time the session saw real activity (spawn, resume, prompt, or the
    /// close-time persist for live sessions). Drives auto-archiving.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_active_ms: Option<u64>,
    /// Model alias or full id last chosen for this session, replayed as
    /// `claude --model <model>` when the terminal spawns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Mode and effort last chosen in the composer: preset names of the
    /// agent profile (`plan`, `read-only`, `high`…). The webview maps them to
    /// launch flags through its own constant table; this file only stores
    /// the name, and a name that matches no preset adds nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Explain-simply mode, switched on in the composer: while true, the
    /// inject endpoint adds one constant instruction to every prompt of this
    /// session (see `inject_service`). Absent = off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explain: Option<bool>,
    /// "coordinator" when the session was opened as the project's
    /// coordinator: its CLI starts with the console's MCP server attached
    /// under that identity (see `coordinator_service`). Absent = a plain
    /// session. Only the name is stored; the webview maps it to a constant
    /// launch flag and any other value adds nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Isolated worktree this session runs in (path + branch + base). Absent =
    /// the session runs directly in the project checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<crate::services::worktree_service::WorktreeInfo>,
    /// D14: the agent's own id (`urn:agent-console:agent:<uuid>`), minted
    /// by the webview when the session is created; never the human's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    /// local | worktree | microvm | cloud
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_in: Option<String>,
    /// Network perimeter the console's gates enforce for this session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_hosts: Option<Vec<String>>,
}

/// Version of this store's file on disk (its top-level `schemaVersion`).
/// Raise it only together with a migration from every earlier version.
const STORE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
struct SessionsFile {
    #[serde(default)]
    by_project: HashMap<String, Vec<PersistedSession>>,
}

/// Produce a stable lookup key for a project path so the same folder always
/// maps to the same history bucket. History is indexed by the project path the
/// folder picker handed back; on Windows that picker can return the SAME
/// directory with a different drive-letter case or slash direction across app
/// versions/reinstalls. An exact-string HashMap key then misses and the user's
/// history looks erased even though it's still on disk under the old spelling.
/// We collapse those Windows-only variants (lowercase + forward slashes + no
/// trailing slash). POSIX paths are case-sensitive, so there we only trim a
/// trailing slash and never touch case.
fn normalize_key(raw: &str) -> String {
    // Windows verbatim/UNC-drive prefix (\\?\C:\...): pickers and recents can
    // disagree on it for the SAME folder, and with the prefix present the
    // drive-letter check below never fires — the two spellings then never
    // match, not even normalized. Strip it first.
    let raw = raw
        .strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(raw);
    let bytes = raw.as_bytes();
    let is_windows_path = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    if is_windows_path {
        let lowered = raw.to_lowercase().replace('\\', "/");
        let trimmed = lowered.trim_end_matches('/');
        // Keep a bare drive root as "c:/" rather than collapsing it to "c:".
        if trimmed.len() == 2 {
            format!("{trimmed}/")
        } else {
            trimmed.to_string()
        }
    } else {
        let trimmed = raw.trim_end_matches('/');
        if trimmed.is_empty() {
            "/".to_string()
        } else {
            trimmed.to_string()
        }
    }
}

pub struct SessionsService {
    lock: Mutex<()>,
}

impl SessionsService {
    pub fn new() -> Self {
        Self {
            lock: Mutex::new(()),
        }
    }

    fn dir() -> AppResult<PathBuf> {
        let dir = dirs::data_local_dir()
            .ok_or_else(|| AppError::Other("no data_local dir".into()))?
            .join("agent-console");
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    fn path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("sessions.json"))
    }

    fn bak_path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("sessions.json.bak"))
    }

    fn tmp_path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("sessions.json.tmp"))
    }

    /// Load the sessions file, distinguishing "no history yet" from "could not
    /// read existing history". A missing or empty file is a legitimate empty
    /// state (Ok(default)); a read or parse failure on an EXISTING file is an
    /// error so callers don't mistake unreadable data for "no sessions" and
    /// overwrite it. On parse failure we first try the `.bak` copy.
    fn load_file() -> AppResult<SessionsFile> {
        crate::services::persistence::load_json_store(
            &Self::path()?,
            &Self::bak_path()?,
            "sessions.json",
            Some(STORE_SCHEMA_VERSION),
        )
    }

    /// Write atomically: serialize to a temp file, back up the current good
    /// file, then rename the temp over the target. A crash mid-write can only
    /// damage the temp file, never the live sessions.json.
    fn write_file(file: &SessionsFile) -> AppResult<()> {
        crate::services::persistence::save_json_store(
            &Self::path()?,
            &Self::bak_path()?,
            &Self::tmp_path()?,
            "sessions.json",
            Some(STORE_SCHEMA_VERSION),
            file,
        )
    }

    pub fn list(&self, project_root: &str) -> AppResult<Vec<PersistedSession>> {
        self.list_recovering(project_root).map(|(v, _)| v)
    }

    /// list(), plus self-healing for the failure mode behind issue #72 round
    /// two: when BOTH sessions.json and its .bak are unparseable, load fails →
    /// the frontend's ready-gate blocks every persist — silently and forever
    /// (no toast fired because sessionsSave was never even called; the user
    /// worked all day, closed, and lost everything, reproducibly). Instead of
    /// holding all future persistence hostage to an old corrupt file:
    /// quarantine it (renamed, kept for recovery — evidence is never deleted)
    /// and start fresh so saving resumes. Returns the quarantine path so the
    /// UI can tell the user out loud.
    pub fn list_recovering(
        &self,
        project_root: &str,
    ) -> AppResult<(Vec<PersistedSession>, Option<String>)> {
        let _g = self.lock.lock();
        if let Ok(dir) = Self::dir() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let pruned = prune_quarantines(&dir, now);
            if pruned > 0 {
                tracing::info!("sessions: pruned {pruned} quarantined history file(s)");
            }
        }
        match Self::load_file() {
            Ok(file) => Ok((Self::pick(&file, project_root), None)),
            // History from a newer build is not corrupt: quarantining it
            // would hide it from that build. Report it and leave it be.
            Err(e) if crate::services::persistence::is_newer_schema(&e) => Err(e),
            Err(_) => {
                let path = Self::path()?;
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let quarantine = path.with_extension(format!("json.corrupt-{ts}"));
                // If even the rename fails, keep the old behavior (error out,
                // never overwrite) — but a successful quarantine unblocks
                // persistence for good.
                fs::rename(&path, &quarantine)?;
                tracing::warn!(
                    "sessions: corrupt history quarantined to {} — starting fresh",
                    quarantine.display()
                );
                Ok((Vec::new(), Some(quarantine.display().to_string())))
            }
        }
    }

    fn pick(file: &SessionsFile, project_root: &str) -> Vec<PersistedSession> {
        if let Some(v) = file.by_project.get(project_root) {
            return v.clone();
        }
        // No exact match: the path may be stored under an equivalent but
        // differently-spelled key (Windows drive-letter case / slash direction
        // drifted across versions). Recover by matching on the normalized key so
        // history isn't reported as lost. The next save() collapses it back to
        // the current spelling.
        let target = normalize_key(project_root);
        for (k, v) in &file.by_project {
            if normalize_key(k) == target {
                return v.clone();
            }
        }
        Vec::new()
    }

    pub fn save(&self, project_root: &str, mut sessions: Vec<PersistedSession>) -> AppResult<()> {
        // Scrollback is unbounded in memory (xterm keeps its own cap), but on
        // disk it multiplies: N sessions × M projects, cloned on every list().
        // Keep only the newest tail per session — enough to repaint a resumed
        // terminal, without letting sessions.json grow to tens of MB.
        for s in &mut sessions {
            cap_scrollback(&mut s.scrollback);
        }
        let _g = self.lock.lock();
        // If the existing file can't be read, abort rather than clobbering the
        // other projects' history with a blind overwrite.
        let mut file = Self::load_file()?;
        // Absorb any equivalent-but-differently-spelled keys for this same folder
        // into the current spelling, so old orphaned entries are migrated rather
        // than left as stale duplicates. Keep the exact current key; drop only
        // the equivalent variants.
        let target = normalize_key(project_root);
        file.by_project
            .retain(|k, _| k == project_root || normalize_key(k) != target);
        if sessions.is_empty() {
            file.by_project.remove(project_root);
        } else {
            file.by_project.insert(project_root.to_string(), sessions);
        }
        Self::write_file(&file)
    }
}

/// Persisted-scrollback cap: 100 KB is several screens of history — plenty to
/// repaint a resumed session. Trimming keeps the TAIL (newest output) and cuts
/// at a char boundary so the stored string stays valid UTF-8.
const SCROLLBACK_MAX_BYTES: usize = 100 * 1024;

fn cap_scrollback(s: &mut String) {
    if s.len() <= SCROLLBACK_MAX_BYTES {
        return;
    }
    let mut start = s.len() - SCROLLBACK_MAX_BYTES;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    s.replace_range(..start, "");
}

/// A corrupt history is set aside as `sessions.json.corrupt-<epoch>` so it can
/// be inspected; after this long nobody will, and the 165 KB files pile up.
pub const QUARANTINE_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

/// Delete `sessions.json.corrupt-<epoch>` files older than the max age (by
/// the epoch in their name). Returns how many went.
pub fn prune_quarantines(dir: &Path, now_secs: u64) -> usize {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(ts) = name.strip_prefix("sessions.json.corrupt-") else {
            continue;
        };
        let Ok(ts) = ts.parse::<u64>() else { continue };
        if now_secs.saturating_sub(ts) > QUARANTINE_MAX_AGE_SECS
            && fs::remove_file(entry.path()).is_ok()
        {
            n += 1;
        }
    }
    n
}

#[cfg(test)]
mod tests {

    #[test]
    fn prune_quarantines_drops_only_old_corrupt_files() {
        let dir = std::env::temp_dir().join(format!("ac-sess-q-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let now = 1_800_000_000u64;
        let old = dir.join(format!(
            "sessions.json.corrupt-{}",
            now - QUARANTINE_MAX_AGE_SECS - 1
        ));
        let fresh = dir.join(format!("sessions.json.corrupt-{}", now - 3600));
        let odd = dir.join("sessions.json.corrupt-notanumber");
        let live = dir.join("sessions.json");
        for p in [&old, &fresh, &odd, &live] {
            fs::write(p, "{}").unwrap();
        }
        assert_eq!(prune_quarantines(&dir, now), 1);
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(odd.exists());
        assert!(live.exists());
        assert_eq!(prune_quarantines(&dir, now), 0);
        let _ = fs::remove_dir_all(&dir);
    }
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn scrollback_cap_keeps_newest_tail_at_char_boundary() {
        let mut small = "hola".to_string();
        cap_scrollback(&mut small);
        assert_eq!(small, "hola", "under the cap: untouched");

        // Multibyte content straddling the cut point must not panic and must
        // keep the tail.
        let mut big = "ñ".repeat(SCROLLBACK_MAX_BYTES); // 2 bytes each
        big.push_str("FIN");
        cap_scrollback(&mut big);
        assert!(big.len() <= SCROLLBACK_MAX_BYTES);
        assert!(big.ends_with("FIN"), "newest output survives");
        assert!(big.starts_with('ñ'), "cut lands on a char boundary");
    }

    fn sample(id: &str) -> PersistedSession {
        PersistedSession {
            id: id.into(),
            name: format!("name-{id}"),
            cwd: "/tmp".into(),
            created_at_ms: 1,
            scrollback: "output".into(),
            agent: None,
            agent_session_id: None,
            name_suggested: None,
            model: None,
            mode: None,
            effort: None,
            explain: None,
            role: None,
            worktree: None,
            agent_id: None,
            runs_in: None,
            allowed_hosts: None,
            archived: None,
            last_active_ms: None,
        }
    }

    /// U3c: the composer's mode and effort survive a save, and a file written
    /// before they existed loads without them (and writes none back).
    #[test]
    fn mode_and_effort_round_trip_and_are_absent_by_default() {
        let mut s = sample("s1");
        s.mode = Some("plan".into());
        s.effort = Some("high".into());
        let json = serde_json::to_string(&s).unwrap();
        let back: PersistedSession = serde_json::from_str(&json).unwrap();
        assert_eq!(back.mode.as_deref(), Some("plan"));
        assert_eq!(back.effort.as_deref(), Some("high"));
        let old = r#"{"id":"s1","name":"n","cwd":"/tmp","createdAtMs":1,"scrollback":""}"#;
        let loaded: PersistedSession = serde_json::from_str(old).unwrap();
        assert!(loaded.mode.is_none() && loaded.effort.is_none());
        let again = serde_json::to_string(&loaded).unwrap();
        assert!(!again.contains("mode") && !again.contains("effort"));
    }

    /// Files persisted before the `claudeSessionId` → `agentSessionId` rename
    /// still load (serde alias), and re-serializing writes the new key only.
    #[test]
    fn agent_session_id_reads_legacy_key_and_writes_new_one() {
        let legacy = r#"{"id":"s1","name":"n","cwd":"/tmp","createdAtMs":1,
            "scrollback":"","claudeSessionId":"legacy-uuid"}"#;
        let s: PersistedSession = serde_json::from_str(legacy).unwrap();
        assert_eq!(s.agent_session_id.as_deref(), Some("legacy-uuid"));

        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"agentSessionId\":\"legacy-uuid\""));
        assert!(!json.contains("claudeSessionId"));

        // The new key round-trips too, of course.
        let s2: PersistedSession = serde_json::from_str(&json).unwrap();
        assert_eq!(s2.agent_session_id.as_deref(), Some("legacy-uuid"));
    }

    /// Exercises the real load/save code in an isolated data dir (via
    /// XDG_DATA_HOME, which dirs::data_local_dir respects) so the user's real
    /// sessions.json is never touched. One test fn on purpose: it mutates a
    /// process-global env var, so it must not race a sibling test.
    #[test]
    fn persistence_is_crash_safe() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-sessions-test-{}-{}", std::process::id(), nanos));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        let svc = SessionsService::new();
        let proj = "/proj/a";

        // 1. Fresh install (no file): empty, and crucially NOT an error.
        assert!(
            svc.list(proj).unwrap().is_empty(),
            "fresh list should be empty"
        );

        // 2. Save then read back; temp file must be renamed away (atomic write).
        svc.save(proj, vec![sample("s1"), sample("s2")]).unwrap();
        assert_eq!(svc.list(proj).unwrap().len(), 2);
        let path = SessionsService::path().unwrap();
        let bak = SessionsService::bak_path().unwrap();
        let tmp = SessionsService::tmp_path().unwrap();
        assert!(path.exists(), "main file should exist after save");
        assert!(!tmp.exists(), "atomic write must leave no .tmp behind");

        // 3. A later save snapshots the prior good file to .bak, and a save to a
        //    DIFFERENT project leaves this one's data intact.
        svc.save(proj, vec![sample("s1")]).unwrap();
        assert!(bak.exists(), "backup should exist after a second save");
        svc.save("/proj/b", vec![sample("b1")]).unwrap();
        assert_eq!(
            svc.list(proj).unwrap().len(),
            1,
            "proj a untouched by proj b save"
        );
        assert_eq!(svc.list("/proj/b").unwrap().len(), 1);

        // 4. CRITICAL: corrupt main file but a valid backup → recover from the
        //    backup, never silently report "no sessions".
        let good = std::fs::read_to_string(&bak).unwrap();
        std::fs::write(&path, "{ not valid json ").unwrap();
        std::fs::write(&bak, &good).unwrap();
        assert!(
            !svc.list(proj).unwrap().is_empty(),
            "corrupt main must recover from backup, not return empty"
        );

        // 4b. A BLANK main file (truncated by a crash or a full disk) is damage
        //     too, not "no sessions": recover from the backup — and the save
        //     that follows must not push the blank file over that backup.
        std::fs::write(&path, "").unwrap();
        assert!(
            !svc.list(proj).unwrap().is_empty(),
            "blank main must recover from backup, not return empty"
        );
        svc.save(proj, vec![sample("after-blank")]).unwrap();
        assert_eq!(
            std::fs::read_to_string(&bak).unwrap(),
            good,
            "a blank main file is never copied over the good backup"
        );
        assert_eq!(svc.list(proj).unwrap().len(), 1, "saving works after it");

        // 5. CRITICAL (contract revised for #72 round two): corrupt main AND
        //    no usable backup used to ERROR forever — which silently disabled
        //    ALL future persistence (the frontend ready-gate blocked every
        //    save, no signal, total loss on close). New contract: quarantine
        //    the corrupt file (bytes preserved for recovery), report it, and
        //    start fresh so saving RESUMES.
        std::fs::write(&path, "garbage").unwrap();
        std::fs::write(&bak, "also garbage").unwrap();
        let (sessions, quarantined) = svc.list_recovering(proj).unwrap();
        assert!(sessions.is_empty(), "fresh start after quarantine");
        let qpath = quarantined.expect("corrupt history must be quarantined, not fatal");
        assert_eq!(
            std::fs::read_to_string(&qpath).unwrap(),
            "garbage",
            "quarantine preserves the corrupt bytes for recovery"
        );
        assert!(!path.exists(), "corrupt file moved aside");
        // …and persistence works again immediately.
        svc.save(proj, vec![sample("post-recovery")]).unwrap();
        assert_eq!(svc.list(proj).unwrap().len(), 1, "saving resumed");

        let _ = std::fs::remove_dir_all(&base);
    }

    /// normalize_key collapses the Windows-only path variants (drive-letter
    /// case, slash direction, trailing slash) that caused history to look lost
    /// after an update, while keeping case-sensitive POSIX paths distinct.
    #[test]
    fn normalize_key_collapses_windows_variants() {
        // Same Windows folder spelled four ways → one key.
        let canon = normalize_key("C:\\Users\\Foo\\Proj");
        assert_eq!(canon, normalize_key("c:/users/foo/proj"));
        assert_eq!(canon, normalize_key("C:/Users/Foo/Proj/"));
        assert_eq!(canon, normalize_key("c:\\users\\foo\\proj\\"));
        assert_eq!(canon, "c:/users/foo/proj");

        // A bare drive root stays a drive root.
        assert_eq!(normalize_key("C:\\"), "c:/");
        assert_eq!(normalize_key("c:/"), "c:/");

        // Windows verbatim prefix (\\?\C:\…) collapses to the same key as the
        // plain spelling — pickers and recents can disagree on it for the
        // same folder, which made history look erased.
        assert_eq!(normalize_key(r"\\?\C:\Users\Foo\Proj"), canon);
        assert_eq!(normalize_key("//?/c:/users/foo/proj/"), canon);

        // POSIX: trailing slash trimmed, but case is preserved (case-sensitive FS).
        assert_eq!(normalize_key("/proj/a/"), "/proj/a");
        assert_eq!(normalize_key("/proj/a"), "/proj/a");
        assert_ne!(normalize_key("/Proj"), normalize_key("/proj"));
        assert_eq!(normalize_key("/"), "/");
    }

    /// History saved under one spelling of a Windows path is recovered when the
    /// project is reopened under an equivalent spelling, and the next save
    /// collapses the old key into the new one instead of leaving a duplicate.
    #[test]
    fn recovers_history_across_windows_path_spellings() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-sessions-norm-{}-{}", std::process::id(), nanos));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        let svc = SessionsService::new();
        let old_key = "C:\\Users\\Foo\\Proj";
        let new_key = "c:/users/foo/proj";

        // 1. History saved under the old spelling...
        svc.save(old_key, vec![sample("s1"), sample("s2")]).unwrap();

        // 2. ...is recovered when the folder is reopened under the new spelling.
        assert_eq!(
            svc.list(new_key).unwrap().len(),
            2,
            "history must be found under an equivalent Windows path spelling"
        );

        // 3. Saving under the new spelling collapses the old key — no duplicate
        //    bucket lingers, and the data lives under the current spelling.
        svc.save(new_key, vec![sample("s1")]).unwrap();
        let file = SessionsService::load_file().unwrap();
        assert_eq!(
            file.by_project.len(),
            1,
            "equivalent old key must be absorbed, not duplicated"
        );
        assert!(
            file.by_project.contains_key(new_key),
            "data should live under the current spelling after save"
        );
        assert_eq!(
            svc.list(old_key).unwrap().len(),
            1,
            "old spelling still resolves"
        );
        assert_eq!(svc.list(new_key).unwrap().len(), 1, "new spelling resolves");

        let _ = std::fs::remove_dir_all(&base);
    }
}
