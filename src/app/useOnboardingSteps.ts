import { useMemo } from "react";
import { firstVerified, type FirstVerified } from "../lib/firstVerified";
import { useOnboardingStore } from "../stores/onboardingStore";
import { buildTimeline, useProofStore } from "../stores/proofStore";
import { useSessionStore } from "../stores/sessionStore";
import { useSkillsStore } from "../stores/skillsStore";
import { onboardingSteps, pendingCount, type OnboardingStep } from "./onboardingSteps";

/// Live getting-started checklist for the open project, plus whether the
/// user asked not to be reminded. `verified` is where the project stands on
/// its first verified turn, read from the ledger's own verdicts.
export function useOnboardingSteps(): {
  steps: OnboardingStep[];
  pending: number;
  dismissed: boolean;
  dismiss: () => void;
  verified: FirstVerified;
} {
  const hasProject = useSessionStore((s) => s.project !== null);
  const ob = useOnboardingStore();
  const recentPrompts = useSkillsStore((s) => s.recent.length);
  const events = useProofStore((s) => s.events);
  const verified = useMemo(() => firstVerified(buildTimeline(events)), [events]);
  const verifiedTurns = verified.state === "verified" ? 1 : 0;
  const steps = useMemo(
    () => onboardingSteps(ob, { hasProject, recentPrompts, verifiedTurns }),
    [ob, hasProject, recentPrompts, verifiedTurns],
  );
  return {
    steps,
    pending: pendingCount(steps),
    dismissed: ob.bannerDismissed,
    dismiss: ob.dismissBanner,
    verified,
  };
}
