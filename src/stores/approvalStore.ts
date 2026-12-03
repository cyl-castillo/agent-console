import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { ipc } from "../ipc/tauri";
import { useAgentStatusStore } from "./agentStatusStore";
import { useToastStore } from "./toastStore";
import { useDeclinesStore } from "./declinesStore";
import { useSessionStore } from "./sessionStore";
import { notify, windowIsFocused } from "../lib/notify";
import type { ApprovalRequest } from "../types/domain";
import { isPlanRequest, type PlanAnswer } from "../lib/planDecision";

interface ApprovalState {
  queue: ApprovalRequest[];
  /// Resolves true when the decision reached the hook; false when delivery
  /// failed (the request stays queued for retry).
  decide: (
    id: string,
    decision: "allow" | "deny" | "ask",
    reason?: string,
    /// D11: set when the sponsor policy, not the human, decides.
    policy?: string,
  ) => Promise<boolean>;
  /// U4a: answer a plan. The console refuses it or leaves it to the agent's
  /// own dialog; it never approves one. Same delivery contract as `decide`.
  decidePlan: (id: string, answer: PlanAnswer) => Promise<boolean>;
  _enqueue: (req: ApprovalRequest) => void;
  /// Reconcile the queue against the on-disk pending requests (the source of
  /// truth: the hook deletes each req file once decided or timed out). Heals
  /// a missed `approval://request` event — webview reload, dev HMR, listener
  /// not yet attached — which otherwise leaves the agent stalling invisibly
  /// until the hook's timeout.
  resync: () => Promise<void>;
}

export const useApprovalStore = create<ApprovalState>((set, get) => ({
  queue: [],

  decide: async (id, decision, reason, policy) => {
    const termId = get().queue.find((r) => r.id === id)?.termId;
    try {
      await ipc.approvalRespond(id, decision, reason, policy);
    } catch (e) {
      // The hook is still polling for this answer. Dropping the request on a
      // failed delivery (the old behavior) made the UI look "answered" while
      // the agent stalled to its timeout — keep it queued and say so.
      console.error("[approvals] respond failed:", e);
      useToastStore
        .getState()
        .show(`Couldn't deliver the approval: ${String(e).slice(0, 100)} — try again`, "error");
      return false;
    }
    set((s) => ({ queue: s.queue.filter((r) => r.id !== id) }));
    // Answering an approval means the agent resumes — keep "working" alive.
    useAgentStatusStore.getState().markActive(termId);
    return true;
  },

  decidePlan: async (id, answer) => {
    const termId = get().queue.find((r) => r.id === id)?.termId;
    try {
      await ipc.planRespond(id, answer);
    } catch (e) {
      console.error("[approvals] plan answer failed:", e);
      useToastStore
        .getState()
        .show(`Couldn't deliver the plan answer: ${String(e).slice(0, 100)} — try again`, "error");
      return false;
    }
    set((s) => ({ queue: s.queue.filter((r) => r.id !== id) }));
    useAgentStatusStore.getState().markActive(termId);
    return true;
  },

  _enqueue: (req) => {
    let added = false;
    set((s) => {
      if (s.queue.some((r) => r.id === req.id)) return s;
      added = true;
      return { queue: [...s.queue, req] };
    });
    useAgentStatusStore.getState().markActive(req.termId);
    // You're in another window and the agent just blocked on you — the one
    // moment a system notification earns its interruption.
    if (added && !windowIsFocused()) {
      notify(
        "Agent Console — approval needed",
        isPlanRequest(req)
          ? "The agent presented a plan and is waiting for your decision"
          : `${req.tool} is waiting for your decision`,
      );
    }
  },

  resync: async () => {
    let pending: ApprovalRequest[];
    try {
      pending = await ipc.approvalsPending();
    } catch {
      return;
    }
    const ids = new Set(pending.map((r) => r.id));
    // Drop queued entries whose req file is gone (answered elsewhere or timed
    // out) — but only when older than a grace window, so a request whose
    // event arrived while this fetch was in flight isn't dropped by mistake.
    const cutoff = Date.now() - 5000;
    set((s) => ({
      queue: s.queue.filter((r) => ids.has(r.id) || r.ts > cutoff),
    }));
    for (const req of pending) {
      useApprovalStore.getState()._enqueue(req);
    }
  },
}));

export async function attachApprovalListener(): Promise<UnlistenFn> {
  // F8: a decision taken on a paired device — the card leaves, named.
  const unResolved = await listen<{ id: string; decision: string; device?: string }>(
    "approval://resolved",
    (e) => {
      const { id, decision, device } = e.payload;
      const termId = useApprovalStore.getState().queue.find((r) => r.id === id)?.termId;
      useApprovalStore.setState((s) => ({ queue: s.queue.filter((r) => r.id !== id) }));
      if (termId) useAgentStatusStore.getState().markActive(termId);
      useToastStore
        .getState()
        .show(
          `${decision === "allow" ? "Allowed" : "Denied"} from ${device ?? "a device"}`,
          "info",
        );
    },
  );
  const un = await listen<ApprovalRequest>("approval://request", (e) => {
    useApprovalStore.getState()._enqueue(e.payload);
  });
  // SEGURIDAD-MOVIL F2: an answer file the console never wrote reached the
  // hook. The Rust side denied it, recorded it and interrupted the session;
  // here it becomes a card to acknowledge and a loud toast, and the stale
  // request leaves the queue.
  const unForged = await listen<{
    approvalId?: string;
    tool?: string;
    seen?: string;
    expected?: string;
    termId?: string | null;
  }>("approval://forged", (e) => {
    const p = e.payload ?? {};
    if (p.approvalId) {
      useApprovalStore.setState((s) => ({ queue: s.queue.filter((r) => r.id !== p.approvalId) }));
    }
    useToastStore
      .getState()
      .show(
        `Something that was not you answered an approval (${p.tool ?? "tool"}: ${p.seen ?? "?"}). Denied and the session interrupted.`,
        "error",
      );
    useDeclinesStore.getState().add({
      seq: Date.now(),
      ts: Date.now(),
      caller: "agent-console",
      kind: "escalate",
      reason: `An approval for ${p.tool ?? "a tool"} was answered by something that was not you (it wrote "${p.seen ?? "?"}"; the console had written ${p.expected ?? "nothing"}). The answer was denied and the session interrupted. The agent's own shell is the only thing running as you that could do this.`,
      suggestion:
        "Turn the agent sandbox on (Settings → Trust → agent sandbox) so this cannot happen, then review what the session was doing.",
      session: p.termId ?? undefined,
      project: useSessionStore.getState().project?.root ?? "",
    });
  });
  // The hook gave up waiting on us (timeout, or an explicit "ask"): the CLI
  // decides now, in its own prompt. Drop the stale modal entry and say so —
  // an answer clicked here after this point would go nowhere.
  const unDeferred = await listen<{ approvalId?: string; tool?: string }>(
    "hook://approval_deferred",
    (e) => {
      const id = e.payload?.approvalId;
      if (!id) return;
      let wasQueued = false;
      useApprovalStore.setState((s) => {
        wasQueued = s.queue.some((r) => r.id === id);
        return { queue: s.queue.filter((r) => r.id !== id) };
      });
      if (wasQueued) {
        useToastStore
          .getState()
          .show(
            `${e.payload?.tool ?? "A tool"} approval timed out here — answer it in the terminal`,
            "info",
          );
      }
    },
  );
  // Event stream + disk resync: events give latency, the resync gives truth.
  // Initial sync covers requests that arrived before this listener existed;
  // the focus sync covers anything missed while the webview was reloading or
  // the user was in another window.
  void useApprovalStore.getState().resync();
  const onFocus = () => void useApprovalStore.getState().resync();
  window.addEventListener("focus", onFocus);
  return () => {
    window.removeEventListener("focus", onFocus);
    un();
    unForged();
    unDeferred();
    unResolved();
  };
}

/// Minimal session shape the attribution needs — structural, so this store
/// doesn't import terminalsStore (no store-to-store coupling).
export interface SessionRef {
  id: string;
  cwd: string;
  status: string;
}

/// Which sessions are blocked waiting on a queued approval.
///
/// Attribution, strongest first:
/// 1. `termId` — the hook tags each request with the PTY's terminal-session id
///    (AGENT_CONSOLE_TERM_ID), which IS the session id. Deterministic.
/// 2. cwd — for requests without a termId (agents launched before the hook
///    captured it): only when exactly ONE live session runs in that cwd.
///    Ambiguous matches attribute to nobody — a wrong "waiting" badge on the
///    wrong session is worse than none (the global StatusBar pill still covers
///    the queue as a whole).
export function blockedSessionIds(queue: ApprovalRequest[], sessions: SessionRef[]): Set<string> {
  const blocked = new Set<string>();
  for (const req of queue) {
    if (req.termId && sessions.some((s) => s.id === req.termId)) {
      blocked.add(req.termId);
      continue;
    }
    const inCwd = sessions.filter((s) => s.status === "live" && s.cwd === req.cwd);
    if (inCwd.length === 1) blocked.add(inCwd[0].id);
  }
  return blocked;
}
