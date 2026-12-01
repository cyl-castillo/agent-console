import { describe, expect, it } from "vitest";
import {
  SUGGESTION_LIMIT,
  applySuggestion,
  commandSuggestions,
  fileSuggestions,
  triggerAt,
  type CommandSource,
} from "./mentions";

describe("where a suggestion list opens", () => {
  it("@ opens where a word starts, with what was typed after it", () => {
    expect(triggerAt("@", 1)).toEqual({ kind: "file", query: "", start: 0 });
    expect(triggerAt("fix @ret", 8)).toEqual({ kind: "file", query: "ret", start: 4 });
    expect(triggerAt("fix\n@src/a", 10)).toEqual({ kind: "file", query: "src/a", start: 4 });
  });

  it("@ inside a word is not a mention (an e-mail, a scoped package)", () => {
    expect(triggerAt("mail a@b", 8)).toBeNull();
    // A scoped package at a word start does open: the list just finds nothing.
    expect(triggerAt("add @types/node", 15)?.kind).toBe("file");
  });

  it("a space ends the token", () => {
    expect(triggerAt("@src/a.ts and", 13)).toBeNull();
    expect(triggerAt("/review now", 11)).toBeNull();
  });

  it("only what is before the caret counts", () => {
    expect(triggerAt("@abc def", 3)).toEqual({ kind: "file", query: "ab", start: 0 });
    expect(triggerAt("hello @abc", 3)).toBeNull();
  });

  it("/ opens only as the first character of the draft", () => {
    expect(triggerAt("/", 1)).toEqual({ kind: "command", query: "", start: 0 });
    expect(triggerAt("/rev", 4)).toEqual({ kind: "command", query: "rev", start: 0 });
    expect(triggerAt("open src/app", 12)).toBeNull();
    expect(triggerAt(" /rev", 5)).toBeNull();
    expect(triggerAt("", 0)).toBeNull();
  });
});

describe("what the lists offer", () => {
  const files = [
    "src/api.ts",
    "src/app.ts",
    "src/retry.ts",
    "tests/retry.test.ts",
    'odd "name".md',
  ];

  it("ranks files by name first and inserts the quoted path a drop would", () => {
    const out = fileSuggestions(files, "retry");
    expect(out.map((s) => s.id)).toEqual(["src/retry.ts", "tests/retry.test.ts"]);
    expect(out[0]).toMatchObject({ label: "retry.ts", hint: "src/retry.ts" });
    expect(out[0].insert).toBe('"src/retry.ts" ');
    expect(fileSuggestions(files, "nope")).toEqual([]);
  });

  it("an empty query lists the first files; never more than the limit", () => {
    expect(fileSuggestions(files, "").map((s) => s.id)).toEqual(files);
    const many = Array.from({ length: 50 }, (_, i) => `f${i}.ts`);
    expect(fileSuggestions(many, "f")).toHaveLength(SUGGESTION_LIMIT);
  });

  it("a double quote in the name switches to single quotes, as a drop does", () => {
    expect(fileSuggestions(files, "odd")[0].insert).toBe(`'odd "name".md' `);
  });

  const installed: CommandSource[] = [
    { name: "review", kind: "skill", source: "project", description: "Review the diff" },
    { name: "review", kind: "skill", source: "user", description: "The user's own" },
    { name: "release-notes", kind: "command", source: "user", description: null },
    { name: "reviewer", kind: "agent", source: "project", description: "An agent" },
  ];

  it("lists skills and commands, the project's first, and never agents", () => {
    const out = commandSuggestions(installed, "re");
    expect(out.map((s) => s.label)).toEqual(["/release-notes", "/review"]);
    expect(out.find((s) => s.label === "/review")?.hint).toBe("Review the diff");
    expect(out.find((s) => s.label === "/release-notes")?.hint).toBe("command");
    expect(out[0].insert).toBe("/release-notes ");
    expect(commandSuggestions(installed, "zzz")).toEqual([]);
  });
});

describe("picking a suggestion", () => {
  it("replaces the token and leaves the caret after it", () => {
    const t = triggerAt("fix @ret please", 8)!;
    expect(applySuggestion("fix @ret please", t, 8, '"src/retry.ts" ')).toEqual({
      text: 'fix "src/retry.ts" please',
      caret: 19,
    });
  });

  it("keeps the lines that follow the token as they were", () => {
    const text = "look at @ret\n  then run the tests";
    const t = triggerAt(text, 12)!;
    expect(applySuggestion(text, t, 12, '"src/retry.ts" ').text).toBe(
      'look at "src/retry.ts" \n  then run the tests',
    );
  });

  it("at the end of the draft the caret is where typing continues", () => {
    const t = triggerAt("/rev", 4)!;
    expect(applySuggestion("/rev", t, 4, "/review ")).toEqual({ text: "/review ", caret: 8 });
  });
});
