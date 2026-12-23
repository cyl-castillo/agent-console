use std::path::PathBuf;

use tauri::State;

use crate::error::AppResult;
use crate::services::aat_export::{self, AatExportSummary, AatVerifyReport};
use crate::services::testigo_export::{self, ExportPreview, ExportSummary};
use crate::services::testigo_service::{LedgerTail, ProofEvent, TestigoSettings, VerifyReport};
use crate::state::AppState;

#[tauri::command(async)]
pub fn testigo_list(
    project_root: String,
    case_id: Option<String>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> AppResult<Vec<ProofEvent>> {
    state.testigo.list(&project_root, case_id.as_deref(), limit)
}

/// The ledger lines past `cursor` (0 = the whole ledger). What the live views
/// call on every appended line, so a long history is read once, not on each
/// tool call.
#[tauri::command(async)]
pub fn testigo_tail(
    project_root: String,
    cursor: u64,
    after_seq: Option<u64>,
    state: State<'_, AppState>,
) -> AppResult<LedgerTail> {
    state.testigo.list_since(&project_root, cursor, after_seq)
}

#[tauri::command(async)]
pub fn testigo_verify(project_root: String, state: State<'_, AppState>) -> AppResult<VerifyReport> {
    state.testigo.verify(&project_root)
}

/// Export a signed proof packet (DSSE-wrapped in-toto statement) for a case —
/// or the whole ledger — into `dest_dir` (defaults to `<project>/proofpacks`),
/// alongside the standalone HTML verifier.
#[tauri::command(async)]
pub fn testigo_export(
    project_root: String,
    case_id: Option<String>,
    dest_dir: Option<String>,
    redact_seqs: Option<Vec<u64>>,
    state: State<'_, AppState>,
) -> AppResult<ExportSummary> {
    let dest = dest_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&project_root).join("proofpacks"));
    testigo_export::export(
        &state.testigo,
        &project_root,
        case_id.as_deref(),
        &dest,
        &redact_seqs.unwrap_or_default(),
    )
}

/// D3: export a case (or the whole ledger) as IETF Agent Audit Trail JSONL
/// (draft-sharif-agent-audit-trail-08), one hash-chained file per session
/// under `<dest>/aat/<case>/`, with a dependency-free verifier alongside so
/// a third party checks it offline without Agent Console.
#[tauri::command(async)]
pub fn testigo_export_aat(
    project_root: String,
    case_id: Option<String>,
    dest_dir: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<AatExportSummary> {
    let dest = dest_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&project_root).join("proofpacks"));
    aat_export::export(
        &state.testigo,
        &project_root,
        case_id.as_deref(),
        &dest,
        env!("CARGO_PKG_VERSION"),
    )
}

/// Run the draft's Section 6.3 verification over every `.jsonl` in an export
/// directory — the console's own self-check right after exporting.
#[tauri::command(async)]
pub fn testigo_verify_aat(dir: String) -> AppResult<Vec<(String, AatVerifyReport)>> {
    Ok(aat_export::verify_dir(std::path::Path::new(&dir))?
        .into_iter()
        .map(|(p, r)| (p.to_string_lossy().to_string(), r))
        .collect())
}

/// D5: the hard budget as evidence. Without `decision` it records
/// `budget_reached` (the console interrupted the turn at the cap); with one
/// (`stop` | `summary` | `raise`) it records `budget_decision`.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn testigo_budget_event(
    project_root: String,
    term_id: String,
    session_id: Option<String>,
    spent_usd: f64,
    cap_usd: f64,
    decision: Option<String>,
    new_cap_usd: Option<f64>,
    state: State<'_, AppState>,
) -> AppResult<ProofEvent> {
    state.testigo.on_budget(
        &project_root,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        &term_id,
        session_id.as_deref(),
        spent_usd,
        cap_usd,
        decision.as_deref(),
        new_cap_usd,
    )
}

/// U5a: the human sent the agent a batch of line comments on the diff.
/// Records one `review_comment` line; the comments themselves travel to the
/// agent as a prompt, typed by the webview through the PTY.
#[tauri::command(async)]
pub fn testigo_review_comments(
    project_root: String,
    term_id: Option<String>,
    session_id: Option<String>,
    comments: Vec<crate::services::testigo_service::ReviewCommentIn>,
    state: State<'_, AppState>,
) -> AppResult<ProofEvent> {
    state.testigo.on_review_comments(
        &project_root,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        term_id.as_deref(),
        session_id.as_deref(),
        &comments,
    )
}

/// F10: the work moved to another engine/model because the budget or the
/// quota ran out — `model_switch {reason, to, toEngine, toTermId, handoff}`.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn testigo_handoff(
    project_root: String,
    term_id: String,
    session_id: Option<String>,
    reason: String,
    from: Option<String>,
    to: String,
    to_engine: String,
    to_term_id: String,
    context: serde_json::Value,
    state: State<'_, AppState>,
) -> AppResult<ProofEvent> {
    if reason != "budget" && reason != "quota" {
        return Err(crate::error::AppError::InvalidArgument(
            "reason must be budget or quota".into(),
        ));
    }
    state.testigo.on_handoff(
        &project_root,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        &term_id,
        session_id.as_deref(),
        &reason,
        from.as_deref(),
        &to,
        &to_engine,
        &to_term_id,
        context,
    )
}

/// F11: the compliance pack — AAT export (verified), the policy in force
/// with its hash, verification by week and a manifest, in one reproducible
/// zip under `<dest>/compliance/`.
#[tauri::command(async)]
pub fn testigo_compliance_pack(
    project_root: String,
    case_id: Option<String>,
    dest_dir: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<crate::services::compliance::ComplianceSummary> {
    let dest = dest_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&project_root).join("proofpacks"));
    crate::services::compliance::pack(
        &state.testigo,
        &project_root,
        case_id.as_deref(),
        &dest,
        env!("CARGO_PKG_VERSION"),
    )
}

/// The pre-sign review: what the packet WOULD contain, so the human can mark
/// events for manual redaction before anything is signed.
#[tauri::command(async)]
pub fn testigo_export_preview(
    project_root: String,
    case_id: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<ExportPreview> {
    testigo_export::preview(&state.testigo, &project_root, case_id.as_deref())
}

#[tauri::command(async)]
pub fn testigo_get_settings(
    project_root: String,
    state: State<'_, AppState>,
) -> AppResult<TestigoSettings> {
    Ok(state.testigo.settings(&project_root))
}

#[tauri::command(async)]
pub fn testigo_set_settings(
    project_root: String,
    settings: TestigoSettings,
    state: State<'_, AppState>,
) -> AppResult<TestigoSettings> {
    state.testigo.set_settings(&project_root, settings)
}

/// The signing key id + public key, for sharing out-of-band with receivers.
#[tauri::command(async)]
pub fn testigo_public_key() -> AppResult<serde_json::Value> {
    testigo_export::public_key_info()
}

/// Whether this install can sign packets. Creates nothing.
#[tauri::command(async)]
pub fn testigo_signing_key_status() -> AppResult<testigo_export::SigningKeyStatus> {
    testigo_export::signing_key_status()
}

/// The human's answer to a signing identity that needs one, recorded in this
/// project's ledger: a new key when the keychain lost it, or acceptance of
/// the key the keychain holds when it is not the one this install announced.
/// Refused while the recorded key is still there, and when the project
/// cannot record the change.
#[tauri::command(async)]
pub fn testigo_signing_key_create(
    project_root: String,
    state: State<'_, AppState>,
) -> AppResult<testigo_export::SigningKeyStatus> {
    testigo_export::create_signing_key(&state.testigo, &project_root)?;
    testigo_export::signing_key_status()
}

/// Bind a terminal session to a named case — called by the frontend when a
/// session is seeded from a Jira ticket, so the ticket→session lineage is
/// part of the evidence chain.
#[tauri::command(async)]
pub fn testigo_link_case(
    project_root: String,
    term_id: String,
    ticket: String,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    state
        .testigo
        .link_case(&project_root, ts, &term_id, &format!("jira:{ticket}"))?;
    Ok(())
}
