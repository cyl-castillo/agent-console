//! F7 (COMPETENCIA-2026-10): the pull request as the ledger sees it.
//!
//! Proof-on-PR (P2) binds a packet to the pushed HEAD; what was missing is
//! the other direction — from the PR back to the sessions, turns and
//! verdicts that produced its commits, with the hosting side's CI state
//! next to them. This module reads the PR through the `gh` CLI (no token
//! of our own, no bot: the user's own auth, like Feedback does), walks the
//! branch's commits against the ledger's `commit` and `verification`
//! lines, and answers the one question merge-when-green needs: is every
//! turn behind this branch verified, or does a human have to say so?
//!
//! Nothing here is estimated. A commit the ledger never saw is `unbound`,
//! a turn without a verdict is `unverified`; both block the automatic
//! gate and hand the decision to the human, who records it.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::services::git_service;
use crate::services::proc;
use crate::services::testigo_service::ProofEvent;

/// Longest comment body carried into the console and the auto-fix prompt.
pub const COMMENT_BODY_CAP: usize = 600;
/// Inline review comments fetched per PR (newest first after sorting).
pub const COMMENTS_CAP: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrCheck {
    pub name: String,
    /// pending · success · failure · skipped
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrComment {
    pub id: u64,
    pub author: String,
    pub bot: bool,
    /// inline (a line of the diff) · review (a review's body) · issue
    pub kind: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrInfo {
    pub number: u64,
    pub url: String,
    pub title: String,
    /// OPEN · MERGED · CLOSED
    pub state: String,
    pub is_draft: bool,
    pub head_ref: String,
    pub base_ref: String,
    pub head_sha: String,
    /// GitHub's mergeStateStatus: CLEAN · BLOCKED · BEHIND · DIRTY · UNSTABLE · UNKNOWN…
    pub merge_state: String,
    pub review_decision: String,
    pub checks: Vec<PrCheck>,
    /// none · pending · green · red — one word for the row and the card.
    pub ci: String,
    pub comments: Vec<PrComment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitEvidence {
    pub sha: String,
    pub subject: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub case_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub term_id: Option<String>,
    /// Who committed as the ledger saw it: human (GUI) · agent (terminal).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    /// The turn's verdict (F1c status), `accepted` when a human accepted
    /// it (F1d), `unbound` when the ledger never saw the commit,
    /// `unverified` when the turn closed without a verdict.
    pub verification: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchEvidence {
    pub branch: String,
    pub base: String,
    pub commits: Vec<CommitEvidence>,
    pub verified: usize,
    pub accepted: usize,
    pub unverified: usize,
    pub contradicted: usize,
    pub unbound: usize,
    /// Every commit bound to a turn whose verdict is green (or accepted by
    /// a human): the only state in which merge-when-green needs no word.
    pub all_verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrOverview {
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr: Option<PrInfo>,
    pub evidence: BranchEvidence,
    /// ok · no_pr · missing (gh not installed) · error
    pub gh: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `gh pr view --json …` for the checked-out branch, as a value. `Ok(None)`
/// when there is no PR for the branch; `Err` when gh is missing or failed.
fn gh_pr_view(repo: &Path) -> AppResult<Option<Value>> {
    let out = proc::command("gh")
        .args([
            "pr",
            "view",
            "--json",
            "number,url,title,state,isDraft,headRefName,baseRefName,headRefOid,mergeStateStatus,reviewDecision,statusCheckRollup,reviews,comments",
        ])
        .current_dir(repo)
        .output()
        .map_err(|e| {
            AppError::Other(format!(
                "gh CLI not available ({e}). Install: https://cli.github.com/"
            ))
        })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if stderr.contains("no pull requests found") || stderr.contains("not found") {
            return Ok(None);
        }
        return Err(AppError::Other(format!("gh pr view failed: {stderr}")));
    }
    let v: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| AppError::Other(format!("gh pr view: unreadable JSON ({e})")))?;
    Ok(Some(v))
}

/// Inline review comments (`pulls/{n}/comments`), best-effort: a PR
/// without them still shows. `slug` is `owner/repo`.
fn gh_inline_comments(repo: &Path, slug: &str, number: u64) -> Vec<PrComment> {
    let out = proc::command("gh")
        .args([
            "api",
            &format!("repos/{slug}/pulls/{number}/comments?per_page=100"),
        ])
        .current_dir(repo)
        .output();
    let Ok(out) = out else { return Vec::new() };
    if !out.status.success() {
        return Vec::new();
    }
    serde_json::from_slice::<Value>(&out.stdout)
        .map(|v| parse_inline_comments(&v))
        .unwrap_or_default()
}

fn s(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn cap(body: &str) -> String {
    crate::services::text::cap_chars(body, COMMENT_BODY_CAP)
}

fn author_of(v: &Value) -> (String, bool) {
    let login = v
        .get("author")
        .or_else(|| v.get("user"))
        .and_then(|a| a.get("login"))
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let typed_bot = v
        .get("user")
        .and_then(|u| u.get("type"))
        .and_then(Value::as_str)
        == Some("Bot");
    // GraphQL authors carry no `[bot]` suffix (Codex reviews as
    // `chatgpt-codex-connector`); the flag only steers emphasis in the UI.
    let lower = login.to_ascii_lowercase();
    let bot = typed_bot || lower.contains("bot") || lower.ends_with("-connector");
    (login, bot)
}

/// One check as `statusCheckRollup` lists it: a `CheckRun` (status +
/// conclusion) or a legacy `StatusContext` (state). Anything not finished
/// is pending; a finished run without a conclusion we treat as pending
/// too rather than inventing a verdict.
pub fn parse_check(v: &Value) -> PrCheck {
    let name = if v.get("name").and_then(Value::as_str).is_some() {
        s(v, "name")
    } else {
        s(v, "context")
    };
    let url = v
        .get("detailsUrl")
        .or_else(|| v.get("targetUrl"))
        .and_then(Value::as_str)
        .map(String::from);
    let status = if v.get("__typename").and_then(Value::as_str) == Some("StatusContext") {
        match s(v, "state").as_str() {
            "SUCCESS" => "success",
            "FAILURE" | "ERROR" => "failure",
            _ => "pending",
        }
    } else if s(v, "status") != "COMPLETED" {
        "pending"
    } else {
        match s(v, "conclusion").as_str() {
            "SUCCESS" => "success",
            "NEUTRAL" | "SKIPPED" => "skipped",
            "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => {
                "failure"
            }
            _ => "pending",
        }
    };
    PrCheck {
        name,
        status: status.into(),
        url,
    }
}

/// One word from the checks: a failure anywhere is red; otherwise anything
/// still running is pending; otherwise green; no checks is none.
pub fn ci_of(checks: &[PrCheck]) -> &'static str {
    if checks.is_empty() {
        return "none";
    }
    if checks.iter().any(|c| c.status == "failure") {
        return "red";
    }
    if checks.iter().any(|c| c.status == "pending") {
        return "pending";
    }
    "green"
}

/// `gh pr view --json` → the PR. Reviews with a body and issue comments
/// become comments too (kind `review` / `issue`); inline ones are fetched
/// separately and merged by the caller.
pub fn parse_pr_view(v: &Value) -> PrInfo {
    let checks: Vec<PrCheck> = v
        .get("statusCheckRollup")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(parse_check).collect())
        .unwrap_or_default();
    let mut comments = Vec::new();
    for (key, kind) in [("reviews", "review"), ("comments", "issue")] {
        for c in v.get(key).and_then(Value::as_array).into_iter().flatten() {
            let body = cap(&s(c, "body"));
            if body.is_empty() {
                continue;
            }
            let (author, bot) = author_of(c);
            comments.push(PrComment {
                id: id_of(c),
                author,
                bot,
                kind: kind.into(),
                body,
                path: None,
                line: None,
                url: c.get("url").and_then(Value::as_str).map(String::from),
                created_at: if kind == "review" {
                    s(c, "submittedAt")
                } else {
                    s(c, "createdAt")
                },
            });
        }
    }
    PrInfo {
        number: v.get("number").and_then(Value::as_u64).unwrap_or(0),
        url: s(v, "url"),
        title: s(v, "title"),
        state: s(v, "state"),
        is_draft: v.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        head_ref: s(v, "headRefName"),
        base_ref: s(v, "baseRefName"),
        head_sha: s(v, "headRefOid"),
        merge_state: s(v, "mergeStateStatus"),
        review_decision: s(v, "reviewDecision"),
        ci: ci_of(&checks).into(),
        checks,
        comments,
    }
}

/// GraphQL node ids (`IC_kwDO…`) are strings; REST ids are numbers. Both
/// hash to a stable u64 so the auto-fix record can name what it enqueued.
fn id_of(v: &Value) -> u64 {
    match v.get("id") {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(st)) => {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            st.hash(&mut h);
            h.finish() >> 1
        }
        _ => 0,
    }
}

/// REST `pulls/{n}/comments` → inline comments, oldest first, capped.
pub fn parse_inline_comments(v: &Value) -> Vec<PrComment> {
    let mut out: Vec<PrComment> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let body = cap(&s(c, "body"));
            if body.is_empty() {
                return None;
            }
            let (author, bot) = author_of(c);
            Some(PrComment {
                id: id_of(c),
                author,
                bot,
                kind: "inline".into(),
                body,
                path: c.get("path").and_then(Value::as_str).map(String::from),
                line: c
                    .get("line")
                    .and_then(Value::as_u64)
                    .or_else(|| c.get("original_line").and_then(Value::as_u64)),
                url: c.get("html_url").and_then(Value::as_str).map(String::from),
                created_at: s(c, "created_at"),
            })
        })
        .collect();
    out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    out.truncate(COMMENTS_CAP);
    out
}

/// Commits on the branch that are not on `base`, newest first.
pub fn branch_commits(repo: &Path, base: &str) -> AppResult<Vec<(String, String)>> {
    let range = format!("{base}..HEAD");
    let out = proc::command("git")
        .args(["log", "--format=%H%x1f%s", "--max-count=200", &range])
        .current_dir(repo)
        .output()?;
    if !out.status.success() {
        // No such base ref (shallow clone, no fetch yet): fall back to HEAD
        // alone so the overview still says what it can.
        let head = git_service::head_sha(repo)?;
        let subject = proc::command("git")
            .args(["log", "-1", "--format=%s", "HEAD"])
            .current_dir(repo)
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        return Ok(vec![(head, subject)]);
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (sha, subject) = l.split_once('\u{1f}')?;
            (!sha.is_empty()).then(|| (sha.to_string(), subject.to_string()))
        })
        .collect())
}

const GREEN: [&str; 3] = ["verified", "checked", "no_claim"];

/// Walk the branch's commits against the ledger: each commit's case, turn
/// and the turn's last verdict (plus the human's acceptance of it). Pure,
/// so the vectors live in tests.
pub fn evidence_for(
    branch: &str,
    base: &str,
    commits: &[(String, String)],
    events: &[ProofEvent],
) -> BranchEvidence {
    let mut out = Vec::with_capacity(commits.len());
    let (mut verified, mut accepted, mut unverified, mut contradicted, mut unbound) =
        (0, 0, 0, 0, 0);
    for (sha, subject) in commits {
        let commit = events.iter().rev().find(|e| {
            e.kind == "commit"
                && e.payload.get("sha").and_then(Value::as_str) == Some(sha.as_str())
                && e.case_id != "unbound"
        });
        let Some(c) = commit else {
            unbound += 1;
            out.push(CommitEvidence {
                sha: sha.clone(),
                subject: subject.clone(),
                case_id: None,
                turn_id: None,
                term_id: None,
                actor: None,
                verification: "unbound".into(),
            });
            continue;
        };
        let turn_id = c.turn_id.clone();
        let term_id = c.term_id.clone().or_else(|| {
            c.case_id
                .strip_prefix("term:")
                .map(String::from)
                .or_else(|| turn_term(events, turn_id.as_deref()))
        });
        let verdict = turn_id.as_deref().and_then(|t| {
            events
                .iter()
                .rev()
                .find(|e| e.kind == "verification" && e.turn_id.as_deref() == Some(t))
        });
        let status = match verdict {
            None => "unverified".to_string(),
            Some(v) => {
                let st = v
                    .payload
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("unverified");
                let human_accepted = events.iter().any(|e| {
                    e.kind == "verification_decision"
                        && e.payload.get("verificationSeq").and_then(Value::as_u64) == Some(v.seq)
                        && e.payload.get("decision").and_then(Value::as_str) == Some("accept")
                });
                if GREEN.contains(&st) {
                    st.to_string()
                } else if human_accepted {
                    "accepted".into()
                } else {
                    st.to_string()
                }
            }
        };
        match status.as_str() {
            "verified" | "checked" | "no_claim" => verified += 1,
            "accepted" => accepted += 1,
            "claim_contradicted" => contradicted += 1,
            _ => unverified += 1,
        }
        out.push(CommitEvidence {
            sha: sha.clone(),
            subject: subject.clone(),
            case_id: Some(c.case_id.clone()),
            turn_id,
            term_id,
            actor: Some(c.actor.clone()),
            verification: status,
        });
    }
    let all_verified = !out.is_empty() && unbound == 0 && unverified == 0 && contradicted == 0;
    BranchEvidence {
        branch: branch.into(),
        base: base.into(),
        commits: out,
        verified,
        accepted,
        unverified,
        contradicted,
        unbound,
        all_verified,
    }
}

fn turn_term(events: &[ProofEvent], turn_id: Option<&str>) -> Option<String> {
    let t = turn_id?;
    events
        .iter()
        .find(|e| e.turn_id.as_deref() == Some(t) && e.term_id.is_some())
        .and_then(|e| e.term_id.clone())
}

/// The whole picture for the checked-out branch: PR (if gh finds one), its
/// CI and comments, and the ledger's evidence for every commit behind it.
pub fn overview(repo: &Path, events: &[ProofEvent]) -> AppResult<PrOverview> {
    let branch = git_service::current_branch_name(repo)?;
    let (pr, gh, error) = match gh_pr_view(repo) {
        Ok(Some(v)) => {
            let mut pr = parse_pr_view(&v);
            if let Some(slug) = git_service::remote_slug(repo, "origin") {
                let mut inline = gh_inline_comments(repo, &slug, pr.number);
                inline.append(&mut pr.comments);
                pr.comments = inline;
            }
            (Some(pr), "ok".to_string(), None)
        }
        Ok(None) => (None, "no_pr".into(), None),
        Err(e) => {
            let msg = e.to_string();
            let gh = if msg.contains("not available") {
                "missing"
            } else {
                "error"
            };
            (None, gh.into(), Some(msg))
        }
    };
    let base_name = pr
        .as_ref()
        .map(|p| p.base_ref.clone())
        .or_else(|| git_service::default_branch_name(repo, "origin"))
        .unwrap_or_else(|| "main".into());
    // Prefer the remote's view of the base so a stale local main doesn't
    // claim commits already merged.
    let base_ref = if git_service::ref_exists(repo, &format!("refs/remotes/origin/{base_name}")) {
        format!("origin/{base_name}")
    } else {
        base_name.clone()
    };
    let commits = branch_commits(repo, &base_ref)?;
    let evidence = evidence_for(&branch, &base_name, &commits, events);
    Ok(PrOverview {
        branch,
        pr,
        evidence,
        gh,
        error,
    })
}

/// `gh pr merge`: now when CI is green, else GitHub's own auto-merge
/// (needs branch protection with required checks; gh says so when it
/// can't). The gate — verified turns or a human's word — is the caller's.
pub fn merge(repo: &Path, number: u64, ci_green: bool) -> AppResult<String> {
    let n = number.to_string();
    let mut args = vec!["pr", "merge", &n, "--merge"];
    if !ci_green {
        args.push("--auto");
    }
    let out = proc::command("gh")
        .args(&args)
        .current_dir(repo)
        .output()
        .map_err(|e| {
            AppError::Other(format!(
                "gh CLI not available ({e}). Install: https://cli.github.com/"
            ))
        })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Other(format!("gh pr merge failed: {stderr}")));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// U6b: an open pull request, by the branch it was opened from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchPr {
    pub number: u64,
    pub url: String,
    pub title: String,
    pub is_draft: bool,
    pub head_sha: String,
    /// green · red · pending · none
    pub ci: String,
}

/// U6b: one checkout of the project — its root or one of its worktrees —
/// the branch it has checked out and that branch's open pull request.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutPr {
    pub path: String,
    /// Empty when the checkout is on a detached HEAD.
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr: Option<BranchPr>,
    /// U6b: the branch's pull request was merged and the checkout still
    /// stands on the commit that was merged. Only for a worktree with no
    /// open pull request; never for the project's own checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged: Option<MergedPr>,
}

/// U6b: a merged pull request, as far as a checkout needs to know.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergedPr {
    pub number: u64,
    pub url: String,
    pub title: String,
    pub merged_at: String,
    /// The commit that was merged: what a cleanup checks the worktree
    /// against again before it removes anything.
    pub head_sha: String,
}

/// `gh pr list --state merged --json …` → (head branch, head commit, pull
/// request) for THIS repository's branches (forks skipped, as for open ones).
pub fn parse_merged_list(v: &Value) -> Vec<(String, String, MergedPr)> {
    v.as_array()
        .map(|prs| {
            prs.iter()
                .filter(|p| p.get("isCrossRepository").and_then(Value::as_bool) != Some(true))
                .filter_map(|p| {
                    let branch = s(p, "headRefName");
                    let head = s(p, "headRefOid");
                    let number = p.get("number").and_then(Value::as_u64)?;
                    if branch.is_empty() || head.is_empty() {
                        return None;
                    }
                    Some((
                        branch,
                        head.clone(),
                        MergedPr {
                            number,
                            url: s(p, "url"),
                            title: s(p, "title"),
                            merged_at: s(p, "mergedAt"),
                            head_sha: head.clone(),
                        },
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The merged pull request a checkout's work went in with: same branch AND
/// the checkout's HEAD is the commit that was merged. A branch name used
/// again, or a commit made after the merge, matches nothing — that work is
/// not in the pull request. Pure.
pub fn merged_for(
    branch: &str,
    head: &str,
    merged: &[(String, String, MergedPr)],
) -> Option<MergedPr> {
    if branch.is_empty() || head.is_empty() {
        return None;
    }
    merged
        .iter()
        .find(|(b, h, _)| b == branch && h == head)
        .map(|(_, _, pr)| pr.clone())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutPrs {
    /// ok · missing (gh not installed) · error
    pub gh: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub checkouts: Vec<CheckoutPr>,
}

/// How many open pull requests one listing asks for. A repository with
/// more shows the most recently created; a session's own PR is recent.
pub const PR_LIST_LIMIT: usize = 100;

/// `gh pr list --json …` → the open pull requests of THIS repository by
/// head branch. A pull request from a fork is skipped: its branch name
/// belongs to another repository and may coincide with a local one.
pub fn parse_pr_list(v: &Value) -> Vec<(String, BranchPr)> {
    v.as_array()
        .map(|prs| {
            prs.iter()
                .filter(|p| p.get("isCrossRepository").and_then(Value::as_bool) != Some(true))
                .filter_map(|p| {
                    let branch = s(p, "headRefName");
                    let number = p.get("number").and_then(Value::as_u64)?;
                    if branch.is_empty() {
                        return None;
                    }
                    let checks: Vec<PrCheck> = p
                        .get("statusCheckRollup")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().map(parse_check).collect())
                        .unwrap_or_default();
                    Some((
                        branch,
                        BranchPr {
                            number,
                            url: s(p, "url"),
                            title: s(p, "title"),
                            is_draft: p.get("isDraft").and_then(Value::as_bool) == Some(true),
                            head_sha: s(p, "headRefOid"),
                            ci: ci_of(&checks).into(),
                        },
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn gh_pr_list(repo: &Path) -> AppResult<Value> {
    gh_pr_list_of(
        repo,
        "open",
        "number,url,title,isDraft,headRefName,headRefOid,isCrossRepository,statusCheckRollup",
    )
}

fn gh_pr_list_of(repo: &Path, state: &str, fields: &str) -> AppResult<Value> {
    let limit = PR_LIST_LIMIT.to_string();
    let out = proc::command("gh")
        .args([
            "pr", "list", "--state", state, "--limit", &limit, "--json", fields,
        ])
        .current_dir(repo)
        .env("GH_PROMPT_DISABLED", "1")
        .output()
        .map_err(|e| {
            AppError::Other(format!(
                "gh CLI not available ({e}). Install: https://cli.github.com/"
            ))
        })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Other(format!("gh pr list failed: {stderr}")));
    }
    serde_json::from_slice(&out.stdout)
        .map_err(|e| AppError::Other(format!("gh pr list: unreadable JSON ({e})")))
}

/// Pair each checkout with the open pull request of its branch. Pure.
pub fn match_checkouts(
    checkouts: Vec<(String, String)>,
    prs: &[(String, BranchPr)],
) -> Vec<CheckoutPr> {
    checkouts
        .into_iter()
        .map(|(path, branch)| {
            let pr = (!branch.is_empty())
                .then(|| {
                    prs.iter()
                        .find(|(b, _)| *b == branch)
                        .map(|(_, pr)| pr.clone())
                })
                .flatten();
            CheckoutPr {
                path,
                branch,
                pr,
                merged: None,
            }
        })
        .collect()
}

/// U6b: the project's checkouts — its root and its registered worktrees —
/// each with the open pull request of the branch it is on. One `gh` call
/// for all of them, in the project root. gh missing or failing is reported
/// in `gh`/`error`, and the checkouts still come back with their branches.
pub fn checkout_prs(root: &Path) -> AppResult<CheckoutPrs> {
    let mut checkouts = vec![(
        root.to_string_lossy().to_string(),
        git_service::current_branch_name(root).unwrap_or_default(),
    )];
    checkouts.extend(
        crate::services::worktree_service::list(root)
            .unwrap_or_default()
            .into_iter()
            .map(|e| (e.path, e.branch)),
    );
    let (prs, gh, error) = match gh_pr_list(root) {
        Ok(v) => (parse_pr_list(&v), "ok".to_string(), None),
        Err(e) => {
            let msg = e.to_string();
            let gh = if msg.contains("not available") {
                "missing"
            } else {
                "error"
            };
            (Vec::new(), gh.to_string(), Some(msg))
        }
    };
    let mut checkouts = match_checkouts(checkouts, &prs);
    // Merged pull requests are asked for only when a worktree could have
    // one: it is on a branch and no open pull request is. A failure here
    // leaves `merged` empty; the open ones above are still good.
    let wants = |c: &CheckoutPr| c.pr.is_none() && !c.branch.is_empty();
    if gh == "ok" && checkouts.iter().skip(1).any(wants) {
        if let Ok(v) = gh_pr_list_of(
            root,
            "merged",
            "number,url,title,headRefName,headRefOid,isCrossRepository,mergedAt",
        ) {
            let merged = parse_merged_list(&v);
            for c in checkouts.iter_mut().skip(1).filter(|c| wants(c)) {
                let head = git_service::head_sha(Path::new(&c.path)).unwrap_or_default();
                c.merged = merged_for(&c.branch, &head, &merged);
            }
        }
    }
    Ok(CheckoutPrs {
        gh,
        error,
        checkouts,
    })
}

/// U6a: a pull request proposed for the checked-out branch — what the human
/// edits before it is created. Built from the branch's commits and the
/// ledger's evidence for them; no model writes it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrDraft {
    pub branch: String,
    pub base: String,
    pub title: String,
    pub body: String,
    /// Commits on the branch that are not on the base.
    pub commits: usize,
}

pub const PR_TITLE_MAX: usize = 256;
pub const PR_BODY_MAX: usize = 60_000;

/// One line of a markdown table cell or list item: no newline, no pipe that
/// would open a column, bounded. Commit subjects are the repository's text.
fn md_inline(s: &str, max: usize) -> String {
    let flat: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let mut out: String = flat.trim().replace('|', "\\|").chars().take(max).collect();
    if flat.trim().chars().count() > max {
        out.push('…');
    }
    out
}

/// The proposal: gh's own convention for the title (the subject of a
/// single commit, else the branch name spelled out), the commits as a list,
/// and the ledger's evidence for each as the receipt.
pub fn draft(ov: &PrOverview) -> PrDraft {
    let ev = &ov.evidence;
    // Oldest first: the order the work happened in.
    let commits: Vec<&CommitEvidence> = ev.commits.iter().rev().collect();
    let title = match commits.as_slice() {
        [one] if !one.subject.trim().is_empty() => md_inline(&one.subject, PR_TITLE_MAX),
        _ => {
            let name = ov.branch.rsplit('/').next().unwrap_or(&ov.branch);
            let mut words = name.replace(['-', '_'], " ");
            if let Some(first) = words.get(..1).map(str::to_uppercase) {
                words.replace_range(..1, &first);
            }
            md_inline(&words, PR_TITLE_MAX)
        }
    };
    let short = |sha: &str| sha.chars().take(7).collect::<String>();
    let mut body = String::from("## Changes\n\n");
    if commits.is_empty() {
        body.push_str("_No commits on this branch that are not on the base._\n");
    }
    for c in &commits {
        body.push_str(&format!(
            "- {} (`{}`)\n",
            md_inline(&c.subject, 200),
            short(&c.sha)
        ));
    }
    body.push_str(
        "\n## Evidence\n\nRecorded by Agent Console in its Testigo ledger, per commit on this branch:\n\n\
         | Commit | Witnessed turn | Verification |\n| --- | --- | --- |\n",
    );
    for c in &commits {
        body.push_str(&format!(
            "| `{}` | {} | {} |\n",
            short(&c.sha),
            if c.turn_id.is_some() { "yes" } else { "no" },
            md_inline(&c.verification, 40),
        ));
    }
    body.push_str(&format!(
        "\nVerified: {} · accepted by a human: {} · unverified: {} · contradicted: {} · not witnessed: {}\n",
        ev.verified, ev.accepted, ev.unverified, ev.contradicted, ev.unbound
    ));
    // Commit subjects are the repository's text: the proposal is masked
    // like anything else headed off the machine.
    let text = redact_pr_text(&title, &body);
    PrDraft {
        branch: ov.branch.clone(),
        base: ev.base.clone(),
        title: text.title,
        body: text.body,
        commits: commits.len(),
    }
}

/// A PR title as it will be sent: one line, no control characters, bounded,
/// not empty.
pub fn clean_title(title: &str) -> AppResult<String> {
    let flat: String = title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let t = flat.trim();
    if t.is_empty() {
        return Err(AppError::InvalidArgument(
            "the pull request needs a title".into(),
        ));
    }
    if t.chars().count() > PR_TITLE_MAX {
        return Err(AppError::InvalidArgument(format!(
            "the title is longer than {PR_TITLE_MAX} characters"
        )));
    }
    Ok(t.to_string())
}

/// A branch name safe to hand to gh as `--base`: what git itself allows in a
/// ref, minus anything that could read as an option or a range.
pub fn is_branch_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('-')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.'))
}

/// U6a: the title and description as they may leave the machine — with
/// anything that looks like a credential masked — and whether that changed
/// them. The human is shown the masked text and creates the pull request
/// from it: what is published is what they last read.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrText {
    pub title: String,
    pub body: String,
    /// Something was masked: the text differs from what was given.
    pub changed: bool,
}

pub fn redact_pr_text(title: &str, body: &str) -> PrText {
    let t = crate::services::redact::redact_secrets(title);
    let b = crate::services::redact::redact_secrets(body);
    PrText {
        changed: t != title || b != body,
        title: t,
        body: b,
    }
}

/// The argument vector of `gh pr create`. The title and the base ride as
/// `--flag=value` (a value can never be read as another flag); the body is
/// free text and goes over stdin, never on the command line.
pub fn create_args(title: &str, base: &str, draft: bool) -> Vec<String> {
    let mut args = vec![
        "pr".to_string(),
        "create".to_string(),
        format!("--title={title}"),
        "--body-file=-".to_string(),
        format!("--base={base}"),
    ];
    if draft {
        args.push("--draft".into());
    }
    args
}

/// The pull request URL gh prints when it creates one.
pub fn created_url(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| {
            l.starts_with("https://") && l.contains("/pull/") && !l.contains(char::is_whitespace)
        })
        .map(String::from)
}

/// The number at the end of a pull request URL.
pub fn number_of(url: &str) -> Option<u64> {
    url.rsplit('/').next()?.parse().ok()
}

/// `gh pr create` for the checked-out branch, through the user's own gh and
/// its login. The branch must already be on the remote: gh would otherwise
/// ask where to push, and there is no terminal here to answer.
pub fn create(repo: &Path, title: &str, body: &str, base: &str, draft: bool) -> AppResult<String> {
    use std::io::Write;
    let title = clean_title(title)?;
    // Nothing leaves the machine unredacted. Text that still holds what
    // looks like a secret is refused, not silently rewritten: the caller
    // shows the masked version (`redact_pr_text`) and the human sends that.
    if redact_pr_text(&title, body).changed {
        return Err(AppError::InvalidArgument(
            "the title or the description holds what looks like a secret; review the masked text and create it again"
                .into(),
        ));
    }
    if !is_branch_name(base) {
        return Err(AppError::InvalidArgument(format!(
            "not a branch name: {base}"
        )));
    }
    if body.len() > PR_BODY_MAX {
        return Err(AppError::InvalidArgument(format!(
            "the description is longer than {PR_BODY_MAX} bytes"
        )));
    }
    let mut child = proc::command("gh")
        .args(create_args(&title, base, draft))
        .current_dir(repo)
        // Never a prompt: with no terminal gh would wait on one forever.
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| {
            AppError::Other(format!(
                "gh CLI not available ({e}). Install: https://cli.github.com/"
            ))
        })?;
    if let Some(mut stdin) = child.stdin.take() {
        // A gh that exits before reading (bad flag, not logged in) closes
        // the pipe: its stderr is the error worth reporting, not this one.
        let _ = stdin.write_all(body.as_bytes());
    }
    let out = child.wait_with_output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Other(format!("gh pr create failed: {stderr}")));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    created_url(&stdout).ok_or_else(|| {
        AppError::Other(format!(
            "gh pr create did not print a pull request URL: {}",
            stdout.trim().chars().take(200).collect::<String>()
        ))
    })
}

/// What `pr_link` carries: enough to find the PR and the sessions again
/// without re-asking GitHub.
pub fn link_payload(ov: &PrOverview) -> Value {
    let pr = ov.pr.as_ref();
    json!({
        "number": pr.map(|p| p.number),
        "url": pr.map(|p| p.url.clone()),
        "headRef": ov.branch,
        "baseRef": ov.evidence.base,
        "headSha": pr.map(|p| p.head_sha.clone()),
        "ci": pr.map(|p| p.ci.clone()),
        "commits": ov.evidence.commits.iter().map(|c| json!({
            "sha": c.sha, "turnId": c.turn_id, "termId": c.term_id, "verification": c.verification,
        })).collect::<Vec<_>>(),
        "allVerified": ov.evidence.all_verified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Value {
        let p = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures/pr")
            .join(name);
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    fn ev(
        seq: u64,
        kind: &str,
        case: &str,
        turn: Option<&str>,
        term: Option<&str>,
        payload: Value,
    ) -> ProofEvent {
        ProofEvent {
            schema_version: 1,
            seq,
            ts: seq as i64 * 1000,
            case_id: case.into(),
            turn_id: turn.map(String::from),
            kind: kind.into(),
            term_id: term.map(String::from),
            session_id: None,
            actor: if kind == "commit" {
                "agent".into()
            } else {
                "console".into()
            },
            payload,
            prev_hash: String::new(),
            hash: String::new(),
        }
    }

    /// gh 2.46 `pr view --json`: every check state maps to one of four
    /// words, a failure anywhere makes the PR red, reviews and issue
    /// comments with a body become comments with their kind.
    #[test]
    fn parses_gh_pr_view_checks_and_comments() {
        let pr = parse_pr_view(&fixture("gh-2.46-pr-view.json"));
        assert_eq!(pr.number, 269);
        assert_eq!(pr.head_ref, "feat/policy-f6");
        assert_eq!(pr.base_ref, "main");
        assert!(pr.head_sha.starts_with("e09354a7"));
        assert_eq!(pr.merge_state, "BLOCKED");
        let by: std::collections::HashMap<_, _> = pr
            .checks
            .iter()
            .map(|c| (c.name.as_str(), c.status.as_str()))
            .collect();
        assert_eq!(by["frontend"], "failure");
        assert_eq!(by["visual"], "pending");
        assert_eq!(by["backend"], "success");
        assert_eq!(
            by["lint/external"], "success",
            "StatusContext maps by state"
        );
        assert_eq!(pr.ci, "red");
        assert_eq!(pr.comments.len(), 2);
        assert!(pr.comments.iter().all(|c| c.bot), "reviewer-bot is a bot");
        assert!(pr.comments.iter().any(|c| c.kind == "review"));
        assert!(pr.comments.iter().any(|c| c.kind == "issue"));
    }

    #[test]
    fn ci_word_from_checks() {
        let c = |st: &str| PrCheck {
            name: "x".into(),
            status: st.into(),
            url: None,
        };
        assert_eq!(ci_of(&[]), "none");
        assert_eq!(ci_of(&[c("success"), c("skipped")]), "green");
        assert_eq!(ci_of(&[c("success"), c("pending")]), "pending");
        assert_eq!(ci_of(&[c("pending"), c("failure")]), "red");
    }

    /// REST inline comments keep path and line — what the auto-fix prompt
    /// points the agent at — oldest first, bodies capped.
    #[test]
    fn parses_inline_comments_with_path_and_line() {
        let cs = parse_inline_comments(&fixture("gh-2.46-pr-comments.json"));
        assert_eq!(cs.len(), 3);
        assert!(cs.iter().all(|c| c.kind == "inline" && c.bot));
        assert!(cs.iter().all(|c| c.path.is_some() && c.line.is_some()));
        assert!(cs
            .iter()
            .all(|c| c.body.chars().count() <= COMMENT_BODY_CAP + 1));
        assert!(cs.windows(2).all(|w| w[0].created_at <= w[1].created_at));
        let long = json!([{ "id": 1, "body": "x".repeat(2000), "user": {"login": "u"}, "created_at": "2026-01-01T00:00:00Z" }]);
        let one = parse_inline_comments(&long);
        assert_eq!(one[0].body.chars().count(), COMMENT_BODY_CAP + 1);
        assert!(one[0].body.ends_with('…'));
    }

    /// The gate in one table: a verified turn passes, a human-accepted
    /// verdict passes, an unverified turn and a commit the ledger never
    /// saw both hold the automatic merge.
    /// U6b, real `gh pr list` output (gh 2.46): every open pull request by
    /// its head branch, with its CI in one word; then each checkout gets the
    /// pull request of the branch it is on, and only that one.
    #[test]
    fn a_merged_pull_request_matches_only_the_commit_that_was_merged() {
        let merged = parse_merged_list(&fixture("gh-2.46-pr-list-merged.json"));
        assert_eq!(merged.len(), 3);
        let (branch, head, pr) = merged[0].clone();
        assert_eq!(head.len(), 40);
        assert_eq!(pr.head_sha, head);
        assert!(pr.url.ends_with(&format!("/pull/{}", pr.number)));
        assert!(pr.merged_at.ends_with('Z'), "{}", pr.merged_at);

        assert_eq!(merged_for(&branch, &head, &merged), Some(pr));
        // A commit made after the merge, or the branch name used again:
        // that work is not in the pull request.
        assert_eq!(merged_for(&branch, &"0".repeat(40), &merged), None);
        assert_eq!(merged_for("another", &head, &merged), None);
        assert_eq!(merged_for("", "", &merged), None);

        let forked = json!([
            { "number": 9, "headRefName": "x", "headRefOid": "a", "isCrossRepository": true },
            { "number": 10, "headRefName": "x", "headRefOid": "" },
            { "headRefName": "x", "headRefOid": "a" },
        ]);
        assert!(parse_merged_list(&forked).is_empty());
    }

    #[test]
    fn each_checkout_gets_the_pull_request_of_its_own_branch() {
        let prs = parse_pr_list(&fixture("gh-2.46-pr-list.json"));
        assert_eq!(prs.len(), 3);
        let by = |b: &str| {
            prs.iter()
                .find(|(branch, _)| branch == b)
                .map(|(_, p)| p.clone())
        };
        let side = by("feat/sessions-sidebar-attention").expect("listed by head branch");
        assert_eq!(side.number, 386);
        assert!(side.url.ends_with("/pull/386"));
        assert!(!side.is_draft);
        assert_eq!(side.head_sha.len(), 40);
        assert!(
            ["green", "red", "pending"].contains(&side.ci.as_str()),
            "{}",
            side.ci
        );
        assert!(by("feat/firewall-ledger-codex").unwrap().is_draft);

        let out = match_checkouts(
            vec![
                ("/p".into(), "main".into()),
                ("/p-wt/a".into(), "feat/sessions-sidebar-attention".into()),
                ("/p-wt/b".into(), "fix/visual-port-per-checkout".into()),
                ("/p-wt/c".into(), String::new()),
            ],
            &prs,
        );
        let numbers: Vec<Option<u64>> = out
            .iter()
            .map(|c| c.pr.as_ref().map(|p| p.number))
            .collect();
        assert_eq!(numbers, [None, Some(386), Some(387), None]);
        assert_eq!(out[1].path, "/p-wt/a");

        // A pull request from a fork is not this repository's branch, even
        // when the name coincides; an entry with no branch or number is dropped.
        let forked = json!([
            { "number": 9, "headRefName": "main", "isCrossRepository": true, "url": "u" },
            { "number": 10, "headRefName": "", "url": "u" },
            { "headRefName": "x", "url": "u" },
            { "number": 11, "headRefName": "x", "url": "https://h/pull/11", "statusCheckRollup": [] },
        ]);
        let kept = parse_pr_list(&forked);
        assert_eq!(kept.len(), 1);
        assert_eq!(
            (kept[0].0.as_str(), kept[0].1.number, kept[0].1.ci.as_str()),
            ("x", 11, "none")
        );
        assert!(parse_pr_list(&json!({ "not": "a list" })).is_empty());
    }

    fn commit(sha: &str, subject: &str, turn: Option<&str>, verification: &str) -> CommitEvidence {
        CommitEvidence {
            sha: sha.into(),
            subject: subject.into(),
            case_id: None,
            turn_id: turn.map(String::from),
            term_id: None,
            actor: None,
            verification: verification.into(),
        }
    }

    fn overview_of(branch: &str, commits: Vec<CommitEvidence>) -> PrOverview {
        PrOverview {
            branch: branch.into(),
            pr: None,
            evidence: BranchEvidence {
                branch: branch.into(),
                base: "main".into(),
                verified: 1,
                accepted: 0,
                unverified: 0,
                contradicted: 0,
                unbound: commits.len().saturating_sub(1),
                all_verified: false,
                commits,
            },
            gh: "no_pr".into(),
            error: None,
        }
    }

    /// U6a: the proposal is built from the branch's commits and the
    /// ledger's evidence for them, oldest first, as text that cannot break
    /// the table it sits in.
    #[test]
    fn a_pr_draft_lists_the_commits_and_their_evidence() {
        // Newest first, as `branch_commits` returns them.
        let ov = overview_of(
            "feat/rate-limit_login",
            vec![
                commit(
                    "bbbbbbb2222",
                    "second | with a pipe\nand a newline",
                    None,
                    "unbound",
                ),
                commit("aaaaaaa1111", "first", Some("t1"), "verified"),
            ],
        );
        let d = draft(&ov);
        assert_eq!(
            d.title, "Rate limit login",
            "several commits: the branch, spelled out"
        );
        assert_eq!(
            (d.base.as_str(), d.branch.as_str(), d.commits),
            ("main", "feat/rate-limit_login", 2)
        );
        let first = d.body.find("- first (`aaaaaaa`)").expect("oldest first");
        let second = d
            .body
            .find("- second \\| with a pipe and a newline (`bbbbbbb`)")
            .expect("the subject stays on one line and opens no column");
        assert!(first < second);
        assert!(d.body.contains("| `aaaaaaa` | yes | verified |"));
        assert!(d.body.contains("| `bbbbbbb` | no | unbound |"));
        assert!(d.body.contains("Verified: 1 · accepted by a human: 0"));
        // One commit: its subject is the title, as gh itself would fill it.
        let one = draft(&overview_of(
            "fix/x",
            vec![commit("ccccccc3", "Fix the limiter", Some("t"), "verified")],
        ));
        assert_eq!(one.title, "Fix the limiter");
        // Nothing ahead of the base: said, not left blank.
        assert!(draft(&overview_of("fix/x", vec![]))
            .body
            .contains("No commits on this branch"));
    }

    #[test]
    fn pr_text_is_masked_before_it_can_leave_and_says_when_it_changed() {
        let secret = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let masked = redact_pr_text(&format!("Rotate {secret}"), &format!("key: {secret}\nrest"));
        assert!(masked.changed);
        assert!(!masked.title.contains(secret) && !masked.body.contains(secret));
        assert!(masked.body.contains("rest"));
        // Masked text is stable: sending it again changes nothing.
        assert!(!redact_pr_text(&masked.title, &masked.body).changed);
        assert!(!redact_pr_text("Fix the limiter", "## Changes\n- one").changed);
        // The proposal itself is masked: a commit subject is repository text.
        let d = draft(&overview_of(
            "fix/x",
            vec![commit(
                "ccccccc3",
                &format!("add {secret}"),
                None,
                "unbound",
            )],
        ));
        assert!(!d.title.contains(secret) && !d.body.contains(secret));
    }

    #[test]
    fn what_reaches_gh_is_checked_and_the_body_is_never_an_argument() {
        assert_eq!(
            clean_title("  Fix\tthe\nlimiter ").unwrap(),
            "Fix the limiter"
        );
        assert!(clean_title("   ").is_err());
        assert!(clean_title(&"x".repeat(PR_TITLE_MAX + 1)).is_err());
        for ok in ["main", "release/1.2", "feat/a_b-c"] {
            assert!(is_branch_name(ok), "{ok}");
        }
        for bad in [
            "",
            "-main",
            "--repo=evil/x",
            "a..b",
            "a b",
            "a;b",
            "$(x)",
            "a\nb",
        ] {
            assert!(!is_branch_name(bad), "{bad:?}");
        }
        // A title that looks like a flag is still only the title's value.
        assert_eq!(
            create_args("--repo=evil/x", "main", true),
            [
                "pr",
                "create",
                "--title=--repo=evil/x",
                "--body-file=-",
                "--base=main",
                "--draft"
            ]
        );
        assert_eq!(create_args("T", "main", false).len(), 5);
        assert_eq!(
            created_url(
                "Creating pull request for a into main\n\nhttps://github.com/o/r/pull/42\n"
            )
            .as_deref(),
            Some("https://github.com/o/r/pull/42")
        );
        assert_eq!(created_url("warning: 3 uncommitted changes\n"), None);
        assert_eq!(number_of("https://github.com/o/r/pull/42"), Some(42));
        assert_eq!(number_of("https://github.com/o/r/pull/x"), None);
    }

    /// The gate's "gh simulado": a stand-in `gh` on PATH records what it was
    /// run with. The title and base are single arguments, the description
    /// arrives on stdin byte for byte, and gh's own refusal is reported.
    #[cfg(unix)]
    #[test]
    fn create_runs_gh_with_the_body_on_stdin_and_reports_its_refusal() {
        use std::os::unix::fs::PermissionsExt;
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ac-fake-gh-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = "#!/bin/sh\n\
            for a in \"$@\"; do printf '%s\\n' \"$a\" >> \"$FAKE_GH_DIR/argv\"; done\n\
            cat > \"$FAKE_GH_DIR/stdin\"\n\
            printf '%s' \"$GH_PROMPT_DISABLED\" > \"$FAKE_GH_DIR/prompt\"\n\
            if [ -f \"$FAKE_GH_DIR/fail\" ]; then echo 'a pull request for branch \"x\" already exists' >&2; exit 1; fi\n\
            echo 'Creating pull request for feat/x into main'\n\
            echo 'https://github.com/o/r/pull/7'\n";
        let gh = dir.join("gh");
        std::fs::write(&gh, script).unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let old_path = std::env::var_os("PATH");
        let mut paths = vec![dir.clone()];
        paths.extend(std::env::split_paths(&old_path.clone().unwrap_or_default()));
        std::env::set_var("PATH", std::env::join_paths(paths).unwrap());
        std::env::set_var("FAKE_GH_DIR", &dir);

        let body = "## Changes\n\n- one `$(touch /tmp/x)`; \"quoted\" 'single'\n-- --title=evil\n";
        let url = create(&dir, "Fix: the \"limiter\" $HOME", body, "main", true);
        let argv = std::fs::read_to_string(dir.join("argv")).unwrap_or_default();
        let stdin = std::fs::read_to_string(dir.join("stdin")).unwrap_or_default();
        let prompt = std::fs::read_to_string(dir.join("prompt")).unwrap_or_default();
        std::fs::write(dir.join("fail"), "1").unwrap();
        let refused = create(&dir, "T", "b", "main", false);
        // A description that still holds a credential never reaches gh.
        let _ = std::fs::remove_file(dir.join("argv"));
        let secret = "token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let leaked_body = create(&dir, "T", secret, "main", false);
        let leaked_title = create(&dir, secret, "b", "main", false);
        let ran_for_secret = dir.join("argv").exists();
        // Nothing reaches gh when the input is refused here first.
        let _ = std::fs::remove_file(dir.join("argv"));
        let bad_base = create(&dir, "T", "b", "--repo=evil/x", false);
        let ran_for_bad_base = dir.join("argv").exists();

        match old_path {
            Some(p) => std::env::set_var("PATH", p),
            None => std::env::remove_var("PATH"),
        }
        std::env::remove_var("FAKE_GH_DIR");
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(url.unwrap(), "https://github.com/o/r/pull/7");
        assert_eq!(
            argv.lines().collect::<Vec<_>>(),
            [
                "pr",
                "create",
                "--title=Fix: the \"limiter\" $HOME",
                "--body-file=-",
                "--base=main",
                "--draft"
            ],
            "one argument each, nothing expanded"
        );
        assert_eq!(stdin, body, "the description arrives on stdin, untouched");
        assert_eq!(prompt, "1", "gh is told never to prompt");
        let err = refused.unwrap_err().to_string();
        assert!(
            err.contains("gh pr create failed") && err.contains("already exists"),
            "{err}"
        );
        for leaked in [leaked_body, leaked_title] {
            let err = leaked.unwrap_err().to_string();
            assert!(err.contains("looks like a secret"), "{err}");
        }
        assert!(!ran_for_secret, "gh was run with a credential in its input");
        assert!(matches!(bad_base, Err(AppError::InvalidArgument(_))));
        assert!(!ran_for_bad_base);
    }

    #[test]
    fn evidence_binds_commits_to_turns_and_verdicts() {
        let events = vec![
            ev(
                1,
                "prompt",
                "term:t1",
                Some("turn-a"),
                Some("t1"),
                json!({}),
            ),
            ev(
                2,
                "turn_end",
                "term:t1",
                Some("turn-a"),
                Some("t1"),
                json!({}),
            ),
            ev(
                3,
                "verification",
                "term:t1",
                Some("turn-a"),
                Some("t1"),
                json!({"status": "verified"}),
            ),
            ev(
                4,
                "commit",
                "term:t1",
                Some("turn-a"),
                Some("t1"),
                json!({"sha": "aaa", "subject": "A"}),
            ),
            ev(
                5,
                "prompt",
                "term:t1",
                Some("turn-b"),
                Some("t1"),
                json!({}),
            ),
            ev(
                6,
                "verification",
                "term:t1",
                Some("turn-b"),
                Some("t1"),
                json!({"status": "unverified_claim"}),
            ),
            ev(
                7,
                "commit",
                "term:t1",
                Some("turn-b"),
                Some("t1"),
                json!({"sha": "bbb", "subject": "B"}),
            ),
            ev(
                8,
                "verification_decision",
                "term:t1",
                Some("turn-b"),
                Some("t1"),
                json!({"decision": "accept", "verificationSeq": 6}),
            ),
            ev(
                9,
                "prompt",
                "term:t2",
                Some("turn-c"),
                Some("t2"),
                json!({}),
            ),
            ev(
                10,
                "commit",
                "term:t2",
                Some("turn-c"),
                Some("t2"),
                json!({"sha": "ccc", "subject": "C"}),
            ),
        ];
        let commits = |shas: &[&str]| -> Vec<(String, String)> {
            shas.iter()
                .map(|s| (s.to_string(), s.to_uppercase()))
                .collect()
        };
        let e = evidence_for("feat/x", "main", &commits(&["aaa", "bbb"]), &events);
        assert!(e.all_verified, "verified + human-accepted = no word needed");
        assert_eq!((e.verified, e.accepted), (1, 1));
        assert_eq!(e.commits[0].term_id.as_deref(), Some("t1"));
        assert_eq!(e.commits[1].verification, "accepted");

        let e = evidence_for("feat/x", "main", &commits(&["aaa", "ccc"]), &events);
        assert!(!e.all_verified, "a turn without a verdict holds the gate");
        assert_eq!(e.unverified, 1);
        assert_eq!(e.commits[1].verification, "unverified");

        let e = evidence_for("feat/x", "main", &commits(&["aaa", "ddd"]), &events);
        assert!(
            !e.all_verified,
            "a commit the ledger never saw holds the gate"
        );
        assert_eq!(e.unbound, 1);
        assert_eq!(e.commits[1].verification, "unbound");
        assert!(e.commits[1].case_id.is_none());

        let e = evidence_for("feat/x", "main", &[], &events);
        assert!(!e.all_verified, "nothing to merge is not verified");
    }

    #[test]
    fn link_payload_names_pr_and_commits() {
        let ov = PrOverview {
            branch: "feat/x".into(),
            pr: Some(parse_pr_view(&fixture("gh-2.46-pr-view.json"))),
            evidence: evidence_for("feat/x", "main", &[("aaa".into(), "A".into())], &[]),
            gh: "ok".into(),
            error: None,
        };
        let p = link_payload(&ov);
        assert_eq!(p["number"], 269);
        assert_eq!(p["ci"], "red");
        assert_eq!(p["commits"][0]["verification"], "unbound");
        assert_eq!(p["allVerified"], false);
    }
}
