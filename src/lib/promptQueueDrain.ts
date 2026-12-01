import {
  INTERRUPT_GRACE_MS,
  holdsQueue,
  unwitnessed,
  type PendingPrompt,
} from "../app/v2/conversation/pendingPrompts";
import { useBudgetStore } from "../stores/budgetStore";
import { buildTimeline, useProofStore, type TimelineTurn } from "../stores/proofStore";
import {
  usePromptQueueStore,
  type InterruptMark,
  type QueuedPrompt,
} from "../stores/promptQueueStore";
import { isBooting, signalsFor, useTermSignalsStore } from "../stores/termSignalsStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { useToastStore } from "../stores/toastStore";
import type { ProofEvent } from "../types/domain";
import { typeIntoSession } from "./termInput";

/// One session's ledger events: those bound to its terminal, plus turn-bound
/// events that carry no terminal of their own (a `commit` is the human's act,
/// recorded against the turn whose diff it shipped).
export function sessionEvents(events: ProofEvent[], sessionId: string): ProofEvent[] {
  const turnIds = new Set(
    events.filter((e) => e.termId === sessionId && e.turnId).map((e) => e.turnId as string),
  );
  return events.filter(
    (e) => e.termId === sessionId || (!e.termId && !!e.turnId && turnIds.has(e.turnId)),
  );
}

/// Whether the session's last turn is still running, with an Interrupt taken
/// at its word after the grace (Claude never closes an interrupted turn).
export function hasLiveTurn(
  turns: Pick<TimelineTurn, "turnId" | "endTs">[],
  interrupted: InterruptMark | undefined,
  now: number,
): boolean {
  const last = turns[turns.length - 1];
  if (!last || last.endTs !== null) return false;
  const stopped =
    !!interrupted &&
    interrupted.turnId === last.turnId &&
    now - interrupted.at >= INTERRUPT_GRACE_MS;
  return !stopped;
}

export interface DrainGate {
  next: QueuedPrompt | undefined;
  /// The session exists and its PTY is up.
  live: boolean;
  /// The CLI is still starting: nothing is typed at a bare shell.
  booting: boolean;
  liveTurn: boolean;
  /// Sends not witnessed by the ledger yet.
  sent: PendingPrompt[];
  /// The budget stopped the session: nothing more goes out until decided.
  budgetPaused: boolean;
  now: number;
}

/// The rule, in one place: a queued prompt goes out when the human has not
/// held it, the session can take it, and it will land as its own turn.
export function readyToSend(g: DrainGate): boolean {
  return (
    !!g.next &&
    !g.next.held &&
    g.live &&
    !g.booting &&
    !g.liveTurn &&
    !g.budgetPaused &&
    !holdsQueue(g.sent, g.now)
  );
}

const sending = new Set<string>();
/// How long relevant changes are gathered before one look at the queues.
export const DRAIN_COALESCE_MS = 50;

/// Look at every session with something queued or just sent, whether or not
/// it is the one on screen. Called on every relevant store change and once a
/// second (the grace periods expire on the clock, not on an event).
export function drainOnce(now: number = Date.now()): void {
  const q = usePromptQueueStore.getState();
  const ids = new Set([
    ...Object.keys(q.bySession).filter((id) => q.bySession[id].length > 0),
    ...Object.keys(q.sent).filter((id) => q.sent[id].length > 0),
  ]);
  if (ids.size === 0) return;
  const events = useProofStore.getState().events;
  const sessions = useTerminalsStore.getState().sessions;
  const signals = useTermSignalsStore.getState().bySession;
  const breached = useBudgetStore.getState().breached;
  for (const id of ids) {
    const turns = buildTimeline(sessionEvents(events, id));
    const before = q.sent[id] ?? [];
    const sent = unwitnessed(before, turns);
    if (sent.length !== before.length) q.setSent(id, sent);
    const session = sessions.find((s) => s.id === id);
    const next = (q.bySession[id] ?? [])[0];
    const gate: DrainGate = {
      next,
      live: session?.status === "live",
      booting: isBooting(signalsFor(signals, id), now),
      liveTurn: hasLiveTurn(turns, q.interrupted[id], now),
      sent,
      budgetPaused: breached[id] !== undefined,
      now,
    };
    if (!next || !session || sending.has(id) || !readyToSend(gate)) continue;
    // The prompt leaves the queue only once it is in the PTY: a failed
    // delivery leaves it where it is, to be tried on the next look.
    sending.add(id);
    void typeIntoSession(id, next.text, { submit: true }).then((ok) => {
      sending.delete(id);
      if (!ok) return;
      const store = usePromptQueueStore.getState();
      store.remove(id, next.id);
      store.markSent(id, next.text, Date.now());
      useToastStore.getState().show(`Queued prompt sent to ${session.name}`, "success");
    });
  }
}

/// Keep the queues moving for the whole app, and drop what belonged to a
/// session that was removed while its project is open.
export function attachPromptQueueDrain(): () => void {
  // Coalesced: a burst of ledger events is one look, and the look's own
  // writes (pruned echoes) do not re-enter it. The terminal's output is not a
  // trigger — it changes many times a second; the end of a boot is caught by
  // the tick.
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  const look = () => {
    scheduled = null;
    drainOnce();
  };
  const run = () => {
    if (scheduled === null) scheduled = setTimeout(look, DRAIN_COALESCE_MS);
  };
  const offs = [
    usePromptQueueStore.subscribe(run),
    useProofStore.subscribe(run),
    useBudgetStore.subscribe(run),
    useTerminalsStore.subscribe((s, prev) => {
      if (s.projectRoot === prev.projectRoot && s.ready && prev.ready) {
        const alive = new Set(s.sessions.map((x) => x.id));
        for (const old of prev.sessions) {
          if (!alive.has(old.id)) usePromptQueueStore.getState().forget(old.id);
        }
      }
      run();
    }),
  ];
  const tick = setInterval(run, 1000);
  run();
  return () => {
    clearInterval(tick);
    if (scheduled !== null) clearTimeout(scheduled);
    offs.forEach((off) => off());
  };
}
