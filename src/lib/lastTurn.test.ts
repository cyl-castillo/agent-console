import { describe, expect, it } from "vitest";
import type { TimelineTurn } from "../stores/proofStore";
import { ledgerFilePath, lastTurnOf, promptExcerpt, turnFileFor, unquoteGitPath } from "./lastTurn";

const turn = (over: Partial<TimelineTurn>): TimelineTurn =>
  ({
    turnId: "t",
    ts: 1,
    prompt: "do it",
    approvals: [],
    toolResults: 0,
    files: [],
    filesTruncated: false,
    endTs: 5,
    summary: "",
    summaryTruncated: false,
    failed: false,
    interrupted: false,
    superseded: false,
    rewound: false,
    checks: [],
    ...over,
  }) as TimelineTurn;

const shas = { preSha: "a".repeat(40), postSha: "b".repeat(40) };

describe("lastTurnOf", () => {
  it("is the most recent turn that closed with both snapshots", () => {
    const got = lastTurnOf([
      turn({ turnId: "old", ...shas }),
      turn({ turnId: "new", ...shas, files: [{ status: "M", path: "a.ts" }] }),
    ]);
    expect(got).toMatchObject({ turnId: "new", newerRunning: false });
    expect(got?.files).toEqual([{ status: "M", path: "a.ts" }]);
  });

  it("a turn still running is not shown; it is only said to exist", () => {
    const got = lastTurnOf([
      turn({ turnId: "done", ...shas }),
      turn({ turnId: "running", endTs: null }),
    ]);
    expect(got).toMatchObject({ turnId: "done", newerRunning: true });
  });

  it("a closed turn without both snapshots has nothing to diff between", () => {
    expect(
      lastTurnOf([
        turn({ turnId: "ok", ...shas }),
        turn({ turnId: "no-pre", postSha: shas.postSha }),
        turn({ turnId: "no-post", preSha: shas.preSha }),
      ]),
    ).toMatchObject({ turnId: "ok", newerRunning: false });
    expect(lastTurnOf([turn({})])).toBeNull();
    expect(lastTurnOf([])).toBeNull();
  });
});

describe("turnFileFor", () => {
  const t = lastTurnOf([
    turn({
      ...shas,
      files: [
        { status: "M", path: "a.ts" },
        { status: "A", path: "b.ts" },
      ],
    }),
  ])!;
  it("keeps the selected file when the turn touched it, else the turn's first", () => {
    expect(turnFileFor(t, "b.ts")).toBe("b.ts");
    expect(turnFileFor(t, "other.ts")).toBe("a.ts");
    expect(turnFileFor(t, null)).toBe("a.ts");
  });
  it("a turn that changed no file shows none", () => {
    expect(turnFileFor(lastTurnOf([turn({ ...shas })])!, "a.ts")).toBeNull();
  });
});

describe("promptExcerpt", () => {
  it("is the first line, cut", () => {
    expect(promptExcerpt("  fix it\nand more")).toBe("fix it");
    expect(promptExcerpt("x".repeat(90), 10)).toBe(`${"x".repeat(10)}…`);
  });
});

describe("ledgerFilePath", () => {
  it("a rename or a copy names the file that exists after the turn", () => {
    expect(ledgerFilePath({ status: "R100", path: "old.txt\tnew.txt" })).toBe("new.txt");
    expect(ledgerFilePath({ status: "C75", path: "a.ts\tsrc/b.ts" })).toBe("src/b.ts");
    // A tab in a name that is not a rename is part of the name (quoted by git).
    expect(ledgerFilePath({ status: "M", path: "plain.txt" })).toBe("plain.txt");
  });

  it("decodes the names git quotes", () => {
    expect(unquoteGitPath(String.raw`"caf\303\251.txt"`)).toBe("café.txt");
    expect(unquoteGitPath(String.raw`"a\tb \"q\" \\ c.txt"`)).toBe('a\tb "q" \\ c.txt');
    expect(
      ledgerFilePath({
        status: "R090",
        path: String.raw`old.txt` + "\t" + String.raw`"ni\303\261o.txt"`,
      }),
    ).toBe("niño.txt");
  });

  it("leaves alone what is not quoted or does not parse", () => {
    expect(unquoteGitPath("src/a.ts")).toBe("src/a.ts");
    expect(unquoteGitPath('"')).toBe('"');
    expect(unquoteGitPath(String.raw`"bad\q.txt"`)).toBe(String.raw`"bad\q.txt"`);
    // Bytes that are not UTF-8 stay as git printed them.
    expect(unquoteGitPath(String.raw`"\377\376.bin"`)).toBe(String.raw`"\377\376.bin"`);
  });

  it("the turn's files are offered by their usable path", () => {
    const t = lastTurnOf([
      turn({
        ...shas,
        files: [
          { status: "R100", path: "old.txt\tnew.txt" },
          { status: "A", path: String.raw`"caf\303\251.txt"` },
        ],
      }),
    ])!;
    expect(t.files.map((f) => f.path)).toEqual(["new.txt", "café.txt"]);
    expect(turnFileFor(t, "café.txt")).toBe("café.txt");
  });
});
