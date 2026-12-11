import { describe, expect, it } from "vitest";
import { MAX_ROOM_AGENTS, agentCeiling } from "./roundtableStore";

describe("agentCeiling", () => {
  it("is 0 unless the human asked for more seats than the team fills", () => {
    expect(agentCeiling(0, 2)).toBe(0);
    expect(agentCeiling(2, 2)).toBe(0);
    expect(agentCeiling(1, 3)).toBe(0);
    expect(agentCeiling(4, 2)).toBe(4);
  });

  it("is bounded and ignores what is not a number", () => {
    expect(agentCeiling(99, 2)).toBe(MAX_ROOM_AGENTS);
    expect(agentCeiling(4.9, 2)).toBe(4);
    expect(agentCeiling(Number.NaN, 2)).toBe(0);
    expect(agentCeiling(-3, 2)).toBe(0);
  });
});
