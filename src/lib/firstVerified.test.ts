import { describe, expect, it } from "vitest";
import type { TimelineTurn } from "../stores/proofStore";
import { firstVerified, firstVerifiedHint } from "./firstVerified";

const turn = (ts: number, status?: string): TimelineTurn =>
  ({
    turnId: `t${ts}`,
    ts,
    verification: status
      ? {
          seq: ts,
          status,
          reason: "",
          coverage: "per_tool",
          checks: { passed: 0, failed: 0, empty: 0, unknown: 0, interrupted: 0 },
          claims: [],
          gates: {},
          gateCommands: {},
        }
      : undefined,
  }) as unknown as TimelineTurn;

describe("firstVerified", () => {
  it("is none until a verdict says something about a claim", () => {
    expect(firstVerified([]).state).toBe("none");
    expect(firstVerified([turn(1), turn(2, "no_claim"), turn(3, "unwitnessed")]).state).toBe(
      "none",
    );
  });

  it("does not count a passing run nobody claimed anything about", () => {
    expect(firstVerified([turn(1, "checked")]).state).toBe("none");
  });

  it("points at the newest claim the evidence does not cover", () => {
    const f = firstVerified([
      turn(1, "unverified_claim"),
      turn(3, "claim_contradicted"),
      turn(2, "stale_check"),
    ]);
    expect(f.state).toBe("owed");
    expect(f.state === "owed" && f.turn.turnId).toBe("t3");
    expect(firstVerifiedHint(f)).toMatch(/failed or ran nothing/);
  });

  it("is verified once any turn is, whatever came after", () => {
    const f = firstVerified([turn(1, "verified"), turn(2, "unverified_claim")]);
    expect(f.state).toBe("verified");
    expect(firstVerifiedHint(f)).toMatch(/exited 0/);
  });

  it("names the next action for each verdict that is owed", () => {
    expect(firstVerifiedHint(firstVerified([turn(1, "stale_check")]))).toMatch(/no longer covers/);
    expect(firstVerifiedHint(firstVerified([turn(1, "unverified_claim")]))).toMatch(
      /saw no passing check/,
    );
    expect(firstVerifiedHint({ state: "none" })).toMatch(/never counts/);
  });
});
