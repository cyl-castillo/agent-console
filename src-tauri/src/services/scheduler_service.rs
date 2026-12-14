//! Visual scheduler: durable, suggest-only agentic jobs on a clock.
//!
//! A "job" pairs a *trigger* (interval / daily / weekly / event) with an
//! *action* (run a skill, a free prompt, or a small pipeline of those). When a
//! job fires, the action runs through `claude -p --permission-mode plan` — the
//! SAME plan-mode enforcement the Advisor and the learning curator use, so a
//! scheduled run physically *cannot* mutate the repo. Its textual output is
//! captured as a reviewable result in a per-project run-history ledger; the user
//! decides what (if anything) to materialize. That is the "suggest-only"
//! guarantee, baked into how the job runs rather than promised by convention.
//!
//! Persistence mirrors the proven patterns already in this crate:
//! - jobs live in a single crash-safe `scheduler.json` (temp-write + `.bak` +
//!   rename), keyed by project — exactly like `sessions_service`;
//! - run history is an append-only JSONL ledger per project with a size cap —
//!   exactly like `activity_service`.
//!
//! The tick loop is a background thread started from `lib.rs` setup, the same
//! shape as `hooks_service::start_watcher`, and emits `scheduler://*` events the
//! frontend listens to.
//!
//! Time math is done purely in UTC from epoch milliseconds (no `chrono`/`time`
//! dependency). Daily/weekly `hour`/`minute` are therefore interpreted as UTC;
//! the frontend converts to/from the user's local zone for display and editing.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

const DAY_MS: u64 = 86_400_000;
/// How often the tick loop wakes to run due jobs. Daily/weekly/interval jobs
/// don't need sub-minute precision, so a calm 30s poll keeps idle cost near zero.
const TICK_INTERVAL: Duration = Duration::from_secs(30);
/// History ledger cap (bytes) before it's trimmed to the most recent runs.
const HISTORY_MAX_BYTES: u64 = 4 * 1024 * 1024;
const HISTORY_KEEP: usize = 1000;
/// Cap on a stored run-output excerpt so one chatty run can't bloat the ledger.
const OUTPUT_EXCERPT_MAX: usize = 4000;
/// Exponential-backoff base after a failed run (doubles per consecutive failure).
const BACKOFF_BASE_MS: u64 = 5 * 60_000;
/// Backoff ceiling, so a permanently-broken job retries at most this often.
const BACKOFF_MAX_MS: u64 = 6 * 60 * 60_000;

/// What makes a job fire. Time-based variants compute a concrete `next_due`;
/// `Event` is inert in the time loop (Phase 3 wires it to the hook stream) and
/// only runs via an explicit "run now".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Trigger {
    /// Every `every_ms` from the last run (or from creation if never run).
    Interval { every_ms: u64 },
    /// Daily at `hour`:`minute` (UTC).
    Daily { hour: u32, minute: u32 },
    /// Weekly on `weekday` (0=Sunday..6=Saturday, JS getUTCDay convention) at
    /// `hour`:`minute` (UTC).
    Weekly {
        weekday: u32,
        hour: u32,
        minute: u32,
    },
    /// Fires when a named app event arrives (e.g. "corpus_grew"). Inert until
    /// Phase 3; stored and editable now.
    Event { name: String },
}

/// What a job does when it fires. Every leaf runs through plan-mode `claude`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    /// Invoke a slash-command / skill, optionally with trailing args.
    Skill {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        args: Option<String>,
    },
    /// Send a free-form prompt.
    Prompt { text: String },
    /// Run a sequence of conditional steps (see `PipelineStep`).
    Pipeline { steps: Vec<PipelineStep> },
    /// D12: one harness-lab experiment (nightly is the point).
    HarnessExperiment {},
}

/// One step of a pipeline: an action plus an optional condition gating it on the
/// previous executed step's result. With no condition a step runs only if the
/// prior step succeeded (a dependent chain — an error halts the rest), which is
/// the natural default; explicit conditions let a pipeline branch.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStep {
    pub action: Action,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<StepCondition>,
}

/// A gate evaluated against the previous executed step's (status, output).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum StepCondition {
    /// Run only if the prior output contains `text` (case-insensitive).
    Contains { text: String },
    /// Run only if the prior step errored (a recovery/branch step).
    PrevFailed,
    /// Run only if the prior step succeeded.
    PrevOk,
}

/// What to do with a firing that was missed because the app was closed.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum OnMissed {
    /// Run it once on next launch (don't replay every missed interval).
    #[default]
    Catchup,
    /// Skip the missed firing, just reschedule to the next future slot.
    Skip,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger: Trigger,
    pub action: Action,
    #[serde(default)]
    pub on_missed: OnMissed,
    /// Minimum gap between runs (guards against run-now spam racing the tick).
    #[serde(default)]
    pub cooldown_ms: u64,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_due_ms: Option<u64>,
    /// Consecutive failed runs; drives exponential backoff. Reset to 0 on success.
    #[serde(default)]
    pub consecutive_failures: u32,
    /// While set and in the future, the job is held back (backoff after errors),
    /// independent of its trigger — so a broken job can't hammer `claude` (or
    /// spend tokens) every tick/event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backoff_until_ms: Option<u64>,
}

/// One recorded execution, appended to the per-project history ledger.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub job_id: String,
    pub job_name: String,
    pub started_ms: u64,
    pub finished_ms: u64,
    /// "ok" | "error" | "missed"
    pub status: String,
    pub summary: String,
    pub output_excerpt: String,
    /// What the run cost, as the engine reports it (T6): real new tokens and
    /// estimated dollars. Absent on records written before this field.
    #[serde(default)]
    pub tokens: u64,
    #[serde(default)]
    pub cost_usd: f64,
}

/// Version of this store's file on disk (its top-level `schemaVersion`).
/// Raise it only together with a migration from every earlier version.
const STORE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
struct SchedulerFile {
    #[serde(default)]
    by_project: HashMap<String, Vec<Job>>,
    /// Moves of jobs to a project's new folder that the ledger has not
    /// recorded yet. Saved in the same write as the move itself.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    owed_moves: Vec<OwedMove>,
}

/// Jobs that followed their project to another folder, until the ledger of
/// that project says so (`jobs_moved`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OwedMove {
    pub from: String,
    pub to: String,
    pub job_ids: Vec<String>,
    pub moved_at_ms: u64,
}

pub struct SchedulerService {
    /// Guards the jobs file (read-modify-write).
    lock: Mutex<()>,
    /// Serializes job execution to a global concurrency cap of 1, so the tick
    /// loop and an explicit run-now never run two agents at once.
    run_lock: Mutex<()>,
    /// Held for a whole pass of `record_owed_moves`, so two callers (the tick
    /// and a listing) never write the same owed record twice. Always taken
    /// before `lock`, never while holding it.
    drain_lock: Mutex<()>,
    started: Mutex<bool>,
    /// Global kill-switch: when true, the tick loop and event firing run nothing
    /// (an explicit run-now still works — it's a deliberate manual override).
    /// Cached here and backed by `scheduler-config.json` so it survives restart.
    paused: AtomicBool,
}

impl Default for SchedulerService {
    fn default() -> Self {
        Self::new()
    }
}

impl SchedulerService {
    pub fn new() -> Self {
        Self {
            lock: Mutex::new(()),
            run_lock: Mutex::new(()),
            drain_lock: Mutex::new(()),
            started: Mutex::new(false),
            paused: AtomicBool::new(load_paused_flag()),
        }
    }

    // ---- paths -----------------------------------------------------------

    fn dir() -> AppResult<PathBuf> {
        let dir = dirs::data_local_dir()
            .ok_or_else(|| AppError::Other("no data_local dir".into()))?
            .join("agent-console");
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    fn path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("scheduler.json"))
    }
    fn bak_path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("scheduler.json.bak"))
    }
    fn tmp_path() -> AppResult<PathBuf> {
        Ok(Self::dir()?.join("scheduler.json.tmp"))
    }

    fn history_dir() -> AppResult<PathBuf> {
        let dir = Self::dir()?.join("scheduler-history");
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    /// Stable, human-recognizable per-project ledger filename (same scheme as
    /// the activity ledger): a cleaned basename plus a hash of the full root.
    fn history_path(project_root: &str) -> AppResult<PathBuf> {
        Ok(Self::history_dir()?.join(crate::services::project_index::file_key(project_root)))
    }

    // ---- jobs file (crash-safe, mirrors sessions_service) ----------------

    fn load_file() -> AppResult<SchedulerFile> {
        crate::services::persistence::load_json_store(
            &Self::path()?,
            &Self::bak_path()?,
            "scheduler.json",
            Some(STORE_SCHEMA_VERSION),
        )
    }

    fn write_file(file: &SchedulerFile) -> AppResult<()> {
        crate::services::persistence::save_json_store(
            &Self::path()?,
            &Self::bak_path()?,
            &Self::tmp_path()?,
            "scheduler.json",
            Some(STORE_SCHEMA_VERSION),
            file,
        )
    }

    // ---- public API (called by commands) ---------------------------------

    pub fn list(&self, project_root: &str) -> AppResult<Vec<Job>> {
        // Make sure the index has looked at this folder: that is where it
        // notices that a repository moved here.
        let _ = crate::services::project_index::file_key(project_root);
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        if Self::follow_moved_in(&mut file) {
            Self::write_file(&file)?;
        }
        Ok(file
            .by_project
            .get(project_root)
            .cloned()
            .unwrap_or_default())
    }

    // ---- jobs follow a project that moved ---------------------------------

    /// Jobs are kept under the path of their project. When the project's
    /// history now lives at another folder and the old path is gone
    /// (`project_index::moved_to`: a moved repository, or a history a person
    /// gave to another folder), its jobs go with it, state and all.
    ///
    /// No job is dropped: one whose id is already taken at the new folder
    /// gets a new id. Nothing new can start an agent: a run still asks
    /// `trust_service::launch_permit` on the folder it runs in, and trust is
    /// given per folder, so a moved job starts nothing until a person has
    /// trusted the new one.
    ///
    /// Each move is left in `owed_moves` in the same write, for
    /// `record_owed_moves` to put in the ledger. True when anything changed.
    fn follow_moved_in(file: &mut SchedulerFile) -> bool {
        let moves: Vec<(String, String)> = file
            .by_project
            .keys()
            .filter_map(|old| {
                crate::services::project_index::moved_to(old).map(|new| (old.clone(), new))
            })
            .collect();
        for (old, new) in &moves {
            let jobs = file.by_project.remove(old).unwrap_or_default();
            if jobs.is_empty() {
                continue;
            }
            let dest = file.by_project.entry(new.clone()).or_default();
            let mut job_ids = Vec::new();
            for mut job in jobs {
                if dest.iter().any(|j| j.id == job.id) {
                    job.id = uuid::Uuid::new_v4().to_string();
                }
                job_ids.push(job.id.clone());
                dest.push(job);
            }
            file.owed_moves.push(OwedMove {
                from: old.clone(),
                to: new.clone(),
                job_ids,
                moved_at_ms: now_ms(),
            });
        }
        !moves.is_empty()
    }

    /// Move the jobs of every project that moved. True when anything changed.
    pub fn follow_moved(&self) -> AppResult<bool> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        let changed = Self::follow_moved_in(&mut file);
        if changed {
            Self::write_file(&file)?;
        }
        Ok(changed)
    }

    /// Put every move the ledger does not know about on the record
    /// (`jobs_moved`, in the ledger of the folder the jobs went to). A move
    /// stays owed until its record is on disk: with witnessing off for that
    /// project, or a ledger that cannot be written, it is tried again on the
    /// next call. A crash between the record and clearing the debt can write
    /// the record twice; it cannot lose it.
    ///
    /// The record goes to the project's own ledger. If the project has moved
    /// again since (the folder the jobs went to is gone), that is the ledger
    /// at the folder it lives at now, with the original `from` and `to`; if
    /// nothing says where it lives, the move stays owed rather than being
    /// written to a ledger no project has.
    pub fn record_owed_moves(&self, testigo: &crate::services::testigo_service::TestigoService) {
        let _drain = self.drain_lock.lock();
        let owed = {
            let _g = self.lock.lock();
            match Self::load_file() {
                Ok(f) => f.owed_moves,
                Err(_) => return,
            }
        };
        for m in owed {
            let Some(home) = Self::lives_at(&m.to) else {
                tracing::warn!("scheduler: jobs_moved is owed: its project's folder is gone");
                continue;
            };
            if let Err(e) = testigo.on_jobs_moved(
                &home,
                now_ms() as i64,
                &m.from,
                &m.to,
                &m.job_ids,
                m.moved_at_ms,
            ) {
                tracing::warn!("scheduler: jobs_moved is owed, not written: {e}");
                continue;
            }
            let _g = self.lock.lock();
            let Ok(mut file) = Self::load_file() else {
                return;
            };
            if let Some(i) = file.owed_moves.iter().position(|x| *x == m) {
                file.owed_moves.remove(i);
                if let Err(e) = Self::write_file(&file) {
                    tracing::warn!("scheduler: could not clear a recorded move: {e}");
                }
            }
        }
    }

    /// The folder the project that was at `path` lives at now: `path` itself
    /// while it is there, else wherever the index says it moved to (it may
    /// have moved more than once).
    fn lives_at(path: &str) -> Option<String> {
        let mut at = path.to_string();
        for _ in 0..8 {
            if Path::new(&at).is_dir() {
                return Some(at);
            }
            at = crate::services::project_index::moved_to(&at)?;
        }
        None
    }

    /// Create (or replace, if the id already exists) a job. Fills id/created_at
    /// when absent and computes the first `next_due` from the trigger.
    pub fn create(&self, project_root: &str, mut job: Job) -> AppResult<Job> {
        let _g = self.lock.lock();
        let now = now_ms();
        if job.id.trim().is_empty() {
            job.id = uuid::Uuid::new_v4().to_string();
        }
        if job.created_at_ms == 0 {
            job.created_at_ms = now;
        }
        // Schedule the first firing strictly after now.
        job.next_due_ms = compute_next_due(&job.trigger, now);
        let mut file = Self::load_file()?;
        let bucket = file.by_project.entry(project_root.to_string()).or_default();
        bucket.retain(|j| j.id != job.id);
        bucket.push(job.clone());
        Self::write_file(&file)?;
        Ok(job)
    }

    /// Update a job in place. Recomputes `next_due` from now using the (possibly
    /// changed) trigger, and preserves run history fields.
    pub fn update(&self, project_root: &str, mut job: Job) -> AppResult<Job> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        let bucket = file
            .by_project
            .get_mut(project_root)
            .ok_or_else(|| AppError::NotFound(format!("no jobs for project {project_root}")))?;
        let existing = bucket
            .iter()
            .find(|j| j.id == job.id)
            .ok_or_else(|| AppError::NotFound(format!("job {} not found", job.id)))?;
        job.created_at_ms = existing.created_at_ms;
        job.last_run_ms = existing.last_run_ms;
        job.next_due_ms = compute_next_due(&job.trigger, now_ms());
        bucket.retain(|j| j.id != job.id);
        bucket.push(job.clone());
        Self::write_file(&file)?;
        Ok(job)
    }

    pub fn delete(&self, project_root: &str, id: &str) -> AppResult<()> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        if let Some(bucket) = file.by_project.get_mut(project_root) {
            bucket.retain(|j| j.id != id);
            if bucket.is_empty() {
                file.by_project.remove(project_root);
            }
        }
        Self::write_file(&file)
    }

    /// Pause/resume a job. A re-enabled time-based job is rescheduled from now.
    pub fn set_enabled(&self, project_root: &str, id: &str, enabled: bool) -> AppResult<Job> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        let bucket = file
            .by_project
            .get_mut(project_root)
            .ok_or_else(|| AppError::NotFound(format!("no jobs for project {project_root}")))?;
        let job = bucket
            .iter_mut()
            .find(|j| j.id == id)
            .ok_or_else(|| AppError::NotFound(format!("job {id} not found")))?;
        job.enabled = enabled;
        if enabled {
            job.next_due_ms = compute_next_due(&job.trigger, now_ms());
        }
        let updated = job.clone();
        Self::write_file(&file)?;
        Ok(updated)
    }

    pub fn history(&self, project_root: &str, limit: Option<usize>) -> AppResult<Vec<RunRecord>> {
        let path = Self::history_path(project_root)?;
        if !path.exists() {
            return Ok(Vec::new());
        }
        let content = fs::read_to_string(&path)?;
        let mut records: Vec<RunRecord> = content
            .lines()
            .filter(|l| !l.trim().is_empty())
            .filter_map(|l| serde_json::from_str::<RunRecord>(l).ok())
            .collect();
        records.reverse(); // newest first for the results feed
        if let Some(n) = limit {
            records.truncate(n);
        }
        Ok(records)
    }

    /// Whether the global kill-switch is engaged.
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    /// Engage/release the global kill-switch (persisted across restarts).
    pub fn set_paused(&self, app: &AppHandle, paused: bool) -> AppResult<()> {
        self.paused.store(paused, Ordering::Relaxed);
        save_paused_flag(paused)?;
        let _ = app.emit(
            "scheduler://paused_changed",
            serde_json::json!({ "paused": paused }),
        );
        Ok(())
    }

    fn append_history(project_root: &str, rec: &RunRecord) -> AppResult<()> {
        let path = Self::history_path(project_root)?;
        let mut line = serde_json::to_string(rec)
            .map_err(|e| AppError::Other(format!("serialize run record: {e}")))?;
        line.push('\n');
        let mut f = OpenOptions::new().create(true).append(true).open(&path)?;
        f.write_all(line.as_bytes())?;
        drop(f);
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > HISTORY_MAX_BYTES {
                let _ = Self::trim_history(&path);
            }
        }
        Ok(())
    }

    fn trim_history(path: &Path) -> AppResult<()> {
        crate::services::persistence::trim_jsonl(path, HISTORY_KEEP)
    }

    /// Run a job immediately by id (UI "run now"). Honors the cap-of-1 run lock.
    pub fn run_now(&self, app: &AppHandle, project_root: &str, id: &str) -> AppResult<RunRecord> {
        let job = {
            let _g = self.lock.lock();
            Self::load_file()?
                .by_project
                .get(project_root)
                .and_then(|b| b.iter().find(|j| j.id == id).cloned())
                .ok_or_else(|| AppError::NotFound(format!("job {id} not found")))?
        };
        let rec = self.execute(app, project_root, &job);
        self.mark_ran(project_root, &job, &rec)?;
        Ok(rec)
    }

    /// Fire all enabled jobs whose trigger is `Event { name }` matching `name`,
    /// for the given project. Selection (and cooldown gating) happens up front;
    /// the actual runs are offloaded to a thread so the caller — a hook handler
    /// or a command — never blocks on `claude`. Runs serialize through the same
    /// run lock as the tick loop (cap of 1).
    pub fn fire_event(&self, app: &AppHandle, project_root: &str, name: &str) {
        if self.is_paused() {
            return;
        }
        let now = now_ms();
        let jobs = match self.list(project_root) {
            Ok(j) => j,
            Err(_) => return,
        };
        let due: Vec<Job> = jobs
            .into_iter()
            .filter(|job| {
                job.enabled
                    && matches!(&job.trigger, Trigger::Event { name: n } if n == name)
                    && cooldown_ok(job, now)
                    && backoff_ok(job, now)
            })
            .collect();
        if due.is_empty() {
            return;
        }
        let project = project_root.to_string();
        let app2 = app.clone();
        thread::spawn(move || {
            let state = app2.state::<AppState>();
            let sched = &state.scheduler;
            for job in &due {
                let rec = sched.execute(&app2, &project, job);
                let _ = sched.mark_ran(&project, job, &rec);
            }
            let _ = app2.emit("scheduler://jobs_changed", serde_json::json!({}));
        });
    }

    // ---- execution -------------------------------------------------------

    /// Run a job's action under the global run lock, record + emit the result.
    fn execute(&self, app: &AppHandle, project_root: &str, job: &Job) -> RunRecord {
        let _run = self.run_lock.lock();
        let started = now_ms();
        let _ = app.emit(
            "scheduler://run_started",
            serde_json::json!({ "jobId": job.id, "jobName": job.name, "startedMs": started }),
        );
        let outcome = if matches!(job.action, Action::HarnessExperiment {}) {
            // Needs the ledger for lineage: handled here, not in the free fn.
            let state = app.state::<AppState>();
            match crate::services::harness_lab::run_experiment(
                &state.testigo,
                project_root,
                started as i64,
            ) {
                Ok(exp) => ActionOutcome {
                    status: if exp.status == "failed" {
                        "error".into()
                    } else {
                        "ok".into()
                    },
                    output: format!(
                        "experiment {}: {}{}{}",
                        exp.id,
                        exp.status,
                        exp.stop_reason
                            .as_ref()
                            .map(|r| format!(" — {r}"))
                            .unwrap_or_default(),
                        exp.pr_url
                            .as_ref()
                            .map(|u| format!(" — {u}"))
                            .unwrap_or_default()
                    ),
                    tokens: exp.tokens,
                    cost_usd: exp.cost_usd,
                    session_id: None,
                },
                Err(e) => ActionOutcome {
                    status: "error".into(),
                    output: e.to_string(),
                    ..Default::default()
                },
            }
        } else {
            run_action(Path::new(project_root), &job.action)
        };
        let finished = now_ms();
        let rec = RunRecord {
            job_id: job.id.clone(),
            job_name: job.name.clone(),
            started_ms: started,
            finished_ms: finished,
            status: outcome.status,
            summary: summarize(&outcome.output),
            output_excerpt: truncate(&outcome.output, OUTPUT_EXCERPT_MAX),
            tokens: outcome.tokens,
            cost_usd: outcome.cost_usd,
        };
        let _ = Self::append_history(project_root, &rec);
        // Testigo: scheduled runs are agentic actions too — their outcome
        // belongs in the evidence chain (case "job:<id>"). Best-effort.
        let state = app.state::<AppState>();
        if let Ok(ev) = state.testigo.on_job_run(
            project_root,
            finished as i64,
            &job.id,
            &job.name,
            &rec.status,
            &rec.summary,
            Some((rec.tokens, rec.cost_usd)),
            outcome.session_id.as_deref(),
        ) {
            if state.testigo.repo_marks(project_root) {
                let _ = crate::services::testigo_service::anchor_head(
                    Path::new(project_root),
                    ev.seq,
                    &ev.hash,
                    ev.ts,
                );
            }
        }
        let _ = app.emit("scheduler://run_finished", &rec);
        rec
    }

    /// After a run, stamp last_run, reschedule the next firing, and update the
    /// failure/backoff state: an error grows the backoff window exponentially; a
    /// success clears it.
    fn mark_ran(&self, project_root: &str, job: &Job, rec: &RunRecord) -> AppResult<()> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        if let Some(bucket) = file.by_project.get_mut(project_root) {
            if let Some(j) = bucket.iter_mut().find(|j| j.id == job.id) {
                j.last_run_ms = Some(rec.started_ms);
                j.next_due_ms = compute_next_due(&j.trigger, rec.started_ms);
                if rec.status == "error" {
                    j.consecutive_failures = j.consecutive_failures.saturating_add(1);
                    j.backoff_until_ms = Some(
                        rec.started_ms
                            .saturating_add(backoff_delay(j.consecutive_failures)),
                    );
                } else {
                    j.consecutive_failures = 0;
                    j.backoff_until_ms = None;
                }
            }
        }
        Self::write_file(&file)?;
        Ok(())
    }

    fn record_missed(&self, project_root: &str, job: &Job) {
        let now = now_ms();
        let rec = RunRecord {
            job_id: job.id.clone(),
            job_name: job.name.clone(),
            started_ms: now,
            finished_ms: now,
            status: "missed".into(),
            summary: "Skipped a firing that came due while the app was closed.".into(),
            output_excerpt: String::new(),
            tokens: 0,
            cost_usd: 0.0,
        };
        let _ = Self::append_history(project_root, &rec);
    }

    // ---- background loop (mirrors hooks_service::start_watcher) -----------

    /// Start the scheduler tick loop (idempotent). Runs a one-time reconcile of
    /// firings missed while the app was closed, then polls on a calm interval.
    pub fn start(&self, app: AppHandle) {
        let mut started = self.started.lock();
        if *started {
            return;
        }
        *started = true;
        drop(started);
        thread::spawn(move || {
            // Reconcile missed firings before entering the steady loop.
            {
                let state = app.state::<AppState>();
                state.scheduler.reconcile(&app);
            }
            loop {
                thread::sleep(TICK_INTERVAL);
                let state = app.state::<AppState>();
                state.scheduler.tick(&app);
            }
        });
    }

    /// One-time startup pass: for every job whose `next_due` already passed (the
    /// app was closed when it should have fired), honor `on_missed`. Catchup
    /// jobs keep their stale `next_due` so the first tick runs them once; Skip
    /// jobs are rescheduled forward and recorded as missed. Jobs that never had
    /// a `next_due` (e.g. created while the loop wasn't running) get one.
    fn reconcile(&self, app: &AppHandle) {
        self.follow_and_record(app);
        let now = now_ms();
        let projects: Vec<String> = {
            let _g = self.lock.lock();
            match Self::load_file() {
                Ok(f) => f.by_project.keys().cloned().collect(),
                Err(_) => return,
            }
        };
        let mut changed = false;
        for proj in &projects {
            let jobs = match self.list(proj) {
                Ok(j) => j,
                Err(_) => continue,
            };
            for job in jobs {
                if !job.enabled {
                    continue;
                }
                let due = job.next_due_ms;
                match due {
                    None => {
                        // Time-based job missing a schedule → set one.
                        if let Some(next) = compute_next_due(&job.trigger, now) {
                            let _ = self.set_next_due(proj, &job.id, Some(next));
                            changed = true;
                        }
                    }
                    // Missed while closed + Skip policy → record and reschedule.
                    Some(d) if d <= now && job.on_missed == OnMissed::Skip => {
                        self.record_missed(proj, &job);
                        let next = compute_next_due(&job.trigger, now);
                        let _ = self.set_next_due(proj, &job.id, next);
                        changed = true;
                    }
                    // Catchup (d <= now): leave next_due stale; the first tick
                    // runs it once. Future firings (d > now): nothing to do.
                    _ => {}
                }
            }
        }
        if changed {
            let _ = app.emit("scheduler://jobs_changed", serde_json::json!({}));
        }
    }

    /// Jobs follow a project that moved, and the ledger hears about it.
    fn follow_and_record(&self, app: &AppHandle) {
        let moved = matches!(self.follow_moved(), Ok(true));
        let state = app.state::<AppState>();
        self.record_owed_moves(&state.testigo);
        // After the record: the panel answers this by listing again.
        if moved {
            let _ = app.emit("scheduler://jobs_changed", serde_json::json!({}));
        }
    }

    fn set_next_due(&self, project_root: &str, id: &str, next: Option<u64>) -> AppResult<()> {
        let _g = self.lock.lock();
        let mut file = Self::load_file()?;
        if let Some(bucket) = file.by_project.get_mut(project_root) {
            if let Some(j) = bucket.iter_mut().find(|j| j.id == id) {
                j.next_due_ms = next;
            }
        }
        Self::write_file(&file)
    }

    /// One poll: run every enabled, time-based job that has come due across all
    /// projects, respecting the per-job cooldown. Executions are serialized by
    /// the run lock (cap of 1), so a long job just delays the next.
    fn tick(&self, app: &AppHandle) {
        // Bookkeeping, not a run: it happens while paused too.
        self.follow_and_record(app);
        // Global kill-switch: when paused, the loop observes but runs nothing.
        if self.is_paused() {
            return;
        }
        let now = now_ms();
        let projects: Vec<String> = {
            let _g = self.lock.lock();
            match Self::load_file() {
                Ok(f) => f.by_project.keys().cloned().collect(),
                Err(_) => return,
            }
        };
        let mut ran = false;
        for proj in &projects {
            let jobs = match self.list(proj) {
                Ok(j) => j,
                Err(_) => continue,
            };
            for job in jobs {
                if !job.enabled {
                    continue;
                }
                let Some(due) = job.next_due_ms else { continue };
                if due > now {
                    continue;
                }
                if !cooldown_ok(&job, now) || !backoff_ok(&job, now) {
                    continue;
                }
                let rec = self.execute(app, proj, &job);
                let _ = self.mark_ran(proj, &job, &rec);
                ran = true;
            }
        }
        if ran {
            let _ = app.emit("scheduler://jobs_changed", serde_json::json!({}));
        }
    }
}

// ---- action execution (free fns; plan-mode claude) -----------------------

/// What one action (or a whole pipeline) came to.
#[derive(Debug, Default, Clone)]
struct ActionOutcome {
    /// "ok" | "error"
    status: String,
    output: String,
    tokens: u64,
    cost_usd: f64,
    /// The engine session the run happened in (Claude) — correlates the
    /// job_run ledger line with a transcript. Pipelines keep the last step's.
    session_id: Option<String>,
}

/// Run an action.
fn run_action(project_root: &Path, action: &Action) -> ActionOutcome {
    match action {
        Action::Skill { name, args } => {
            let prompt = match args {
                Some(a) if !a.trim().is_empty() => format!("/{name} {a}"),
                _ => format!("/{name}"),
            };
            run_claude(project_root, &prompt)
        }
        Action::Prompt { text } => run_claude(project_root, text),
        Action::Pipeline { steps } => run_pipeline(project_root, steps),
        Action::HarnessExperiment {} => ActionOutcome {
            status: "error".into(),
            output: "a harness experiment cannot run inside a pipeline step".into(),
            ..Default::default()
        },
    }
}

/// Run pipeline steps in order, each gated by its condition against the previous
/// *executed* step. The overall status is that of the last step that ran. A
/// skipped step is noted in the output but doesn't change the tracked result.
fn run_pipeline(project_root: &Path, steps: &[PipelineStep]) -> ActionOutcome {
    let mut out = String::new();
    let mut last: Option<(String, String)> = None; // (status, output)
    let mut last_status = "ok".to_string();
    let mut tokens = 0u64;
    let mut cost = 0.0f64;
    let mut session_id: Option<String> = None;
    for (i, step) in steps.iter().enumerate() {
        let prev = last.as_ref().map(|(s, o)| (s.as_str(), o.as_str()));
        if !step_should_run(&step.when, prev) {
            out.push_str(&format!(
                "\n--- step {} (skipped: condition not met) ---",
                i + 1
            ));
            continue;
        }
        let r = run_action(project_root, &step.action);
        out.push_str(&format!(
            "\n--- step {} [{}] ---\n{}",
            i + 1,
            r.status,
            r.output
        ));
        tokens = tokens.saturating_add(r.tokens);
        cost += r.cost_usd;
        if r.session_id.is_some() {
            session_id = r.session_id.clone();
        }
        last_status = r.status.clone();
        last = Some((r.status, r.output));
    }
    ActionOutcome {
        status: last_status,
        output: out,
        tokens,
        cost_usd: cost,
        session_id,
    }
}

/// Whether a step runs, given its condition and the previous executed step's
/// (status, output). No condition = dependent default (run iff first step or the
/// prior succeeded).
fn step_should_run(when: &Option<StepCondition>, prev: Option<(&str, &str)>) -> bool {
    match when {
        None => match prev {
            None => true,
            Some((status, _)) => status == "ok",
        },
        Some(StepCondition::Contains { text }) => prev
            .map(|(_, o)| o.to_lowercase().contains(&text.to_lowercase()))
            .unwrap_or(false),
        Some(StepCondition::PrevFailed) => prev.map(|(s, _)| s == "error").unwrap_or(false),
        Some(StepCondition::PrevOk) => prev.map(|(s, _)| s == "ok").unwrap_or(false),
    }
}

/// Spawn `claude -p --permission-mode plan --output-format text` in the
/// project dir, feeding the prompt over stdin (argv would hit Windows'
/// command-line cap, os error 206). Plan mode is the suggest-only guarantee:
/// it cannot mutate.
/// One plan-mode turn through `agent_run`: the user's default model, the
/// idle watchdog (a hung job no longer holds `run_lock` forever), the
/// unknown-model retry, and the engine's own token/cost numbers.
fn run_claude(project_root: &Path, prompt: &str) -> ActionOutcome {
    use crate::services::agent_run::{self, RunSpec};
    use crate::services::engine_runner::{Engine, ToolPolicy};
    // Nobody is watching a scheduled run: a folder that is not trusted as it
    // is now fails the run with the reason, in the history and the ledger.
    let permit = match crate::services::trust_service::launch_permit(project_root) {
        Ok(p) => p,
        Err(e) => {
            return ActionOutcome {
                status: "error".into(),
                output: e.to_string(),
                ..Default::default()
            }
        }
    };
    match agent_run::run(&RunSpec {
        permit: &permit,
        engine: Engine::Claude,
        cwd: project_root,
        prompt,
        policy: ToolPolicy::Plan,
        model: None,
        resume: None,
        idle_timeout: agent_run::default_idle_timeout(),
        on_activity: None,
    }) {
        Ok(o) => ActionOutcome {
            status: "ok".into(),
            output: o.text,
            tokens: o.tokens,
            cost_usd: o.cost_usd,
            session_id: o.session_id,
        },
        // The error already names its fix (login, model, watchdog): a job that
        // dies unattended must at least say why.
        Err(e) => ActionOutcome {
            status: "error".into(),
            output: e.to_string(),
            ..Default::default()
        },
    }
}

// ---- pure time math (UTC) ------------------------------------------------

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Whether enough time has passed since the last run to honor `cooldown_ms`.
fn cooldown_ok(job: &Job, now: u64) -> bool {
    match job.last_run_ms {
        Some(last) => job.cooldown_ms == 0 || now.saturating_sub(last) >= job.cooldown_ms,
        None => true,
    }
}

/// Whether a job's post-failure backoff window has elapsed.
fn backoff_ok(job: &Job, now: u64) -> bool {
    match job.backoff_until_ms {
        Some(until) => until <= now,
        None => true,
    }
}

/// Backoff window after `failures` consecutive errors: BASE doubled per failure,
/// capped at MAX. Zero when there are no failures.
fn backoff_delay(failures: u32) -> u64 {
    if failures == 0 {
        return 0;
    }
    let shift = (failures - 1).min(20);
    BACKOFF_BASE_MS
        .saturating_mul(1u64 << shift)
        .min(BACKOFF_MAX_MS)
}

/// Path to the small global scheduler config (kill-switch state).
fn config_path() -> AppResult<PathBuf> {
    Ok(SchedulerService::dir()?.join("scheduler-config.json"))
}

/// Read the persisted global pause flag (default false / not paused).
fn load_paused_flag() -> bool {
    let Ok(path) = config_path() else {
        return false;
    };
    let Ok(txt) = fs::read_to_string(&path) else {
        return false;
    };
    serde_json::from_str::<serde_json::Value>(&txt)
        .ok()
        .and_then(|v| v.get("paused").and_then(|p| p.as_bool()))
        .unwrap_or(false)
}

/// Persist the global pause flag atomically (temp + rename).
fn save_paused_flag(paused: bool) -> AppResult<()> {
    let path = config_path()?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::json!({ "paused": paused }).to_string())?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Next firing strictly after `after` (epoch ms), or None for non-time triggers.
fn compute_next_due(trigger: &Trigger, after: u64) -> Option<u64> {
    match trigger {
        Trigger::Interval { every_ms } => Some(after.saturating_add((*every_ms).max(1))),
        Trigger::Daily { hour, minute } => Some(next_daily(after, *hour, *minute)),
        Trigger::Weekly {
            weekday,
            hour,
            minute,
        } => Some(next_weekly(after, *weekday, *hour, *minute)),
        Trigger::Event { .. } => None,
    }
}

fn time_of_day_ms(hour: u32, minute: u32) -> u64 {
    let h = (hour % 24) as u64;
    let m = (minute % 60) as u64;
    (h * 60 + m) * 60_000
}

fn next_daily(after: u64, hour: u32, minute: u32) -> u64 {
    let target = time_of_day_ms(hour, minute);
    let day_start = after - (after % DAY_MS);
    let cand = day_start + target;
    if cand > after {
        cand
    } else {
        cand + DAY_MS
    }
}

fn next_weekly(after: u64, weekday: u32, hour: u32, minute: u32) -> u64 {
    let target_tod = time_of_day_ms(hour, minute);
    let day_start = after - (after % DAY_MS);
    // 1970-01-01 (epoch day 0) was a Thursday; with Sunday=0 that's index 4.
    let dow = ((after / DAY_MS) + 4) % 7;
    let want = (weekday % 7) as u64;
    let days_ahead = (want + 7 - dow) % 7;
    let mut cand = day_start + days_ahead * DAY_MS + target_tod;
    if cand <= after {
        cand += 7 * DAY_MS;
    }
    cand
}

fn summarize(output: &str) -> String {
    let line = output
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    truncate(line, 200)
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        let mut end = max;
        while !s.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        format!("{}…", &s[..end])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Nobody is at the screen when a job fires: on a folder that is not
    /// trusted the run fails with the reason and starts nothing, a prompt
    /// and a skill alike (a pipeline's steps go through the same door).
    #[test]
    fn a_job_does_not_start_an_agent_in_a_folder_nobody_trusted() {
        let _env = crate::test_support::lock_env();
        let base = std::env::temp_dir().join(format!("ac-sched-trust-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        std::env::set_var("XDG_DATA_HOME", &base);
        let root = base.join("proj");
        fs::create_dir_all(&root).unwrap();
        for action in [
            Action::Prompt {
                text: "summarise the week".into(),
            },
            Action::Skill {
                name: "release-watch".into(),
                args: None,
            },
        ] {
            let out = run_action(&root, &action);
            assert_eq!(out.status, "error");
            assert!(out.output.contains("not trusted yet"), "{}", out.output);
            assert_eq!((out.tokens, out.session_id), (0, None));
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn next_daily_wraps_to_tomorrow_when_past() {
        // after = day start + 10:00 UTC; ask for 09:00 → tomorrow 09:00.
        let day = 20_000 * DAY_MS; // arbitrary whole day
        let after = day + time_of_day_ms(10, 0);
        let next = next_daily(after, 9, 0);
        assert_eq!(next, day + DAY_MS + time_of_day_ms(9, 0));
        // Ask for 11:00 (later today) → today 11:00.
        let next2 = next_daily(after, 11, 0);
        assert_eq!(next2, day + time_of_day_ms(11, 0));
    }

    #[test]
    fn next_weekly_lands_on_requested_weekday() {
        // Epoch day 0 = Thursday (dow 4). Pick a whole day and verify the
        // computed firing falls on the requested weekday at the requested time.
        let base = 21_000 * DAY_MS + time_of_day_ms(8, 0);
        for weekday in 0..7u32 {
            let next = next_weekly(base, weekday, 6, 30);
            let dow = ((next / DAY_MS) + 4) % 7;
            assert_eq!(dow as u32, weekday, "weekday {weekday} mismatch");
            assert_eq!(next % DAY_MS, time_of_day_ms(6, 30));
            assert!(next > base, "must be in the future");
        }
    }

    #[test]
    fn interval_next_is_after_plus_period() {
        let t = compute_next_due(
            &Trigger::Interval {
                every_ms: 3_600_000,
            },
            1_000,
        );
        assert_eq!(t, Some(3_601_000));
        // Event triggers are not time-scheduled.
        assert_eq!(
            compute_next_due(&Trigger::Event { name: "x".into() }, 1_000),
            None
        );
    }

    #[test]
    fn step_conditions_gate_execution() {
        // No condition: first step runs; after that, only if the prior succeeded.
        assert!(step_should_run(&None, None));
        assert!(step_should_run(&None, Some(("ok", "out"))));
        assert!(!step_should_run(&None, Some(("error", "boom"))));

        // Contains is case-insensitive and needs a prior output.
        let c = Some(StepCondition::Contains {
            text: "Anomaly".into(),
        });
        assert!(step_should_run(&c, Some(("ok", "found an anomaly here"))));
        assert!(!step_should_run(&c, Some(("ok", "all clear"))));
        assert!(!step_should_run(&c, None));

        // PrevFailed / PrevOk branch on the prior status.
        assert!(step_should_run(
            &Some(StepCondition::PrevFailed),
            Some(("error", ""))
        ));
        assert!(!step_should_run(
            &Some(StepCondition::PrevFailed),
            Some(("ok", ""))
        ));
        assert!(step_should_run(
            &Some(StepCondition::PrevOk),
            Some(("ok", ""))
        ));
        assert!(!step_should_run(&Some(StepCondition::PrevOk), None));
    }

    #[test]
    fn cooldown_gates_only_within_window() {
        let mut job = Job {
            id: "j".into(),
            name: "j".into(),
            enabled: true,
            trigger: Trigger::Event { name: "e".into() },
            action: Action::Prompt { text: "x".into() },
            on_missed: OnMissed::Catchup,
            cooldown_ms: 1000,
            created_at_ms: 0,
            last_run_ms: None,
            next_due_ms: None,
            consecutive_failures: 0,
            backoff_until_ms: None,
        };
        assert!(cooldown_ok(&job, 5000), "never run → always ok");
        job.last_run_ms = Some(4500);
        assert!(!cooldown_ok(&job, 5000), "within cooldown window → blocked");
        assert!(cooldown_ok(&job, 5600), "past cooldown → ok");
        job.cooldown_ms = 0;
        job.last_run_ms = Some(4999);
        assert!(cooldown_ok(&job, 5000), "no cooldown → always ok");
    }

    #[test]
    fn backoff_grows_then_caps_and_gates() {
        // Doubles per failure from the base, then saturates at the ceiling.
        assert_eq!(backoff_delay(0), 0);
        assert_eq!(backoff_delay(1), BACKOFF_BASE_MS);
        assert_eq!(backoff_delay(2), BACKOFF_BASE_MS * 2);
        assert_eq!(backoff_delay(3), BACKOFF_BASE_MS * 4);
        assert_eq!(backoff_delay(99), BACKOFF_MAX_MS, "caps, never overflows");

        // backoff_ok gates only while the window is in the future.
        let mut job = Job {
            id: "j".into(),
            name: "j".into(),
            enabled: true,
            trigger: Trigger::Interval { every_ms: 1000 },
            action: Action::Prompt { text: "x".into() },
            on_missed: OnMissed::Catchup,
            cooldown_ms: 0,
            created_at_ms: 0,
            last_run_ms: None,
            next_due_ms: None,
            consecutive_failures: 0,
            backoff_until_ms: None,
        };
        assert!(backoff_ok(&job, 1000), "no backoff → ok");
        job.backoff_until_ms = Some(2000);
        assert!(!backoff_ok(&job, 1500), "before window end → blocked");
        assert!(backoff_ok(&job, 2000), "at window end → ok");
    }

    /// Jobs are kept under the path of their project: when the project's
    /// history moves to another folder, so do they. One fn on purpose: the
    /// data dir is a process-wide env var.
    #[test]
    fn jobs_follow_a_project_that_moved_and_the_ledger_says_so() {
        use crate::services::testigo_service::{TestigoService, TestigoSettings};

        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-sched-move-{}-{}", std::process::id(), nanos));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", base.join("data"));

        let git = |dir: &Path, args: &[&str]| {
            let out = crate::services::proc::command("git")
                .arg("-C")
                .arg(dir)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(["-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "git {args:?}");
        };
        // A repository with a root commit of its own (the content differs).
        let repo = |dir: &Path| {
            fs::create_dir_all(dir).unwrap();
            git(dir, &["init", "-q", "-b", "main"]);
            fs::write(dir.join("a.txt"), dir.to_string_lossy().as_bytes()).unwrap();
            git(dir, &["add", "a.txt"]);
            git(dir, &["commit", "-q", "-m", "first"]);
        };
        let s = |p: &Path| p.to_string_lossy().to_string();
        let job = |id: &str, name: &str| Job {
            id: id.into(),
            name: name.into(),
            enabled: true,
            trigger: Trigger::Interval { every_ms: 60_000 },
            action: Action::Prompt {
                text: "summarize today".into(),
            },
            on_missed: OnMissed::Catchup,
            cooldown_ms: 0,
            created_at_ms: 0,
            last_run_ms: None,
            next_due_ms: None,
            consecutive_failures: 0,
            backoff_until_ms: None,
        };
        let testigo = TestigoService::new();
        let prompt = |root: &Path, ts: i64| {
            testigo
                .on_prompt(&s(root), ts, Some("t1"), Some("s1"), Some("hi"), None, None)
                .unwrap();
        };
        let kinds = |root: &Path| -> Vec<String> {
            testigo
                .list(&s(root), None, None)
                .unwrap()
                .into_iter()
                .map(|e| e.kind)
                .collect()
        };
        let moved = |root: &Path| -> Vec<crate::services::testigo_service::ProofEvent> {
            testigo
                .list(&s(root), None, None)
                .unwrap()
                .into_iter()
                .filter(|e| e.kind == "jobs_moved")
                .collect()
        };
        let owed = || SchedulerService::load_file().unwrap().owed_moves;
        let svc = SchedulerService::new();

        // ---- a repository moves: its jobs are at the new folder -----------
        let (a, b) = (base.join("a").join("proj"), base.join("b").join("proj"));
        repo(&a);
        prompt(&a, 1);
        let created = svc.create(&s(&a), job("", "nightly")).unwrap();
        SchedulerService::append_history(
            &s(&a),
            &RunRecord {
                job_id: created.id.clone(),
                job_name: "nightly".into(),
                started_ms: 1,
                finished_ms: 2,
                status: "ok".into(),
                summary: "ran".into(),
                output_excerpt: String::new(),
                tokens: 0,
                cost_usd: 0.0,
            },
        )
        .unwrap();
        fs::create_dir_all(b.parent().unwrap()).unwrap();
        fs::rename(&a, &b).unwrap();
        // While nobody has opened the new folder, nothing is known: no move.
        assert!(!svc.follow_moved().unwrap());
        let at_b = svc.list(&s(&b)).unwrap();
        assert_eq!(at_b.len(), 1);
        assert_eq!(at_b[0].id, created.id);
        assert_eq!(at_b[0].next_due_ms, created.next_due_ms, "state and all");
        assert!(at_b[0].enabled);
        assert!(svc.list(&s(&a)).unwrap().is_empty());
        assert!(!SchedulerService::load_file()
            .unwrap()
            .by_project
            .contains_key(&s(&a)));
        assert_eq!(svc.history(&s(&b), None).unwrap().len(), 1, "runs too");

        // Again: nothing left to move, nothing duplicated.
        assert!(!svc.follow_moved().unwrap());
        assert_eq!(svc.list(&s(&b)).unwrap().len(), 1);
        assert_eq!(owed().len(), 1);

        // The ledger of the new folder says so, once.
        svc.record_owed_moves(&testigo);
        svc.record_owed_moves(&testigo);
        let rec = moved(&b);
        assert_eq!(rec.len(), 1);
        assert_eq!(rec[0].actor, "console");
        assert_eq!(rec[0].payload["from"], s(&a));
        assert_eq!(rec[0].payload["to"], s(&b));
        assert_eq!(rec[0].payload["jobs"][0], created.id);
        assert_eq!(rec[0].payload["count"], 1);
        assert_eq!(
            rec[0].payload["policy"],
            "history_lives_there_and_old_path_gone"
        );
        assert!(owed().is_empty());
        let k = kinds(&b);
        let at = |x: &str| k.iter().position(|y| y == x).unwrap();
        assert!(at("history_adopted") < at("jobs_moved"));
        assert!(testigo.verify(&s(&b)).unwrap().ok);

        // Nobody trusted the new folder: the moved job starts no agent.
        let out = run_action(&b, &at_b[0].action);
        assert_eq!(out.status, "error");
        assert!(out.output.contains("not trusted yet"), "{}", out.output);

        // ---- it moves again before the first move was recorded ------------
        let (g, h, i) = (base.join("g"), base.join("h"), base.join("i"));
        repo(&g);
        prompt(&g, 2);
        let twice = svc.create(&s(&g), job("", "moves twice")).unwrap();
        fs::rename(&g, &h).unwrap();
        assert_eq!(svc.list(&s(&h)).unwrap().len(), 1);
        fs::rename(&h, &i).unwrap();
        // Nobody has opened the newest folder: the first move has no ledger
        // to go to, and it is not written to one that no project has.
        svc.record_owed_moves(&testigo);
        assert_eq!(owed().len(), 1, "still owed");
        assert_eq!(svc.list(&s(&i)).unwrap().len(), 1);
        assert_eq!(owed().len(), 2, "the second move is one of its own");
        // Two passes at once (the tick and a listing): each record once.
        std::thread::scope(|t| {
            t.spawn(|| svc.record_owed_moves(&testigo));
            t.spawn(|| svc.record_owed_moves(&testigo));
        });
        assert!(owed().is_empty());
        let rec = moved(&i);
        assert_eq!(rec.len(), 2, "both in the ledger of the project");
        let ends: Vec<(String, String)> = rec
            .iter()
            .map(|e| {
                (
                    e.payload["from"].as_str().unwrap().to_string(),
                    e.payload["to"].as_str().unwrap().to_string(),
                )
            })
            .collect();
        assert!(ends.contains(&(s(&g), s(&h))), "with the ends it had");
        assert!(ends.contains(&(s(&h), s(&i))));
        assert_eq!(rec[0].payload["jobs"][0], twice.id);
        assert!(testigo.verify(&s(&i)).unwrap().ok);

        // ---- witnessing off at the new folder: owed until it is back on ---
        let (c, d) = (base.join("c"), base.join("d"));
        repo(&c);
        prompt(&c, 2);
        svc.create(&s(&c), job("", "weekly")).unwrap();
        fs::rename(&c, &d).unwrap();
        let off = TestigoSettings {
            witness: false,
            ..Default::default()
        };
        testigo.set_settings(&s(&d), off.clone()).unwrap();
        assert_eq!(svc.list(&s(&d)).unwrap().len(), 1);
        svc.record_owed_moves(&testigo);
        assert!(moved(&d).is_empty());
        assert_eq!(owed().len(), 1, "not written, not forgotten");
        let on = TestigoSettings {
            witness: true,
            ..off
        };
        testigo.set_settings(&s(&d), on).unwrap();
        svc.record_owed_moves(&testigo);
        svc.record_owed_moves(&testigo);
        assert_eq!(moved(&d).len(), 1);
        assert!(owed().is_empty());

        // ---- an id already taken at the new folder: both jobs are kept ----
        let (e, f) = (base.join("e"), base.join("f"));
        repo(&e);
        prompt(&e, 3);
        let mine = svc.create(&s(&e), job("", "from the old path")).unwrap();
        fs::rename(&e, &f).unwrap();
        svc.create(&s(&f), job(&mine.id, "already here")).unwrap();
        let at_f = svc.list(&s(&f)).unwrap();
        assert_eq!(at_f.len(), 2);
        assert_ne!(at_f[0].id, at_f[1].id);
        let here = at_f.iter().find(|j| j.id == mine.id).unwrap();
        assert_eq!(here.name, "already here", "the one that was there keeps it");
        assert!(at_f.iter().any(|j| j.name == "from the old path"));
        svc.record_owed_moves(&testigo);
        let rec = moved(&f);
        assert_eq!(rec.len(), 1);
        assert_ne!(rec[0].payload["jobs"][0], mine.id, "the id it has now");

        // ---- two projects lived at the old path: whose jobs? nobody moves -
        let (p, x2, y2) = (base.join("p"), base.join("x2"), base.join("y2"));
        repo(&p);
        prompt(&p, 4);
        fs::rename(&p, &x2).unwrap();
        prompt(&x2, 5);
        repo(&p);
        fs::write(p.join("b.txt"), "another project").unwrap();
        git(&p, &["add", "b.txt"]);
        git(&p, &["commit", "-q", "--amend", "-m", "another"]);
        prompt(&p, 6);
        svc.create(&s(&p), job("", "ambiguous")).unwrap();
        fs::rename(&p, &y2).unwrap();
        prompt(&y2, 7);
        assert_eq!(crate::services::project_index::moved_to(&s(&p)), None);
        assert!(svc.list(&s(&y2)).unwrap().is_empty());
        assert!(svc.list(&s(&x2)).unwrap().is_empty());
        assert_eq!(
            svc.list(&s(&p)).unwrap().len(),
            1,
            "they stay where they were"
        );

        // ---- a file written before this field existed still reads ---------
        let old: SchedulerFile = serde_json::from_str(r#"{"by_project":{}}"#).unwrap();
        assert!(old.owed_moves.is_empty());

        std::env::remove_var("XDG_DATA_HOME");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn jobs_persist_and_reschedule_crash_safe() {
        let _env = crate::test_support::lock_env();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-sched-test-{}-{}", std::process::id(), nanos));
        std::fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_DATA_HOME", &base);

        let svc = SchedulerService::new();
        let proj = "/proj/sched";

        // Fresh: empty, not an error.
        assert!(svc.list(proj).unwrap().is_empty());

        // Create assigns id + a future next_due; atomic write leaves no .tmp.
        let job = Job {
            id: String::new(),
            name: "nightly digest".into(),
            enabled: true,
            trigger: Trigger::Interval { every_ms: 60_000 },
            action: Action::Prompt {
                text: "summarize today".into(),
            },
            on_missed: OnMissed::Catchup,
            cooldown_ms: 0,
            created_at_ms: 0,
            last_run_ms: None,
            next_due_ms: None,
            consecutive_failures: 0,
            backoff_until_ms: None,
        };
        let created = svc.create(proj, job).unwrap();
        assert!(!created.id.is_empty());
        assert!(created.created_at_ms > 0);
        assert!(created.next_due_ms.unwrap() > now_ms() - 1);
        assert!(!SchedulerService::tmp_path().unwrap().exists());
        assert_eq!(svc.list(proj).unwrap().len(), 1);

        // Pause clears nothing but flips enabled; resume reschedules.
        let paused = svc.set_enabled(proj, &created.id, false).unwrap();
        assert!(!paused.enabled);
        let resumed = svc.set_enabled(proj, &created.id, true).unwrap();
        assert!(resumed.enabled);
        assert!(resumed.next_due_ms.is_some());

        // Update changes the action and recomputes next_due.
        let mut edited = resumed.clone();
        edited.action = Action::Skill {
            name: "reflect".into(),
            args: None,
        };
        let updated = svc.update(proj, edited).unwrap();
        assert!(matches!(updated.action, Action::Skill { .. }));
        assert_eq!(updated.created_at_ms, created.created_at_ms);

        // History round-trips through the ledger.
        SchedulerService::append_history(
            proj,
            &RunRecord {
                job_id: created.id.clone(),
                job_name: "nightly digest".into(),
                started_ms: 1,
                finished_ms: 2,
                status: "ok".into(),
                summary: "did a thing".into(),
                output_excerpt: "output".into(),
                tokens: 0,
                cost_usd: 0.0,
            },
        )
        .unwrap();
        let hist = svc.history(proj, None).unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].status, "ok");

        // Delete removes the job (and the now-empty bucket).
        svc.delete(proj, &created.id).unwrap();
        assert!(svc.list(proj).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }
}
