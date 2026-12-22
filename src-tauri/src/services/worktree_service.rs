//! Per-session isolated git worktrees.
//!
//! A session can opt into its own checkout: a fresh `agent/<name>` branch off a
//! base branch, checked out into a managed directory outside the repo. The agent
//! works there without touching the user's checkout; when the session ends the
//! human either merges the branch back into the base or discards it.
//!
//! Design rules:
//! - The user's main checkout is never mutated except by an explicit merge-back,
//!   and that merge only runs when the main checkout is already on the base
//!   branch (we never switch branches behind the user's back).
//! - A failed merge (conflicts) is always aborted so the main checkout is left
//!   exactly as it was; the conflict list is reported instead.
//! - Destructive ops (`discard`) refuse paths that git does not report as a
//!   registered worktree of the repo — we never `remove --force` an arbitrary dir.
//! - Workspace setup: worktrees do not inherit untracked files, so `.env`-style
//!   secrets/config are copied in per project config (`.claude/worktree-setup.json`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::services::proc;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub base_branch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    pub dirty_files: usize,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeOutcome {
    pub merged: bool,
    pub merge_commit: Option<String>,
    pub conflict_files: Vec<String>,
    pub detail: String,
}

/// Per-project workspace setup: which untracked files to copy into a fresh
/// worktree, and an optional install command the UI can run in the session
/// terminal (visible to the user — this service never runs it implicitly).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupConfig {
    pub copy: Vec<String>,
    pub setup: Option<String>,
    /// The team's branch-naming convention for ticket worktrees, e.g.
    /// "feature/{key}" or "{key}-{slug}". Placeholders: {key} {slug} {type}.
    /// None = no project convention (we fall back to a skill's, else "{key}").
    #[serde(default)]
    pub branch_template: Option<String>,
}

impl Default for SetupConfig {
    fn default() -> Self {
        Self {
            copy: vec![".env".into(), ".env.*".into()],
            setup: None,
            branch_template: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    pub branch: String,
}

fn git(repo: &Path, args: &[&str]) -> AppResult<std::process::Output> {
    Ok(proc::command("git").args(args).current_dir(repo).output()?)
}

fn git_ok(repo: &Path, args: &[&str], what: &str) -> AppResult<std::process::Output> {
    let out = git(repo, args)?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Other(format!("{what}: {msg}")));
    }
    Ok(out)
}

fn stdout_line(out: &std::process::Output) -> String {
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// Branch-name slug for the part after `agent/`: keep alphanumerics plus
/// `-_.`, squeeze everything else (including `/`) to `-`. Git rejects some
/// residual shapes (e.g. `..`, trailing `.lock`) — those surface as a clear
/// error from `worktree add` rather than being silently rewritten here.
pub fn sanitize_branch_component(name: &str) -> String {
    let slug: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "session".into()
    } else {
        slug
    }
}

/// The branch the main checkout is currently on. Detached HEAD is an error:
/// merge-back needs a real base branch to return to.
pub fn current_branch(repo: &Path) -> AppResult<String> {
    let out = git_ok(repo, &["branch", "--show-current"], "git branch")?;
    let branch = stdout_line(&out);
    if branch.is_empty() {
        return Err(AppError::InvalidArgument(
            "repo is on a detached HEAD — pick an explicit base branch".into(),
        ));
    }
    Ok(branch)
}

/// Create `<branch>` off `<base>` and check it out at `dest`.
pub fn create(
    repo: &Path,
    dest: &Path,
    branch: &str,
    base: Option<&str>,
) -> AppResult<WorktreeInfo> {
    let base_branch = match base {
        Some(b) if !b.trim().is_empty() => b.trim().to_string(),
        _ => current_branch(repo)?,
    };
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let out = git(
        repo,
        &[
            "worktree",
            "add",
            "-b",
            branch,
            &dest.to_string_lossy(),
            &base_branch,
        ],
    )?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Other(format!(
            "git worktree add (needs a repo with at least one commit): {msg}"
        )));
    }
    Ok(WorktreeInfo {
        path: dest.to_string_lossy().to_string(),
        branch: branch.to_string(),
        base_branch,
    })
}

/// Copy configured untracked files (e.g. `.env`) from the main checkout into
/// the worktree. Patterns are paths relative to the repo root; `*` globs within
/// the final path component only (`.env.*`, `config/*.local`). Files that
/// already exist in the worktree (i.e. tracked files) are left alone.
pub fn copy_setup_files(repo: &Path, worktree: &Path, config: &SetupConfig) -> Vec<String> {
    let mut copied = Vec::new();
    for pattern in &config.copy {
        let rel = Path::new(pattern);
        // Refuse absolute patterns and parent-dir escapes outright.
        if rel.is_absolute() || pattern.contains("..") {
            continue;
        }
        let (dir_rel, name_pat) = match (rel.parent(), rel.file_name()) {
            (Some(d), Some(f)) => (d.to_path_buf(), f.to_string_lossy().to_string()),
            _ => continue,
        };
        let src_dir = repo.join(&dir_rel);
        let entries = match fs::read_dir(&src_dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !glob_match(&name_pat, &fname) {
                continue;
            }
            if !entry.path().is_file() {
                continue;
            }
            let rel_path = dir_rel.join(&fname);
            let target = worktree.join(&rel_path);
            if target.exists() {
                continue;
            }
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::copy(entry.path(), &target).is_ok() {
                copied.push(rel_path.to_string_lossy().to_string());
            }
        }
    }
    copied.sort();
    copied
}

/// `*` matches any run of characters (no path separators involved — this is
/// matched against a single file name); everything else is literal.
fn glob_match(pattern: &str, name: &str) -> bool {
    fn rec(p: &[u8], n: &[u8]) -> bool {
        match (p.first(), n.first()) {
            (None, None) => true,
            (Some(b'*'), _) => rec(&p[1..], n) || (!n.is_empty() && rec(p, &n[1..])),
            (Some(pc), Some(nc)) if pc == nc => rec(&p[1..], &n[1..]),
            _ => false,
        }
    }
    rec(pattern.as_bytes(), name.as_bytes())
}

/// Dirty file count in the worktree + ahead/behind of the branch vs its base.
pub fn status(
    repo: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
) -> AppResult<WorktreeStatus> {
    let st = git_ok(worktree, &["status", "--porcelain"], "git status")?;
    let dirty_files = String::from_utf8_lossy(&st.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    let range = format!("{base_branch}...{branch}");
    let out = git_ok(
        repo,
        &["rev-list", "--left-right", "--count", &range],
        "git rev-list",
    )?;
    let counts = stdout_line(&out);
    let mut it = counts.split_whitespace();
    let behind = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let ahead = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    Ok(WorktreeStatus {
        dirty_files,
        ahead,
        behind,
    })
}

/// Commit everything outstanding in the worktree as one commit. Returns whether
/// a commit was created (false = tree was clean). Uses the user's own git
/// identity, inherited from repo/global config.
pub fn commit_all(worktree: &Path, message: &str) -> AppResult<bool> {
    git_ok(worktree, &["add", "-A"], "git add")?;
    // `diff --cached --quiet` exits non-zero exactly when something is staged.
    let staged = git(worktree, &["diff", "--cached", "--quiet"])?;
    if staged.status.success() {
        return Ok(false);
    }
    git_ok(worktree, &["commit", "-q", "-m", message], "git commit")?;
    Ok(true)
}

/// Merge the session branch back into its base, in the MAIN checkout.
///
/// Outstanding work in the worktree is auto-committed first so nothing is
/// silently dropped. The main checkout must already be on the base branch;
/// conflicts abort the merge and leave the main checkout untouched.
pub fn merge_back(
    repo: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
    message: &str,
) -> AppResult<MergeOutcome> {
    commit_all(worktree, &format!("session work on {branch}"))?;

    let on = current_branch(repo)?;
    if on != base_branch {
        return Err(AppError::InvalidArgument(format!(
            "main checkout is on '{on}', not the base branch '{base_branch}' — switch back first (nothing was merged)"
        )));
    }

    let out = git(repo, &["merge", "--no-ff", branch, "-m", message])?;
    if out.status.success() {
        let head = git_ok(repo, &["rev-parse", "HEAD"], "git rev-parse")?;
        return Ok(MergeOutcome {
            merged: true,
            merge_commit: Some(stdout_line(&head)),
            conflict_files: Vec::new(),
            detail: String::new(),
        });
    }

    // Collect conflicts (if any), then always abort so the checkout is clean.
    let conflicts = git(repo, &["diff", "--name-only", "--diff-filter=U"])
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.to_string())
                .filter(|l| !l.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let _ = git(repo, &["merge", "--abort"]);
    let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let detail = if detail.is_empty() {
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    } else {
        detail
    };
    Ok(MergeOutcome {
        merged: false,
        merge_commit: None,
        conflict_files: conflicts,
        detail,
    })
}

/// Registered worktrees of the repo (excluding the main checkout itself).
pub fn list(repo: &Path) -> AppResult<Vec<WorktreeEntry>> {
    let out = git_ok(
        repo,
        &["worktree", "list", "--porcelain"],
        "git worktree list",
    )?;
    let raw = String::from_utf8_lossy(&out.stdout);
    let mut entries = Vec::new();
    let mut path: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut first = true;
    for line in raw.lines().chain(std::iter::once("")) {
        if line.is_empty() {
            if let (Some(p), Some(b)) = (path.take(), branch.take()) {
                if first {
                    first = false;
                } else {
                    entries.push(WorktreeEntry { path: p, branch: b });
                }
            } else if path.take().is_some() && first {
                first = false;
            }
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            path = Some(p.to_string());
        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
            branch = Some(b.to_string());
        }
    }
    Ok(entries)
}

/// One linked worktree as the worktrees view shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRow {
    pub path: String,
    pub branch: String,
    /// Created by a session of this console (it lives under the console's
    /// own worktree folder). Anything else — a room, a fan-out, one made by
    /// hand — is listed and never offered for merge or removal here.
    pub managed: bool,
    pub dirty_files: usize,
    pub ahead: usize,
    pub behind: usize,
    /// Why the numbers above could not be read (a checkout whose folder is
    /// gone, for one). They are zero then, and the view says so.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeOverview {
    /// The branch the main checkout is on: what ahead/behind is counted
    /// against. Empty on a detached HEAD (nothing is counted then).
    pub base_branch: String,
    pub worktrees: Vec<WorktreeRow>,
}

/// Every linked worktree of the repo with where it stands. Read-only.
/// `managed_root` is the folder the console creates session worktrees in.
pub fn overview(repo: &Path, managed_root: &Path) -> AppResult<WorktreeOverview> {
    let base_branch = current_branch(repo).unwrap_or_default();
    let managed_root = managed_root
        .canonicalize()
        .unwrap_or_else(|_| managed_root.to_path_buf());
    let worktrees = list(repo)?
        .into_iter()
        .map(|e| {
            let path = PathBuf::from(&e.path);
            let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
            let managed = canon.starts_with(&managed_root);
            let read = if base_branch.is_empty() {
                Err(AppError::InvalidArgument(
                    "the main checkout is on a detached HEAD".into(),
                ))
            } else {
                status(repo, &path, &e.branch, &base_branch)
            };
            let (st, error) = match read {
                Ok(st) => (Some(st), None),
                Err(err) => (None, Some(err.to_string())),
            };
            WorktreeRow {
                path: e.path,
                branch: e.branch,
                managed,
                dirty_files: st.as_ref().map_or(0, |s| s.dirty_files),
                ahead: st.as_ref().map_or(0, |s| s.ahead),
                behind: st.as_ref().map_or(0, |s| s.behind),
                error,
            }
        })
        .collect();
    Ok(WorktreeOverview {
        base_branch,
        worktrees,
    })
}

fn assert_registered(repo: &Path, worktree: &Path) -> AppResult<()> {
    let wt = worktree
        .canonicalize()
        .unwrap_or_else(|_| worktree.to_path_buf());
    let registered = list(repo)?.into_iter().any(|e| {
        let p = PathBuf::from(&e.path);
        p.canonicalize().unwrap_or(p) == wt
    });
    if !registered {
        return Err(AppError::InvalidArgument(format!(
            "'{}' is not a registered worktree of this repo",
            worktree.display()
        )));
    }
    Ok(())
}

/// Tear down a session worktree. The checkout dir is removed; the branch (and
/// its commits) survives unless `delete_branch` is set. Refuses paths git does
/// not know as worktrees of this repo.
pub fn discard(repo: &Path, worktree: &Path, branch: &str, delete_branch: bool) -> AppResult<()> {
    assert_registered(repo, worktree)?;
    git_ok(
        repo,
        &["worktree", "remove", "--force", &worktree.to_string_lossy()],
        "git worktree remove",
    )?;
    let _ = git(repo, &["worktree", "prune"]);
    if delete_branch {
        git_ok(repo, &["branch", "-D", branch], "git branch -D")?;
    }
    Ok(())
}

/// Tear down a worktree whose pull request was merged: checkout and branch.
/// Checked here, at the moment of removing, not on what a screen showed a
/// while ago: the worktree must still stand on `expected_head` (the merged
/// commit — a later commit is work the pull request does not have, and
/// `branch -D` would lose it), and uncommitted files are only lost when
/// the caller was told about them (`accept_dirty`). Either refusal removes
/// nothing.
pub fn discard_merged(
    repo: &Path,
    worktree: &Path,
    branch: &str,
    expected_head: &str,
    accept_dirty: bool,
) -> AppResult<()> {
    assert_registered(repo, worktree)?;
    let head = git_ok(worktree, &["rev-parse", "HEAD"], "git rev-parse")?;
    if expected_head.is_empty() || stdout_line(&head) != expected_head {
        return Err(AppError::InvalidArgument(format!(
            "'{branch}' has moved since its pull request was merged — nothing was removed"
        )));
    }
    if !accept_dirty && has_uncommitted_work(worktree) {
        return Err(AppError::InvalidArgument(format!(
            "'{branch}' has uncommitted files — nothing was removed"
        )));
    }
    discard(repo, worktree, branch, true)
}

// ----- Per-project setup config (.claude/worktree-setup.json) -----

/// True when the checkout holds anything git would lose with it: modified,
/// staged or untracked files. An unreadable status counts as dirty.
pub fn has_uncommitted_work(worktree: &Path) -> bool {
    match git(
        worktree,
        &["status", "--porcelain", "--untracked-files=all"],
    ) {
        Ok(o) if o.status.success() => !o.stdout.is_empty(),
        _ => true,
    }
}

/// Remove the registered worktrees under `root` that are not in `keep`.
/// Branches stay. A checkout with uncommitted work is never removed here:
/// "no session references it" is also what a lost or unreadable session
/// list looks like, and that must not cost anyone their work.
pub fn prune_orphans(repo: &Path, root: &Path, keep: &[PathBuf]) -> AppResult<Vec<String>> {
    let canon = |p: &str| {
        let pb = PathBuf::from(p);
        pb.canonicalize().unwrap_or(pb)
    };
    let mut removed = Vec::new();
    for entry in list(repo)? {
        let path = canon(&entry.path);
        if !path.starts_with(root) || keep.contains(&path) {
            continue;
        }
        if has_uncommitted_work(&path) {
            tracing::warn!(
                "worktrees: {} has uncommitted work and no session — left in place",
                path.display()
            );
            continue;
        }
        if discard(repo, &path, &entry.branch, false).is_ok() {
            removed.push(entry.path);
        }
    }
    Ok(removed)
}

fn setup_config_path(repo: &Path) -> PathBuf {
    repo.join(".claude").join("worktree-setup.json")
}

/// Missing or unreadable config falls back to the default (copy `.env*`, no
/// setup command) — a broken JSON file must not block creating sessions.
/// Sanitize a full branch ref, preserving '/' separators (so "feature/ABC-123"
/// survives) while cleaning each segment with `sanitize_branch_component`.
/// Empty → "session".
pub fn sanitize_branch_ref(name: &str) -> String {
    let cleaned = name
        .trim()
        .trim_matches('/')
        .split('/')
        .map(sanitize_branch_component)
        .filter(|s| !s.is_empty() && s != "session")
        .collect::<Vec<_>>()
        .join("/");
    if cleaned.is_empty() {
        "session".to_string()
    } else {
        cleaned
    }
}

/// Turn a summary into a short kebab slug for a branch name.
fn summary_slug(summary: &str) -> String {
    let words: Vec<String> = summary
        .split_whitespace()
        .take(6)
        .map(|w| {
            w.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_lowercase()
        })
        .filter(|w| !w.is_empty())
        .collect();
    words.join("-")
}

/// Interpolate a branch template's placeholders. {key} {slug} {type}.
pub fn apply_branch_template(template: &str, key: &str, summary: &str, issue_type: &str) -> String {
    template
        .replace("{key}", key)
        .replace("{slug}", &summary_slug(summary))
        .replace("{type}", &issue_type.to_lowercase())
}

/// The branch-naming convention to propose, in priority order:
/// 1. a skill declaring `branch-template:` in its frontmatter (team convention
///    encoded as a skill; project skills before user skills),
/// 2. the project's `.claude/worktree-setup.json` `branchTemplate`,
/// 3. None — the caller defaults to just the ticket key.
pub fn resolve_branch_template(repo: &Path) -> Option<String> {
    if let Ok(skills) = crate::services::skills_service::list(Some(repo)) {
        // Project skills win over user skills; list() returns project first.
        for skill in &skills {
            if let Some(t) = skill_branch_template(&skill.path) {
                return Some(t);
            }
        }
    }
    load_setup_config(repo).branch_template
}

/// Read a `branch-template:` value from a SKILL.md's YAML frontmatter, if any.
fn skill_branch_template(path: &Path) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    if !content.starts_with("---") {
        return None;
    }
    let after = &content[3..];
    let end = after.find("\n---")?;
    for line in after[..end].lines() {
        if let Some(rest) = line.trim().strip_prefix("branch-template:") {
            let v = rest.trim().trim_matches(['"', '\'']).trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// The full proposed branch name for a ticket: resolved template (or "{key}"),
/// interpolated and sanitized. The UI shows this pre-filled and editable.
pub fn suggest_branch(repo: &Path, key: &str, summary: &str, issue_type: &str) -> String {
    let template = resolve_branch_template(repo).unwrap_or_else(|| "{key}".to_string());
    sanitize_branch_ref(&apply_branch_template(&template, key, summary, issue_type))
}

pub fn load_setup_config(repo: &Path) -> SetupConfig {
    let path = setup_config_path(repo);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => SetupConfig::default(),
    }
}

pub fn save_setup_config(repo: &Path, config: &SetupConfig) -> AppResult<()> {
    let path = setup_config_path(repo);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let raw = serde_json::to_string_pretty(config)
        .map_err(|e| AppError::Other(format!("serialize worktree setup: {e}")))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, raw)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Largest link file read by `main_checkout_of`: git writes one short path.
const LINK_FILE_MAX: u64 = 4096;

fn read_link_file(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > LINK_FILE_MAX {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// The main checkout that the linked git worktree holding `dir` belongs to,
/// read from the two link files git itself wrote. `None` for a main checkout,
/// a submodule, a bare repository or a folder that is not a worktree.
///
/// No process is spawned, so the prompt path can afford it.
///
/// A folder's own `.git` file is written by whoever made the folder, so it is
/// not believed alone: a cloned folder could name someone else's repository
/// and be handed that project's memory. The answer counts only when the
/// repository names this folder back in `<repo>/.git/worktrees/<name>/gitdir`,
/// a file only someone who can already write inside that repository can
/// create.
pub fn main_checkout_of(dir: &Path) -> Option<PathBuf> {
    let dot_git = dir
        .ancestors()
        .take(64)
        .map(|d| d.join(".git"))
        .find(|p| p.exists())?;
    let raw = read_link_file(&dot_git)?;
    let target = raw.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    // `<repo>/.git/worktrees/<name>`; relative targets are relative to the
    // worktree (git's `worktree.useRelativePaths`).
    let admin = fs::canonicalize(dot_git.parent()?.join(target)).ok()?;
    let worktrees = admin.parent()?;
    if worktrees.file_name()? != "worktrees" {
        return None;
    }
    let common = worktrees.parent()?;
    if common.file_name()? != ".git" {
        return None;
    }
    let back = read_link_file(&admin.join("gitdir"))?;
    let back = fs::canonicalize(admin.join(back.trim())).ok()?;
    if back != fs::canonicalize(&dot_git).ok()? {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn run(args: &[&str], cwd: &Path) -> std::process::Output {
        proc::command("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .unwrap()
    }

    fn init_repo(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let repo = std::env::temp_dir().join(format!("ac-wt-{tag}-{nanos}"));
        fs::create_dir_all(&repo).unwrap();
        run(&["init", "-q", "-b", "main"], &repo);
        run(&["config", "user.email", "t@t"], &repo);
        run(&["config", "user.name", "T"], &repo);
        run(&["config", "commit.gpgsign", "false"], &repo);
        fs::write(repo.join("a.txt"), "base").unwrap();
        run(&["add", "-A"], &repo);
        run(&["commit", "-qm", "seed"], &repo);
        repo
    }

    fn wt_dest(repo: &Path, name: &str) -> PathBuf {
        // Sibling of the repo, never inside it.
        repo.parent().unwrap().join(format!(
            "{}-wt-{name}",
            repo.file_name().unwrap().to_string_lossy()
        ))
    }

    fn cleanup(paths: &[&Path]) {
        for p in paths {
            let _ = fs::remove_dir_all(p);
        }
    }

    #[test]
    fn create_copies_env_and_tracks_ahead() {
        let repo = init_repo("create");
        fs::write(repo.join(".env"), "SECRET=1").unwrap();
        fs::write(repo.join(".env.local"), "LOCAL=1").unwrap();

        let dest = wt_dest(&repo, "s1");
        let info = create(&repo, &dest, "agent/s1", None).unwrap();
        assert_eq!(info.base_branch, "main");
        assert!(dest.join("a.txt").exists(), "tracked file is checked out");

        let copied = copy_setup_files(&repo, &dest, &SetupConfig::default());
        assert_eq!(copied, vec![".env".to_string(), ".env.local".to_string()]);
        assert_eq!(fs::read_to_string(dest.join(".env")).unwrap(), "SECRET=1");

        // Untouched worktree: clean and even with base.
        let st = status(&repo, &dest, "agent/s1", "main").unwrap();
        assert_eq!((st.dirty_files, st.ahead, st.behind), (2, 0, 0)); // the 2 copied .env files are untracked

        // One committed edit → ahead 1, clean.
        fs::write(dest.join("a.txt"), "edited").unwrap();
        assert!(commit_all(&dest, "work").unwrap());
        assert!(
            !commit_all(&dest, "noop").unwrap(),
            "clean tree → no commit"
        );
        let st = status(&repo, &dest, "agent/s1", "main").unwrap();
        assert_eq!((st.ahead, st.behind), (1, 0));

        // Registered in list(), main checkout excluded.
        let entries = list(&repo).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].branch, "agent/s1");

        cleanup(&[&dest, &repo]);
    }

    #[test]
    fn a_merged_cleanup_refuses_a_worktree_that_moved_or_has_unseen_files() {
        let repo = init_repo("merged");
        let dest = wt_dest(&repo, "m1");
        create(&repo, &dest, "agent/m1", None).unwrap();
        fs::write(dest.join("a.txt"), "work").unwrap();
        assert!(commit_all(&dest, "work").unwrap());
        let merged_head = String::from_utf8_lossy(&run(&["rev-parse", "HEAD"], &dest).stdout)
            .trim()
            .to_string();

        // A file nobody was told about: refused, nothing removed.
        fs::write(dest.join("left.txt"), "x").unwrap();
        let err = discard_merged(&repo, &dest, "agent/m1", &merged_head, false).unwrap_err();
        assert!(err.to_string().contains("uncommitted"), "{err}");
        assert!(dest.join("left.txt").exists());

        // A commit after the merge: refused even when dirty was accepted.
        assert!(commit_all(&dest, "after the merge").unwrap());
        let err = discard_merged(&repo, &dest, "agent/m1", &merged_head, true).unwrap_err();
        assert!(err.to_string().contains("moved"), "{err}");
        assert!(discard_merged(&repo, &dest, "agent/m1", "", true).is_err());
        assert!(dest.exists());
        assert_eq!(list(&repo).unwrap().len(), 1);

        // Back on the merged commit and clean: checkout and branch go.
        run(&["reset", "-q", "--hard", &merged_head], &dest);
        discard_merged(&repo, &dest, "agent/m1", &merged_head, false).unwrap();
        assert!(!dest.exists());
        assert!(list(&repo).unwrap().is_empty());
        let branches = run(&["branch", "--list", "agent/m1"], &repo);
        assert!(branches.stdout.is_empty());

        cleanup(&[&repo]);
    }

    #[test]
    fn the_overview_lists_every_worktree_and_marks_the_ones_a_session_made() {
        let repo = init_repo("overview");
        let managed_root = repo.parent().unwrap().join(format!(
            "{}-managed",
            repo.file_name().unwrap().to_string_lossy()
        ));
        fs::create_dir_all(&managed_root).unwrap();
        let mine = managed_root.join("s1");
        let other = wt_dest(&repo, "byhand");
        let gone = wt_dest(&repo, "gone");
        create(&repo, &mine, "agent/s1", None).unwrap();
        create(&repo, &other, "byhand", None).unwrap();
        create(&repo, &gone, "gone", None).unwrap();

        fs::write(mine.join("a.txt"), "edited").unwrap();
        assert!(commit_all(&mine, "work").unwrap());
        fs::write(mine.join("new.txt"), "x").unwrap();
        // Its folder disappears behind git's back: still registered.
        fs::remove_dir_all(&gone).unwrap();

        let ov = overview(&repo, &managed_root).unwrap();
        assert_eq!(ov.base_branch, "main");
        assert_eq!(ov.worktrees.len(), 3);
        let row = |b: &str| ov.worktrees.iter().find(|w| w.branch == b).unwrap();
        let s1 = row("agent/s1");
        assert!(s1.managed);
        assert_eq!((s1.dirty_files, s1.ahead, s1.behind), (1, 1, 0));
        assert!(s1.error.is_none());
        assert!(!row("byhand").managed, "outside the console's folder");
        assert!(
            row("gone").error.is_some(),
            "an unreadable checkout says so"
        );
        assert_eq!(row("gone").dirty_files, 0);

        cleanup(&[&managed_root, &other, &repo]);
    }

    #[test]
    fn pruning_orphans_never_removes_a_checkout_with_uncommitted_work() {
        let repo = init_repo("prune");
        let root = repo.parent().unwrap().canonicalize().unwrap();
        let (clean, dirty, kept) = (
            wt_dest(&repo, "clean"),
            wt_dest(&repo, "dirty"),
            wt_dest(&repo, "kept"),
        );
        create(&repo, &clean, "agent/clean", Some("main")).unwrap();
        create(&repo, &dirty, "agent/dirty", Some("main")).unwrap();
        create(&repo, &kept, "agent/kept", Some("main")).unwrap();
        fs::write(dirty.join("wip.txt"), "hours of work").unwrap();

        // The session list came back empty except for one: what a corrupt
        // sessions.json looks like from here.
        let keep = vec![kept.canonicalize().unwrap()];
        let removed = prune_orphans(&repo, &root, &keep).unwrap();

        assert_eq!(removed.len(), 1, "{removed:?}");
        assert!(!clean.exists());
        assert!(kept.exists());
        assert_eq!(
            fs::read_to_string(dirty.join("wip.txt")).unwrap(),
            "hours of work"
        );
        let br = run(&["branch", "--list", "agent/clean"], &repo);
        assert!(String::from_utf8_lossy(&br.stdout).contains("agent/clean"));

        cleanup(&[&repo, &dirty, &kept]);
    }

    #[test]
    fn merge_back_lands_work_and_discard_cleans_up() {
        let repo = init_repo("merge");
        let dest = wt_dest(&repo, "s2");
        create(&repo, &dest, "agent/s2", Some("main")).unwrap();

        // Uncommitted work in the worktree must be auto-committed and merged.
        fs::write(dest.join("feature.txt"), "done").unwrap();
        let outcome = merge_back(&repo, &dest, "agent/s2", "main", "Merge session s2").unwrap();
        assert!(outcome.merged, "detail: {}", outcome.detail);
        assert!(outcome.merge_commit.is_some());
        assert_eq!(
            fs::read_to_string(repo.join("feature.txt")).unwrap(),
            "done"
        );

        discard(&repo, &dest, "agent/s2", true).unwrap();
        assert!(!dest.exists(), "checkout dir removed");
        let br = run(&["branch", "--list", "agent/s2"], &repo);
        assert_eq!(
            String::from_utf8_lossy(&br.stdout).trim(),
            "",
            "branch deleted"
        );

        cleanup(&[&repo]);
    }

    #[test]
    fn merge_conflict_aborts_and_leaves_main_clean() {
        let repo = init_repo("conflict");
        let dest = wt_dest(&repo, "s3");
        create(&repo, &dest, "agent/s3", None).unwrap();

        // Divergent edits to the same file on both sides.
        fs::write(dest.join("a.txt"), "from-session").unwrap();
        commit_all(&dest, "session edit").unwrap();
        fs::write(repo.join("a.txt"), "from-main").unwrap();
        run(&["commit", "-aqm", "main edit"], &repo);

        let outcome = merge_back(&repo, &dest, "agent/s3", "main", "Merge session s3").unwrap();
        assert!(!outcome.merged);
        assert_eq!(outcome.conflict_files, vec!["a.txt".to_string()]);

        // Aborted: no in-progress merge, tree back to the main-side content.
        assert!(
            !repo.join(".git/MERGE_HEAD").exists(),
            "merge fully aborted"
        );
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "from-main");
        let st = run(&["status", "--porcelain"], &repo);
        assert_eq!(
            String::from_utf8_lossy(&st.stdout).trim(),
            "",
            "main checkout clean"
        );

        discard(&repo, &dest, "agent/s3", true).unwrap();
        cleanup(&[&repo]);
    }

    #[test]
    fn merge_refuses_when_main_is_elsewhere() {
        let repo = init_repo("elsewhere");
        let dest = wt_dest(&repo, "s4");
        create(&repo, &dest, "agent/s4", Some("main")).unwrap();
        run(&["checkout", "-qb", "other"], &repo);

        let err = merge_back(&repo, &dest, "agent/s4", "main", "m").unwrap_err();
        assert!(
            err.to_string().contains("not the base branch"),
            "got: {err}"
        );

        run(&["checkout", "-q", "main"], &repo);
        discard(&repo, &dest, "agent/s4", true).unwrap();
        cleanup(&[&repo]);
    }

    #[test]
    fn discard_refuses_unregistered_paths() {
        let repo = init_repo("unreg");
        let stranger = repo.parent().unwrap().join("ac-wt-stranger-dir");
        fs::create_dir_all(&stranger).unwrap();
        let err = discard(&repo, &stranger, "agent/x", false).unwrap_err();
        assert!(
            err.to_string().contains("not a registered worktree"),
            "got: {err}"
        );
        assert!(stranger.exists(), "stranger dir untouched");
        cleanup(&[&stranger, &repo]);
    }

    #[test]
    fn setup_config_round_trip_and_fallbacks() {
        let repo = init_repo("cfg");
        // Missing file → defaults.
        assert_eq!(load_setup_config(&repo), SetupConfig::default());
        // Corrupt file → defaults, not an error.
        fs::create_dir_all(repo.join(".claude")).unwrap();
        fs::write(setup_config_path(&repo), "{not json").unwrap();
        assert_eq!(load_setup_config(&repo), SetupConfig::default());
        // Round trip.
        let cfg = SetupConfig {
            copy: vec![".env".into(), "config/*.local".into()],
            setup: Some("npm ci".into()),
            ..Default::default()
        };
        save_setup_config(&repo, &cfg).unwrap();
        assert_eq!(load_setup_config(&repo), cfg);
        cleanup(&[&repo]);
    }

    #[test]
    fn copy_patterns_stay_inside_the_repo_and_glob_within_a_dir() {
        let repo = init_repo("glob");
        fs::create_dir_all(repo.join("config")).unwrap();
        fs::write(repo.join("config/db.local"), "x").unwrap();
        fs::write(repo.join("config/db.prod"), "x").unwrap();
        fs::write(repo.parent().unwrap().join("outside.local"), "x").unwrap();

        let dest = wt_dest(&repo, "s5");
        create(&repo, &dest, "agent/s5", None).unwrap();
        let cfg = SetupConfig {
            copy: vec![
                "config/*.local".into(),
                "../outside.local".into(), // escape attempt → ignored
                "/etc/passwd".into(),      // absolute → ignored
            ],
            setup: None,
            ..Default::default()
        };
        let copied = copy_setup_files(&repo, &dest, &cfg);
        assert_eq!(copied, vec!["config/db.local".to_string()]);
        assert!(!dest.join("config/db.prod").exists());

        discard(&repo, &dest, "agent/s5", true).unwrap();
        let _ = fs::remove_file(repo.parent().unwrap().join("outside.local"));
        cleanup(&[&repo]);
    }

    #[test]
    fn glob_match_basics() {
        assert!(glob_match(".env", ".env"));
        assert!(glob_match(".env.*", ".env.local"));
        assert!(!glob_match(".env.*", ".env"));
        assert!(glob_match("*.local", "db.local"));
        assert!(!glob_match("*.local", "db.localx"));
        assert!(glob_match("*", "anything"));
        assert!(!glob_match("a*b", "acx"));
        assert!(glob_match("a*b", "ab"));
    }

    #[test]
    fn sanitize_branch_component_cases() {
        assert_eq!(
            sanitize_branch_component("Fix login flow"),
            "Fix-login-flow"
        );
        assert_eq!(sanitize_branch_component("  weird//name?! "), "weird--name");
        assert_eq!(sanitize_branch_component("---"), "session");
        assert_eq!(sanitize_branch_component(""), "session");
    }

    #[test]
    fn sanitize_branch_ref_preserves_slashes() {
        assert_eq!(sanitize_branch_ref("feature/ABC-123"), "feature/ABC-123");
        assert_eq!(
            sanitize_branch_ref("feature/fix login"),
            "feature/fix-login"
        );
        assert_eq!(
            sanitize_branch_ref("/leading/trailing/"),
            "leading/trailing"
        );
        assert_eq!(sanitize_branch_ref("bad??/name!!"), "bad/name");
        assert_eq!(sanitize_branch_ref(""), "session");
    }

    #[test]
    fn apply_branch_template_fills_placeholders() {
        assert_eq!(
            apply_branch_template(
                "feature/{key}",
                "ABC-123",
                "Fix the login redirect",
                "Story"
            ),
            "feature/ABC-123"
        );
        // {slug} takes up to the first 6 summary words.
        assert_eq!(
            apply_branch_template(
                "{key}-{slug}",
                "ABC-1",
                "Fix the login redirect bug now please",
                "Bug"
            ),
            "ABC-1-fix-the-login-redirect-bug-now"
        );
        assert_eq!(
            apply_branch_template("{type}/{key}", "ABC-1", "x", "Bug"),
            "bug/ABC-1"
        );
    }

    #[test]
    fn suggest_branch_defaults_to_key_without_convention() {
        // No skills, no setup config → template defaults to "{key}".
        let repo = init_repo("br-default");
        assert_eq!(
            suggest_branch(&repo, "PROJ-42", "Whatever summary", "Task"),
            "PROJ-42"
        );
        cleanup(&[&repo]);
    }

    #[test]
    fn suggest_branch_uses_project_setup_template() {
        let repo = init_repo("br-config");
        save_setup_config(
            &repo,
            &SetupConfig {
                branch_template: Some("feature/{key}-{slug}".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            suggest_branch(&repo, "ABC-9", "Add dark mode toggle", "Story"),
            "feature/ABC-9-add-dark-mode-toggle"
        );
        cleanup(&[&repo]);
    }

    #[test]
    fn main_checkout_of_follows_a_real_worktree_and_refuses_a_forged_link() {
        let repo = init_repo("link");
        let wt = wt_dest(&repo, "link");
        run(
            &["worktree", "add", "-q", "-b", "link", wt.to_str().unwrap()],
            &repo,
        );
        let main = repo.canonicalize().unwrap();
        // The worktree and a folder inside it both resolve to the main checkout.
        assert_eq!(main_checkout_of(&wt), Some(main.clone()));
        let deep = wt.join("src").join("deep");
        fs::create_dir_all(&deep).unwrap();
        assert_eq!(main_checkout_of(&deep), Some(main.clone()));
        // The main checkout is nobody's worktree.
        assert_eq!(main_checkout_of(&repo), None);

        // A folder that only claims to be a worktree of the repository: its
        // `.git` copies the real one, but the repository does not name it back.
        let forged = wt_dest(&repo, "forged");
        fs::create_dir_all(&forged).unwrap();
        fs::copy(wt.join(".git"), forged.join(".git")).unwrap();
        assert_eq!(main_checkout_of(&forged), None);

        // A folder that brings its own admin dir and points the rest elsewhere.
        let own = wt_dest(&repo, "own");
        let admin = own.join("x").join(".git").join("worktrees").join("w");
        fs::create_dir_all(&admin).unwrap();
        fs::write(own.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        fs::write(
            admin.join("gitdir"),
            format!("{}\n", own.join(".git").display()),
        )
        .unwrap();
        fs::write(
            admin.join("commondir"),
            format!("{}\n", main.join(".git").display()),
        )
        .unwrap();
        // It resolves inside itself, never to the repository it names.
        assert_eq!(
            main_checkout_of(&own),
            Some(own.join("x").canonicalize().unwrap())
        );

        run(
            &["worktree", "remove", "--force", wt.to_str().unwrap()],
            &repo,
        );
        cleanup(&[&repo, &wt, &forged, &own]);
    }
}

/// A git repository one level inside a folder that is not itself a repo —
/// the "workspace with several projects" layout (SALAS-2026-11). What the
/// room's branch mode and the Jira queue's worktree option can branch off.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NestedRepo {
    pub path: String,
    pub name: String,
    pub branch: Option<String>,
}

/// Immediate subdirectories of `root` that are git repositories (a `.git`
/// directory, or a `.git` file for a linked worktree), sorted by name.
/// Hidden folders are skipped. Never fails: an unreadable root is empty.
pub fn repos_in(root: &Path) -> Vec<NestedRepo> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<NestedRepo> = rd
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter(|e| e.path().join(".git").exists())
        .map(|e| NestedRepo {
            path: e.path().to_string_lossy().to_string(),
            name: e.file_name().to_string_lossy().to_string(),
            branch: current_branch(&e.path()).ok(),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[cfg(test)]
mod nested_repos_tests {
    use super::*;

    #[test]
    fn repos_in_lists_only_git_subfolders_sorted() {
        let root = std::env::temp_dir().join(format!("ac-repos-in-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for name in ["web", "api", "notes", ".hidden"] {
            std::fs::create_dir_all(root.join(name)).unwrap();
        }
        for name in ["web", "api", ".hidden"] {
            let out = std::process::Command::new("git")
                .args(["init", "-q", "-b", "main"])
                .current_dir(root.join(name))
                .output()
                .unwrap();
            assert!(out.status.success());
        }
        std::fs::write(root.join("a-file.txt"), "x").unwrap();
        let got = repos_in(&root);
        assert_eq!(
            got.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
            vec!["api", "web"]
        );
        assert!(got[0].path.ends_with("api"));
        assert!(repos_in(&root.join("does-not-exist")).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
