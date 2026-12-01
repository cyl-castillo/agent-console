import { create } from "zustand";
import type { PendingPrompt } from "../app/v2/conversation/pendingPrompts";

/// What the composer holds per session: the draft being written, the prompts
/// queued for later (Ctrl+Enter), the echoes of what was just sent and an
/// Interrupt taken at its word. One store, so switching session never carries
/// a draft or a queue to the wrong agent, and the drain
/// (`lib/promptQueueDrain.ts`) can serve a session that is not on screen.
///
/// Only the queue is persisted. After a restart its prompts come back HELD:
/// nothing goes to an agent because the app opened — the human releases them
/// or removes them. Drafts and echoes are for this sitting.
export interface QueuedPrompt {
  id: string;
  text: string;
  ts: number;
  /// Restored from a previous run: waits for the human's "Resume queue".
  held?: boolean;
}

export interface InterruptMark {
  turnId: string | null;
  at: number;
}

interface PromptQueueState {
  bySession: Record<string, QueuedPrompt[]>;
  drafts: Record<string, string>;
  sent: Record<string, PendingPrompt[]>;
  interrupted: Record<string, InterruptMark>;
  enqueue: (sessionId: string, text: string) => QueuedPrompt;
  remove: (sessionId: string, id: string) => void;
  /// Take the oldest queued prompt of a session, if any.
  shift: (sessionId: string) => QueuedPrompt | undefined;
  clear: (sessionId: string) => void;
  /// Let a queue restored from a previous run go out.
  release: (sessionId: string) => void;
  setDraft: (sessionId: string, text: string) => void;
  markSent: (sessionId: string, text: string, ts: number) => void;
  setSent: (sessionId: string, list: PendingPrompt[]) => void;
  setInterrupted: (sessionId: string, mark: InterruptMark | null) => void;
  /// A session that no longer exists keeps nothing here.
  forget: (sessionId: string) => void;
}

export const QUEUE_KEY = "agent-console:prompt-queue";
/// A queued prompt older than this is an intention nobody came back to.
export const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function load(now: number): Record<string, QueuedPrompt[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, QueuedPrompt[]> = {};
    for (const [sessionId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const items = list
        .filter(
          (q): q is QueuedPrompt =>
            !!q &&
            typeof q === "object" &&
            typeof (q as QueuedPrompt).id === "string" &&
            typeof (q as QueuedPrompt).text === "string" &&
            typeof (q as QueuedPrompt).ts === "number" &&
            now - (q as QueuedPrompt).ts < QUEUE_MAX_AGE_MS,
        )
        .map((q) => ({ id: q.id, text: q.text, ts: q.ts, held: true }));
      if (items.length > 0) out[sessionId] = items;
    }
    return out;
  } catch {
    return {};
  }
}

function persist(bySession: Record<string, QueuedPrompt[]>) {
  try {
    const out: Record<string, { id: string; text: string; ts: number }[]> = {};
    for (const [sessionId, list] of Object.entries(bySession)) {
      if (list.length > 0) out[sessionId] = list.map(({ id, text, ts }) => ({ id, text, ts }));
    }
    localStorage.setItem(QUEUE_KEY, JSON.stringify(out));
  } catch {
    /* ignore */
  }
}

let seq = 0;
const without = <T>(map: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
};

export const usePromptQueueStore = create<PromptQueueState>((set, get) => {
  const setQueue = (sessionId: string, list: QueuedPrompt[]) => {
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: list } }));
    persist(get().bySession);
  };
  return {
    bySession: load(Date.now()),
    drafts: {},
    sent: {},
    interrupted: {},
    enqueue: (sessionId, text) => {
      const item: QueuedPrompt = { id: `q-${Date.now()}-${++seq}`, text, ts: Date.now() };
      setQueue(sessionId, [...(get().bySession[sessionId] ?? []), item]);
      return item;
    },
    remove: (sessionId, id) =>
      setQueue(
        sessionId,
        (get().bySession[sessionId] ?? []).filter((q) => q.id !== id),
      ),
    shift: (sessionId) => {
      const [first, ...rest] = get().bySession[sessionId] ?? [];
      if (!first) return undefined;
      setQueue(sessionId, rest);
      return first;
    },
    clear: (sessionId) => setQueue(sessionId, []),
    release: (sessionId) =>
      setQueue(
        sessionId,
        (get().bySession[sessionId] ?? []).map(({ id, text, ts }) => ({ id, text, ts })),
      ),
    setDraft: (sessionId, text) => set((s) => ({ drafts: { ...s.drafts, [sessionId]: text } })),
    markSent: (sessionId, text, ts) =>
      set((s) => ({
        sent: { ...s.sent, [sessionId]: [...(s.sent[sessionId] ?? []), { text, ts }] },
      })),
    setSent: (sessionId, list) => set((s) => ({ sent: { ...s.sent, [sessionId]: list } })),
    setInterrupted: (sessionId, mark) =>
      set((s) => ({
        interrupted: mark
          ? { ...s.interrupted, [sessionId]: mark }
          : without(s.interrupted, sessionId),
      })),
    forget: (sessionId) => {
      set((s) => ({
        bySession: without(s.bySession, sessionId),
        drafts: without(s.drafts, sessionId),
        sent: without(s.sent, sessionId),
        interrupted: without(s.interrupted, sessionId),
      }));
      persist(get().bySession);
    },
  };
});

const EMPTY: QueuedPrompt[] = [];
const EMPTY_SENT: PendingPrompt[] = [];

/// The queue of one session. A stable empty array when none: this is used
/// as a store selector, and a fresh `[]` per call would re-render forever.
export function queueFor(
  bySession: Record<string, QueuedPrompt[]>,
  sessionId: string | undefined,
): QueuedPrompt[] {
  return sessionId ? (bySession[sessionId] ?? EMPTY) : EMPTY;
}

/// The unwitnessed sends of one session, with the same stable empty.
export function sentFor(
  sent: Record<string, PendingPrompt[]>,
  sessionId: string | undefined,
): PendingPrompt[] {
  return sessionId ? (sent[sessionId] ?? EMPTY_SENT) : EMPTY_SENT;
}
