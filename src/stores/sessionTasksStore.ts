import { create } from "zustand";
import { ipc } from "../ipc/tauri";
import type { SessionTasks } from "../types/domain";

/// U4b: the subagents and background commands of each agent session, as the
/// CLI's transcript holds them. Read-only; fetched while the Agent tasks tab
/// is up (the backend reads the whole transcript, so nothing here polls).
interface Entry {
  data: SessionTasks | null;
  /// Whether the agent's own process was found alive at the last read
  /// (process ancestry from the terminal's shell, `term_agent_sessions`).
  /// A live terminal is not enough: the agent may have exited back to the
  /// shell. False also when it cannot be told (Windows, an ambiguous match).
  agentAlive: boolean;
  loading: boolean;
  error: string | null;
}

interface SessionTasksState {
  bySession: Record<string, Entry>;
  load: (agentSessionId: string, engine: string) => Promise<void>;
}

/// Is the agent process of this conversation alive right now? Asked only
/// when it matters (a task with no end); never throws.
async function agentIsAlive(agentSessionId: string, tasks: SessionTasks): Promise<boolean> {
  if (!tasks.tasks.some((t) => t.status === "open")) return false;
  try {
    return (await ipc.termAgentSessions()).some((b) => b.sessionId === agentSessionId);
  } catch {
    return false;
  }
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
            agentAlive: s.bySession[agentSessionId]?.agentAlive ?? false,
            loading: false,
            error: null,
            ...e,
          },
        },
      }));
    patch({ loading: true, error: get().bySession[agentSessionId]?.error ?? null });
    try {
      const data = await ipc.sessionTasks(agentSessionId, engine);
      const agentAlive = await agentIsAlive(agentSessionId, data);
      patch({ data, agentAlive, loading: false, error: null });
    } catch (e) {
      // Keep what was shown; say the refresh failed.
      patch({ loading: false, error: String(e).slice(0, 200) });
    } finally {
      inFlight.delete(agentSessionId);
    }
  },
}));
