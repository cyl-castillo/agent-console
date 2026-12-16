import { describe, expect, it } from "vitest";
import { sessionAttention, sessionWaiting, type AttentionInputs } from "./attention";

const base = (over: Partial<AttentionInputs> = {}): AttentionInputs => ({
  session: { id: "a", status: "live" },
  approvalTermIds: [],
  waitingTermId: null,
  workingUntil: 0,
  workingTermId: null,
  activeId: "a",
  now: 1000,
  ...over,
});

describe("sessionAttention", () => {
  it("a stopped session is stopped whatever else is pending", () => {
    expect(
      sessionAttention(base({ session: { id: "a", status: "stopped" }, approvalTermIds: ["a"] })),
    ).toBe("stopped");
  });
  it("a pending approval on the session means it needs you", () => {
    expect(sessionAttention(base({ approvalTermIds: ["a"], workingUntil: 5000 }))).toBe(
      "needs-you",
    );
  });
  it("the CLI waiting at its own prompt means it needs you", () => {
    expect(sessionAttention(base({ waitingTermId: "a" }))).toBe("needs-you");
    expect(sessionAttention(base({ waitingTermId: "b" }))).toBe("idle");
  });
  it("the working window belongs to the terminal it names, else the active one", () => {
    expect(sessionAttention(base({ workingUntil: 5000, workingTermId: "b" }))).toBe("idle");
    expect(sessionAttention(base({ workingUntil: 5000, workingTermId: "a" }))).toBe("working");
    expect(sessionAttention(base({ workingUntil: 5000, activeId: "a" }))).toBe("working");
    expect(sessionAttention(base({ workingUntil: 5000, activeId: "b" }))).toBe("idle");
  });
  it("an open turn in the ledger means working, even with no status window", () => {
    expect(sessionAttention(base({ openTurn: true }))).toBe("working");
    expect(sessionAttention(base({ openTurn: true, approvalTermIds: ["a"] }))).toBe("needs-you");
  });
  it("a closed turn is done; with nothing in the ledger it stays idle", () => {
    expect(sessionAttention(base({ finishedTurn: true }))).toBe("done");
    expect(sessionAttention(base({ finishedTurn: false }))).toBe("idle");
    // Anything live outranks it.
    expect(sessionAttention(base({ finishedTurn: true, approvalTermIds: ["a"] }))).toBe(
      "needs-you",
    );
    expect(sessionAttention(base({ finishedTurn: true, workingUntil: 5000 }))).toBe("working");
    expect(
      sessionAttention(base({ session: { id: "a", status: "stopped" }, finishedTurn: true })),
    ).toBe("stopped");
  });
  it("an expired working window is idle", () => {
    expect(sessionAttention(base({ workingUntil: 500 }))).toBe("idle");
  });
});

describe("sessionWaiting", () => {
  const base = {
    sessionId: "s1",
    live: true,
    approvalTermIds: [] as (string | null)[],
    breached: false,
    trustNeeded: false,
  };

  it("is zero with no session or nothing held", () => {
    expect(sessionWaiting(base)).toBe(0);
    expect(sessionWaiting({ ...base, sessionId: undefined, breached: true })).toBe(0);
  });

  it("counts this session's approvals, its budget stop and the folder's trust", () => {
    expect(
      sessionWaiting({
        ...base,
        approvalTermIds: ["s1", "s2", null, "s1"],
        breached: true,
        trustNeeded: true,
      }),
    ).toBe(4);
  });

  it("the trust question holds only a live session", () => {
    expect(sessionWaiting({ ...base, live: false, trustNeeded: true })).toBe(0);
  });
});
