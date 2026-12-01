import { create } from "zustand";
import type { PendingPrompt } from "../app/v2/conversation/pendingPrompts";

/// What the composer holds per session: the draft being written, the prompts
/// queued for later (Ctrl+Enter), the echoes of what was just sent and an
/// Interrupt taken at its word. One store, so switching session never carries
/// a draft or a queue to the wrong agent, and the drain
/// (`lib/promptQueueDrain.ts`) can serve a session that is not on screen.
///
/// Nothing here is persisted. A prompt is free text and may carry a pasted
/// credential: it does not go to plain storage (secrets live in the OS
/// keychain only), and a restart must not fire prompts nobody is watching.
/// Keeping the queue across restarts needs an encrypted store first.
export interface QueuedPrompt {
  id: string;
  text: string;
  ts: number;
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
  setDraft: (sessionId: string, text: string) => void;
  markSent: (sessionId: string, text: string, ts: number) => void;
  setSent: (sessionId: string, list: PendingPrompt[]) => void;
  setInterrupted: (sessionId: string, mark: InterruptMark | null) => void;
  /// A session that no longer exists keeps nothing here.
  forget: (sessionId: string) => void;
}

let seq = 0;
const without = <T>(map: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
};

export const usePromptQueueStore = create<PromptQueueState>((set, get) => {
  const setQueue = (sessionId: string, list: QueuedPrompt[]) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: list } }));
  return {
    bySession: {},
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
    forget: (sessionId) =>
      set((s) => ({
        bySession: without(s.bySession, sessionId),
        drafts: without(s.drafts, sessionId),
        sent: without(s.sent, sessionId),
        interrupted: without(s.interrupted, sessionId),
      })),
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
