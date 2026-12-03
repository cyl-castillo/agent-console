import type { ApprovalRequest } from "../types/domain";

/// U4a: the plan is a decision.
///
/// Claude presents a plan through its `ExitPlanMode` tool, so the plan
/// reaches the console as an approval request for that tool, with the plan's
/// markdown in `input.plan`. The console can refuse it; it cannot approve it:
/// Claude (verified on 2.1.334) ignores a hook's "allow" for this tool and
/// asks in its own dialog, where the human also picks the mode to continue
/// in. So a plan is approved in the terminal, and the ledger records it when
/// the engine reports it.
///
/// Codex (0.173.0) and OpenCode present a plan as a message, with no tool
/// call and no hook: there is nothing here for them.
export const PLAN_TOOL = "ExitPlanMode";

/// How much of a plan the card renders. A plan is prose, not a log.
export const PLAN_TEXT_MAX = 20_000;

export type PlanAnswer = "reject" | "request_changes" | "terminal";

export function isPlanRequest(req: Pick<ApprovalRequest, "tool">): boolean {
  return req.tool === PLAN_TOOL;
}

/// The plan's markdown and whether it was cut for display.
export function planText(req: Pick<ApprovalRequest, "input">): { text: string; cut: boolean } {
  const raw = req.input?.plan;
  const text = typeof raw === "string" ? raw : "";
  return text.length > PLAN_TEXT_MAX
    ? { text: text.slice(0, PLAN_TEXT_MAX), cut: true }
    : { text, cut: false };
}

/// What the human asked to change, as the prompt the agent will get. Empty
/// when there is nothing to send.
export function changesPrompt(feedback: string): string {
  const text = feedback.trim();
  return text ? `Changes to the plan:\n${text}` : "";
}
