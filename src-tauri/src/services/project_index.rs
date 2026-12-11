//! Which per-project files belong to which project (V1 F2b).
//!
//! Per-project history (ledger, activity, scheduler runs, …) used to be named
//! by a hash of the project's absolute path alone, so moving a repository to
//! another folder orphaned all of it. `projects-index.json` records, for each
//! project, the file key its history is stored under, the path it lives at
//! and — for a git repository — a fingerprint of the repository itself. A
//! repository that turns up at a new path while its old path is gone keeps
//! its history.
//!
//! Nothing is ever renamed or moved on disk. A project that already has
//! history keeps the file name it has (`persistence::project_file_key`), so
//! an older build still finds it at its original path.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::services::persistence::{load_json_store, project_file_key, save_json_store};
use crate::services::proc;

const SCHEMA: u32 = 1;
const NAME: &str = "projects-index.json";

/// Every directory that holds files named by a project key, with what each
/// store appends to the key. Used to tell whether a key has history.
const STORES: &[(&str, &str)] = &[
    ("testigo", ""),
    ("activity", ""),
    ("scheduler-history", ""),
    ("inject-log", ""),
    ("semantic-index", ".json"),
    ("worklog-marks", ".json"),
    ("memory-feedback", ".json"),
    ("assistant-log", ""),
];

/// What identifies a git repository wherever it is checked out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    /// SHA of the root commit reachable from HEAD (the smallest, when a
    /// history has several roots).
    pub root_commit: String,
    /// `origin`, normalized and WITHOUT credentials (see `normalize_remote`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
}

impl Fingerprint {
    /// Same repository: same root commit, and the same remote when both
    /// sides have one (a fork shares the root commit but not the remote).
    fn same_repo(&self, other: &Fingerprint) -> bool {
        self.root_commit == other.root_commit
            && match (&self.remote, &other.remote) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub id: String,
    /// File name the project's history is stored under in every store.
    pub key: String,
    /// Where the project lives now.
    pub paths: Vec<String>,
    /// Where it lived before it was found at a new path.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub former_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<Fingerprint>,
    /// The paths this history was taken over from when the console followed
    /// a moved repository by itself, until the ledger has recorded it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_move: Option<Vec<String>>,
    /// A history a person gave to this folder, until the ledger has recorded
    /// that they did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_adoption: Option<PendingAdoption>,
}

/// An adoption by hand that the ledger still owes a `history_adopted` for.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingAdoption {
    pub from: Vec<String>,
    pub to: String,
    pub left_behind_events: usize,
    /// When the person decided (ms).
    pub decided_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexFile {
    #[serde(default)]
    projects: Vec<ProjectEntry>,
}

fn data_dir() -> AppResult<PathBuf> {
    let dir = dirs::data_local_dir()
        .ok_or_else(|| AppError::Other("no data_local dir".into()))?
        .join("agent-console");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// The index as last read, with what the file looked like then. Another
/// process (a second window) may write the file: a changed size or mtime
/// means read it again.
struct Cached {
    path: PathBuf,
    stamp: Option<(SystemTime, u64)>,
    file: IndexFile,
}

static STATE: Mutex<Option<Cached>> = Mutex::new(None);

fn stamp_of(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn load(dir: &Path, state: &mut Option<Cached>) -> AppResult<IndexFile> {
    let path = dir.join(NAME);
    let stamp = stamp_of(&path);
    if let Some(c) = state.as_ref() {
        if c.path == path && c.stamp == stamp {
            return Ok(c.file.clone());
        }
    }
    let file: IndexFile =
        load_json_store(&path, &dir.join(format!("{NAME}.bak")), NAME, Some(SCHEMA))?;
    *state = Some(Cached {
        path,
        stamp,
        file: file.clone(),
    });
    Ok(file)
}

fn save(dir: &Path, state: &mut Option<Cached>, mut file: IndexFile) -> AppResult<()> {
    // An entry whose folder is gone and that never stored anything has
    // nothing to hand over to anyone.
    file.projects
        .retain(|p| p.paths.iter().any(|x| is_dir(x)) || key_has_history(dir, &p.key));
    let path = dir.join(NAME);
    save_json_store(
        &path,
        &dir.join(format!("{NAME}.bak")),
        &dir.join(format!("{NAME}.tmp")),
        NAME,
        Some(SCHEMA),
        &file,
    )?;
    *state = Some(Cached {
        stamp: stamp_of(&path),
        path,
        file,
    });
    Ok(())
}

fn is_dir(path: &str) -> bool {
    Path::new(path).is_dir()
}

fn key_has_history(dir: &Path, key: &str) -> bool {
    STORES
        .iter()
        .any(|(store, suffix)| dir.join(store).join(format!("{key}{suffix}")).exists())
}

fn git_lines(root: &str, args: &[&str]) -> Option<Vec<String>> {
    let out = proc::command("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(|l| l.trim().to_string())
            .collect(),
    )
}

/// A remote URL reduced to `host/path`: no scheme, no user, no password or
/// token, no `.git`. The index is a plain JSON file, and a remote URL is a
/// common place for a credential.
pub(crate) fn normalize_remote(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    if url.is_empty() {
        return None;
    }
    let (host, path) = if let Some((_, rest)) = url.split_once("://") {
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
        (host.to_string(), path.to_string())
    } else if let Some((before, path)) = url.split_once(':').filter(|(b, _)| !b.contains('/')) {
        // scp-like: user@host:owner/repo
        let host = before.rsplit_once('@').map_or(before, |(_, h)| h);
        (host.to_string(), path.to_string())
    } else {
        // A local path.
        return Some(url.to_string());
    };
    if host.is_empty() {
        return None;
    }
    Some(format!(
        "{}/{}",
        host.to_ascii_lowercase(),
        path.trim_start_matches('/')
    ))
}

/// The fingerprint of the repository whose main checkout is exactly `root`.
///
/// None for anything else, on purpose: a subfolder of a repository shares
/// its root commit with every sibling folder, a linked worktree is a second
/// checkout that comes and goes, and a shallow clone does not have the real
/// root commit. Those are identified by path alone, as before.
fn fingerprint(root: &str) -> Option<Fingerprint> {
    if !is_dir(root) {
        return None;
    }
    let facts = git_lines(
        root,
        &[
            "rev-parse",
            "--is-shallow-repository",
            "--git-dir",
            "--git-common-dir",
            "--show-prefix",
        ],
    )?;
    let shallow = facts.first()?;
    let git_dir = facts.get(1)?;
    let common_dir = facts.get(2)?;
    let prefix = facts.get(3).map(String::as_str).unwrap_or("");
    if shallow != "false" || git_dir != common_dir || !prefix.is_empty() {
        return None;
    }
    let root_commit = git_lines(root, &["rev-list", "--max-parents=0", "HEAD"])?
        .into_iter()
        .filter(|l| l.len() >= 40 && l.chars().all(|c| c.is_ascii_hexdigit()))
        .min()?;
    let remote = git_lines(root, &["config", "--get", "remote.origin.url"])
        .and_then(|l| l.into_iter().next())
        .and_then(|u| normalize_remote(&u));
    Some(Fingerprint {
        root_commit,
        remote,
    })
}

fn fresh_key(legacy: &str) -> String {
    let prefix = legacy.rsplit_once('-').map_or("project", |(p, _)| p);
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}.jsonl", &id[..16])
}

/// The name for a path that is not there and whose path-derived name now
/// belongs to another project (the old path of a moved repository). Derived
/// from the path alone, so every lookup answers the same file without the
/// index remembering a folder that does not exist.
fn absent_key(project_root: &str, legacy: &str) -> String {
    let prefix = legacy.rsplit_once('-').map_or("project", |(p, _)| p);
    let mut h = Sha256::new();
    h.update(b"agent-console/absent-path\0");
    h.update(project_root.as_bytes());
    let hex: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    format!("{prefix}-{}.jsonl", &hex[..16])
}

fn resolve(dir: &Path, state: &mut Option<Cached>, project_root: &str) -> AppResult<String> {
    let mut file = load(dir, state)?;

    // 1. A path the index knows: its history, whatever is there now.
    if let Some(i) = file
        .projects
        .iter()
        .position(|p| p.paths.iter().any(|x| x == project_root))
    {
        if file.projects[i].fingerprint.is_none() {
            // Not a repository when first seen (or no commit yet).
            if let Some(fp) = fingerprint(project_root) {
                file.projects[i].fingerprint = Some(fp);
                let key = file.projects[i].key.clone();
                save(dir, state, file)?;
                return Ok(key);
            }
        }
        return Ok(file.projects[i].key.clone());
    }

    let legacy = project_file_key(project_root);
    let owned = |file: &IndexFile, key: &str| file.projects.iter().any(|p| p.key == key);

    // A folder that is not there cannot be told apart from anything: name it
    // the way it has always been named and remember nothing.
    if !is_dir(project_root) {
        return Ok(if owned(&file, &legacy) {
            absent_key(project_root, &legacy)
        } else {
            legacy
        });
    }

    let fp = fingerprint(project_root);
    let legacy_free = !owned(&file, &legacy);

    // 2. History written under this very path before the index existed.
    if legacy_free && key_has_history(dir, &legacy) {
        file.projects.push(ProjectEntry {
            id: uuid::Uuid::new_v4().to_string(),
            key: legacy.clone(),
            paths: vec![project_root.to_string()],
            former_paths: Vec::new(),
            fingerprint: fp,
            pending_move: None,
            pending_adoption: None,
        });
        save(dir, state, file)?;
        return Ok(legacy);
    }

    // 3. The same repository, and the one place it was known at is gone:
    //    it was moved. Exactly one candidate, or the human decides.
    if let Some(fp) = &fp {
        let moved: Vec<usize> = file
            .projects
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                p.fingerprint.as_ref().is_some_and(|x| x.same_repo(fp))
                    && !p.paths.iter().any(|x| is_dir(x))
            })
            .map(|(i, _)| i)
            .collect();
        if let [i] = moved[..] {
            let entry = &mut file.projects[i];
            let old = std::mem::replace(&mut entry.paths, vec![project_root.to_string()]);
            let mut from = entry.pending_move.take().unwrap_or_default();
            from.extend(old.iter().cloned());
            from.retain(|p| p != project_root);
            entry.pending_move = Some(from);
            for p in old {
                if !entry.former_paths.contains(&p) {
                    entry.former_paths.push(p);
                }
            }
            entry.former_paths.retain(|p| p != project_root);
            entry.fingerprint = Some(fp.clone());
            let key = entry.key.clone();
            tracing::info!("project history follows a moved repository to its new folder");
            save(dir, state, file)?;
            return Ok(key);
        }
    }

    // 4. A project seen for the first time.
    let key = if legacy_free {
        legacy
    } else {
        fresh_key(&legacy)
    };
    file.projects.push(ProjectEntry {
        id: uuid::Uuid::new_v4().to_string(),
        key: key.clone(),
        paths: vec![project_root.to_string()],
        former_paths: Vec::new(),
        fingerprint: fp,
        pending_move: None,
        pending_adoption: None,
    });
    save(dir, state, file)?;
    Ok(key)
}

/// The file name this project's history is stored under. Same shape as
/// `persistence::project_file_key` (`<name>-<16 hex>.jsonl`), and equal to it
/// for a project that has always lived at this path.
///
/// Never fails: when the index cannot be read (damaged, or written by a
/// newer build) the answer is the path-derived name, and the index is left
/// untouched.
pub fn file_key(project_root: &str) -> String {
    let resolved = data_dir().and_then(|dir| {
        let mut state = STATE.lock();
        resolve(&dir, &mut state, project_root)
    });
    match resolved {
        Ok(key) => key,
        Err(e) => {
            tracing::warn!("project index unavailable, using the path-derived name: {e}");
            project_file_key(project_root)
        }
    }
}

/// The paths the console took this project's history over from by itself
/// (a moved repository) and the ledger has not recorded yet.
pub fn pending_move(project_root: &str) -> Option<Vec<String>> {
    let dir = data_dir().ok()?;
    let mut state = STATE.lock();
    let file = load(&dir, &mut state).ok()?;
    file.projects
        .into_iter()
        .find(|p| p.paths.iter().any(|x| x == project_root))?
        .pending_move
}

/// The ledger has recorded the move.
pub fn clear_pending_move(project_root: &str) {
    let Ok(dir) = data_dir() else { return };
    let mut state = STATE.lock();
    let Ok(mut file) = load(&dir, &mut state) else {
        return;
    };
    let mut changed = false;
    for p in &mut file.projects {
        if p.paths.iter().any(|x| x == project_root) && p.pending_move.take().is_some() {
            changed = true;
        }
    }
    if changed {
        if let Err(e) = save(&dir, &mut state, file) {
            tracing::warn!("project index: could not clear a recorded move: {e}");
        }
    }
}

/// Where the project that used to live at `old_path` lives now.
///
/// Some only when nothing is left to guess: `old_path` is not there, exactly
/// one project has it among its former paths, and that project lives at
/// exactly one path, which exists. Anything else is None. Read-only.
pub fn moved_to(old_path: &str) -> Option<String> {
    if is_dir(old_path) {
        return None;
    }
    let dir = data_dir().ok()?;
    let mut state = STATE.lock();
    let file = load(&dir, &mut state).ok()?;
    let mut owners = file.projects.iter().filter(|p| {
        p.former_paths.iter().any(|x| x == old_path) && !p.paths.iter().any(|x| x == old_path)
    });
    let owner = owners.next()?;
    if owners.next().is_some() {
        return None;
    }
    match &owner.paths[..] {
        [now] if is_dir(now) => Some(now.clone()),
        _ => None,
    }
}

/// The adoption by hand this project's ledger has not recorded yet.
pub fn pending_adoption(project_root: &str) -> Option<PendingAdoption> {
    let dir = data_dir().ok()?;
    let mut state = STATE.lock();
    let file = load(&dir, &mut state).ok()?;
    file.projects
        .into_iter()
        .find(|p| p.paths.iter().any(|x| x == project_root))?
        .pending_adoption
}

/// The ledger has recorded the adoption.
pub fn clear_pending_adoption(project_root: &str) {
    let Ok(dir) = data_dir() else { return };
    let mut state = STATE.lock();
    let Ok(mut file) = load(&dir, &mut state) else {
        return;
    };
    let mut changed = false;
    for p in &mut file.projects {
        if p.paths.iter().any(|x| x == project_root) && p.pending_adoption.take().is_some() {
            changed = true;
        }
    }
    if changed {
        if let Err(e) = save(&dir, &mut state, file) {
            tracing::warn!("project index: could not clear a recorded adoption: {e}");
        }
    }
}

// ---- adoption by hand ------------------------------------------------------

/// A history no folder is using, that the human may give to this project.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCandidate {
    pub key: String,
    /// The folder name the history was started under.
    pub name: String,
    /// Where it lived, when that is known.
    pub former_paths: Vec<String>,
    /// Records in its ledger.
    pub ledger_events: usize,
    /// Timestamp (ms) of its last ledger record.
    pub last_ts: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdoptableHistories {
    /// Ledger records this folder already has under its own history. They
    /// stay on disk when another history is adopted, and can be adopted back.
    pub current_events: usize,
    pub candidates: Vec<HistoryCandidate>,
    /// Why this project's adoption is not in the ledger yet, when it is not.
    /// It is written before the next record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record_pending: Option<String>,
}

/// What an adoption did.
#[derive(Debug, Clone, PartialEq)]
pub struct Adoption {
    pub key: String,
    pub from: Vec<String>,
    pub left_behind_events: usize,
}

/// `<name>-<16 hex>.jsonl`: the only shape a project key has. A key arrives
/// from a directory listing or from the webview; nothing else names a file.
fn is_key(key: &str) -> bool {
    let Some(stem) = key.strip_suffix(".jsonl") else {
        return false;
    };
    let Some((name, hash)) = stem.rsplit_once('-') else {
        return false;
    };
    name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && hash.len() == 16
        && hash.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
}

fn keys_on_disk(dir: &Path) -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    for (store, suffix) in STORES {
        let Ok(entries) = fs::read_dir(dir.join(store)) else {
            continue;
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(key) = name.strip_suffix(suffix) else {
                continue;
            };
            if is_key(key) && !keys.iter().any(|k| k == key) {
                keys.push(key.to_string());
            }
        }
    }
    keys.sort();
    keys
}

/// Count, last timestamp and working directories of a ledger file.
fn ledger_facts(dir: &Path, key: &str) -> (usize, Option<i64>, Vec<String>) {
    let Ok(txt) = fs::read_to_string(dir.join("testigo").join(key)) else {
        return (0, None, Vec::new());
    };
    let mut count = 0;
    let mut last_ts = None;
    let mut cwds: Vec<String> = Vec::new();
    for line in txt.lines().filter(|l| !l.trim().is_empty()) {
        count += 1;
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(ts) = v.get("ts").and_then(|t| t.as_i64()) {
            last_ts = Some(ts);
        }
        if let Some(cwd) = v.pointer("/payload/cwd").and_then(|c| c.as_str()) {
            if cwds.len() < 64 && !cwds.iter().any(|c| c == cwd) {
                cwds.push(cwd.to_string());
            }
        }
    }
    (count, last_ts, cwds)
}

/// The path a pre-index history was started at: a known folder, or a folder
/// its own ledger mentions, whose path-derived name is this key.
fn origin_of(key: &str, cwds: &[String]) -> Option<String> {
    let recents = crate::services::projects_service::load()
        .into_iter()
        .map(|r| r.path);
    let from_ledger = cwds.iter().flat_map(|c| {
        Path::new(c)
            .ancestors()
            .map(|a| a.to_string_lossy().to_string())
            .collect::<Vec<_>>()
    });
    recents
        .chain(from_ledger)
        .find(|p| project_file_key(p) == key)
}

fn candidates(dir: &Path, file: &IndexFile, own_key: &str) -> Vec<HistoryCandidate> {
    let mut out = Vec::new();
    for key in keys_on_disk(dir) {
        if key == own_key {
            continue;
        }
        let (ledger_events, last_ts, cwds) = ledger_facts(dir, &key);
        let former_paths = match file.projects.iter().find(|p| p.key == key) {
            // In use by a folder that is there.
            Some(p) if p.paths.iter().any(|x| is_dir(x)) => continue,
            Some(p) => p.paths.iter().chain(&p.former_paths).cloned().collect(),
            None => match origin_of(&key, &cwds) {
                // A project that simply has not been opened since the index
                // exists: its history is its own.
                Some(origin) if is_dir(&origin) => continue,
                Some(origin) => vec![origin],
                None => Vec::new(),
            },
        };
        let name = key.rsplit_once('-').map_or(key.as_str(), |(n, _)| n);
        out.push(HistoryCandidate {
            name: name.to_string(),
            key,
            former_paths,
            ledger_events,
            last_ts,
        });
    }
    out.sort_by(|a, b| b.last_ts.cmp(&a.last_ts).then(a.key.cmp(&b.key)));
    out
}

/// The histories this project could take over.
pub fn adoptable(project_root: &str) -> AppResult<AdoptableHistories> {
    let dir = data_dir()?;
    let mut state = STATE.lock();
    let own_key = resolve(&dir, &mut state, project_root)?;
    let file = load(&dir, &mut state)?;
    Ok(AdoptableHistories {
        current_events: ledger_facts(&dir, &own_key).0,
        candidates: candidates(&dir, &file, &own_key),
        record_pending: None,
    })
}

/// Make `key` this project's history, on the human's word. Nothing is moved
/// or deleted: the history the folder had stays on disk under its own name
/// and becomes adoptable itself.
///
/// The index is saved with the adoption still owed to the ledger
/// (`pending_adoption`): the reassignment and the debt land in one write, so
/// no failure after this point leaves the adopted chain without its
/// `history_adopted`.
pub fn adopt(project_root: &str, key: &str, decided_at: i64) -> AppResult<Adoption> {
    if !is_dir(project_root) {
        return Err(AppError::Other("the project folder does not exist".into()));
    }
    let dir = data_dir()?;
    let mut state = STATE.lock();
    let own_key = resolve(&dir, &mut state, project_root)?;
    let mut file = load(&dir, &mut state)?;
    let Some(chosen) = candidates(&dir, &file, &own_key)
        .into_iter()
        .find(|c| c.key == key)
    else {
        return Err(AppError::Other(
            "that history is in use or does not exist".into(),
        ));
    };
    for p in &mut file.projects {
        if p.paths.iter().any(|x| x == project_root) {
            p.paths.retain(|x| x != project_root);
            p.pending_move = None;
            p.pending_adoption = None;
            if !p.former_paths.iter().any(|x| x == project_root) {
                p.former_paths.push(project_root.to_string());
            }
        }
    }
    let fp = fingerprint(project_root);
    let left_behind_events = ledger_facts(&dir, &own_key).0;
    let pending = Some(PendingAdoption {
        from: chosen.former_paths.clone(),
        to: project_root.to_string(),
        left_behind_events,
        decided_at,
    });
    match file.projects.iter_mut().find(|p| p.key == chosen.key) {
        Some(entry) => {
            let old = std::mem::replace(&mut entry.paths, vec![project_root.to_string()]);
            for p in old {
                if !entry.former_paths.contains(&p) {
                    entry.former_paths.push(p);
                }
            }
            entry.former_paths.retain(|p| p != project_root);
            entry.fingerprint = fp;
            entry.pending_move = None;
            entry.pending_adoption = pending.clone();
        }
        None => file.projects.push(ProjectEntry {
            id: uuid::Uuid::new_v4().to_string(),
            key: chosen.key.clone(),
            paths: vec![project_root.to_string()],
            former_paths: chosen.former_paths.clone(),
            fingerprint: fp,
            pending_move: None,
            pending_adoption: pending.clone(),
        }),
    }
    save(&dir, &mut state, file)?;
    Ok(Adoption {
        key: chosen.key,
        from: chosen.former_paths,
        left_behind_events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::persistence::NEWER_SCHEMA;
    use crate::services::testigo_service::TestigoService;

    fn git(dir: &Path, args: &[&str]) {
        let out = proc::command("git")
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.com",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn repo(dir: &Path, remote: Option<&str>) {
        fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
        fs::write(dir.join("a.txt"), "a").unwrap();
        git(dir, &["add", "a.txt"]);
        git(dir, &["commit", "-q", "-m", "first"]);
        if let Some(url) = remote {
            git(dir, &["remote", "add", "origin", url]);
        }
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    fn prompt(t: &TestigoService, root: &str, ts: i64) {
        t.on_prompt(root, ts, Some("t1"), Some("s1"), Some("hello"), None, None)
            .unwrap();
    }

    #[test]
    fn a_remote_is_stored_without_its_credentials() {
        let n = |u: &str| normalize_remote(u).unwrap();
        assert_eq!(n("https://github.com/Acme/App.git"), "github.com/Acme/App");
        assert_eq!(
            n("https://user:s3cr3t@GitHub.com/Acme/App.git/"),
            "github.com/Acme/App"
        );
        assert_eq!(n("git@github.com:Acme/App.git"), "github.com/Acme/App");
        assert_eq!(n("ssh://git@github.com/Acme/App"), "github.com/Acme/App");
        assert_eq!(n("/srv/git/app.git"), "/srv/git/app");
        assert_eq!(normalize_remote("  "), None);
    }

    /// One fn on purpose: the index reads XDG_DATA_HOME, which is process-wide.
    #[test]
    fn history_follows_a_moved_repository_and_nothing_else() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("ac-index-{}-{nanos}", std::process::id()));
        let data = base.join("data");
        fs::create_dir_all(&data).unwrap();
        std::env::set_var("XDG_DATA_HOME", &data);
        let index = data.join("agent-console").join(NAME);
        let testigo = TestigoService::new();

        // ---- a repository is moved: same ledger, chain intact -------------
        let a = base.join("a").join("proj");
        let b = base.join("b").join("proj");
        repo(&a, Some("https://bot:s3cr3t@example.com/acme/proj.git"));
        prompt(&testigo, &s(&a), 1);
        prompt(&testigo, &s(&a), 2);
        let ledger = TestigoService::ledger_path(&s(&a)).unwrap();
        // A first project is named exactly as before the index existed.
        assert_eq!(
            ledger.file_name().unwrap().to_string_lossy(),
            project_file_key(&s(&a))
        );
        let before = fs::read(&ledger).unwrap();
        let recorded = testigo.verify(&s(&a)).unwrap().total;
        assert!(!fs::read_to_string(&index).unwrap().contains("s3cr3t"));

        fs::create_dir_all(b.parent().unwrap()).unwrap();
        fs::rename(&a, &b).unwrap();
        assert_eq!(TestigoService::ledger_path(&s(&b)).unwrap(), ledger);
        prompt(&testigo, &s(&b), 3);
        let after = fs::read(&ledger).unwrap();
        assert!(after.starts_with(&before), "the old records are untouched");
        let report = testigo.verify(&s(&b)).unwrap();
        assert!(report.ok, "the chain continues across the move");
        // The console decided that by itself, so the ledger says so, once.
        let moves: Vec<_> = testigo
            .list(&s(&b), None, None)
            .unwrap()
            .into_iter()
            .filter(|e| e.kind == "history_adopted")
            .collect();
        assert_eq!(moves.len(), 1);
        assert_eq!(moves[0].actor, "console");
        assert_eq!(moves[0].payload["mode"], "moved");
        assert_eq!(moves[0].payload["from"][0], s(&a));
        assert_eq!(pending_move(&s(&b)), None);
        assert!(report.total > recorded, "and the new record joined it");

        // ---- the old path, while nothing is there, has one stable name -----
        let absent = file_key(&s(&a));
        assert_eq!(absent, file_key(&s(&a)), "the same file on every lookup");
        assert_ne!(Some(absent.as_str()), ledger.file_name().unwrap().to_str());
        assert!(is_key(&absent));
        assert!(
            !fs::read_to_string(&index).unwrap().contains(&absent),
            "and the index remembers nothing of a folder that is not there"
        );

        // ---- another project appears at the old path: its own history -----
        repo(&a, None);
        let other = TestigoService::ledger_path(&s(&a)).unwrap();
        assert_ne!(other, ledger, "a path that was reused is a new project");
        assert!(!other.exists());
        // The service already wrote for this path in this process: the new
        // project's ledger must start its own chain, not continue the old.
        prompt(&testigo, &s(&a), 4);
        assert!(testigo.verify(&s(&a)).unwrap().ok);
        assert!(testigo.verify(&s(&b)).unwrap().ok);

        // ---- a second clone while the first is still there: its own -------
        let c = base.join("c").join("proj");
        fs::create_dir_all(&c).unwrap();
        git(&base, &["clone", "-q", &s(&b), &s(&c)]);
        git(
            &c,
            &[
                "remote",
                "set-url",
                "origin",
                "git@example.com:acme/proj.git",
            ],
        );
        assert_eq!(fingerprint(&s(&c)), fingerprint(&s(&b)));
        assert_ne!(TestigoService::ledger_path(&s(&c)).unwrap(), ledger);

        // ---- a linked worktree and a subfolder have no fingerprint --------
        let wt = base.join("wt");
        git(&b, &["worktree", "add", "-q", &s(&wt)]);
        assert_eq!(fingerprint(&s(&wt)), None);
        fs::create_dir_all(b.join("sub")).unwrap();
        assert_eq!(fingerprint(&s(&b.join("sub"))), None);

        // ---- a folder without git is known by its path only ---------------
        let plain = base.join("plain");
        let plain2 = base.join("plain2");
        fs::create_dir_all(&plain).unwrap();
        prompt(&testigo, &s(&plain), 4);
        let plain_ledger = TestigoService::ledger_path(&s(&plain)).unwrap();
        fs::rename(&plain, &plain2).unwrap();
        let moved_plain = TestigoService::ledger_path(&s(&plain2)).unwrap();
        assert_ne!(
            moved_plain, plain_ledger,
            "nothing proves it is the same folder"
        );
        assert!(plain_ledger.exists(), "and its history stays where it was");

        // ---- the human gives the orphaned history to the moved folder -----
        let offer = adoptable(&s(&plain2)).unwrap();
        let plain_key = plain_ledger
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let found = offer
            .candidates
            .iter()
            .find(|c| c.key == plain_key)
            .unwrap();
        assert_eq!(found.former_paths, vec![s(&plain)]);
        assert!(found.ledger_events > 0);
        assert!(
            !offer
                .candidates
                .iter()
                .any(|x| x.key == project_file_key(&s(&c))),
            "a history whose folder is there is nobody else's to take"
        );
        assert!(adopt(&s(&plain2), "../../etc/passwd", 5).is_err());
        assert!(adopt(
            &s(&plain2),
            &ledger.file_name().unwrap().to_string_lossy(),
            5
        )
        .is_err());
        let done = adopt(&s(&plain2), &plain_key, 5).unwrap();
        assert_eq!(done.from, vec![s(&plain)]);
        assert_eq!(
            TestigoService::ledger_path(&s(&plain2)).unwrap(),
            plain_ledger
        );
        let manual = |root: &Path| -> Vec<crate::services::testigo_service::ProofEvent> {
            testigo
                .list(&s(root), None, None)
                .unwrap()
                .into_iter()
                .filter(|e| e.kind == "history_adopted" && e.payload["mode"] == "manual")
                .collect()
        };
        // The command writes the record at once; the next event adds none.
        testigo.on_history_adopted(&s(&plain2), 5).unwrap();
        prompt(&testigo, &s(&plain2), 5);
        let recorded = manual(&plain2);
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].actor, "human");
        assert_eq!(recorded[0].payload["from"][0], s(&plain));
        assert_eq!(recorded[0].payload["decidedAt"], 5);
        assert_eq!(pending_adoption(&s(&plain2)), None);
        assert!(testigo.verify(&s(&plain2)).unwrap().ok);
        // What was kept under the old path (scheduler jobs) can follow too.
        assert_eq!(moved_to(&s(&plain)), Some(s(&plain2)));
        assert_eq!(moved_to(&s(&plain2)), None, "a folder that is there");
        assert_eq!(moved_to(&s(&a)), None, "a path another project lives at");

        // ---- adopted while witnessing is off: owed until it is back on ----
        let (w1, w2) = (base.join("w1"), base.join("w2"));
        fs::create_dir_all(&w1).unwrap();
        prompt(&testigo, &s(&w1), 6);
        let w_ledger = TestigoService::ledger_path(&s(&w1)).unwrap();
        let w_key = w_ledger.file_name().unwrap().to_string_lossy().to_string();
        fs::rename(&w1, &w2).unwrap();
        let off = crate::services::testigo_service::TestigoSettings {
            witness: false,
            ..Default::default()
        };
        testigo.set_settings(&s(&w2), off.clone()).unwrap();
        adopt(&s(&w2), &w_key, 7).unwrap();
        assert!(
            testigo.on_history_adopted(&s(&w2), 7).is_err(),
            "the command is told the record is not there"
        );
        assert_eq!(pending_adoption(&s(&w2)).unwrap().decided_at, 7);
        let before_on = fs::read_to_string(&w_ledger).unwrap();
        assert!(!before_on.contains("history_adopted"));
        let on = crate::services::testigo_service::TestigoSettings {
            witness: true,
            ..off
        };
        testigo.set_settings(&s(&w2), on).unwrap();
        prompt(&testigo, &s(&w2), 8);
        let recorded = manual(&w2);
        assert_eq!(recorded.len(), 1, "written once, with the first record");
        assert_eq!(recorded[0].payload["decidedAt"], 7);
        let kinds: Vec<String> = testigo
            .list(&s(&w2), None, None)
            .unwrap()
            .into_iter()
            .map(|e| e.kind)
            .collect();
        let at = |k: &str| kinds.iter().position(|x| x == k).unwrap();
        assert!(at("history_adopted") < at("witness_set"));
        assert_eq!(pending_adoption(&s(&w2)), None);
        assert!(testigo.verify(&s(&w2)).unwrap().ok);

        // ---- adopted while the ledger cannot be written: owed, then once --
        let (f1, f2) = (base.join("f1"), base.join("f2"));
        fs::create_dir_all(&f1).unwrap();
        prompt(&testigo, &s(&f1), 9);
        let f_ledger = TestigoService::ledger_path(&s(&f1)).unwrap();
        let f_key = f_ledger.file_name().unwrap().to_string_lossy().to_string();
        fs::rename(&f1, &f2).unwrap();
        adopt(&s(&f2), &f_key, 10).unwrap();
        let aside = f_ledger.with_extension("aside");
        fs::rename(&f_ledger, &aside).unwrap();
        fs::create_dir(&f_ledger).unwrap();
        assert!(testigo.on_history_adopted(&s(&f2), 10).is_err());
        assert!(testigo
            .on_prompt(&s(&f2), 10, Some("t1"), Some("s1"), Some("x"), None, None)
            .is_err());
        assert!(pending_adoption(&s(&f2)).is_some(), "still owed");
        fs::remove_dir(&f_ledger).unwrap();
        fs::rename(&aside, &f_ledger).unwrap();
        prompt(&testigo, &s(&f2), 11);
        prompt(&testigo, &s(&f2), 12);
        assert_eq!(manual(&f2).len(), 1, "once, before the first record");
        assert_eq!(pending_adoption(&s(&f2)), None);
        assert!(testigo.verify(&s(&f2)).unwrap().ok);

        // ---- an index written before this field existed still reads -------
        let old_entry: ProjectEntry =
            serde_json::from_str(r#"{"id":"i","key":"k-0000000000000000.jsonl","paths":["/p"]}"#)
                .unwrap();
        assert_eq!(old_entry.pending_adoption, None);
        assert!(
            !adoptable(&s(&plain2))
                .unwrap()
                .candidates
                .iter()
                .any(|c| c.key == plain_key),
            "an adopted history is no longer on offer"
        );

        // ---- history from before the index is adopted under its old name --
        let old = base.join("old");
        fs::create_dir_all(&old).unwrap();
        let old_key = project_file_key(&s(&old));
        let activity = data.join("agent-console").join("activity");
        fs::create_dir_all(&activity).unwrap();
        fs::write(activity.join(&old_key), "{}\n").unwrap();
        assert_eq!(file_key(&s(&old)), old_key);
        assert!(fs::read_to_string(&index).unwrap().contains(&old_key));

        // ---- a folder that does not exist is not remembered ---------------
        let ghost = s(&base.join("ghost"));
        assert_eq!(file_key(&ghost), project_file_key(&ghost));
        assert!(!fs::read_to_string(&index).unwrap().contains("ghost"));

        // ---- an index from a newer build is left alone --------------------
        let newer = r#"{"schemaVersion": 99, "projects": [], "future": true}"#;
        fs::write(&index, newer).unwrap();
        let err = resolve(&data.join("agent-console"), &mut None, &s(&b)).unwrap_err();
        assert!(err.to_string().contains(NEWER_SCHEMA));
        assert_eq!(file_key(&s(&c)), project_file_key(&s(&c)));
        assert_eq!(fs::read_to_string(&index).unwrap(), newer);

        std::env::remove_var("XDG_DATA_HOME");
        let _ = fs::remove_dir_all(&base);
    }
}
