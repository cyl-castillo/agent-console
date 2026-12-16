import { describe, expect, it } from "vitest";
import type { JobCard } from "../types/domain";
import { jobThreads, peekText, threadRows } from "./projectThreads";

const card = (over: Partial<JobCard>): JobCard => ({
  id: "j1",
  problem: "Add the retry",
  participantNames: ["organizer", "implementer"],
  status: "running",
  column: "running",
  phase: "implementing",
  rank: 0,
  allowEdits: true,
  lastTurn: 1,
  updatedAtMs: 10,
  live: true,
  ...over,
});

describe("jobThreads", () => {
  it("leaves closed jobs out", () => {
    expect(jobThreads([card({ status: "closed" })])).toEqual([]);
  });

  it("puts what needs the human first, then the newest", () => {
    const list = jobThreads([
      card({ id: "done", status: "completed", updatedAtMs: 90 }),
      card({ id: "run-old", updatedAtMs: 10 }),
      card({ id: "run-new", updatedAtMs: 50 }),
      card({ id: "ask", status: "needs_attention", reason: "no verdict", updatedAtMs: 1 }),
      card({ id: "queued", status: "queued", updatedAtMs: 99 }),
    ]);
    expect(list.map((t) => t.id)).toEqual(["ask", "run-new", "run-old", "queued", "done"]);
  });

  it("says why a job needs the human", () => {
    const [ask, land, bare] = jobThreads([
      card({ id: "a", status: "needs_attention", reason: "reviewer did not record a verdict" }),
      card({ id: "b", status: "awaiting_confirmation" }),
      card({ id: "c", status: "needs_attention" }),
    ]);
    expect(ask).toMatchObject({ state: "needs-you", line: "reviewer did not record a verdict" });
    expect(land).toMatchObject({ state: "needs-you", line: "Ready to land: confirm" });
    expect(bare.line).toBe("Needs your attention");
  });

  it("a running job reports its phase and its team size", () => {
    const [t] = jobThreads([card({})]);
    expect(t).toMatchObject({ state: "working", line: "implementing", agents: 2, followUp: false });
    expect(jobThreads([card({ phase: "" })])[0].line).toBe("Running");
  });

  it("marks a follow-up job", () => {
    expect(jobThreads([card({ originRoomId: "j0" })])[0].followUp).toBe(true);
  });
});

describe("threadRows", () => {
  const session = (id: string, state: "needs-you" | "working" | "stopped", at: number) => ({
    id,
    title: id,
    state,
    line: "Claude",
    updatedAtMs: at,
  });

  it("reads sessions and team jobs as one list, what needs the human first", () => {
    const rows = threadRows(
      [session("s-working", "working", 50), session("s-stopped", "stopped", 99)],
      jobThreads([
        card({ id: "j-needs", status: "needs_attention", reason: "Tests fail", updatedAtMs: 1 }),
        card({ id: "j-running", updatedAtMs: 60 }),
      ]),
    );
    expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual([
      "job:j-needs",
      "job:j-running",
      "session:s-working",
      "session:s-stopped",
    ]);
  });

  it("says how many agents a job has and marks a follow-up", () => {
    const [row] = threadRows([], jobThreads([card({ originRoomId: "r0" })]));
    expect(row.title).toBe("↳ Add the retry");
    expect(row.line).toBe("implementing · 2 agents");
  });
});

describe("peekText", () => {
  it("keeps a short message whole", () => {
    expect(peekText("  Done.\n")).toEqual({ text: "Done.", more: false });
  });

  it("bounds a long one and says there is more", () => {
    const peek = peekText("a".repeat(900));
    expect(peek.more).toBe(true);
    expect(peek.text).toHaveLength(601);
    expect(peek.text.endsWith("…")).toBe(true);
  });
});
