import { describe, expect, it } from "vitest";
import { PLAN_TEXT_MAX, changesPrompt, isPlanRequest, planText } from "./planDecision";

describe("plan requests", () => {
  it("a plan is an approval request for the engine's plan tool", () => {
    expect(isPlanRequest({ tool: "ExitPlanMode" })).toBe(true);
    expect(isPlanRequest({ tool: "Bash" })).toBe(false);
    expect(isPlanRequest({ tool: "exitplanmode" })).toBe(false);
  });

  it("reads the plan's markdown from the request", () => {
    expect(planText({ input: { plan: "# Plan\n1. do it" } })).toEqual({
      text: "# Plan\n1. do it",
      cut: false,
    });
  });

  it("a request with no plan text shows nothing rather than something else", () => {
    expect(planText({ input: {} }).text).toBe("");
    expect(planText({ input: { plan: 3 } }).text).toBe("");
  });

  it("a very long plan is cut for display, and says so", () => {
    const long = planText({ input: { plan: "x".repeat(PLAN_TEXT_MAX + 5) } });
    expect(long.cut).toBe(true);
    expect(long.text.length).toBe(PLAN_TEXT_MAX);
  });

  it("the requested changes go to the agent as a prompt; nothing typed, nothing sent", () => {
    expect(changesPrompt("  use bye.txt  ")).toBe("Changes to the plan:\nuse bye.txt");
    expect(changesPrompt("   ")).toBe("");
  });
});
