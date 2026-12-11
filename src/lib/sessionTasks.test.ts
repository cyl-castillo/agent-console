import { describe, expect, it } from "vitest";
import type { SessionTask } from "../types/domain";
import { runningCount, splitTasks, taskDuration, taskStatus } from "./sessionTasks";

const task = (over: Partial<SessionTask>): SessionTask => ({
  id: "toolu_1",
  kind: "subagent",
  title: "Look around",
  detail: "Explore",
  status: "open",
  background: false,
  startedMs: 1_000,
  ...over,
});

describe("taskStatus", () => {
  it("a task with no end is running only while the agent's own process is alive", () => {
    expect(taskStatus(task({}), true).label).toBe("Running");
    expect(taskStatus(task({}), false).label).toBe("No end recorded");
  });

  it("names the ends it knows and passes the CLI's own word through", () => {
    expect(taskStatus(task({ status: "completed" }), true)).toEqual({
      label: "Completed",
      tone: "ok",
    });
    expect(taskStatus(task({ status: "failed" }), true).tone).toBe("danger");
    expect(taskStatus(task({ status: "stopped" }), false).tone).toBe("warn");
    expect(taskStatus(task({ status: "timed_out" }), true)).toEqual({
      label: "timed out",
      tone: "neutral",
    });
  });
});

describe("splitTasks", () => {
  it("separates subagents from commands, newest first", () => {
    const all = [
      task({ id: "a", startedMs: 1 }),
      task({ id: "b", kind: "command", startedMs: 2 }),
      task({ id: "c", startedMs: 3 }),
    ];
    const { subagents, commands } = splitTasks(all);
    expect(subagents.map((t) => t.id)).toEqual(["c", "a"]);
    expect(commands.map((t) => t.id)).toEqual(["b"]);
  });
});

describe("runningCount", () => {
  it("counts open tasks of a live session and none of a stopped one", () => {
    const all = [task({}), task({ id: "b", status: "completed" }), task({ id: "c" })];
    expect(runningCount(all, true)).toBe(2);
    expect(runningCount(all, false)).toBe(0);
  });
});

describe("taskDuration", () => {
  it("measures to the end, or to now while it runs", () => {
    expect(taskDuration(task({ status: "completed", endedMs: 43_000 }), 0, false)).toBe("42s");
    expect(taskDuration(task({}), 186_000, true)).toBe("3m 05s");
    expect(taskDuration(task({ status: "completed", endedMs: 3_721_000 }), 0, true)).toBe("1h 02m");
  });
  it("says nothing without a start, or for a task whose agent is gone with no end", () => {
    expect(taskDuration(task({ startedMs: 0 }), 5, true)).toBe("");
    expect(taskDuration(task({}), 186_000, false)).toBe("");
  });
});
