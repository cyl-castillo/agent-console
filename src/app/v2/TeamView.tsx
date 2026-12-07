import { Bot } from "lucide-react";
import { profileFor, asAgentKind } from "../../agents/profiles";
import { cn } from "../../lib/cn";
import { buildTeam, taskStageLabel, type TeamAgent, type TeamInput } from "../../lib/teamView";
import { useRoundtableStore } from "../../stores/roundtableStore";
import { Chip } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";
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
        {lead && <Chip tone="accent">organizer</Chip>}
        {agent.roles
          .filter((r) => r !== "organizer")
          .map((r) => (
            <Chip key={r}>{r}</Chip>
          ))}
      </header>
      <StatusGlyph state={agent.state} showLabel />
      <p className="m-0 truncate text-small text-muted-foreground" title={agent.doing}>
        {agent.doing}
      </p>
      <p className="m-0 truncate text-caption text-faint-foreground">
        {agent.task
          ? `${agent.task.kind} from ${nameOf(agent.task.sender)} · ${taskStageLabel(agent.task.stage)}`
          : "No task delegated to it"}
        {" · "}
        {agent.turns} turn{agent.turns === 1 ? "" : "s"}
      </p>
    </article>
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
  const nameOf = (id: string) => props.roster.find((p) => p.id === id)?.name ?? id;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2 font-sans"
      data-testid="team-view"
    >
      <p className="m-0 text-small text-muted-foreground" role="status">
        {total} agent{total === 1 ? "" : "s"} · {team.working} working · {team.needsYou} waiting for
        you
      </p>
      {team.organizer && (
        <>
          <div className="mx-auto w-full max-w-[360px]">
            <AgentCard agent={team.organizer} nameOf={nameOf} lead />
          </div>
          {team.agents.length > 0 && <div aria-hidden className="mx-auto h-3 w-px bg-border" />}
        </>
      )}
      {team.agents.length > 0 && (
        <ul
          aria-label={team.organizer ? `Agents ${team.organizer.name} delegates to` : "Agents"}
          className={cn(
            "m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2 p-0",
            team.organizer && "border-t border-border pt-3",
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
