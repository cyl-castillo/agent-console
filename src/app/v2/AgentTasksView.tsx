import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ListChecks, RotateCw } from "lucide-react";
import { profileFor } from "../../agents/profiles";
import { splitTasks, taskDuration, taskStatus } from "../../lib/sessionTasks";
import { useSessionTasksStore } from "../../stores/sessionTasksStore";
import { useTerminalsStore } from "../../stores/terminalsStore";
import type { SessionTask } from "../../types/domain";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";

/// How long after an event the transcript is read again: a turn's burst of
/// tool results becomes one read.
const REFRESH_AFTER_MS = 1200;
const REFRESH_ON = [
  "ledger://appended",
  "hook://user_prompt",
  "hook://notification",
  "hook://turn_end",
  "hook://turn_failed",
  "hook://turn_interrupted",
];

/// U4b: what the session's agent delegated or left running — its subagents
/// and its background commands. Read-only: this lists what the CLI's
/// transcript records; it starts, stops and answers nothing.
export function AgentTasksView() {
  const session = useTerminalsStore((s) => s.sessions.find((t) => t.id === s.activeId));
  const sid = session?.agentSessionId;
  const profile = profileFor(session?.agent);
  const entry = useSessionTasksStore((s) => (sid ? s.bySession[sid] : undefined));
  const load = useSessionTasksStore((s) => s.load);
  const [now, setNow] = useState(() => Date.now());
  // A live terminal is the shell; the agent in it may have exited.
  const alive = session?.status === "live" && entry?.agentAlive === true;

  useEffect(() => {
    // Only Claude's transcript is read: nothing to ask for the others.
    if (!sid || profile.kind !== "claude") return;
    void load(sid, profile.kind);
    // Something happened in a session: read again, once the burst is over.
    let timer: number | undefined;
    const again = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(sid, profile.kind), REFRESH_AFTER_MS);
    };
    // The ledger, and the hooks themselves: a task that ends while the agent
    // is idle wakes it (a prompt, then a turn end), and those reach here
    // even when the ledger is not witnessing.
    const unlisten = REFRESH_ON.map((name) => listen(name, again));
    return () => {
      window.clearTimeout(timer);
      for (const u of unlisten) void u.then((un) => un());
    };
  }, [sid, profile.kind, load]);

  const data = entry?.data;
  const anyOpen = alive && (data?.tasks.some((t) => t.status === "open") ?? false);
  useEffect(() => {
    if (!anyOpen) return;
    // Only the elapsed time of what is running moves; nothing is fetched.
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [anyOpen]);

  if (!session) {
    return (
      <EmptyState
        icon={<ListChecks />}
        title="No session selected"
        description="Pick a session to see what its agent delegated or left running."
      />
    );
  }
  if (profile.kind !== "claude" || (data && !data.supported)) {
    return (
      <EmptyState
        icon={<ListChecks />}
        title={`Not available for ${profile.label}`}
        description={`Agent Console reads subagents and background commands from Claude's transcript only. ${profile.label} shows its own in its terminal.`}
        className="h-full"
      />
    );
  }
  if (!sid) {
    return (
      <EmptyState
        icon={<ListChecks />}
        title="Nothing yet"
        description="This session's agent has not started a conversation, so there is no transcript to read."
        className="h-full"
      />
    );
  }

  const { subagents, commands } = splitTasks(data?.tasks ?? []);
  return (
    <div
      className="tab-pane flex h-full flex-col overflow-auto font-sans"
      data-testid="agent-tasks"
      aria-busy={entry?.loading || undefined}
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-small text-muted-foreground">
          Read from {profile.label}'s transcript. Nothing here starts or stops a task.
        </span>
        <span className="ml-auto" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={<RotateCw size={12} />}
          disabled={entry?.loading}
          onClick={() => void load(sid, profile.kind)}
        >
          Refresh
        </Button>
      </div>
      {entry?.error && (
        <p role="alert" className="m-0 px-3 py-2 text-small text-danger">
          Couldn't read the transcript: {entry.error}
        </p>
      )}
      {data?.truncated && (
        <p className="m-0 px-3 pt-2 text-caption text-faint-foreground">
          Showing the most recent tasks; older ones are in the transcript.
        </p>
      )}
      <TaskSection
        title="Subagents"
        empty="This session has not launched a subagent."
        tasks={subagents}
        alive={alive}
        now={now}
      />
      <TaskSection
        title="Background commands"
        empty="This session has not left a command running in the background."
        tasks={commands}
        alive={alive}
        now={now}
      />
      <section aria-label="To-do list" className="px-3 py-2">
        <h3 className="m-0 text-caption font-semibold uppercase tracking-wide text-faint-foreground">
          To-do list
        </h3>
        <p className="m-0 mt-1 text-small text-muted-foreground" data-testid="agent-tasks-todo">
          Not available: Claude Code has no task-list tool in the version this was checked against
          (2.1.334), so there is no list to show.
        </p>
      </section>
    </div>
  );
}

function TaskSection({
  title,
  empty,
  tasks,
  alive,
  now,
}: {
  title: string;
  empty: string;
  tasks: SessionTask[];
  /// The agent's own process is alive: a task with no end is running.
  alive: boolean;
  now: number;
}) {
  return (
    <section aria-label={title} className="border-b border-border px-3 py-2">
      <h3 className="m-0 text-caption font-semibold uppercase tracking-wide text-faint-foreground">
        {title} · {tasks.length}
      </h3>
      {tasks.length === 0 ? (
        <p className="m-0 mt-1 text-small text-muted-foreground">{empty}</p>
      ) : (
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
          {tasks.map((t) => {
            const status = taskStatus(t, alive);
            return (
              <li
                key={t.id}
                className="flex flex-wrap items-center gap-2 rounded-2 border border-border bg-surface-1 px-2 py-1.5"
                data-testid={`agent-task-${t.id}`}
              >
                <Chip tone={status.tone}>{status.label}</Chip>
                <span className="min-w-0 flex-1 truncate text-body text-foreground">
                  {t.title || (t.kind === "command" ? t.detail : "Subagent")}
                </span>
                {t.background && t.kind === "subagent" && <Chip>background</Chip>}
                <span className="font-code text-caption text-faint-foreground tabular-nums">
                  {taskDuration(t, now, alive)}
                </span>
                {t.detail && (
                  <span className="w-full truncate font-code text-caption text-muted-foreground">
                    {t.detail}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
