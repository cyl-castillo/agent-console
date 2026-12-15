import type { JobCard } from "../types/domain";
import type { AgentState } from "../ui/StatusGlyph";

/// A team job as the Sessions list shows it next to the sessions: the same
/// states and the same one line, so a person reads both kinds of work with
/// one vocabulary.
export interface JobThread {
  id: string;
  title: string;
  state: AgentState;
  /// What it is doing or what it waits for. Never empty.
  line: string;
  agents: number;
  updatedAtMs: number;
  status: JobCard["status"];
  /// A follow-up job that came out of another one.
  followUp: boolean;
}

const ORDER: Record<AgentState, number> = {
  "needs-you": 0,
  failed: 1,
  working: 2,
  review: 3,
  idle: 4,
  done: 5,
  stopped: 6,
};

function stateOf(card: JobCard): { state: AgentState; line: string } {
  switch (card.status) {
    case "needs_attention":
      return { state: "needs-you", line: card.reason || "Needs your attention" };
    case "awaiting_confirmation":
      return { state: "needs-you", line: "Ready to land: confirm" };
    case "running":
      return { state: "working", line: card.phase || "Running" };
    case "paused":
      return { state: "idle", line: "Paused" };
    case "queued":
      return { state: "idle", line: "Queued" };
    case "completed":
      return { state: "done", line: "Completed" };
    case "closed":
      return { state: "stopped", line: "Closed" };
  }
}

/// The project's team jobs that are still someone's business: everything
/// but the closed ones, what needs the human first, then newest first.
export function jobThreads(cards: JobCard[]): JobThread[] {
  return cards
    .filter((c) => c.status !== "closed")
    .map((c) => ({
      id: c.id,
      title: c.problem,
      ...stateOf(c),
      agents: c.participantNames.length,
      updatedAtMs: c.updatedAtMs,
      status: c.status,
      followUp: Boolean(c.originRoomId),
    }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.updatedAtMs - a.updatedAtMs);
}
