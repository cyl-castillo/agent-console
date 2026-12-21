import { describe, expect, it } from "vitest";
import { onboardingSteps, pendingCount } from "./onboardingSteps";

const ob = { promptedClaude: false, visitedProof: false, visitedPermissions: false };
const live = { hasProject: true, recentPrompts: 0, verifiedTurns: 0 };

describe("onboardingSteps", () => {
  it("counts the one-shots and the live evidence alike", () => {
    expect(pendingCount(onboardingSteps(ob, live))).toBe(4);
    expect(pendingCount(onboardingSteps(ob, { ...live, hasProject: false }))).toBe(5);
    // A prompt sent and a verified turn count even when the one-shots were
    // never written (older installs, other machines).
    expect(pendingCount(onboardingSteps(ob, { ...live, recentPrompts: 1, verifiedTurns: 2 }))).toBe(
      2,
    );
    expect(
      pendingCount(
        onboardingSteps(
          { promptedClaude: true, visitedProof: true, visitedPermissions: true },
          { ...live, verifiedTurns: 1 },
        ),
      ),
    ).toBe(0);
  });

  it("a prompt alone does not finish the path: the verdict has to be witnessed", () => {
    const steps = onboardingSteps({ ...ob, promptedClaude: true }, live);
    expect(steps.find((s) => s.label === "Get a turn verified")?.done).toBe(false);
  });

  it("keeps a stable order that ends at the verdict and its proof", () => {
    expect(onboardingSteps(ob, live).map((s) => s.label)).toEqual([
      "Open a project",
      "Send the agent a prompt",
      "Get a turn verified",
      "See the proof behind it",
      "Review permissions",
    ]);
  });
});
