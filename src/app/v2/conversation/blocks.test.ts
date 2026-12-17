import { describe, expect, it } from "vitest";
import { toolNames } from "./blocks";

describe("toolNames (the folded tools line of a turn)", () => {
  it("names each tool once, in the order it first ran", () => {
    expect(toolNames([{ tool: "Read" }, { tool: "Edit" }, { tool: "Read" }])).toBe("Read, Edit");
  });
  it("counts the rest past three", () => {
    const tools = ["Read", "Edit", "Bash", "Grep", "Write"].map((tool) => ({ tool }));
    expect(toolNames(tools)).toBe("Read, Edit, Bash +2");
  });
  it("is empty when the ledger kept no calls", () => {
    expect(toolNames([])).toBe("");
  });
});
