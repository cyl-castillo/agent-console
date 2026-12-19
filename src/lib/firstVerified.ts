import type { TimelineTurn } from "../stores/proofStore";
import { NEEDS_DECISION } from "./verificationInbox";

/// Where a new user stands on the way to the product's defining moment: a
/// turn whose verdict the console computed as `verified` (a check exited 0
/// after the last edit and the agent's claim sits on it). Only that status
/// counts: `checked` is a passing run nobody claimed anything about, and the
/// agent saying it worked is never evidence.
export type FirstVerified =
  /// No closed turn carries a verdict that says anything yet.
  | { state: "none" }
  /// The newest verdict is a claim the evidence does not cover; `turn` is
  /// the one waiting in the Inbox with "Ask for evidence".
  | { state: "owed"; turn: TimelineTurn }
  | { state: "verified"; turn: TimelineTurn };

export function firstVerified(turns: TimelineTurn[]): FirstVerified {
  const verified = turns.find((t) => t.verification?.status === "verified");
  if (verified) return { state: "verified", turn: verified };
  let owed: TimelineTurn | undefined;
  for (const t of turns) {
    if (!t.verification || !NEEDS_DECISION.has(t.verification.status)) continue;
    if (!owed || t.ts > owed.ts) owed = t;
  }
  return owed ? { state: "owed", turn: owed } : { state: "none" };
}

/// What the guide says under "Get a turn verified", per state: what the
/// console saw and the next thing to do. Never claims success it did not
/// witness.
export function firstVerifiedHint(f: FirstVerified): string {
  switch (f.state) {
    case "verified":
      return "A check exited 0 after the agent's last edit, and the console read that exit code itself. That is what verified means here.";
    case "owed": {
      const s = f.turn.verification?.status;
      if (s === "claim_contradicted")
        return "The agent said it worked over a check that failed or ran nothing. Open the Inbox and ask for evidence: the next turn's verdict answers.";
      if (s === "stale_check")
        return "Files changed after the last passing check, so it no longer covers the work. Open the Inbox and ask for evidence.";
      return "The agent said it worked and the console saw no passing check. Open the Inbox and ask for evidence: it types your project's test command for the agent to run.";
    }
    default:
      return "Ask for a small change and tell the agent to run your tests. The console reads the exit code itself and gives the turn a verdict: verified, unverified or claim contradicted. What the agent says about its own work never counts.";
  }
}
