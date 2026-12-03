import { create } from "zustand";
import { ipc } from "../ipc/tauri";
import type { SessionTasks } from "../types/domain";

/// U4b: the subagents and background commands of each agent session, as the
/// CLI's transcript holds them. Read-only; fetched while the Agent tasks tab
/// is up (the backend reads the whole transcript, so nothing here polls).
interface Entry {
  data: SessionTasks | null;
  loading: boolean;
  error: string | null;
}

interface SessionTasksState {
  bySession: Record<string, Entry>;
  load: (agentSessionId: string, engine: string) => Promise<void>;
}

const inFlight = new Set<string>();

export const useSessionTasksStore = create<SessionTasksState>((set, get) => ({
  bySession: {},
  load: async (agentSessionId, engine) => {
    // One read at a time per session: a burst of ledger events is one fetch.
    if (inFlight.has(agentSessionId)) return;
    inFlight.add(agentSessionId);
    const patch = (e: Partial<Entry>) =>
      set((s) => ({
        bySession: {
          ...s.bySession,
          [agentSessionId]: {
            data: s.bySession[agentSessionId]?.data ?? null,
            loading: false,
            error: null,
            ...e,
          },
        },
      }));
    patch({ loading: true, error: get().bySession[agentSessionId]?.error ?? null });
    try {
      patch({ data: await ipc.sessionTasks(agentSessionId, engine), loading: false, error: null });
    } catch (e) {
      // Keep what was shown; say the refresh failed.
      patch({ loading: false, error: String(e).slice(0, 200) });
    } finally {
      inFlight.delete(agentSessionId);
    }
  },
}));
