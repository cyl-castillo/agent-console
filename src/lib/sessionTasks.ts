import type { SessionTask } from "../types/domain";

/// U4b: how a session's subagents and background commands are shown.
/// Pure — the view fetches and renders.

export type TaskTone = "neutral" | "accent" | "ok" | "warn" | "danger";

export interface TaskStatusView {
  label: string;
  tone: TaskTone;
}

/// The status as the human reads it.
///
/// `open` only means the transcript holds no end for the task. While the
/// agent's own process is alive that is "Running"; once it is gone — the
/// session stopped, or the agent exited back to the shell — the task went
/// with it and nothing recorded how: it is not shown as still running.
export function taskStatus(task: SessionTask, agentAlive: boolean): TaskStatusView {
  switch (task.status) {
    case "open":
      return agentAlive
        ? { label: "Running", tone: "accent" }
        : { label: "No end recorded", tone: "neutral" };
    case "completed":
      return { label: "Completed", tone: "ok" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "stopped":
      return { label: "Stopped", tone: "warn" };
    default:
      // The CLI's own word, as it wrote it.
      return { label: task.status.replace(/_/g, " "), tone: "neutral" };
  }
}

export function splitTasks(tasks: readonly SessionTask[]): {
  subagents: SessionTask[];
  commands: SessionTask[];
} {
  // Newest first: what is running now is what was started last.
  const newest = [...tasks].sort((a, b) => b.startedMs - a.startedMs);
  return {
    subagents: newest.filter((t) => t.kind === "subagent"),
    commands: newest.filter((t) => t.kind === "command"),
  };
}

/// Tasks with no end recorded, while the agent's process is alive.
export function runningCount(tasks: readonly SessionTask[], agentAlive: boolean): number {
  return agentAlive ? tasks.filter((t) => t.status === "open").length : 0;
}

/// "42s", "3m 05s", "1h 02m" — how long it ran, or has been running. Empty
/// for a task with no end whose agent is gone: nobody knows when it stopped.
export function taskDuration(task: SessionTask, now: number, agentAlive: boolean): string {
  if (!task.startedMs) return "";
  if (task.endedMs === undefined && !(task.status === "open" && agentAlive)) return "";
  const end = task.endedMs ?? now;
  const s = Math.max(0, Math.round((end - task.startedMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
