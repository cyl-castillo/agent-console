import { isPlanRequest } from "../lib/planDecision";
import { PlanDecision } from "../app/v2/PlanDecision";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ApprovalDecision } from "../app/v2/ApprovalDecision";

import { useApprovalStore } from "../stores/approvalStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { useVoiceStore } from "../stores/voiceStore";
import {
  suggestRules,
  classify,
  buildRaw,
  isHardDenyAllow,
  assessCommand,
  codexEquivalent,
  resolveApprovalEngine,
} from "../permissions/rules";
import type { RuleSuggestion, Scope } from "../permissions/types";
import type { ApprovalRequest } from "../types/domain";
import { describe, editPreview, type DiffLine } from "../lib/approvalPreview";
import { commitAlways } from "../lib/approvalActions";
import { useDecisionStatsStore } from "../stores/decisionStatsStore";
import { tierFor } from "../lib/decisions";
import { approvalKeyAction } from "../lib/approvalKeys";

function DiffPreview({ lines }: { lines: DiffLine[] }) {
  const LIMIT = 50;
  const [expanded, setExpanded] = useState(false);
  const overflow = lines.length > LIMIT;
  const capped = overflow && !expanded;
  const visible = capped ? lines.slice(0, LIMIT) : lines;
  const adds = lines.filter((l) => l.type === "add").length;
  const dels = lines.filter((l) => l.type === "del").length;

  return (
    <div className="approval-diff">
      <div className="approval-diff-stat">
        {adds > 0 && <span className="diff-stat-add">+{adds}</span>}
        {dels > 0 && <span className="diff-stat-del">-{dels}</span>}
      </div>
      <pre className={`approval-diff-body${expanded ? " expanded" : ""}`}>
        {visible.map((line, i) => (
          <div key={i} className={`diff-${line.type}`}>
            {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
            {line.text}
          </div>
        ))}
      </pre>
      {overflow && (
        <button
          type="button"
          className="btn btn-link approval-diff-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : `Show all ${lines.length} lines (+${adds}/-${dels})`}
        </button>
      )}
    </div>
  );
}

/// The agent is BLOCKED while this modal waits — and the hook gives up after
/// its timeout (falling back to the in-terminal prompt). Both facts used to
/// be invisible: users watched a "slow agent" that was actually waiting on
/// them, then wondered why the terminal asked again. Count it down honestly.
function ApprovalCountdown({ req }: { req: { ts: number; timeoutMs?: number } }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const deadline = req.ts + (req.timeoutMs ?? 90_000);
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  if (left === 0) {
    return (
      <span
        className="approval-countdown expired"
        title="The hook timed out; the agent fell back to its own terminal prompt."
      >
        expired — answer in the terminal
      </span>
    );
  }
  return (
    <span
      className={`approval-countdown${left <= 15 ? " urgent" : ""}`}
      title="The agent is blocked waiting for you. After this, the hook gives up and the agent falls back to its in-terminal prompt."
    >
      agent waiting · {left}s
    </span>
  );
}

export function ApprovalModal() {
  const queue = useApprovalStore((s) => s.queue);
  const req = queue[0] ?? null;
  const decide = useApprovalStore((s) => s.decide);
  const sessions = useTerminalsStore((s) => s.sessions);
  const voiceStage = useVoiceStore((s) => s.approvalStage);

  // Which engine is blocked on this approval. Codex approvals must persist
  // their "always" rules in Codex's store (execpolicy .rules), not Claude's
  // settings.json — a rule in the wrong store is silently never enforced.
  const engine = useMemo(
    () => (req ? resolveApprovalEngine(req, sessions) : "claude"),
    [req, sessions],
  );

  const [showAlways, setShowAlways] = useState(false);
  const [scope, setScope] = useState<Scope>("project");
  const [busy, setBusy] = useState(false);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const cameFrom = useRef<HTMLElement | null>(null);

  // The tier decides how much the human has to do: a high-tier request gets
  // the same card as the Inbox (typed word, no approve shortcut).
  const tier = useMemo(
    () =>
      req && !isPlanRequest(req)
        ? tierFor(req, { allowedHosts: sessions.find((s) => s.id === req.termId)?.allowedHosts })
            .tier
        : null,
    [req, sessions],
  );

  // A decision is taken where the focus is. The modal takes it when a request
  // shows up, and its keys only count while it has it: a Ctrl+Enter typed in a
  // composer underneath (where it queues a prompt) must not also approve
  // another session's tool call.
  useEffect(() => {
    if (!req?.id) return;
    const modal = modalRef.current;
    if (!modal || modal.contains(document.activeElement)) return;
    if (!cameFrom.current && document.activeElement instanceof HTMLElement) {
      cameFrom.current = document.activeElement;
    }
    modal.focus();
  }, [req?.id]);
  const waiting = req !== null;
  useEffect(() => {
    if (!waiting) return;
    return () => {
      const back = cameFrom.current;
      cameFrom.current = null;
      if (back && back.isConnected) back.focus();
    };
  }, [waiting]);

  // Hoisted before the early-return guard so the keyboard handler can reference it.
  const cmdAssessment = useMemo(() => {
    if (!req || req.tool !== "Bash") return null;
    const cmd = typeof req.input?.command === "string" ? req.input.command : "";
    return assessCommand(cmd);
  }, [req]);

  useEffect(() => {
    setShowAlways(false);
    setScope("project");
    setBusy(false);
  }, [req?.id]);

  // After the LAST pending decision, hand focus back to the terminal so the
  // keyboard flow continues where the interruption started.
  const decideAndRefocus = (id: string, decision: "allow" | "deny" | "ask", reason: string) => {
    const wasLast = queue.length <= 1;
    void decide(id, decision, reason).then((delivered) => {
      if (delivered && req && decision !== "ask") {
        useDecisionStatsStore.getState().record(
          tierFor(req, {
            allowedHosts: sessions.find((s) => s.id === req.termId)?.allowedHosts,
          }).tier,
          decision,
        );
      }
      if (!delivered) {
        // Delivery failed; the request stays queued (the store toasted). Unlock
        // the buttons so the user can retry — busy used to stick forever here.
        setBusy(false);
        return;
      }
      if (wasLast) window.dispatchEvent(new CustomEvent("ac:focus-terminal"));
    });
  };

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (busy) return;
      const action = approvalKeyAction({
        key: e.key,
        mod: e.ctrlKey || e.metaKey,
        inModal: e.target instanceof Node && !!modalRef.current?.contains(e.target),
        isPlan: isPlanRequest(req),
        tier,
        dangerous: cmdAssessment?.level === "dangerous",
        rulePanelOpen: showAlways,
      });
      if (!action) return;
      if (action === "plan-to-terminal") {
        // U4a: a plan has its own answers (the card below); Esc leaves it to
        // the agent's own dialog. Never approve/deny.
        setBusy(true);
        void useApprovalStore
          .getState()
          .decidePlan(req.id, "terminal")
          .then((ok) => {
            if (!ok) setBusy(false);
          });
        return;
      }
      if (action === "dismiss") {
        decideAndRefocus(req.id, "ask", "user dismissed");
        return;
      }
      e.preventDefault();
      setBusy(true);
      if (action === "deny") decideAndRefocus(req.id, "deny", "user denied");
      else decideAndRefocus(req.id, "allow", "approved once");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // decideAndRefocus is stable enough per render; queue.length feeds wasLast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, busy, showAlways, decide, cmdAssessment, tier, queue.length]);

  const suggestions: RuleSuggestion[] = useMemo(
    () => (req ? suggestRules(req, scope) : []),
    [req, scope],
  );

  if (!req) return null;
  const dialog = {
    ref: modalRef,
    role: "dialog",
    "aria-modal": true,
    tabIndex: -1,
    style: { outline: "none" },
  } as const;
  // U4a: a plan is never shown with the tool-call buttons (approve once,
  // always…): the same plan card as the thread and the Inbox, in the modal.
  if (isPlanRequest(req)) {
    return (
      <div className="modal-backdrop">
        <div
          {...dialog}
          aria-label="The agent presented a plan"
          className="modal approval-modal"
          onClick={(e) => e.stopPropagation()}
          data-testid="plan-modal"
        >
          <PlanDecision req={req} index={0} total={queue.length} />
        </div>
      </div>
    );
  }
  // High tier: the Inbox card, which keeps Approve disabled until the word
  // is typed. One click or one shortcut is not enough here either.
  if (tier === "high") {
    return (
      <div className="modal-backdrop">
        <div
          {...dialog}
          aria-label={`High-risk approval: ${req.tool}`}
          className="modal approval-modal"
          onClick={(e) => e.stopPropagation()}
          data-testid="high-tier-modal"
        >
          {/* Keyed: the typed word and the busy state belong to one request. */}
          <ApprovalDecision key={req.id} req={req} index={0} total={queue.length} />
        </div>
      </div>
    );
  }
  const { primary, secondary } = describe(req);
  const diffLines = editPreview(req);

  return (
    <div className="modal-backdrop">
      <div
        {...dialog}
        aria-label={`Approval: ${req.tool}`}
        className="modal approval-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="approval-head">
          <span className={`approval-tool tool-${req.tool.toLowerCase()}`}>{req.tool}</span>
          {engine === "codex" && (
            <span className="approval-engine" title="This approval comes from a Codex session">
              codex
            </span>
          )}
          <span className="approval-cwd" title={req.cwd}>
            {shortenPath(req.cwd)}
          </span>
          <ApprovalCountdown req={req} />
          {queue.length > 1 && <span className="approval-queue-depth">1 of {queue.length}</span>}
        </div>

        {voiceStage === "speaking" && (
          <div className="approval-voice-hint">🔊 Announcing aloud…</div>
        )}
        {voiceStage === "listening" && (
          <div className="approval-voice-hint listening">
            🎙 Listening — say “sí” to approve or “no” to deny
          </div>
        )}

        <pre className="approval-primary">{primary}</pre>

        {cmdAssessment && (
          <div className="approval-bash-risk">
            <span className={`risk risk-${cmdAssessment.level}`}>{cmdAssessment.level}</span>
            <span className="approval-risk-hint">{cmdAssessment.reason}</span>
          </div>
        )}

        {diffLines && <DiffPreview lines={diffLines} />}

        {secondary && !diffLines && <div className="approval-secondary">{secondary}</div>}

        {!showAlways ? (
          <div className="approval-actions">
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                decideAndRefocus(req.id, "deny", "user denied");
              }}
            >
              Deny
            </button>
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setShowAlways(true)}
            >
              Always…
            </button>
            <button
              className="btn btn-success"
              disabled={busy}
              title={
                cmdAssessment?.level === "dangerous"
                  ? "Click required — keyboard shortcut disabled for dangerous commands"
                  : "Ctrl+Enter"
              }
              onClick={() => {
                setBusy(true);
                decideAndRefocus(req.id, "allow", "approved once");
              }}
            >
              Approve once
            </button>
          </div>
        ) : null}

        {!showAlways && (
          <div className="approval-hint">
            <strong>Deny</strong> tells the agent no — it keeps going without running this.
            <span className="approval-hint-keys">
              <kbd>Esc</kbd> dismiss · <kbd>Ctrl</kbd>+<kbd>D</kbd> deny · <kbd>Ctrl</kbd>+
              <kbd>Enter</kbd> approve
            </span>
          </div>
        )}

        {showAlways && (
          <AlwaysPanel
            req={req}
            engine={engine}
            suggestions={suggestions}
            scope={scope}
            setScope={setScope}
            onCancel={() => setShowAlways(false)}
            onCommit={async (suggestion, effect) => {
              setBusy(true);
              const ok = await commitAlways(req, engine, suggestion, effect);
              if (!ok) setBusy(false);
            }}
          />
        )}
      </div>
    </div>
  );
}

interface AlwaysProps {
  req: ApprovalRequest;
  engine: "claude" | "codex";
  suggestions: RuleSuggestion[];
  scope: Scope;
  setScope: (s: Scope) => void;
  onCancel: () => void;
  onCommit: (s: RuleSuggestion, effect: "allow" | "deny") => void;
}

export function AlwaysPanel({
  req,
  engine,
  suggestions,
  scope,
  setScope,
  onCancel,
  onCommit,
}: AlwaysProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [confirmText, setConfirmText] = useState("");
  const [denyMode, setDenyMode] = useState(false);

  const selected = suggestions[selectedIdx];

  useEffect(() => {
    setConfirmText("");
  }, [selectedIdx, scope, denyMode]);

  // ↑/↓ cycle through the rule suggestions — the list was click-only before,
  // stranding keyboard users. Arrows are harmless in the single-line confirm
  // input, so no focus carve-out is needed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      setSelectedIdx((i) => {
        const next = e.key === "ArrowDown" ? i + 1 : i - 1;
        return Math.max(0, Math.min(suggestions.length - 1, next));
      });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [suggestions.length]);

  if (!selected) return <div className="placeholder">No suggestions.</div>;

  const effect: "allow" | "deny" = denyMode ? "deny" : "allow";
  const live = {
    ...selected.rule,
    scope,
    effect,
    raw: buildRaw(selected.rule.tool, selected.rule.pattern),
  };
  const { risk, reason } = classify(live);
  // Codex sessions enforce rules from their execpolicy store, and only plain
  // Bash-command rules translate into it. When there's no equivalent the rule
  // can only go to Claude's settings.json — where THIS session never looks.
  const codexBound = engine === "codex" && codexEquivalent(live.raw) !== null;
  const codexUnbound = engine === "codex" && !codexBound;
  const writesTo = codexBound
    ? scope === "project"
      ? ".codex/rules/agent-console.rules"
      : "~/.codex/rules/agent-console.rules"
    : scope === "project"
      ? ".claude/settings.json"
      : "~/.claude/settings.json";
  const hd = effect === "allow" ? isHardDenyAllow(live.raw) : ({ hard: false } as const);
  const blocked = hd.hard;
  const strict = risk === "broad" || risk === "dangerous";
  const requiresTyping =
    !blocked &&
    (risk === "dangerous" ||
      (effect === "allow" &&
        scope === "global" &&
        (live.tool === "Bash" || live.tool === "Write")));

  return (
    <div className="approval-always">
      <div className="approval-row">
        <span className="label">Scope</span>
        <div className="seg">
          <button className={scope === "project" ? "on" : ""} onClick={() => setScope("project")}>
            project
          </button>
          <button className={scope === "global" ? "on" : ""} onClick={() => setScope("global")}>
            global
          </button>
        </div>
        <span className="label" style={{ marginLeft: 12 }}>
          Effect
        </span>
        <div className="seg">
          <button className={!denyMode ? "on" : ""} onClick={() => setDenyMode(false)}>
            allow
          </button>
          <button className={denyMode ? "on" : ""} onClick={() => setDenyMode(true)}>
            deny
          </button>
        </div>
      </div>

      <ul className="approval-suggestions">
        {suggestions.map((s, i) => {
          // Whole-tool grants ("ANY Bash", "ANY Edit") are far broader than the
          // exact/prefix rules they sit beside. Separate them under a divider and
          // mark them so they don't read as a peer of the safe exact-command rule.
          const broad = s.rule.pattern === null;
          const firstBroad = broad && suggestions.findIndex((x) => x.rule.pattern === null) === i;
          return (
            <Fragment key={s.rule.raw}>
              {firstBroad && (
                <li className="approval-sug-divider" aria-hidden="true">
                  Broader — applies to more than this one action
                </li>
              )}
              <li
                className={`${i === selectedIdx ? "selected" : ""}${broad ? " broad" : ""}`}
                onClick={() => setSelectedIdx(i)}
              >
                <input type="radio" checked={i === selectedIdx} readOnly />
                <span className="sug-label">{s.label}</span>
                {broad && <span className="sug-warn">broad</span>}
              </li>
            </Fragment>
          );
        })}
      </ul>

      <div className="approval-preview">
        <div className="preview-line">
          <span className="label">Rule</span>
          <code>{live.raw}</code>
          <span className={`risk risk-${risk}`}>{risk}</span>
        </div>
        {reason && <div className="preview-reason">{reason}</div>}
        <div className="preview-line">
          <span className="label">Writes to</span>
          <code className="path">{writesTo}</code>
        </div>
      </div>

      {codexUnbound && (
        <div className="approval-engine-warn">
          <strong>Won't apply to Codex</strong> — this rule has no Codex equivalent (Codex only
          persists plain shell-command rules). It will be saved for Claude sessions, but this Codex
          session will keep asking.
        </div>
      )}

      {blocked && (
        <div className="approval-blocked">
          <strong>Blocked</strong> — this pattern is in Agent Console's hard-deny list and cannot be
          saved as an allow rule. {hd.reason}
        </div>
      )}

      {requiresTyping && !blocked && (
        <div className="approval-typegate">
          <label>
            Type the rule exactly to confirm:&nbsp;
            <code>{live.raw}</code>
          </label>
          <input
            autoFocus
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={live.raw}
          />
        </div>
      )}

      {strict && !requiresTyping && !blocked && (
        <div className="approval-confirm">
          <label>
            <input
              type="checkbox"
              checked={confirmText === "ok"}
              onChange={(e) => setConfirmText(e.target.checked ? "ok" : "")}
            />
            &nbsp;I understand this is a broad permission.
          </label>
        </div>
      )}

      <div className="approval-actions">
        <button className="btn btn-secondary" onClick={onCancel}>
          Back
        </button>
        <button
          className="btn btn-success"
          disabled={
            blocked ||
            (requiresTyping && confirmText !== live.raw) ||
            (!requiresTyping && strict && confirmText !== "ok")
          }
          onClick={() => onCommit({ ...selected, rule: live }, effect)}
        >
          Save rule {denyMode ? "(deny)" : "(allow)"} & {denyMode ? "deny" : "approve"} {req.tool}
        </button>
      </div>
    </div>
  );
}

function shortenPath(p: string): string {
  const home = "/home/";
  if (p.startsWith(home)) {
    const rest = p.slice(home.length);
    const slash = rest.indexOf("/");
    if (slash >= 0) return "~" + rest.slice(slash);
  }
  return p.length > 60 ? "…" + p.slice(-60) : p;
}
