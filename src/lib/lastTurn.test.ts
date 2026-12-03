import { describe, expect, it } from "vitest";
import type { TimelineTurn } from "../stores/proofStore";
import { lastTurnOf, promptExcerpt, turnFileFor } from "./lastTurn";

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
