import { describe, expect, it } from "vitest";
import { sessionMatches } from "./sessionFilter";

const s = {
  name: "Rate limit public API",
  engine: "Claude",
  branch: "ac/rate-limit",
  model: "opus",
};

describe("sessionMatches", () => {
  it("an empty or blank query matches everything", () => {
    expect(sessionMatches("", s)).toBe(true);
    expect(sessionMatches("   ", s)).toBe(true);
  });

  it("matches the name, the branch, the engine or the model, whatever the case", () => {
    expect(sessionMatches("RATE", s)).toBe(true);
    expect(sessionMatches("ac/rate", s)).toBe(true);
    expect(sessionMatches("claude", s)).toBe(true);
    expect(sessionMatches("opus", s)).toBe(true);
    expect(sessionMatches("codex", s)).toBe(false);
  });

  it("every word must match, each wherever it is", () => {
    expect(sessionMatches("claude limit", s)).toBe(true);
    expect(sessionMatches("claude  retry", s)).toBe(false);
    // Words do not join across fields.
    expect(sessionMatches("APIClaude", s)).toBe(false);
  });

  it("a session with no branch or model still matches on what it has", () => {
    const plain = { name: "shell 4", engine: "Codex" };
    expect(sessionMatches("codex shell", plain)).toBe(true);
    expect(sessionMatches("main", plain)).toBe(false);
  });
});
