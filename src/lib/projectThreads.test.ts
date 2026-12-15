import { describe, expect, it } from "vitest";
import type { JobCard } from "../types/domain";
import { jobThreads } from "./projectThreads";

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
