import { Bot } from "lucide-react";
import { profileFor, asAgentKind } from "../../agents/profiles";
import { cn } from "../../lib/cn";
import {
  buildTeam,
  DENIED_SHOWN,
  taskFailed,
  taskLabel,
  type TeamAgent,
  type TeamEvent,
  type TeamInput,
} from "../../lib/teamView";
import { useRoundtableStore } from "../../stores/roundtableStore";
import { Chip } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";
import { SectionHeader } from "../../ui/SectionHeader";
import { StatusGlyph, type AgentState } from "../../ui/StatusGlyph";

/// The avatar's tint per state. The state itself is always written beside
/// it (glyph and name), so the colour only repeats what the words say.
const AVATAR: Record<AgentState, string> = {
  "needs-you": "border-warn/50 text-warn",
  working: "border-primary/50 text-primary",
  review: "border-border text-purple",
  done: "border-border text-ok",
  idle: "border-border text-muted-foreground",
  failed: "border-danger/50 text-danger",
  stopped: "border-border text-faint-foreground",
};

function AgentCard({
  agent,
  nameOf,
  lead,
}: {
  agent: TeamAgent;
  nameOf: (id: string) => string;
  lead?: boolean;
}) {
  const engine = profileFor(asAgentKind(agent.engine)).label;
  const task = agent.task;
  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-3 border bg-surface-1 px-3 py-2 font-sans text-body text-foreground",
        agent.state === "needs-you"
          ? "border-warn/40"
          : agent.state === "failed"
            ? "border-danger/50"
            : agent.state === "working"
              ? "border-primary/40"
              : "border-border",
      )}
      data-testid={`team-agent-${agent.id}`}
      data-state={agent.state}
    >
      <header className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-2 border bg-surface-2",
            AVATAR[agent.state],
          )}
        >
          <Bot
            size={16}
            className={cn(agent.state === "working" && "animate-pulse motion-reduce:animate-none")}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{agent.name}</span>
          <span className="block truncate text-caption text-muted-foreground">
            {engine} · {agent.model}
          </span>
        </span>
      </header>
      {(lead || agent.roles.length > 0) && (
        <ul aria-label="Roles" className="m-0 flex list-none flex-wrap gap-1 p-0">
          {lead && (
            <li>
              <Chip tone="accent">organizer</Chip>
            </li>
          )}
          {agent.roles
            .filter((r) => r !== "organizer")
            .map((r) => (
              <li key={r}>
                <Chip>{r}</Chip>
              </li>
            ))}
        </ul>
      )}
      <StatusGlyph state={agent.state} showLabel />
      <p className="m-0 line-clamp-2 break-words text-small text-muted-foreground">{agent.doing}</p>
      {task && (
        <div className="flex min-w-0 flex-col gap-1 border-t border-border pt-1.5">
          <p className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
            <span className="truncate">
              {task.kind} from {nameOf(task.sender)}
            </span>
            <Chip
              tone={
                taskFailed(task)
                  ? "danger"
                  : task.stage === "delivered"
                    ? "ok"
                    : task.stage === "executing"
                      ? "accent"
                      : "neutral"
              }
            >
              {taskLabel(task)}
            </Chip>
          </p>
          <p className="m-0 line-clamp-2 break-words text-small text-foreground">
            {task.instructions}
          </p>
          {agent.failure && (
            <p className="m-0 line-clamp-3 break-words text-small text-[var(--danger-ink)]">
              Reason: {agent.failure}
            </p>
          )}
          <details className="text-small">
            <summary className="cursor-pointer text-caption text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
              Task and {agent.failure ? "reason" : "result"} in full
            </summary>
            <p className="mb-0 mt-1 whitespace-pre-wrap break-words rounded-2 bg-surface-2 px-2 py-1.5 text-foreground">
              {task.instructions}
            </p>
            <p className="mb-0 mt-1 whitespace-pre-wrap break-words rounded-2 bg-surface-2 px-2 py-1.5 text-muted-foreground">
              {agent.failure ?? (task.result || "No result yet.")}
            </p>
          </details>
        </div>
      )}
      {agent.denied.length > 0 && (
        <details
          className="border-t border-border pt-1.5 text-small"
          data-testid={`team-agent-${agent.id}-denied`}
        >
          <summary className="cursor-pointer text-caption text-[var(--warn-ink)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
            {agent.denied.length} action{agent.denied.length === 1 ? "" : "s"} not allowed by the
            room
          </summary>
          <ul className="mb-0 mt-1 flex list-none flex-col gap-1 p-0">
            {agent.denied.slice(-DENIED_SHOWN).map((line) => (
              <li
                key={line}
                className="break-words rounded-2 bg-surface-2 px-2 py-1 font-mono text-caption text-foreground"
              >
                {line}
              </li>
            ))}
          </ul>
          {agent.denied.length > DENIED_SHOWN && (
            <p className="mb-0 mt-1 text-caption text-muted-foreground">
              and {agent.denied.length - DENIED_SHOWN} earlier
            </p>
          )}
        </details>
      )}
      <p className="m-0 text-caption text-faint-foreground">
        {task ? "" : "No task delegated to it · "}
        {agent.turns} turn{agent.turns === 1 ? "" : "s"}
      </p>
    </article>
  );
}

const EVENT_TONE: Record<TeamEvent["kind"], "neutral" | "ok" | "danger" | "warn" | "accent"> = {
  delegated: "accent",
  result: "ok",
  failed: "danger",
  cancelled: "neutral",
  question: "warn",
  answer: "neutral",
  review: "neutral",
};

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function EventRow({ event, nameOf }: { event: TeamEvent; nameOf: (id: string) => string }) {
  return (
    <li className="flex min-w-0 gap-2 border-l border-border py-1.5 pl-3">
      <time
        dateTime={new Date(event.atMs).toISOString()}
        className="shrink-0 pt-px font-code text-caption text-faint-foreground tabular-nums"
      >
        {clock(event.atMs)}
      </time>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 text-small text-foreground">
          <span className="font-medium">
            {nameOf(event.from)}
            {event.to && (
              <>
                <span aria-hidden> → </span>
                <span className="sr-only"> to </span>
                {nameOf(event.to)}
              </>
            )}
          </span>
          <Chip tone={EVENT_TONE[event.kind]}>{event.label}</Chip>
        </p>
        {event.text && (
          <p
            className={cn(
              "m-0 line-clamp-3 break-words text-small",
              event.kind === "failed" ? "text-[var(--danger-ink)]" : "text-muted-foreground",
            )}
          >
            {event.text}
          </p>
        )}
      </div>
    </li>
  );
}

/// The room as a team: one card per agent with its state and what it is
/// doing. Read-only — it shows what the room and its connector report and
/// starts, stops and answers nothing.
export function TeamBoard(props: TeamInput) {
  const team = buildTeam(props);
  const total = team.agents.length + (team.organizer ? 1 : 0);
  if (total === 0) {
    return (
      <EmptyState
        icon={<Bot />}
        title="No agents yet"
        description="Start a room to see its agents here."
      />
    );
  }
  const nameOf = (id: string) =>
    id === "human" ? "You" : (props.roster.find((p) => p.id === id)?.name ?? id);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2 font-sans"
      data-testid="team-view"
    >
      <p className="m-0 text-small text-muted-foreground" role="status">
        {total} agent{total === 1 ? "" : "s"} · {team.working} working · {team.needsYou} waiting for
        you
        {team.failed > 0 && (
          <span className="text-[var(--danger-ink)]"> · {team.failed} failed</span>
        )}
      </p>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[2_1_420px] flex-col gap-2">
          {team.organizer && (
            <>
              <AgentCard agent={team.organizer} nameOf={nameOf} lead />
              {team.agents.length > 0 && <div aria-hidden className="ml-6 h-3 w-px bg-border" />}
            </>
          )}
          {team.agents.length > 0 && (
            <ul
              aria-label={team.organizer ? `Agents ${team.organizer.name} delegates to` : "Agents"}
              className={cn(
                "m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2 p-0",
                team.organizer && "-mt-2 border-t border-border pt-3",
              )}
            >
              {team.agents.map((a) => (
                <li key={a.id} className="min-w-0">
                  <AgentCard agent={a} nameOf={nameOf} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3">
          {team.answer && (
            <section aria-label="Result" data-testid="team-result">
              <SectionHeader title="Result" className="px-0" />
              <p
                tabIndex={0}
                aria-label={`What ${team.organizer?.name ?? "the organizer"} reported`}
                className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-3 border border-border bg-surface-1 px-3 py-2 text-small text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
              >
                {team.answer}
              </p>
            </section>
          )}
          <section aria-label="What happened" data-testid="team-timeline">
            <SectionHeader title="What happened" count={team.events.length} className="px-0" />
            {team.events.length === 0 ? (
              <p className="m-0 text-small text-muted-foreground">
                Nothing delegated, asked or reviewed yet.
              </p>
            ) : (
              <ol className="m-0 flex list-none flex-col p-0">
                {team.events.map((e) => (
                  <EventRow key={e.id} event={e} nameOf={nameOf} />
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/// The displayed room's team, straight from the room store.
export function TeamView() {
  const roster = useRoundtableStore((s) => s.roster);
  const connector = useRoundtableStore((s) => s.connector);
  const activities = useRoundtableStore((s) => s.activities);
  const turns = useRoundtableStore((s) => s.turns);
  const phase = useRoundtableStore((s) => s.phase);
  return (
    <TeamBoard
      roster={roster}
      connector={connector}
      activities={activities}
      turns={turns}
      phase={phase}
    />
  );
}
