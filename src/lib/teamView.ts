import type {
  ConnectorQuestion,
  ConnectorTask,
  ConnectorView,
  RoundtableActivity,
  RoundtableParticipant,
  RoundtableTurn,
} from "../types/domain";
import type { AgentState } from "../ui/StatusGlyph";

/// One agent of a room as the team view shows it: who it is, the state it
/// is in and the one line that says why.
export interface TeamAgent {
  id: string;
  name: string;
  engine: "claude" | "codex" | "opencode";
  model: string;
  roles: string[];
  state: AgentState;
  /// What it is doing, or what it waits for. Never empty.
  doing: string;
  /// AI turns this agent closed in the room.
  turns: number;
  /// The task it holds or last held (the newest one addressed to it).
  task: ConnectorTask | null;
  /// Its question the room is waiting on, when there is one.
  question: ConnectorQuestion | null;
}

export interface TeamModel {
  /// The participant with the `organizer` role; null in a plain conversation.
  organizer: TeamAgent | null;
  /// Everyone else, in roster order.
  agents: TeamAgent[];
  working: number;
  needsYou: number;
}

export interface TeamInput {
  roster: RoundtableParticipant[];
  connector: ConnectorView | null;
  activities: RoundtableActivity[];
  turns: RoundtableTurn[];
  /// The room's phase (`RtPhase`).
  phase: string;
}

const STAGE_LABEL: Record<ConnectorTask["stage"], string> = {
  queued: "queued",
  executing: "in progress",
  ready: "result ready",
  delivering: "handing back",
  delivered: "delivered",
  delivery_failed: "delivery failed",
  cancelled: "cancelled",
};

export const taskStageLabel = (stage: ConnectorTask["stage"]) => STAGE_LABEL[stage];

const isOpen = (t: ConnectorTask) =>
  t.stage !== "delivered" && t.stage !== "cancelled" && t.stage !== "delivery_failed";

/// Who holds the turn right now, from what the room reports — never a guess
/// from round-robin order (a job runs only the turns its queue asks for).
function liveAuthor(input: TeamInput): string | null {
  if (input.phase !== "running") return null;
  const closed = new Set(
    input.turns.filter((t) => !t.isHuman).map((t) => `${t.authorId}-${t.turn}`),
  );
  const live = input.activities.filter((a) => !closed.has(`${a.authorId}-${a.turn}`));
  if (live.length) return live[live.length - 1].authorId;
  const tasks = input.connector?.tasks ?? [];
  const executing = tasks.find((t) => t.stage === "executing");
  if (executing) return executing.recipient;
  const delivering = tasks.find((t) => t.stage === "delivering");
  if (delivering) return delivering.sender;
  return null;
}

function liveLine(input: TeamInput, id: string): string {
  const mine = input.activities.filter((a) => a.authorId === id);
  const last = mine[mine.length - 1];
  if (!last) return "Starting its turn";
  if (last.kind === "tool") return [last.label, last.text].filter(Boolean).join(" ");
  if (last.kind === "thinking") return "Thinking";
  return "Writing its reply";
}

/// The room as a team: one entry per participant with its state. Pure — the
/// view renders exactly this, and the tests pin each rule.
export function buildTeam(input: TeamInput): TeamModel {
  const tasks = input.connector?.tasks ?? [];
  const questions = input.connector?.questions ?? [];
  const live = liveAuthor(input);

  const toAgent = (p: RoundtableParticipant): TeamAgent => {
    const mine = tasks.filter((t) => t.recipient === p.id);
    const open = mine.find(isOpen) ?? null;
    const task = open ?? mine[mine.length - 1] ?? null;
    const question = questions.find((q) => q.sender === p.id && q.status === "waiting") ?? null;
    const sent = tasks.filter((t) => t.sender === p.id && isOpen(t)).length;
    const turns = input.turns.filter((t) => !t.isHuman && t.authorId === p.id).length;

    let state: AgentState = "idle";
    let doing = "Waiting for work";
    if (question) {
      state = "needs-you";
      doing = question.body;
    } else if (live === p.id) {
      state = "working";
      doing = liveLine(input, p.id);
    } else if (input.phase === "done") {
      state = "done";
      doing = "The job is closed";
    } else if (input.phase === "stopped") {
      state = "stopped";
      doing = "The room was stopped";
    } else if (input.phase === "error" && open?.stage === "executing") {
      state = "failed";
      doing = "Its turn ended in an error";
    } else if (open) {
      doing = `Task ${STAGE_LABEL[open.stage]}`;
    } else if (task?.outcome === "failed") {
      state = "failed";
      doing = task.error || "Its last task failed";
    } else if (input.phase === "paused") {
      doing = "Paused";
    } else if (sent > 0) {
      doing = `Waiting on ${sent} delegated task${sent === 1 ? "" : "s"}`;
    }

    return {
      id: p.id,
      name: p.name,
      engine: p.engine ?? "claude",
      model: p.model,
      roles: p.roles ?? [],
      state,
      doing,
      turns,
      task,
      question,
    };
  };

  const all = input.roster.map(toAgent);
  const organizer = all.find((a) => a.roles.includes("organizer")) ?? null;
  return {
    organizer,
    agents: all.filter((a) => a !== organizer),
    working: all.filter((a) => a.state === "working").length,
    needsYou: all.filter((a) => a.state === "needs-you").length,
  };
}
