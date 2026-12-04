import { describe, expect, it } from "vitest";
import { approvalKeyAction, type ApprovalKeyContext } from "./approvalKeys";

const base: ApprovalKeyContext = {
  key: "Enter",
  mod: true,
  inModal: true,
  isPlan: false,
  tier: "low",
  dangerous: false,
  rulePanelOpen: false,
};

describe("approvalKeyAction", () => {
  it("answers only keys pressed inside the modal", () => {
    // Ctrl+Enter in a composer underneath queues a prompt there; it must not
    // approve the request the modal shows.
    expect(approvalKeyAction({ ...base, inModal: false })).toBeNull();
    expect(approvalKeyAction({ ...base, inModal: false, key: "Escape", mod: false })).toBeNull();
    expect(approvalKeyAction({ ...base, inModal: false, key: "d" })).toBeNull();
    expect(approvalKeyAction(base)).toBe("allow");
  });

  it("never approves a high-tier request or a dangerous command by shortcut", () => {
    expect(approvalKeyAction({ ...base, tier: "high" })).toBeNull();
    expect(approvalKeyAction({ ...base, dangerous: true })).toBeNull();
    expect(approvalKeyAction({ ...base, tier: "medium" })).toBe("allow");
  });

  it("denies and dismisses at any tier", () => {
    expect(approvalKeyAction({ ...base, tier: "high", key: "d" })).toBe("deny");
    expect(approvalKeyAction({ ...base, tier: "high", key: "D" })).toBe("deny");
    expect(approvalKeyAction({ ...base, tier: "high", key: "Escape", mod: false })).toBe("dismiss");
  });

  it("needs the modifier, and stays out of the way of the rule panel", () => {
    expect(approvalKeyAction({ ...base, mod: false })).toBeNull();
    expect(approvalKeyAction({ ...base, key: "d", mod: false })).toBeNull();
    expect(approvalKeyAction({ ...base, rulePanelOpen: true })).toBeNull();
    expect(approvalKeyAction({ ...base, key: "d", rulePanelOpen: true })).toBeNull();
  });

  it("gives a plan one key: Escape hands it to the agent's own dialog", () => {
    const plan = { ...base, isPlan: true, tier: null };
    expect(approvalKeyAction(plan)).toBeNull();
    expect(approvalKeyAction({ ...plan, key: "d" })).toBeNull();
    expect(approvalKeyAction({ ...plan, key: "Escape", mod: false })).toBe("plan-to-terminal");
  });
});
