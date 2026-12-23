//! D3: export the Testigo ledger as an IETF Agent Audit Trail
//! (draft-sharif-agent-audit-trail-12): one JSON Lines file per session,
//! hash-chained with SHA-256 over RFC 8785 canonical JSON, genesis and close
//! lifecycle records, gap-free sequence numbers — so a third party verifies
//! a proof-on-PR offline with any conforming verifier (e.g. `last-record`),
//! never with Agent Console. The Testigo seq and hash travel inside
//! `action_detail`, so the two chains cross-reference each other.
//!
//! Numbers follow the draft's Section 6.1 profile: integers within
//! ±(2^53 − 1) only. A decimal the ledger holds (a cost in dollars) leaves as
//! a JSON string, because two canonicalizers need not agree on a real. The
//! close record is not signed, so its `record_count` and `duration_ms` are a
//! summary, not evidence (Section 8.3); the README written alongside says so.
//!
//! Trust level is L1 throughout: the agent is identified (session, caller
//! name) and the console records independently of it over a token-gated
//! loopback, but nothing is cryptographically attested. Honest, not inflated.

use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::services::testigo_service::{ProofEvent, TestigoService};

pub const AAT_DRAFT: &str = "draft-sharif-agent-audit-trail-12";
/// Section 6.1: the largest magnitude an audit record may carry as a number.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
const TRUST_LEVEL: &str = "L1";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AatExportSummary {
    pub dir: String,
    pub sessions: usize,
    pub records: usize,
    pub files: Vec<String>,
    pub draft: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AatVerifyReport {
    pub ok: bool,
    pub records: usize,
    /// Sequence number of the first record whose chain link failed.
    pub broken_at: Option<u64>,
    /// The chain ends with a session_end close record (else "tail unverifiable").
    pub tail_closed: bool,
    pub problems: Vec<String>,
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let d = Sha256::digest(bytes);
    d.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_raw(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// JCS (RFC 8785) canonical bytes of a record with the signature fields and
/// the detached batch removed — what the chain hashes and what a verifier
/// recomputes.
fn canonical_for_hash(record: &Value) -> AppResult<Vec<u8>> {
    let mut v = record.clone();
    if let Some(m) = v.as_object_mut() {
        m.remove("signature");
        m.remove("signature_classical");
        m.remove("batch");
    }
    serde_jcs::to_vec(&v).map_err(|e| AppError::Other(format!("canonicalize: {e}")))
}

/// Section 6.1 as a verifier reads it: a number is in profile when its value
/// is an integer within ±(2^53 − 1) and is not negative zero. `10.0` counts
/// (every canonicalizer writes it as `10`); `12.3`, `1e300` and `-0.0` do not.
fn number_in_profile(n: &serde_json::Number) -> bool {
    if let Some(u) = n.as_u64() {
        return u <= MAX_SAFE_INTEGER;
    }
    if let Some(i) = n.as_i64() {
        return i.unsigned_abs() <= MAX_SAFE_INTEGER;
    }
    match n.as_f64() {
        Some(f) => {
            f.is_finite()
                && f.fract() == 0.0
                && f.abs() <= MAX_SAFE_INTEGER as f64
                && !(f == 0.0 && f.is_sign_negative())
        }
        None => false,
    }
}

/// Whether every number anywhere in `v` is in the Section 6.1 profile.
fn numbers_in_profile(v: &Value) -> bool {
    match v {
        Value::Number(n) => number_in_profile(n),
        Value::Array(a) => a.iter().all(numbers_in_profile),
        Value::Object(m) => m.values().all(numbers_in_profile),
        _ => true,
    }
}

/// Section 6.1 as the exporter applies it: every real the ledger wrote
/// (whatever its value, so a field keeps one type across records) and every
/// integer beyond ±(2^53 − 1) becomes a JSON string with the same digits.
/// `true` when something was replaced.
fn numbers_to_profile(v: &mut Value) -> bool {
    match v {
        Value::Number(n) => {
            if n.is_f64() || !number_in_profile(n) {
                *v = Value::String(n.to_string());
                true
            } else {
                false
            }
        }
        // Every element is visited: no short-circuit on the first hit.
        Value::Array(a) => {
            let mut hit = false;
            for x in a.iter_mut() {
                hit |= numbers_to_profile(x);
            }
            hit
        }
        Value::Object(m) => {
            let mut hit = false;
            for x in m.values_mut() {
                hit |= numbers_to_profile(x);
            }
            hit
        }
        _ => false,
    }
}

pub fn record_hash(record: &Value) -> AppResult<String> {
    Ok(sha256_hex(&canonical_for_hash(record)?))
}

/// A UUID v4-shaped id derived from a digest: deterministic (the same
/// ledger exports to the same ids) and conformant in shape.
fn uuid_from(seed: &str) -> String {
    let d = sha256_raw(seed.as_bytes());
    let mut b = [0u8; 16];
    b.copy_from_slice(&d[..16]);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

/// RFC 3339 UTC with milliseconds from epoch milliseconds, no chrono.
pub fn rfc3339_ms(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z",
        sod / 3600,
        (sod % 3600) / 60,
        sod % 60
    )
}

struct Mapped {
    action_type: &'static str,
    outcome: &'static str,
    phase: &'static str,
}

fn map_kind(e: &ProofEvent) -> Mapped {
    let p = &e.payload;
    let failed = p.get("failed").and_then(Value::as_bool) == Some(true);
    match e.kind.as_str() {
        "approval_request" => Mapped {
            action_type: "escalation",
            outcome: "escalated",
            phase: "pre_execution",
        },
        "approval_decision" => {
            let allow = p.get("decision").and_then(Value::as_str) == Some("allow");
            Mapped {
                action_type: "decision",
                outcome: if allow { "success" } else { "denied" },
                phase: "pre_execution",
            }
        }
        // U4a: the human's answer to a plan. Approved in the engine's own
        // dialog (observed through its report), or refused in the console.
        "plan_decision" => {
            let approved = p.get("decision").and_then(Value::as_str) == Some("approved");
            Mapped {
                action_type: "decision",
                outcome: if approved { "success" } else { "denied" },
                phase: "pre_execution",
            }
        }
        "tool_result" | "check_run" => {
            let status = p.get("status").and_then(Value::as_str);
            let bad = failed
                || p.get("exitCode")
                    .and_then(Value::as_i64)
                    .is_some_and(|c| c != 0)
                || status == Some("failed");
            // A check that ran nothing (`empty`) or whose exit the engine
            // never showed (`unknown`) is not a success: it is `partial`
            // evidence, and a verifier must not count it as green.
            let partial = matches!(
                status,
                Some("empty") | Some("unknown") | Some("interrupted")
            );
            Mapped {
                action_type: "tool_response",
                outcome: if bad {
                    "failure"
                } else if partial {
                    "partial"
                } else {
                    "success"
                },
                phase: "post_execution",
            }
        }
        "agent_action" => {
            let ok = p.get("ok").and_then(Value::as_bool) != Some(false);
            Mapped {
                action_type: "tool_call",
                outcome: if ok { "success" } else { "denied" },
                phase: "post_execution",
            }
        }
        "review_verdict" => {
            let v = p
                .get("verdict")
                .and_then(Value::as_str)
                .unwrap_or("approve");
            Mapped {
                action_type: "decision",
                outcome: match v {
                    "block" => "denied",
                    "request_changes" => "failure",
                    _ => "success",
                },
                phase: "post_execution",
            }
        }
        "review_decision" => {
            let over = p.get("decision").and_then(Value::as_str) == Some("override");
            Mapped {
                action_type: "decision",
                outcome: if over { "success" } else { "denied" },
                phase: "post_execution",
            }
        }
        "budget_reached" => Mapped {
            action_type: "escalation",
            outcome: "escalated",
            phase: "concurrent",
        },
        // U5a: the human's review of the diff, sent back to the agent.
        "review_comment" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "post_execution",
        },
        "budget_decision" => {
            let stop = p.get("decision").and_then(Value::as_str) == Some("stop");
            Mapped {
                action_type: "decision",
                outcome: if stop { "denied" } else { "success" },
                phase: "post_execution",
            }
        }
        "agent_declined" => Mapped {
            action_type: "escalation",
            outcome: "escalated",
            phase: "post_execution",
        },
        "prompt" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "concurrent",
        },
        // F1c: the console's verdict on the turn's own claims. Only a check
        // that passed after the last edit is a success; a contradicted claim
        // is a failure; everything in between is partial evidence.
        "policy_set" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "pre_execution",
        },
        // The signing identity: a first key is the console's doing, a
        // replacement for a lost one is the human's word.
        "signing_key_created" => Mapped {
            action_type: if e.actor == "human" {
                "decision"
            } else {
                "lifecycle"
            },
            outcome: "success",
            phase: "pre_execution",
        },
        // F7: the PR link is an observation; the auto-fix hand-off and the
        // merge word are decisions (a human override is escalated, not
        // success — the packet shows the gate was not met by evidence).
        // F8: who may answer from a paired device, and from where the desktop
        // listens — both the human's acts, before any remote decision.
        // F9: the fan-out's comparison is an observation; the pick is a decision.
        "fanout_result" => Mapped {
            action_type: "lifecycle",
            outcome: "success",
            phase: "post_execution",
        },
        "fanout_decision" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "post_execution",
        },
        // Rooms: opening one with its team and limits is the human's act
        // before any agent runs; so is answering an agent's question. The
        // end is an observation unless the human ended it.
        "room_started" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "pre_execution",
        },
        // The console added an agent the organizer asked for, under the
        // ceiling the human set: a decision taken on the human's policy.
        "agent_spawned" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "pre_execution",
        },
        "room_answer" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "post_execution",
        },
        "room_closed" => {
            let by_human = e.actor == "human";
            Mapped {
                action_type: if by_human { "decision" } else { "lifecycle" },
                outcome: "success",
                phase: "post_execution",
            }
        }
        "remote_device" | "remote_listener" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "pre_execution",
        },
        // U6a: the human opened the pull request from the console.
        "pr_created" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "post_execution",
        },
        "pr_link" => Mapped {
            action_type: "lifecycle",
            outcome: "success",
            phase: "post_execution",
        },
        "pr_autofix" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "post_execution",
        },
        "pr_decision" => {
            let by_evidence = p.get("gate").and_then(Value::as_str) == Some("verified");
            Mapped {
                action_type: "decision",
                outcome: if by_evidence { "success" } else { "escalated" },
                phase: "post_execution",
            }
        }
        "trust_decision" => {
            let trusted = p.get("decision").and_then(Value::as_str) == Some("trusted");
            Mapped {
                action_type: "decision",
                outcome: if trusted { "success" } else { "denied" },
                phase: "pre_execution",
            }
        }
        "history_adopted" | "jobs_moved" => Mapped {
            action_type: "decision",
            outcome: "success",
            phase: "pre_execution",
        },
        "verification_decision" => {
            let accept = p.get("decision").and_then(Value::as_str) == Some("accept");
            Mapped {
                action_type: "decision",
                outcome: if accept { "success" } else { "escalated" },
                phase: "post_execution",
            }
        }
        "verification" => {
            let status = p.get("status").and_then(Value::as_str).unwrap_or("");
            Mapped {
                action_type: "decision",
                outcome: match status {
                    "verified" | "checked" | "no_claim" => "success",
                    "claim_contradicted" => "failure",
                    _ => "partial",
                },
                phase: "post_execution",
            }
        }
        "turn_end" => {
            let interrupted = p.get("interrupted").and_then(Value::as_bool) == Some(true);
            Mapped {
                action_type: "lifecycle",
                outcome: if failed {
                    "failure"
                } else if interrupted {
                    "timeout"
                } else {
                    "success"
                },
                phase: "post_execution",
            }
        }
        _ => Mapped {
            action_type: "lifecycle",
            outcome: "success",
            phase: "concurrent",
        },
    }
}

fn principal_for(actor: &str) -> Value {
    if let Some(caller) = actor.strip_prefix("agent:") {
        json!({ "principal_type": "agent", "principal_id": format!("urn:agent-console:agent:{caller}"), "authority_ref": null })
    } else {
        json!({ "principal_type": "human", "principal_id": "urn:agent-console:user:local", "authority_ref": null })
    }
}

/// The export derives fresh chains from whatever lines parse, and those are
/// consistent by construction. Without this, a ledger with lines removed or
/// edited would leave here as a "verified" audit trail.
pub fn refuse_broken_ledger(testigo: &TestigoService, project_root: &str) -> AppResult<()> {
    let report = testigo.verify(project_root)?;
    if !report.ok {
        // Not tampering: a line this build cannot read, so cannot check.
        if let Some(seq) = report
            .newer_schema_at_seq
            .filter(|s| report.broken_at_seq == Some(*s))
        {
            return Err(AppError::Other(format!(
                "This ledger was written by a newer Agent Console from seq {seq} on, in a line \
                 format this build cannot read — refusing to export it as an audit trail. Update \
                 the app to export it."
            )));
        }
        return Err(AppError::Other(format!(
            "The ledger's own hash chain is broken at seq {:?} — refusing to export it as an audit trail",
            report.broken_at_seq
        )));
    }
    Ok(())
}

/// Build one AAT session chain from a session's Testigo events (already in
/// ledger order). Returns the records and the model last reported.
fn build_session(term: &str, events: &[&ProofEvent], app_version: &str) -> AppResult<Vec<Value>> {
    let agent_id = format!("urn:agent-console:session:{term}");
    let session_id = uuid_from(&format!("session:{term}"));
    let component = format!("urn:agent-console:console:{app_version}");
    let first_ts = events.first().map(|e| e.ts).unwrap_or(0);
    let mut records: Vec<Value> = Vec::new();
    let mut prev_hash: Option<String> = None;
    let mut prev_id: Option<String> = None;
    let mut last_ts = first_ts;
    let mut model: Option<String> = None;
    let push = |mut rec: Map<String, Value>,
                records: &mut Vec<Value>,
                prev_hash: &mut Option<String>,
                prev_id: &mut Option<String>|
     -> AppResult<()> {
        let seq = records.len() as u64;
        let id = uuid_from(&format!("record:{term}:{seq}"));
        rec.insert("record_id".into(), json!(id));
        rec.insert("sequence_number".into(), json!(seq));
        rec.insert("parent_record_id".into(), json!(prev_id.clone()));
        rec.insert("prev_hash".into(), json!(prev_hash.clone()));
        let v = Value::Object(rec);
        *prev_hash = Some(record_hash(&v)?);
        *prev_id = Some(id);
        records.push(v);
        Ok(())
    };
    let base = |ts: i64, actor: &str| -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("timestamp".into(), json!(rfc3339_ms(ts)));
        m.insert("agent_id".into(), json!(agent_id));
        m.insert("principal".into(), principal_for(actor));
        m.insert("agent_version".into(), json!(app_version));
        m.insert("session_id".into(), json!(session_id));
        m.insert("trust_level".into(), json!(TRUST_LEVEL));
        m.insert("recording_component".into(), json!(component));
        m
    };

    // Genesis: the ledger's own session_start when it leads, else synthetic.
    let mut it = events.iter().peekable();
    let mut genesis = base(first_ts, "human");
    let mut genesis_detail = json!({ "event": "session_start", "recording_mode": "independent", "testigo_term_id": term });
    if let Some(e) = it.peek() {
        if e.kind == "session_start" {
            let e = it.next().unwrap();
            if let Some(m) = e.payload.get("model").and_then(Value::as_str) {
                model = Some(m.to_string());
            }
            genesis_detail["testigo_seq"] = json!(e.seq);
            genesis_detail["testigo_hash"] = json!(e.hash);
            let (payload, redacted) = payload_for_export(&e.payload);
            if let Some(obj) = payload.as_object() {
                for (k, v) in obj {
                    genesis_detail[k] = v.clone();
                }
            }
            if redacted {
                genesis_detail["redacted"] = json!(true);
            }
        }
    }
    if numbers_to_profile(&mut genesis_detail) {
        genesis_detail["numbers_as_strings"] = json!(true);
    }
    genesis.insert("action_type".into(), json!("lifecycle"));
    genesis.insert("action_detail".into(), genesis_detail);
    genesis.insert("outcome".into(), json!("success"));
    genesis.insert("record_phase".into(), json!("concurrent"));
    if let Some(m) = &model {
        genesis.insert("model_id".into(), json!(m));
    }
    push(genesis, &mut records, &mut prev_hash, &mut prev_id)?;

    for e in it {
        let m = map_kind(e);
        if let Some(mm) = e
            .payload
            .get("model")
            .or_else(|| e.payload.get("to"))
            .and_then(Value::as_str)
        {
            if e.kind == "session_start" || e.kind == "model_switch" {
                model = Some(mm.to_string());
            }
        }
        // Monotonic timestamps: a hook that carried no time (0) inherits the
        // previous instant and says so.
        let mut ts = e.ts;
        let clamped = ts < last_ts;
        if clamped {
            ts = last_ts;
        }
        last_ts = ts;
        let mut rec = base(ts, &e.actor);
        let mut detail = Map::new();
        detail.insert("event".into(), json!(e.kind));
        detail.insert("testigo_seq".into(), json!(e.seq));
        detail.insert("testigo_hash".into(), json!(e.hash));
        detail.insert("testigo_case_id".into(), json!(e.case_id));
        if let Some(t) = &e.turn_id {
            detail.insert("turn_id".into(), json!(t));
        }
        let (payload, redacted) = payload_for_export(&e.payload);
        if let Some(obj) = payload.as_object() {
            for (k, v) in obj {
                detail.insert(k.clone(), v.clone());
            }
        } else if !payload.is_null() {
            detail.insert("payload".into(), payload);
        }
        if redacted {
            detail.insert("redacted".into(), json!(true));
        }
        if clamped {
            detail.insert("timestamp_clamped".into(), json!(true));
        }
        let mut detail = Value::Object(detail);
        if numbers_to_profile(&mut detail) {
            detail["numbers_as_strings"] = json!(true);
        }
        rec.insert("action_type".into(), json!(m.action_type));
        rec.insert("action_detail".into(), detail);
        rec.insert("outcome".into(), json!(m.outcome));
        rec.insert("record_phase".into(), json!(m.phase));
        if let Some(mm) = &model {
            rec.insert("model_id".into(), json!(mm));
        }
        push(rec, &mut records, &mut prev_hash, &mut prev_id)?;
    }

    // Close: session_hash over the raw digests of every prev_hash so far,
    // including this record's own prev_hash.
    let mut concat: Vec<u8> = Vec::new();
    for r in &records {
        if let Some(h) = r.get("prev_hash").and_then(Value::as_str) {
            concat.extend(hex_to_bytes(h));
        }
    }
    if let Some(h) = &prev_hash {
        concat.extend(hex_to_bytes(h));
    }
    let mut close = base(last_ts, "human");
    close.insert("action_type".into(), json!("lifecycle"));
    close.insert(
        "action_detail".into(),
        json!({
            "event": "session_end",
            "session_hash": sha256_hex(&concat),
            "record_count": records.len() + 1,
            "duration_ms": last_ts - first_ts,
        }),
    );
    close.insert("outcome".into(), json!("success"));
    close.insert("record_phase".into(), json!("post_execution"));
    push(close, &mut records, &mut prev_hash, &mut prev_id)?;
    Ok(records)
}

fn hex_to_bytes(h: &str) -> Vec<u8> {
    (0..h.len())
        .step_by(2)
        .filter_map(|i| u8::from_str_radix(h.get(i..i + 2)?, 16).ok())
        .collect()
}

pub(crate) fn safe_stem(s: &str) -> String {
    let out: String = s
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if out.is_empty() {
        "unbound".into()
    } else {
        out
    }
}

/// A ledger payload as it may leave the machine. The ledger keeps prompts,
/// decline reasons and action summaries as they were written; an export an
/// auditor takes away must not carry a token someone pasted into a prompt,
/// nor the operator's account name in every `cwd`. The export's own hash
/// chain is computed over the records built here, so redacting changes
/// nothing about how it verifies. `true` when something was replaced.
fn payload_for_export(payload: &Value) -> (Value, bool) {
    let out = crate::services::redact::redact_strings_for_export(payload);
    let changed = out != *payload;
    (out, changed)
}

/// Export a case (or the full ledger) as one JSONL per session under
/// `<dest_dir>/aat/<case or ledger>/`, with an index and a README that
/// states the mapping and how to verify.
pub fn export(
    testigo: &TestigoService,
    project_root: &str,
    case_id: Option<&str>,
    dest_dir: &Path,
    app_version: &str,
) -> AppResult<AatExportSummary> {
    refuse_broken_ledger(testigo, project_root)?;
    let events = testigo.list(project_root, case_id, None)?;
    if events.is_empty() {
        return Err(AppError::Other(
            "Nothing to export: the ledger is empty".into(),
        ));
    }
    let mut by_term: BTreeMap<String, Vec<&ProofEvent>> = BTreeMap::new();
    for e in &events {
        by_term
            .entry(e.term_id.clone().unwrap_or_else(|| "unbound".into()))
            .or_default()
            .push(e);
    }
    let stem = safe_stem(case_id.unwrap_or("ledger"));
    let dir = dest_dir.join("aat").join(&stem);
    fs::create_dir_all(&dir)?;
    let mut files = Vec::new();
    let mut total = 0usize;
    let mut index = Vec::new();
    for (term, evs) in &by_term {
        let records = build_session(term, evs, app_version)?;
        let path = dir.join(format!("{}.jsonl", safe_stem(term)));
        let tmp = dir.join(format!("{}.jsonl.tmp", safe_stem(term)));
        {
            let mut f = fs::File::create(&tmp)?;
            for r in &records {
                let line = serde_json::to_string(r).map_err(|e| AppError::Other(e.to_string()))?;
                f.write_all(line.as_bytes())?;
                f.write_all(b"\n")?;
            }
            f.flush()?;
        }
        fs::rename(&tmp, &path)?;
        total += records.len();
        index.push(json!({
            "session": term,
            "file": path.file_name().map(|n| n.to_string_lossy().to_string()),
            "records": records.len(),
            "session_id": records[0]["session_id"],
            "tail_hash": record_hash(records.last().unwrap())?,
        }));
        files.push(path.to_string_lossy().to_string());
    }
    let index_path = dir.join("index.json");
    fs::write(
        &index_path,
        serde_json::to_string_pretty(&json!({
            "format": "IETF Agent Audit Trail (JSONL)",
            "draft": AAT_DRAFT,
            "exported_by": format!("agent-console {app_version}"),
            "project": crate::services::redact::redact_home_paths(project_root),
            "case_id": case_id,
            "trust_level": TRUST_LEVEL,
            "sessions": index,
        }))
        .map_err(|e| AppError::Other(e.to_string()))?,
    )?;
    files.push(index_path.to_string_lossy().to_string());
    let readme = dir.join("README.md");
    fs::write(&readme, README)?;
    files.push(readme.to_string_lossy().to_string());
    let verifier = dir.join("aat-verify.mjs");
    fs::write(&verifier, VERIFIER_MJS)?;
    files.push(verifier.to_string_lossy().to_string());
    Ok(AatExportSummary {
        dir: dir.to_string_lossy().to_string(),
        sessions: by_term.len(),
        records: total,
        files,
        draft: AAT_DRAFT.into(),
    })
}

/// The draft's verification procedure (Section 6.3) over one JSONL file:
/// genesis shape, recomputed prev_hash links, parent ids, monotonic
/// timestamps, gap-free sequence numbers, and whether the tail is a close.
/// A record carrying a number outside the Section 6.1 profile is rejected
/// rather than coerced. `record_count` is never read: a close that is not
/// signed or anchored proves nothing about completeness (Section 8.3).
pub fn verify_file(path: &Path) -> AppResult<AatVerifyReport> {
    let f = fs::File::open(path)?;
    let mut problems = Vec::new();
    let mut prev: Option<Value> = None;
    let mut n = 0u64;
    let mut broken_at = None;
    let mut last_ts = String::new();
    let mut last: Option<Value> = None;
    let mut prev_hashes: Vec<String> = Vec::new();
    for line in BufReader::new(f).lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let rec: Value = serde_json::from_str(&line)
            .map_err(|e| AppError::Other(format!("line {}: {e}", n + 1)))?;
        for k in [
            "record_id",
            "timestamp",
            "agent_id",
            "principal",
            "agent_version",
            "session_id",
            "action_type",
            "action_detail",
            "outcome",
            "trust_level",
            "record_phase",
        ] {
            if rec.get(k).is_none() {
                problems.push(format!("record {n}: missing {k}"));
            }
        }
        if !numbers_in_profile(&rec) {
            problems.push(format!(
                "record {n}: a number outside the integer profile (not an integer within \
                 2^53 - 1); its hash cannot be recomputed portably"
            ));
        }
        if let Some(sn) = rec.get("sequence_number").and_then(Value::as_u64) {
            if sn != n {
                problems.push(format!("record {n}: sequence_number {sn} is not gap-free"));
            }
        }
        match &prev {
            None => {
                if !rec["parent_record_id"].is_null() || !rec["prev_hash"].is_null() {
                    problems.push(
                        "genesis record must have null parent_record_id and prev_hash".into(),
                    );
                }
                if rec["action_type"] != "lifecycle"
                    || rec["action_detail"]["event"] != "session_start"
                {
                    problems.push("genesis record must be lifecycle/session_start".into());
                }
            }
            Some(p) => {
                let expected = record_hash(p)?;
                if rec["prev_hash"].as_str() != Some(expected.as_str()) {
                    problems.push(format!(
                        "record {n}: prev_hash does not match the previous record"
                    ));
                    if broken_at.is_none() {
                        broken_at = Some(n);
                    }
                }
                if rec["parent_record_id"] != p["record_id"] {
                    problems.push(format!(
                        "record {n}: parent_record_id does not name the previous record"
                    ));
                }
            }
        }
        if let Some(h) = rec["prev_hash"].as_str() {
            prev_hashes.push(h.to_string());
        }
        let ts = rec["timestamp"].as_str().unwrap_or("").to_string();
        if ts < last_ts {
            problems.push(format!("record {n}: timestamp goes backwards"));
        }
        last_ts = ts;
        prev = Some(rec.clone());
        last = Some(rec);
        n += 1;
    }
    let tail_closed = last.as_ref().is_some_and(|r| {
        r["action_type"] == "lifecycle" && r["action_detail"]["event"] == "session_end"
    });
    if !tail_closed {
        problems.push("tail unverifiable: the last record is not a session_end close".into());
    }
    Ok(AatVerifyReport {
        ok: problems.is_empty(),
        records: n as usize,
        broken_at,
        tail_closed,
        problems,
    })
}

pub fn verify_dir(dir: &Path) -> AppResult<Vec<(PathBuf, AatVerifyReport)>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir)? {
        let p = entry?.path();
        if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let r = verify_file(&p)?;
            out.push((p, r));
        }
    }
    Ok(out)
}

/// The dependency-free Node verifier written next to every export, so the
/// receiver checks the chain without Agent Console (or any install beyond node).
const VERIFIER_MJS: &str = include_str!("../../resources/aat-verify.mjs");

const README: &str = r#"# Agent Audit Trail export (IETF draft-sharif-agent-audit-trail-12)

One `.jsonl` file per session. Each line is one audit record; records are
hash-chained: `prev_hash` is the lowercase hex SHA-256 of the previous record
serialized with the JSON Canonicalization Scheme (RFC 8785), with the
`signature`, `signature_classical` and `batch` fields removed. The first record
is the `lifecycle/session_start` genesis (`prev_hash` and `parent_record_id`
null); the last is the `lifecycle/session_end` close with `session_hash`,
`record_count` and `duration_ms`. `sequence_number` is gap-free from 0.

What the close record does and does not prove: it is hash-chained like every
other record but it is **not signed and not externally anchored**. Under
Section 8.3 of the draft its `record_count` and `duration_ms` are therefore a
summary, not integrity-protected evidence, and nobody should conclude from
`record_count` that the session is complete: someone holding the file can
drop records from the end and write a new close. A chain that verifies shows
that what is here was not altered or reordered. A file whose last record is
not a close is reported as "tail unverifiable".

Numbers (Section 6.1): every number in a record is an integer within
±(2^53 − 1). A decimal the ledger holds, such as a cost in dollars, is written
as a JSON string with the same digits (`"spentUsd": "12.3"`), and that record
carries `"numbers_as_strings": true`. The verifier rejects a record that
carries any other number instead of guessing how to canonicalize it.

Verify offline, no Agent Console needed:

    node aat-verify.mjs *.jsonl

(`aat-verify.mjs` is written alongside; it has no dependencies.) Any
conforming verifier works too — for example the `last-record` web verifier —
or by hand: recompute each record's hash and compare it with the next
record's `prev_hash`; check parent ids, monotonic timestamps, that the tail
is a close, and that the close's `session_hash` is the SHA-256 over the raw
32-byte `prev_hash` digests of every record in order. An export written
before this revision (it says `-08` in `index.json`) may carry decimals as
numbers: check it with the `aat-verify.mjs` that came with it.

Mapping from the Testigo ledger (the console's native chain):

| Testigo kind | action_type | record_phase | outcome |
| --- | --- | --- | --- |
| session_start | lifecycle (genesis) | concurrent | success |
| prompt | decision | concurrent | success |
| approval_request | escalation | pre_execution | escalated |
| approval_decision | decision | pre_execution | success / denied |
| review_comment | decision | post_execution | success (line comments on the diff the human sent to the agent as a prompt) |
| plan_decision | decision | pre_execution | success (approved in the engine's own dialog; `observed: engine_report`) / denied (rejected or changes_requested in the console) |
| tool_result, check_run | tool_response | post_execution | success / failure / partial (check `empty`, `unknown`, `interrupted`) |
| verification | decision | post_execution | success (verified / checked / no_claim) / failure (claim_contradicted) / partial (unverified_claim, stale_check, unwitnessed) |
| verification_decision | decision | post_execution | success (accept) / escalated (evidence_requested) |
| trust_decision | decision | pre_execution | success (trusted) / denied (declined) |
| history_adopted | decision | pre_execution | success (the ledger continues at another path: a moved repository followed by the console, or a history the human gave to this folder) |
| jobs_moved | decision | pre_execution | success (the console moved the project's scheduled jobs to the folder its history lives at now, the old path being gone) |
| policy_set | decision | pre_execution | success (the approval policy in force; its hash rides on later approval_decision lines) |
| signing_key_created | lifecycle (first key) / decision (the human replaced a key the keychain lost, or accepted one the keychain holds that this install had not announced: `reason` says which) | pre_execution | success (key ids only; `previousKeyId` names the key earlier packets carry) |
| pr_created | decision | post_execution | success (the human created the pull request from the console, through their own `gh`) |
| pr_link | lifecycle | post_execution | success (the PR bound to the branch's commits, turns and verdicts) |
| fanout_result | lifecycle | post_execution | success (N agents on the same prompt in twin worktrees: each one's diff, checks and verdict) |
| fanout_decision | decision | post_execution | success (the human applied one candidate, or discarded all) |
| room_started | decision | pre_execution | success (the human opened a room: its team, mode and limits) |
| agent_spawned | decision | pre_execution | success (the console added an agent the organizer asked for, inside the human's `maxAgents`; a refusal is an `agent_action` with `ok: false`) |
| room_answer | decision | post_execution | success (the human answered an agent's question) |
| room_closed | decision (the human stopped, closed, discarded or landed it) / lifecycle (the job reached its end) | post_execution | success |
| remote_device | decision | pre_execution | success (a device paired, re-scoped or revoked by the human) |
| remote_listener | decision | pre_execution | success (the remote-decisions listener started or stopped, with its bind) |
| pr_autofix | decision | post_execution | success (review comments handed to the agent as a prompt) |
| pr_decision | decision | post_execution | success (gate = verified) / escalated (gate = human, with reason) |
| turn_end | lifecycle | post_execution | success / failure / timeout |
| agent_action (MCP) | tool_call | post_execution | success / denied |
| agent_declined (MCP) | escalation | post_execution | escalated |
| agent_identity, sponsor_set, witness_set, experiment_started, experiment_result | lifecycle | concurrent | success |
| review_verdict (reviewer agent) | decision | post_execution | success / failure (request_changes) / denied (block) |
| review_decision (human) | decision | post_execution | success (override) / denied (accept) |
| budget_reached | escalation | concurrent | escalated |
| budget_decision | decision | post_execution | success / denied (stop); `switch` = the work moved to OpenCode (F10) |
| model_switch | lifecycle | concurrent | success (`payload.to` feeds `languageModels`; F10 adds `reason: budget|quota`, `toEngine`, `toTermId`, `handoff`) |
| anything else | lifecycle | concurrent | success |

The console can also write a **compliance pack**: this export (verified),
the approval policy in force with its hash, the verification verdicts by
week and a manifest with every file's SHA-256, in one reproducible zip
(Proof → compliance pack). See `README.md` at the root of that archive.

`action_detail` keeps the Testigo `event`, `testigo_seq`, `testigo_hash`,
`testigo_case_id` and the payload, so both chains cross-reference. The
payload is redacted on the way out: secret-shaped values in any text (a
token pasted into a prompt, a bearer header in a reason) are replaced, and
home-directory paths lose the account name. A record where that happened
carries `"redacted": true`; its `testigo_hash` still names the original
ledger line, which stays on the machine that wrote it.
`principal` is the human the agent acts for, or `agent:<name>` for calls the
agent made through the console's MCP server. Trust level is L1 everywhere:
identified, independently recorded, not cryptographically attested.
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_and_uuid_shape() {
        assert_eq!(rfc3339_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(rfc3339_ms(1_792_245_600_123), "2026-10-17T14:00:00.123Z");
        let u = uuid_from("x");
        assert_eq!(u.len(), 36);
        assert_eq!(&u[14..15], "4");
        assert!(matches!(&u[19..20], "8" | "9" | "a" | "b"));
        assert_eq!(uuid_from("x"), uuid_from("x"));
    }

    #[test]
    fn canonical_hash_excludes_signatures_and_batch_and_is_key_order_independent() {
        let a = json!({ "b": 1, "a": "x", "signature": "zzz", "batch": { "x": 1 } });
        let b = json!({ "a": "x", "b": 1 });
        assert_eq!(record_hash(&a).unwrap(), record_hash(&b).unwrap());
        assert_eq!(record_hash(&b).unwrap(), sha256_hex(br#"{"a":"x","b":1}"#));
    }

    fn ev(seq: u64, ts: i64, kind: &str, term: &str, actor: &str, payload: Value) -> ProofEvent {
        ProofEvent {
            schema_version: 1,
            seq,
            ts,
            case_id: "case-1".into(),
            turn_id: Some("t1".into()),
            kind: kind.into(),
            term_id: Some(term.into()),
            session_id: None,
            actor: actor.into(),
            payload,
            prev_hash: "0".repeat(64),
            hash: format!("{seq:064x}"),
        }
    }

    #[test]
    fn a_room_is_a_human_decision_to_open_and_an_observation_when_it_ends_alone() {
        let m = |kind: &str, actor: &str| map_kind(&ev(1, 1, kind, "t", actor, json!({})));
        let started = m("room_started", "human");
        assert_eq!(
            (started.action_type, started.phase),
            ("decision", "pre_execution")
        );
        assert_eq!(m("room_answer", "human").action_type, "decision");
        let spawned = m("agent_spawned", "console");
        assert_eq!(
            (spawned.action_type, spawned.phase),
            ("decision", "pre_execution")
        );
        assert_eq!(m("room_closed", "human").action_type, "decision");
        assert_eq!(m("room_closed", "console").action_type, "lifecycle");
        // A connector call the room refused is a denied tool call.
        let refused = map_kind(&ev(
            2,
            1,
            "agent_action",
            "t",
            "agent:p2",
            json!({ "tool": "delegate_task", "ok": false }),
        ));
        assert_eq!(
            (refused.action_type, refused.outcome),
            ("tool_call", "denied")
        );
    }

    #[test]
    fn a_check_that_ran_nothing_or_hid_its_exit_is_partial_not_success() {
        let m = |payload: Value| map_kind(&ev(1, 1, "check_run", "t", "agent", payload));
        assert_eq!(
            m(json!({"status": "passed", "exitCode": 0})).outcome,
            "success"
        );
        assert_eq!(
            m(json!({"status": "failed", "exitCode": 1})).outcome,
            "failure"
        );
        assert_eq!(
            m(json!({"status": "empty", "exitCode": 0})).outcome,
            "partial"
        );
        assert_eq!(m(json!({"status": "unknown"})).outcome, "partial");
        assert_eq!(m(json!({"status": "interrupted"})).outcome, "partial");
        // A plain tool_result with a stated non-zero exit is still a failure.
        let r = map_kind(&ev(
            2,
            1,
            "tool_result",
            "t",
            "agent",
            json!({"exitCode": 2}),
        ));
        assert_eq!(r.outcome, "failure");
        let v = |st: &str| {
            map_kind(&ev(
                3,
                1,
                "verification",
                "t",
                "console",
                json!({"status": st}),
            ))
        };
        assert_eq!(v("verified").outcome, "success");
        assert_eq!(v("claim_contradicted").outcome, "failure");
        assert_eq!(v("unverified_claim").outcome, "partial");
        assert_eq!(v("stale_check").outcome, "partial");
        assert_eq!(v("unwitnessed").outcome, "partial");
        assert_eq!(v("verified").action_type, "decision");
    }

    /// U4a: a plan approved in the engine's dialog is a decision that
    /// succeeded; one refused in the console is a decision that denied.
    #[test]
    fn a_plan_decision_is_a_pre_execution_decision() {
        let p = |decision: &str| {
            map_kind(&ev(
                1,
                1,
                "plan_decision",
                "t",
                "human",
                json!({ "decision": decision }),
            ))
        };
        assert_eq!(p("approved").action_type, "decision");
        assert_eq!(p("approved").phase, "pre_execution");
        assert_eq!(p("approved").outcome, "success");
        assert_eq!(p("rejected").outcome, "denied");
        assert_eq!(p("changes_requested").outcome, "denied");
        // U6a: opening the pull request is the human's decision, after the work.
        let created = map_kind(&ev(
            1,
            1,
            "pr_created",
            "t",
            "human",
            json!({ "number": 7 }),
        ));
        assert_eq!(
            (created.action_type, created.phase, created.outcome),
            ("decision", "post_execution", "success")
        );
        // U5a: a review sent back to the agent is a decision after the work.
        let review = map_kind(&ev(
            1,
            1,
            "review_comment",
            "t",
            "human",
            json!({ "count": 2 }),
        ));
        assert_eq!(
            (review.action_type, review.phase, review.outcome),
            ("decision", "post_execution", "success")
        );
        // It sits in a session's chain like any other record.
        let events = [
            ev(
                1,
                1_000,
                "prompt",
                "s1",
                "human",
                json!({ "prompt": "plan it" }),
            ),
            ev(
                2,
                2_000,
                "plan_decision",
                "s1",
                "human",
                json!({ "decision": "approved" }),
            ),
        ];
        let refs: Vec<&ProofEvent> = events.iter().collect();
        let records = build_session("s1", &refs, "0.99.3").unwrap();
        let plan = records
            .iter()
            .find(|r| r["action_detail"]["event"] == "plan_decision")
            .expect("the plan decision is exported");
        assert_eq!(plan["outcome"], "success");
        assert_eq!(plan["principal"]["principal_type"], "human");
        for i in 1..records.len() {
            assert_eq!(
                records[i]["prev_hash"],
                record_hash(&records[i - 1]).unwrap()
            );
        }
    }

    /// What an auditor takes away carries no secret someone typed into a
    /// prompt and no account name, and still verifies.
    #[test]
    fn an_exported_payload_is_redacted_and_the_chain_still_verifies() {
        let token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
        let events = vec![
            ev(
                1,
                1_000,
                "session_start",
                "s1",
                "agent",
                json!({ "model": "m", "cwd": "/home/ana/proj" }),
            ),
            ev(
                2,
                2_000,
                "prompt",
                "s1",
                "human",
                json!({ "prompt": format!("push with {token}"), "cwd": "/Users/ana/proj" }),
            ),
            ev(
                3,
                3_000,
                "agent_declined",
                "s1",
                "agent:x",
                json!({ "reason": "needs Authorization: Bearer abc.def-123456" }),
            ),
            ev(
                4,
                4_000,
                "tool_result",
                "s1",
                "agent",
                json!({ "tool": "Bash", "exitCode": 0, "inputTokens": 7 }),
            ),
        ];
        let refs: Vec<&ProofEvent> = events.iter().collect();
        let records = build_session("s1", &refs, "0.99.3").unwrap();
        let mut body = String::new();
        for r in &records {
            body.push_str(&serde_json::to_string(r).unwrap());
            body.push('\n');
        }
        assert!(!body.contains(token), "the token left the machine");
        assert!(!body.contains("abc.def-123456"));
        assert!(!body.contains("ana"), "the account name left the machine");
        assert_eq!(records[0]["action_detail"]["redacted"], true);
        assert_eq!(records[1]["action_detail"]["redacted"], true);
        assert_eq!(records[2]["action_detail"]["redacted"], true);
        // A clean record is copied as it was and says nothing.
        assert!(records[3]["action_detail"].get("redacted").is_none());
        assert_eq!(records[3]["action_detail"]["inputTokens"], 7);
        // The ledger line it came from is still named.
        assert_eq!(records[1]["action_detail"]["testigo_hash"], events[1].hash);

        let dir = std::env::temp_dir().join(format!(
            "ac-aat-redact-{}-{}",
            std::process::id(),
            records[0]["record_id"].as_str().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        fs::write(&path, &body).unwrap();
        let report = verify_file(&path).unwrap();
        assert!(report.ok, "{:?}", report.problems);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_session_exports_to_a_verifiable_chain_and_tampering_breaks_it() {
        let events = vec![
            ev(
                1,
                1_000,
                "session_start",
                "s1",
                "agent",
                json!({ "model": "claude-opus-5-5" }),
            ),
            ev(
                2,
                2_000,
                "prompt",
                "s1",
                "human",
                json!({ "prompt": "fix it" }),
            ),
            ev(
                3,
                0,
                "approval_request",
                "s1",
                "agent",
                json!({ "tool": "Bash" }),
            ),
            ev(
                4,
                3_000,
                "approval_decision",
                "s1",
                "human",
                json!({ "decision": "deny" }),
            ),
            ev(
                5,
                4_000,
                "tool_result",
                "s1",
                "agent",
                json!({ "tool": "Bash", "exitCode": 1 }),
            ),
            ev(
                6,
                5_000,
                "agent_action",
                "s1",
                "agent:claude-desktop",
                json!({ "tool": "send_prompt", "ok": true }),
            ),
            ev(
                7,
                5_500,
                "budget_reached",
                "s1",
                "console",
                json!({ "spentUsd": 12.3, "capUsd": 10.0, "action": "interrupted" }),
            ),
            ev(
                8,
                5_600,
                "budget_decision",
                "s1",
                "human",
                json!({ "decision": "stop", "spentUsd": 12.3, "capUsd": 10.0 }),
            ),
            ev(
                9,
                6_000,
                "turn_end",
                "s1",
                "agent",
                json!({ "summary": "done" }),
            ),
        ];
        let refs: Vec<&ProofEvent> = events.iter().collect();
        let records = build_session("s1", &refs, "0.89.0").unwrap();
        assert_eq!(records.len(), 10, "genesis + 8 events + close");
        assert_eq!(records[6]["action_type"], "escalation");
        assert_eq!(records[7]["outcome"], "denied");
        assert_eq!(records[0]["action_detail"]["event"], "session_start");
        assert_eq!(records[0]["model_id"], "claude-opus-5-5");
        assert!(records[0]["prev_hash"].is_null() && records[0]["parent_record_id"].is_null());
        assert_eq!(records[2]["action_type"], "escalation");
        assert_eq!(records[2]["action_detail"]["timestamp_clamped"], true);
        assert_eq!(records[3]["outcome"], "denied");
        assert_eq!(records[4]["outcome"], "failure");
        assert_eq!(records[5]["principal"]["principal_type"], "agent");
        assert_eq!(records[5]["action_type"], "tool_call");
        // A cost in dollars leaves as a string, whole or not, and says so.
        for i in [6, 7] {
            assert_eq!(records[i]["action_detail"]["spentUsd"], "12.3");
            assert_eq!(records[i]["action_detail"]["capUsd"], "10.0");
            assert_eq!(records[i]["action_detail"]["numbers_as_strings"], true);
        }
        assert!(records[5]["action_detail"]
            .get("numbers_as_strings")
            .is_none());
        assert!(records.iter().all(numbers_in_profile));
        let close = records.last().unwrap();
        assert_eq!(close["action_detail"]["event"], "session_end");
        assert_eq!(close["action_detail"]["record_count"], 10);
        for i in 1..records.len() {
            assert_eq!(
                records[i]["prev_hash"],
                record_hash(&records[i - 1]).unwrap()
            );
            assert_eq!(records[i]["parent_record_id"], records[i - 1]["record_id"]);
            assert_eq!(records[i]["sequence_number"], i as u64);
        }

        let dir = std::env::temp_dir().join(format!(
            "ac-aat-{}-{}",
            std::process::id(),
            records[0]["record_id"].as_str().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        let mut body = String::new();
        for r in &records {
            body.push_str(&serde_json::to_string(r).unwrap());
            body.push('\n');
        }
        fs::write(&path, &body).unwrap();
        let ok = verify_file(&path).unwrap();
        assert!(ok.ok, "{:?}", ok.problems);
        assert_eq!(ok.records, 10);
        assert!(ok.tail_closed);

        // Flip one character of record 4's payload: the link from 5 breaks.
        let tampered = body.replacen("\"decision\":\"deny\"", "\"decision\":\"allow\"", 1);
        assert_ne!(tampered, body);
        fs::write(&path, &tampered).unwrap();
        let bad = verify_file(&path).unwrap();
        assert!(!bad.ok);
        assert_eq!(bad.broken_at, Some(4));

        // The shipped Node verifier agrees with the Rust one, both ways
        // (skipped where node is not on PATH; CI has it).
        let verifier = dir.join("aat-verify.mjs");
        fs::write(&verifier, VERIFIER_MJS).unwrap();
        let run = |expect_ok: bool| match std::process::Command::new("node")
            .arg(&verifier)
            .arg(&path)
            .output()
        {
            Ok(out) => {
                let text = String::from_utf8_lossy(&out.stdout).to_string();
                assert_eq!(
                    out.status.success(),
                    expect_ok,
                    "node verifier said: {text}"
                );
            }
            Err(_) => eprintln!("node not on PATH: skipping the cross-check"),
        };
        run(false);
        fs::write(&path, &body).unwrap();
        run(true);

        // A decimal carried as a number is rejected by both verifiers, not
        // coerced: a chain rebuilt around it would otherwise "verify".
        let mut with_real = records.clone();
        with_real.pop();
        with_real.truncate(8);
        with_real[7]["action_detail"]["spentUsd"] = json!(12.3);
        let mut body = String::new();
        for i in 0..with_real.len() {
            if i > 0 {
                with_real[i]["prev_hash"] = json!(record_hash(&with_real[i - 1]).unwrap());
            }
            body.push_str(&serde_json::to_string(&with_real[i]).unwrap());
            body.push('\n');
        }
        fs::write(&path, &body).unwrap();
        let real = verify_file(&path).unwrap();
        assert!(!real.ok);
        assert_eq!(real.broken_at, None, "the links themselves are intact");
        assert!(
            real.problems
                .iter()
                .any(|p| p.starts_with("record 7: a number outside the integer profile")),
            "{:?}",
            real.problems
        );
        run(false);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_number_profile_is_integers_within_two_to_the_53() {
        let ok = |v: Value| numbers_in_profile(&v);
        assert!(ok(json!({ "a": [0, -5, 9_007_199_254_740_991u64, 10.0] })));
        assert!(ok(json!(-9_007_199_254_740_991i64)));
        assert!(!ok(json!(9_007_199_254_740_992u64)));
        assert!(!ok(json!(-9_007_199_254_740_992i64)));
        assert!(!ok(json!({ "nested": [{ "cost": 0.1 }] })));
        assert!(!ok(json!(-0.0)));
        assert!(!ok(json!(1e300)));

        let mut v = json!({
            "tokens": 1200,
            "costUsd": 0.25,
            "cap": 10.0,
            "big": 9_007_199_254_740_993u64,
            "list": [1, 2.5],
            "text": "3.5",
        });
        assert!(numbers_to_profile(&mut v));
        assert_eq!(
            v,
            json!({
                "tokens": 1200,
                "costUsd": "0.25",
                "cap": "10.0",
                "big": "9007199254740993",
                "list": [1, "2.5"],
                "text": "3.5",
            })
        );
        assert!(numbers_in_profile(&v));
        assert!(!numbers_to_profile(&mut v), "a second pass changes nothing");
    }
}
