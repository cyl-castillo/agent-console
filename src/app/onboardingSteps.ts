import type { OnboardingState } from "../stores/onboardingStore";

export interface OnboardingStep {
  label: string;
  done: boolean;
}

/// The getting-started checklist: the shortest path to what the console is
/// for — a turn it verified itself, and the proof behind it. Derived from
/// persisted one-shots and live evidence (a prompt sent, a `verified`
/// verdict in the ledger), shared so the Inbox and the guide agree on
/// "N left". The Advisor and skills are optional next steps in the guide,
/// not part of the count.
export function onboardingSteps(
  ob: Pick<OnboardingState, "promptedClaude" | "visitedProof" | "visitedPermissions">,
  live: {
    hasProject: boolean;
    recentPrompts: number;
    /// Turns the console itself gave the `verified` verdict.
    verifiedTurns: number;
  },
): OnboardingStep[] {
  return [
    { label: "Open a project", done: live.hasProject },
    { label: "Send the agent a prompt", done: ob.promptedClaude || live.recentPrompts > 0 },
    { label: "Get a turn verified", done: live.verifiedTurns > 0 },
    { label: "See the proof behind it", done: ob.visitedProof },
    { label: "Review permissions", done: ob.visitedPermissions },
  ];
}

export const pendingCount = (steps: OnboardingStep[]) => steps.filter((s) => !s.done).length;
