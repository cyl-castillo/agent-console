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
  /// Why its task failed, when it did. Shown as written by the room.
  failure: string | null;
  /// What it tried and the room's permissions refused, oldest first, each
  /// once ("Bash mv a.txt b.txt"). Known only while the room is open: it
  /// comes from the live activity, not from the saved room.
  denied: string[];
}

/// One line of what happened in the room, oldest first.
export interface TeamEvent {
  id: string;
  atMs: number;
  kind: "delegated" | "result" | "failed" | "cancelled" | "question" | "answer" | "review";
  /// Participant id of who acted; "human" for your answer.
  from: string;
  /// Participant id it was addressed to, when it has one.
  to: string | null;
  /// Short label of the step ("task", "review · approved"…).
  label: string;
  /// The instructions, the result, the reason or the question, in full.
  text: string;
}

export interface TeamModel {
  /// The participant with the `organizer` role; null in a plain conversation.
  organizer: TeamAgent | null;
  /// Everyone else, in roster order.
  agents: TeamAgent[];
  working: number;
  needsYou: number;
  failed: number;
  events: TeamEvent[];
  /// What the organizer said last once the job is closed: its result as the
  /// human reads it. Null while it runs, when it was stopped, or in a room
  /// with no organizer.
  answer: string | null;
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

/// A task that ended badly: its turn failed, or its result never reached
/// the sender. The stage alone does not say it (a failed task still gets
/// "delivered" once the sender has been told).
export const taskFailed = (t: ConnectorTask) =>
  t.outcome === "failed" || t.stage === "delivery_failed";

/// The stage as the human should read it: a failure wins over where the
/// task sits in the queue.
export const taskLabel = (t: ConnectorTask) =>
  t.outcome === "failed" ? "failed" : STAGE_LABEL[t.stage];

/// The room's connector history as one list, oldest first. A step that
/// shares its time with another keeps the order it was built in.
export function buildEvents(connector: ConnectorView | null): TeamEvent[] {
  if (!connector) return [];
  const out: TeamEvent[] = [];
  for (const t of connector.tasks) {
    out.push({
      id: `${t.id}-sent`,
      atMs: t.createdMs,
      kind: "delegated",
      from: t.sender,
      to: t.recipient,
      label: t.kind,
      text: t.instructions,
    });
    if (taskFailed(t)) {
      out.push({
        id: `${t.id}-end`,
        atMs: t.updatedMs,
        kind: "failed",
        from: t.recipient,
        to: t.sender,
        label: t.outcome === "failed" ? `${t.kind} failed` : "delivery failed",
        text: t.error || "No reason was recorded.",
      });
    } else if (t.stage === "cancelled") {
      out.push({
        id: `${t.id}-end`,
        atMs: t.updatedMs,
        kind: "cancelled",
        from: t.recipient,
        to: t.sender,
        label: `${t.kind} cancelled`,
        text: t.error ?? "",
      });
    } else if (t.stage === "ready" || t.stage === "delivering" || t.stage === "delivered") {
      out.push({
        id: `${t.id}-end`,
        atMs: t.updatedMs,
        kind: "result",
        from: t.recipient,
        to: t.sender,
        label: `${t.kind} result`,
        text: t.result ?? "",
      });
    }
  }
  for (const q of connector.questions) {
    out.push({
      id: `${q.id}-asked`,
      atMs: q.createdMs,
      kind: "question",
      from: q.sender,
      to: null,
      label: "asked you",
      text: q.body,
    });
    if (q.answer) {
      out.push({
        id: `${q.id}-answer`,
        atMs: q.answer.answeredMs,
        kind: "answer",
        from: "human",
        to: q.sender,
        label: "you answered",
        text: q.answer.body,
      });
    }
  }
  for (const r of connector.reviews) {
    out.push({
      id: r.id,
      atMs: r.createdMs,
      kind: "review",
      from: r.participant,
      to: null,
      label: r.verdict === "approved" ? "review · approved" : "review · changes",
      text: r.body,
    });
  }
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.atMs - b.e.atMs || a.i - b.i)
    .map(({ e }) => e);
}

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
  if (last.kind === "tool") return activityLine(last);
  if (last.kind === "thinking") return "Thinking";
  if (last.kind === "denied") return `Not allowed: ${activityLine(last)}`;
  return "Writing its reply";
}

const activityLine = (a: RoundtableActivity) => [a.label, a.text].filter(Boolean).join(" ");

/// The most refusals a card lists; a turn that keeps retrying says the rest
/// as a count.
export const DENIED_SHOWN = 5;

function deniedBy(input: TeamInput, id: string): string[] {
  const lines = input.activities
    .filter((a) => a.authorId === id && a.kind === "denied")
    .map(activityLine)
    .filter(Boolean);
  return [...new Set(lines)];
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
    } else if ((input.phase === "done" || input.phase === "stopped") && task && taskFailed(task)) {
      // A closed room does not turn a failure into "done": the card keeps
      // saying what the delegation list says.
      state = "failed";
      doing = task.outcome === "failed" ? "Its task failed" : "Its result was not handed back";
    } else if (input.phase === "done") {
      state = "done";
      doing = task ? "Finished its task" : "The room is closed";
    } else if (input.phase === "stopped") {
      state = "stopped";
      doing = "The room was stopped";
    } else if (input.phase === "error" && open?.stage === "executing") {
      state = "failed";
      doing = "Its turn ended in an error";
    } else if (open) {
      doing = `Task ${STAGE_LABEL[open.stage]}`;
    } else if (task && taskFailed(task)) {
      state = "failed";
      doing = task.outcome === "failed" ? "Its task failed" : "Its result was not handed back";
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
      failure: task && taskFailed(task) ? task.error || "No reason was recorded." : null,
      denied: deniedBy(input, p.id),
    };
  };

  const all = input.roster.map(toAgent);
  const organizer = all.find((a) => a.roles.includes("organizer")) ?? null;
  const said = organizer
    ? input.turns.filter((t) => !t.isHuman && t.authorId === organizer.id)
    : [];
  const answer = input.phase === "done" ? said[said.length - 1]?.text.trim() || null : null;
  return {
    organizer,
    agents: all.filter((a) => a !== organizer),
    working: all.filter((a) => a.state === "working").length,
    needsYou: all.filter((a) => a.state === "needs-you").length,
    failed: all.filter((a) => a.state === "failed").length,
    events: buildEvents(input.connector),
    answer,
  };
}
