import { create } from "zustand";
import { ipc } from "../ipc/tauri";
import {
  COMMENTS_MAX,
  buildReviewPrompt,
  cleanComment,
  sortComments,
  type ReviewComment,
  type ReviewSide,
} from "../lib/reviewComments";
import { usePromptQueueStore } from "./promptQueueStore";
import { useToastStore } from "./toastStore";

/// U5a: the line comments a human is gathering on a session's diff, until
/// they are sent to its agent in one prompt or discarded. In memory only: a
/// comment is free text and is not written to disk by the webview.
interface ReviewCommentsState {
  bySession: Record<string, ReviewComment[]>;
  /// Add a comment; false when it is empty or the review is full.
  add: (
    sessionId: string,
    at: { path: string; line: number; side: ReviewSide; quote: string },
    text: string,
  ) => boolean;
  remove: (sessionId: string, id: string) => void;
  discard: (sessionId: string) => void;
  /// Send the session's comments to its agent as one prompt (queued: it goes
  /// out when the agent can take it) and record the review in the ledger.
  /// Returns the prompt, or null when there was nothing to send.
  send: (
    session: { id: string; agentSessionId?: string },
    projectRoot: string,
    fileOrder: readonly string[],
  ) => Promise<string | null>;
}

let seq = 0;
const EMPTY: ReviewComment[] = [];

export const useReviewCommentsStore = create<ReviewCommentsState>((set, get) => ({
  bySession: {},

  add: (sessionId, at, text) => {
    const clean = cleanComment(text, at.quote);
    const list = get().bySession[sessionId] ?? EMPTY;
    if (!clean || list.length >= COMMENTS_MAX) return false;
    const comment: ReviewComment = {
      id: `rc-${Date.now()}-${++seq}`,
      path: at.path,
      line: at.line,
      side: at.side,
      ...clean,
    };
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: [...list, comment] } }));
    return true;
  },

  remove: (sessionId, id) =>
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: (s.bySession[sessionId] ?? EMPTY).filter((c) => c.id !== id),
      },
    })),

  discard: (sessionId) =>
    set((s) => {
      const bySession = { ...s.bySession };
      delete bySession[sessionId];
      return { bySession };
    }),

  send: async (session, projectRoot, fileOrder) => {
    const comments = sortComments(get().bySession[session.id] ?? EMPTY, fileOrder);
    const prompt = buildReviewPrompt(comments, fileOrder);
    if (!prompt) return null;
    // The ledger line first: what the human sent is on record before the
    // agent can act on it. Best-effort, like every decision line: a ledger
    // failure is said, and does not keep the review from the agent.
    try {
      await ipc.testigoReviewComments(
        projectRoot,
        session.id,
        session.agentSessionId ?? null,
        comments.map((c) => ({ path: c.path, line: c.line, side: c.side, text: c.text })),
      );
    } catch (e) {
      useToastStore
        .getState()
        .show(`The review was not recorded in the ledger: ${String(e).slice(0, 100)}`, "error");
    }
    usePromptQueueStore.getState().enqueue(session.id, prompt);
    // Only what was sent leaves: a comment added while the ledger call was
    // in flight is in neither the record nor the prompt, and stays for the
    // next review.
    const sent = new Set(comments.map((c) => c.id));
    const left = (get().bySession[session.id] ?? EMPTY).filter((c) => !sent.has(c.id));
    if (left.length === 0) get().discard(session.id);
    else set((s) => ({ bySession: { ...s.bySession, [session.id]: left } }));
    return prompt;
  },
}));

/// Stable selector: the same empty list for a session with no comments.
export const commentsFor = (sessionId: string | undefined) => (s: ReviewCommentsState) =>
  sessionId ? (s.bySession[sessionId] ?? EMPTY) : EMPTY;
