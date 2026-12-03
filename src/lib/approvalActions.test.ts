import { describe, expect, it, vi } from "vitest";

const add = vi.fn().mockResolvedValue(true);
const decide = vi.fn().mockResolvedValue(true);
vi.mock("../stores/approvalStore", () => ({
  useApprovalStore: { getState: () => ({ decide }) },
}));
vi.mock("../stores/permissionsStore", () => ({
  usePermissionsStore: { getState: () => ({ add, error: null }) },
}));
vi.mock("../stores/toastStore", () => ({
  useToastStore: { getState: () => ({ show: vi.fn() }) },
}));
vi.mock("../stores/decisionStatsStore", () => ({
  useDecisionStatsStore: { getState: () => ({ record: vi.fn() }) },
}));

import { commitAlways } from "./approvalActions";
import type { RuleSuggestion } from "../permissions/types";
import type { ApprovalRequest } from "../types/domain";

const req = (tool: string): ApprovalRequest => ({
  id: "r1",
  ts: 1,
  sessionDir: "/s",
  cwd: "/repo",
  tool,
  input: {},
});
const rule = (raw: string) =>
  ({ rule: { scope: "project", raw }, label: raw }) as unknown as RuleSuggestion;

describe("commitAlways", () => {
  it("saves the rule and answers a tool call", async () => {
    expect(await commitAlways(req("Bash"), "claude", rule("Bash(ls:*)"), "allow")).toBe(true);
    expect(add).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("U4a: saves no rule for a plan, and answers nothing", async () => {
    add.mockClear();
    decide.mockClear();
    expect(await commitAlways(req("ExitPlanMode"), "claude", rule("ExitPlanMode"), "allow")).toBe(
      false,
    );
    expect(await commitAlways(req("ExitPlanMode"), "claude", rule("ExitPlanMode"), "deny")).toBe(
      false,
    );
    expect(add).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });
});
