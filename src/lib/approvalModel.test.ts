import { describe, expect, it } from "vitest";

import { askedByLabel, reportedModel } from "./approvalModel";

describe("reportedModel", () => {
  it("reads the model and the window a request recorded", () => {
    expect(reportedModel({ model: "claude-opus-5-5[1m]", contextWindow: 1_000_000 })).toEqual({
      model: "claude-opus-5-5[1m]",
      contextWindow: 1_000_000,
    });
  });

  it("is null when the request reported neither", () => {
    expect(reportedModel({ tool: "Bash" })).toBeNull();
  });

  it("drops what the ledger itself would not have recorded", () => {
    expect(reportedModel({ model: "opus; rm -rf /", contextWindow: 2.5 })).toBeNull();
    expect(reportedModel({ model: "m".repeat(129), contextWindow: -1 })).toBeNull();
    expect(reportedModel({ model: "<b>x</b>", contextWindow: "200000" })).toBeNull();
    expect(reportedModel({ model: "claude-opus-5-5", contextWindow: 100_000_001 })).toEqual({
      model: "claude-opus-5-5",
    });
    expect(reportedModel({ model: "", contextWindow: 200_000 })).toEqual({
      contextWindow: 200_000,
    });
  });
});

describe("askedByLabel", () => {
  it("names the model and its window", () => {
    expect(askedByLabel({ model: "claude-opus-5-5[1m]", contextWindow: 1_000_000 })).toBe(
      "asked by claude-opus-5-5[1m] with a 1M context window, as the engine reported",
    );
    expect(askedByLabel({ model: "claude-sonnet-5-5", contextWindow: 200_000 })).toBe(
      "asked by claude-sonnet-5-5 with a 200k context window, as the engine reported",
    );
  });

  it("writes out a window that is not a round number", () => {
    expect(askedByLabel({ contextWindow: 258_400 })).toBe(
      "asked with a 258,400 context window, as the engine reported",
    );
  });

  it("says only what was reported", () => {
    expect(askedByLabel({ model: "gpt-5.5" })).toBe("asked by gpt-5.5, as the engine reported");
    expect(askedByLabel({})).toBeNull();
  });
});
