import { useState } from "react";
import { changesPrompt, planText } from "../../lib/planDecision";
import type { PlanAnswer } from "../../lib/planDecision";
import { profileFor } from "../../agents/profiles";
import { useApprovalStore } from "../../stores/approvalStore";
import { usePromptQueueStore } from "../../stores/promptQueueStore";
import { useShellStore } from "../../stores/shellStore";
import { useTerminalsStore } from "../../stores/terminalsStore";
import type { ApprovalRequest } from "../../types/domain";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { DecisionCard } from "../../ui/DecisionCard";
import { Textarea } from "../../ui/Field";
import { MarkdownText } from "../../ui/MarkdownText";
import { AskedBy } from "./AskedBy";

/// U4a: a plan the agent presented, as a decision card — in the thread and
/// in the Inbox. Reject it, send it back with what to change, or go approve
/// it in the agent's own dialog. There is no "approve" here on purpose: the
/// engine does not take one from the console (see `lib/planDecision.ts`).
export function PlanDecision({
  req,
  index,
  total,
}: {
  req: ApprovalRequest;
  index: number;
  total: number;
}) {
  const session = useTerminalsStore((s) => s.sessions.find((t) => t.id === req.termId));
  const decidePlan = useApprovalStore((s) => s.decidePlan);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const [feedback, setFeedback] = useState("");
  const engine = profileFor(session?.agent).label;
  const { text, cut } = planText(req);
  const prompt = changesPrompt(feedback);

  const answer = (a: PlanAnswer, then?: () => void) => {
    setBusy(true);
    void decidePlan(req.id, a).then((ok) => {
      if (ok) then?.();
      else setBusy(false);
    });
  };

  const toTerminal = () =>
    answer("terminal", () => {
      // The dialog is in the session's terminal: bring it up.
      if (session) useTerminalsStore.getState().setActive(session.id);
      useShellStore.getState().goTo("sessions");
      useShellStore.setState({ drawerOpen: true });
    });

  const sendChanges = () => {
    if (!session || !prompt) return;
    // The refusal ends the plan; the changes follow as the human's own
    // prompt, sent when the agent's turn is over (the queue waits for it).
    answer("request_changes", () => usePromptQueueStore.getState().enqueue(session.id, prompt));
  };

  return (
    <div className="px-3 py-1.5">
      <DecisionCard
        data-testid={`decision-${req.id}`}
        tier="medium"
        tierLabel="Plan"
        tierReason="The agent wants to start working from this plan"
        intent={
          <span className="flex flex-wrap items-center gap-2">
            <Chip tone="accent">Plan</Chip>
            Review the plan before the agent acts on it
          </span>
        }
        context={
          <>
            <div>{session ? `${session.name} · ${req.cwd}` : req.cwd}</div>
            <AskedBy req={req} />
          </>
        }
        preview={
          <div className="max-h-80 overflow-auto p-3" data-testid="plan-text">
            {text ? (
              <MarkdownText text={text} />
            ) : (
              <span className="text-small text-muted-foreground">
                The request carried no plan text. Read it in the terminal.
              </span>
            )}
            {cut && (
              <p className="m-0 mt-2 text-caption text-faint-foreground">
                Cut here for display. The whole plan is in the terminal.
              </p>
            )}
          </div>
        }
        deadline={req.ts + (req.timeoutMs ?? 90_000)}
        startedAt={req.ts}
        busy={busy}
        queuePosition={{ index, total }}
        actions={[
          { label: "Reject", variant: "danger", onClick: () => answer("reject") },
          {
            label: changing ? "Cancel changes" : "Request changes…",
            variant: "secondary",
            disabled: !session,
            onClick: () => setChanging((v) => !v),
          },
          { label: "Approve in terminal", variant: "primary", onClick: toTerminal },
        ]}
      />
      <p
        className="m-0 mx-1 mt-1 text-caption text-muted-foreground"
        data-testid="plan-approve-note"
      >
        {engine} takes a plan's approval only in its own dialog, where you also pick the mode to
        continue in. The ledger records the approval when {engine} reports it.
        {!session && " Changes can be sent only from the session that presented the plan."}
      </p>
      {changing && session && (
        <div className="mx-1 mt-1 flex flex-col gap-2 rounded-3 border border-border bg-surface-1 px-3 py-2">
          <Textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={3}
            aria-label="What to change in the plan"
            placeholder="What should change in the plan?"
            data-testid="plan-changes"
          />
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-caption text-muted-foreground">
              The plan is refused and this goes to {engine} as your next prompt.
            </span>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy || !prompt}
              onClick={sendChanges}
              data-testid="plan-send-changes"
            >
              Send changes
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
