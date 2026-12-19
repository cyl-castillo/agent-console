import { useEffect, useState } from "react";

import { profileFor } from "../agents/profiles";
import {
  useProofStore,
  summarizeCases,
  buildTimeline,
  interruptedByLabel,
} from "../stores/proofStore";
import { ASKED_BY_TITLE, askedByLabel } from "../lib/approvalModel";
import { samePath } from "../lib/sessionCheckout";
import { unreadableNewerFormatSeq } from "../lib/chainStatus";
import type { TimelineTurn } from "../stores/proofStore";
import { useSessionStore } from "../stores/sessionStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import type { TestigoPreviewEntry } from "../types/domain";
import { checkGlyph, checkNote, checkTitle } from "../app/v2/conversation/checkStatus";
import { Modal } from "./Modal";

/// Public TSA used when the trusted-timestamp toggle is switched on. One
/// well-known default beats a URL field nobody fills correctly; the backend
/// takes any TSA URL if a project ever needs a different one.
const DEFAULT_TSA = "https://freetsa.org/tsr";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function fmtTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/// Compact human summary of a preview entry's content, for the pre-sign
/// review: enough to decide "does this leak anything", without rendering the
/// full raw line.
function entryExcerpt(e: TestigoPreviewEntry): string {
  if (!e.line) return "";
  try {
    const v = JSON.parse(e.line) as { payload?: Record<string, unknown> };
    const p = v.payload ?? {};
    const s =
      typeof p.prompt === "string"
        ? p.prompt
        : typeof p.excerpt === "string"
          ? p.excerpt
          : typeof p.summary === "string"
            ? p.summary
            : JSON.stringify(p);
    return s.length > 180 ? `${s.slice(0, 180)}…` : s;
  } catch {
    return "";
  }
}

/// The Testigo surface: chain health + case list, per-case turn timelines,
/// and a pre-sign export review — every event is shown and can be manually
/// redacted BEFORE the packet is signed. Nothing leaves unreviewed.
export function ProofPanel() {
  const project = useSessionStore((s) => s.project);
  const events = useProofStore((s) => s.events);
  const report = useProofStore((s) => s.report);
  const newerAt = unreadableNewerFormatSeq(report);
  const exporting = useProofStore((s) => s.exporting);
  const lastExport = useProofStore((s) => s.lastExport);
  const lastAat = useProofStore((s) => s.lastAat);
  const error = useProofStore((s) => s.error);
  const selectedCase = useProofStore((s) => s.selectedCase);
  const review = useProofStore((s) => s.review);
  const settings = useProofStore((s) => s.settings);
  const setSettings = useProofStore((s) => s.setSettings);
  const load = useProofStore((s) => s.load);
  const startExport = useProofStore((s) => s.startExport);
  const exportAat = useProofStore((s) => s.exportAat);
  const compliancePack = useProofStore((s) => s.compliancePack);
  const lastCompliance = useProofStore((s) => s.lastCompliance);
  const toggleRedact = useProofStore((s) => s.toggleRedact);
  const confirmExport = useProofStore((s) => s.confirmExport);
  const cancelExport = useProofStore((s) => s.cancelExport);
  const selectCase = useProofStore((s) => s.selectCase);
  const rewindToTurn = useProofStore((s) => s.rewindToTurn);
  const signingKey = useProofStore((s) => s.signingKey);
  const replaceSigningKey = useProofStore((s) => s.replaceSigningKey);
  const [confirmNewKey, setConfirmNewKey] = useState(false);
  const sessions = useTerminalsStore((s) => s.sessions);
  // Turn awaiting rewind confirmation. Our own Modal, NOT window.confirm():
  // WebKitGTK can skip the native dialog and return without ever asking —
  // same failure class as the clipboard lesson — and a phantom "yes" on an
  // action that rewrites the working tree is not acceptable.
  const [rewindTarget, setRewindTarget] = useState<TimelineTurn | null>(null);

  const proofRoot = useProofStore((s) => s.projectRoot);
  // Re-verify on open — the ledger the App is following (the active session's
  // folder), not necessarily the project root.
  useEffect(() => {
    if (project) void load(useProofStore.getState().projectRoot ?? project.root);
  }, [project, load]);
  const ledgerName =
    project && proofRoot && !samePath(proofRoot, project.root)
      ? (proofRoot.split(/[\\/]/).filter(Boolean).pop() ?? proofRoot)
      : null;

  const cases = summarizeCases(events);
  const timeline = selectedCase
    ? buildTimeline(events.filter((e) => e.caseId === selectedCase))
    : [];

  return (
    <div className="workbench">
      <div className="workbench-header workbench-header-slim">
        {review ? (
          <span className="workbench-title">
            review before signing — {review.caseId ?? "full ledger"}
          </span>
        ) : selectedCase ? (
          <>
            <button
              className="workbench-action"
              onClick={() => selectCase(null)}
              title="Back to case list"
            >
              ←
            </button>
            <span className="workbench-title" title={selectedCase}>
              {selectedCase}
            </span>
          </>
        ) : (
          <span className="workbench-title">proof</span>
        )}
        {!review && ledgerName && (
          <span
            className="session-folder"
            title={`Evidence filed under ${proofRoot} — the active session runs there`}
          >
            {ledgerName}
          </span>
        )}
        {!review && report && (
          <span
            className={`wb-status ${report.ok ? "ok" : "off"}`}
            title={
              report.ok
                ? report.newerSchemaAtSeq != null
                  ? `Hash chain verified: ${report.total} events. From seq ${report.newerSchemaAtSeq} on, a newer Agent Console wrote this ledger; update to read those events and keep recording`
                  : `Hash chain verified: ${report.total} events`
                : newerAt != null
                  ? `Not verified: from seq ${newerAt} on, a newer Agent Console wrote this ledger in a format this build cannot read. Update the app to verify and export it`
                  : `Chain broken at seq ${report.brokenAtSeq}`
            }
          >
            {report.ok
              ? `chain ✓ ${report.total}`
              : newerAt != null
                ? `newer format at seq ${newerAt} — update to verify`
                : "chain broken"}
          </span>
        )}
        <span className="spacer" />
        {!review && selectedCase && (
          <button
            className="workbench-action"
            disabled={exporting !== null}
            onClick={() => void startExport(selectedCase)}
            title="Review and export a signed proof packet for this case"
          >
            ⇩
          </button>
        )}
        {!review && (
          <button
            className="workbench-action"
            onClick={() => project && void load(proofRoot ?? project.root)}
            title="Re-verify the ledger"
          >
            ↻
          </button>
        )}
      </div>

      <div className="workbench-body">
        {error && <p className="wb-hint wb-error">{error}</p>}

        {signingKey?.state === "missing" && (
          <section className="wb-section" role="alert">
            <p className="wb-hint wb-error">
              The key this install signs packets with is no longer in the system keychain
              {signingKey.recordedKeyId && (
                <>
                  {" "}
                  (key id{" "}
                  <code title={signingKey.recordedKeyId}>
                    {signingKey.recordedKeyId.slice(0, 16)}…
                  </code>
                  )
                </>
              )}
              . Nothing can be signed until it is back. If the keychain is locked or was replaced,
              unlock or restore it and re-verify.
            </p>
            <p>
              <button className="wb-link" onClick={() => setConfirmNewKey(true)}>
                create a new signing key…
              </button>
            </p>
          </section>
        )}

        {signingKey?.state === "mismatch" && (
          <section className="wb-section" role="alert">
            <p className="wb-hint wb-error">
              The key in the system keychain is not the one this install signed with
              {signingKey.keyId && signingKey.recordedKeyId && (
                <>
                  {" "}
                  (keychain <code title={signingKey.keyId}>{signingKey.keyId.slice(0, 16)}…</code>,
                  packets so far{" "}
                  <code title={signingKey.recordedKeyId}>
                    {signingKey.recordedKeyId.slice(0, 16)}…
                  </code>
                  )
                </>
              )}
              . Nothing is signed until you say which one stands. If the keychain was restored or
              synced by mistake, put the earlier key back and re-verify.
            </p>
            <p>
              <button className="wb-link" onClick={() => setConfirmNewKey(true)}>
                sign with the key in the keychain…
              </button>
            </p>
          </section>
        )}

        {review && (
          <section className="wb-section">
            <p className="wb-hint">
              This is everything the packet will contain. Token-shaped secrets are already
              auto-redacted; mark anything else that shouldn't leave this machine — redacted events
              keep their place in the verifiable chain, content excluded.
            </p>
            {review.preview.entries.map((e) => {
              const marked = review.redactSeqs.includes(e.seq);
              return (
                <div className="wb-row" key={e.seq}>
                  <span className="wb-row-main">
                    <code>
                      {e.seq} {e.kind}
                    </code>{" "}
                    {e.stub ? (
                      <span className="wb-hint">(other case — linkage stub only)</span>
                    ) : e.autoRedacted ? (
                      <span className="wb-hint">(auto-redacted) </span>
                    ) : null}
                    {!e.stub && (
                      <span className={`wb-hint${marked ? " proof-redacted" : ""}`}>
                        {marked ? "will be redacted" : entryExcerpt(e)}
                      </span>
                    )}
                  </span>
                  {!e.stub && (
                    <button
                      className="wb-link"
                      onClick={() => toggleRedact(e.seq)}
                      title={
                        marked
                          ? "Include this event's content"
                          : "Exclude this event's content from the packet"
                      }
                    >
                      {marked ? "keep" : "redact"}
                    </button>
                  )}
                </div>
              );
            })}
            <p>
              <button
                className="wb-cta"
                disabled={exporting !== null}
                onClick={() => void confirmExport()}
                title="Sign the packet with the chosen redactions"
              >
                {exporting !== null
                  ? "signing…"
                  : `sign & export${review.redactSeqs.length ? ` (${review.redactSeqs.length} redacted)` : ""}`}
              </button>{" "}
              <button className="wb-link" onClick={cancelExport}>
                cancel
              </button>
            </p>
          </section>
        )}

        {!review && events.length === 0 && !error && (
          <section className="wb-section">
            <p className="wb-hint">
              Prove your work, not just show it: every prompt, human approval and result lands here
              automatically, hash-chained. Export a signed <strong>proof packet</strong> and attach
              it to a PR, a client hand-off, an audit — anyone verifies it{" "}
              <a
                href="https://cyl-castillo.github.io/testigo/verifier/testigo-verifier.html"
                target="_blank"
                rel="noreferrer"
              >
                in a browser
              </a>
              , no install.
            </p>
            <p className="wb-hint">Nothing here yet — work with an agent and come back.</p>
          </section>
        )}

        {!review && !selectedCase && settings && (
          <section className="wb-section">
            <div className="wb-section-title">this project</div>
            <p className="wb-hint">
              <label>
                <input
                  type="checkbox"
                  checked={settings.witness}
                  onChange={(e) => void setSettings({ witness: e.target.checked })}
                />{" "}
                witness — record prompts, approvals and turn results in the local ledger (outside
                the repo, never pushed)
              </label>
            </p>
            <p className="wb-hint">
              <label>
                <input
                  type="checkbox"
                  checked={settings.repoMarks}
                  disabled={!settings.witness}
                  onChange={(e) => void setSettings({ repoMarks: e.target.checked })}
                />{" "}
                repo marks — stamp <code>Testigo-Case</code>/<code>Testigo-Head</code> commit
                trailers and pin the anchor ref in this project's git. Off by default: in shared
                repos this is the owner's call.
              </label>
            </p>
            <p className="wb-hint">
              <label>
                <input
                  type="checkbox"
                  checked={!!settings.timestampTsa}
                  onChange={(e) =>
                    void setSettings({
                      timestampTsa: e.target.checked ? DEFAULT_TSA : undefined,
                    })
                  }
                />{" "}
                trusted timestamp — at export, request an RFC 3161 token over the packet signature
                from <code>{hostOf(settings.timestampTsa ?? DEFAULT_TSA)}</code> (proves the packet
                existed at that time; sends the TSA only a signature hash, never content).
              </label>
            </p>
          </section>
        )}

        {!review && !selectedCase && cases.length > 0 && (
          <section className="wb-section">
            <div className="wb-section-title">cases</div>
            {cases.map((c) => (
              <div className="wb-row" key={c.caseId}>
                <button
                  className="wb-row-main wb-link"
                  onClick={() => selectCase(c.caseId)}
                  title={`Open the ${c.caseId} timeline`}
                >
                  <code>{c.caseId}</code>
                  <span className="wb-hint">
                    {" "}
                    · {c.turns} turns · {c.approvals} approvals · {c.events} events
                  </span>
                </button>
                <button
                  className="wb-link"
                  disabled={exporting !== null}
                  onClick={() => void startExport(c.caseId)}
                  title="Review and export a signed proof packet for this case"
                >
                  export
                </button>
                <button
                  className="wb-link"
                  disabled={exporting !== null}
                  onClick={() => void exportAat(c.caseId)}
                  title="Export this case as an IETF Agent Audit Trail (JSONL, hash-chained, verifiable offline by anyone)"
                >
                  audit trail
                </button>
                <button
                  className="wb-link"
                  disabled={exporting !== null}
                  onClick={() => void compliancePack(c.caseId)}
                  title="One reproducible zip: the audit trail (verified), the approval policy in force with its hash, verification by week, a manifest with every file's SHA-256"
                >
                  compliance pack
                </button>
              </div>
            ))}
            <p className="wb-hint">
              <button
                className="wb-link"
                disabled={exporting !== null}
                onClick={() => void startExport(undefined)}
                title="Review and export the full ledger as one signed packet"
              >
                export full ledger
              </button>
              {" · "}
              <button
                className="wb-link"
                disabled={exporting !== null}
                onClick={() => void exportAat(undefined)}
                title="Export the full ledger as IETF Agent Audit Trail JSONL, one chain per session"
              >
                full ledger as audit trail
              </button>
              {" · "}
              <button
                className="wb-link"
                disabled={exporting !== null}
                onClick={() => void compliancePack(undefined)}
                title="One reproducible zip for the whole ledger: audit trail (verified), policy in force, verification by week, manifest"
                data-testid="compliance-pack-ledger"
              >
                compliance pack
              </button>
            </p>
          </section>
        )}

        {!review && selectedCase && (
          <section className="wb-section">
            {timeline.length === 0 && (
              <p className="wb-hint">No turns recorded in this case yet.</p>
            )}
            {timeline.map((t) => {
              // "Rewind to this turn" needs the turn closed with a post-turn
              // snapshot, the engine session to fork, and a session whose
              // profile supports the transcript fork (Claude-only — on Codex
              // terminals the action is not offered, same criterion as
              // StopFailure). A live source session would keep writing over
              // the restored tree, so the button waits for it to stop.
              const src = t.termId ? sessions.find((s) => s.id === t.termId) : undefined;
              const rewindable =
                !!src &&
                profileFor(src.agent).supportsTranscriptFork &&
                !!t.postSha &&
                !!t.sessionId &&
                t.endTs !== null;
              const srcLive = src?.status === "live";
              return (
                <div className="wb-section proof-turn" key={t.turnId ?? t.ts}>
                  <p>
                    <span className="wb-hint">{fmtTime(t.ts)}</span>
                    {t.endTs === null && <span className="wb-hint"> · turn still open</span>}
                    {t.failed && (
                      <span className="wb-error" title={t.errorDetails}>
                        {" "}
                        · turn failed{t.error ? ` — ${t.error}` : ""}
                      </span>
                    )}
                    {t.interrupted && (
                      <span
                        className="wb-hint"
                        title={
                          t.superseded
                            ? "Never closed on its own — the next prompt ended it"
                            : interruptedByLabel(t.interruptedBy)
                        }
                      >
                        {" "}
                        · turn interrupted
                      </span>
                    )}
                    {t.budget && (
                      <span
                        className="wb-hint"
                        title="The console interrupted the turn at its budget cap (budget_reached); the decision is witnessed next to it"
                      >
                        {" "}
                        · budget ${t.budget.spentUsd.toFixed(2)} / ${t.budget.capUsd.toFixed(2)}
                        {t.budget.decision
                          ? ` → ${t.budget.decision}${t.budget.newCapUsd !== undefined ? ` to $${t.budget.newCapUsd.toFixed(2)}` : ""}`
                          : " — awaiting decision"}
                      </span>
                    )}
                    {t.review && (
                      <span
                        className="wb-hint"
                        title={`${t.review.reviewer} reviewed this turn (${t.review.findings} findings); the verdict is in the ledger`}
                      >
                        {" "}
                        · review {t.review.verdict}
                        {t.review.decision ? ` → ${t.review.decision}` : ""}
                      </span>
                    )}
                    {t.rewound && (
                      <span
                        className="wb-hint"
                        title="A rewind restored files and conversation to the end of this turn"
                      >
                        {" "}
                        · ↶ history rewound to here
                      </span>
                    )}
                    <br />
                    <span title={t.prompt}>
                      {t.prompt.length > 160 ? `${t.prompt.slice(0, 160)}…` : t.prompt}
                    </span>
                  </p>
                  {t.approvals.length > 0 && (
                    <p className="wb-hint">
                      {t.approvals.map((a, i) => (
                        <span key={i}>
                          {i > 0 && " · "}
                          <code>{a.tool ?? "?"}</code> {a.decision}
                          {a.reason ? ` — ${a.reason}` : ""}
                          {askedByLabel(a) && (
                            <span className="[overflow-wrap:anywhere]" title={ASKED_BY_TITLE}>
                              {" "}
                              ({askedByLabel(a)})
                            </span>
                          )}
                        </span>
                      ))}
                    </p>
                  )}
                  {t.summary && (
                    <p className="wb-hint proof-turn-summary" title={t.summary}>
                      ↳ {t.summary.length > 220 ? `${t.summary.slice(0, 220)}…` : t.summary}
                      {t.summaryTruncated && " …"}
                    </p>
                  )}
                  {t.checks.length > 0 && (
                    <p className="wb-hint proof-turn-checks">
                      {t.checks.map((c, i) => (
                        <span
                          key={i}
                          className={`proof-check proof-check-${c.status}`}
                          title={`${c.command}${c.exitCode !== undefined ? ` — exit ${c.exitCode}` : ""}${c.durationMs !== undefined ? ` — ${Math.round(c.durationMs / 1000)}s` : ""}${checkTitle(c.status, c.exitCodeOf) ? ` — ${checkTitle(c.status, c.exitCodeOf)}` : ""}`}
                        >
                          {i > 0 && " · "}
                          {checkGlyph(c.status)}{" "}
                          <code>
                            {c.command.length > 48 ? `${c.command.slice(0, 48)}…` : c.command}
                          </code>
                          {checkNote(c)}
                        </span>
                      ))}
                    </p>
                  )}
                  {t.commits.length > 0 && (
                    <p className="wb-hint proof-turn-commits">
                      {t.commits.map((c, i) => (
                        <span key={i} title={`${c.files} file(s)${c.amend ? " · amend" : ""}`}>
                          {i > 0 && " · "}⎇ committed <code>{c.sha.slice(0, 7)}</code>
                          {c.subject
                            ? ` — ${c.subject.length > 60 ? `${c.subject.slice(0, 60)}…` : c.subject}`
                            : ""}
                          {c.amend ? " (amend)" : ""}
                        </span>
                      ))}
                    </p>
                  )}
                  {(t.toolResults > 0 || t.files.length > 0) && (
                    <p className="wb-hint">
                      {t.toolResults > 0 && `${t.toolResults} tool calls`}
                      {t.toolResults > 0 && t.files.length > 0 && " · "}
                      {t.files.length > 0 &&
                        t.files
                          .slice(0, 8)
                          .map((f) => `${f.status} ${f.path}`)
                          .join(", ")}
                      {t.files.length > 8 && ` … +${t.files.length - 8} more`}
                      {t.filesTruncated && " (list capped at 500)"}
                    </p>
                  )}
                  {rewindable && (
                    <p className="wb-hint">
                      <button
                        className="wb-link"
                        disabled={srcLive}
                        title={
                          srcLive
                            ? "Stop the session first — a live agent would keep writing over the restored files"
                            : "Restore the files AND the conversation to the end of this turn (originals kept; a backup is taken first)"
                        }
                        onClick={() => setRewindTarget(t)}
                      >
                        ↶ rewind to this turn
                      </button>
                    </p>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {!review && lastCompliance && (
          <section className="wb-section" data-testid="compliance-result">
            <div className="wb-section-title">last compliance pack</div>
            <p className="wb-hint">
              <code>{lastCompliance.path}</code>
            </p>
            <p className="wb-hint">
              {lastCompliance.sessions} sessions · {lastCompliance.records} records ·{" "}
              {lastCompliance.weeks} week{lastCompliance.weeks === 1 ? "" : "s"} ·{" "}
              {lastCompliance.draft} ·{" "}
              {lastCompliance.aatOk ? "audit trail verified" : "audit trail NOT verified"} ·{" "}
              {lastCompliance.policyHash
                ? `policy ${lastCompliance.policyHash.slice(0, 12)}…`
                : "no policy file"}
            </p>
            <p className="wb-hint">
              sha256 <code>{lastCompliance.sha256}</code> · {lastCompliance.bytes} bytes · same
              ledger, policy, console version and path → same bytes; an auditor can rebuild and
              compare.
            </p>
          </section>
        )}

        {!review && lastAat && (
          <section className="wb-section">
            <div className="wb-section-title">last audit-trail export</div>
            <p className="wb-hint">
              <code>{lastAat.summary.dir}</code>
              <br />
              {lastAat.summary.sessions} sessions · {lastAat.summary.records} records ·{" "}
              {lastAat.summary.draft}
              <br />
              {lastAat.reports.every(([, r]) => r.ok)
                ? "every chain re-verified after writing"
                : `verification failed: ${lastAat.reports
                    .filter(([, r]) => !r.ok)
                    .map(([f, r]) => `${f.split("/").pop()} (${r.problems[0]})`)
                    .join(", ")}`}
              <br />
              Verify anywhere with <code>node aat-verify.mjs *.jsonl</code> (written alongside, no
              dependencies) or any verifier of the IETF draft.
            </p>
          </section>
        )}

        {!review && lastExport && (
          <section className="wb-section">
            <div className="wb-section-title">last export</div>
            <p className="wb-hint">
              <code>{lastExport.path}</code>
              <br />
              {lastExport.eventCount} events
              {lastExport.stubCount > 0 && ` · ${lastExport.stubCount} stubs`}
              {` · ${lastExport.redactionCount} redactions`}
              {lastExport.timestampTsa &&
                ` · timestamped (RFC 3161, ${hostOf(lastExport.timestampTsa)})`}
              {" · key "}
              <code title={lastExport.keyId}>{lastExport.keyId.slice(0, 16)}…</code>
              <br />
              Send the packet with <code>testigo-verifier.html</code> (written alongside) — the
              receiver verifies in a browser, no install.
            </p>
          </section>
        )}

        {confirmNewKey && (
          <Modal
            onClose={() => setConfirmNewKey(false)}
            className="wt-modal"
            ariaLabel={
              signingKey?.state === "mismatch"
                ? "Sign with the key in the keychain"
                : "Create a new signing key"
            }
          >
            <h3>
              {signingKey?.state === "mismatch"
                ? "Sign with the key in the keychain?"
                : "Create a new signing key?"}
            </h3>
            <p className="wt-modal-line">
              Packets you already handed out stay valid, but they carry the old key id. New packets
              will carry a different one, so whoever verifies them needs the new id from you.
            </p>
            <p className="wt-modal-line">
              The change is recorded in this project's ledger with both ids. It cannot be undone
              from here: if the old key comes back later, the new one stays in use. Witnessing must
              be on for this project, or the change is refused.
            </p>
            <div className="wt-modal-actions">
              <button
                className="btn btn-primary"
                onClick={() => {
                  setConfirmNewKey(false);
                  void replaceSigningKey();
                }}
              >
                {signingKey?.state === "mismatch" ? "Use this key" : "Create new key"}
              </button>
              <span className="spacer" />
              <button className="btn btn-ghost" onClick={() => setConfirmNewKey(false)}>
                Cancel
              </button>
            </div>
          </Modal>
        )}

        {rewindTarget && (
          <Modal
            onClose={() => setRewindTarget(null)}
            className="wt-modal"
            ariaLabel="Rewind to this turn"
          >
            <h3>Rewind to this turn?</h3>
            <p className="wt-modal-line">
              Files are restored to how they were when this turn ended — changes from later turns
              are discarded. A backup snapshot is taken first (undo via ⌘P → Undo last restore).
            </p>
            <p className="wt-modal-line">
              A <strong>new session</strong> opens, resuming the conversation as of this turn. The
              current session and its transcript are kept untouched as history.
            </p>
            <div className="wt-modal-actions">
              <button
                className="btn btn-primary"
                onClick={() => {
                  const target = rewindTarget;
                  setRewindTarget(null);
                  void rewindToTurn(target);
                }}
              >
                Rewind
              </button>
              <span className="spacer" />
              <button className="btn btn-ghost" onClick={() => setRewindTarget(null)}>
                Cancel
              </button>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}
