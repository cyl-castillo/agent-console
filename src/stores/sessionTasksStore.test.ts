import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({
  ipc: { sessionTasks: vi.fn(), termAgentSessions: vi.fn() },
}));

import { ipc } from "../ipc/tauri";
import { useSessionTasksStore } from "./sessionTasksStore";

const data = { supported: true, truncated: false, tasks: [] };

beforeEach(() => {
  useSessionTasksStore.setState({ bySession: {} });
  vi.mocked(ipc.sessionTasks).mockReset();
  vi.mocked(ipc.termAgentSessions).mockReset();
});

describe("sessionTasksStore", () => {
  it("loads a session's tasks", async () => {
    vi.mocked(ipc.sessionTasks).mockResolvedValueOnce(data);
    await useSessionTasksStore.getState().load("s1", "claude");
    expect(ipc.sessionTasks).toHaveBeenCalledWith("s1", "claude");
    expect(useSessionTasksStore.getState().bySession.s1).toEqual({
      data,
      agentAlive: false,
      loading: false,
      error: null,
    });
    // Nothing is open: nobody asks whether the agent is alive.
    expect(ipc.termAgentSessions).not.toHaveBeenCalled();
  });

  it("a burst of refreshes is one read", async () => {
    let release: (v: typeof data) => void = () => {};
    vi.mocked(ipc.sessionTasks).mockReturnValueOnce(new Promise((r) => (release = r)));
    const first = useSessionTasksStore.getState().load("s1", "claude");
    await useSessionTasksStore.getState().load("s1", "claude");
    release(data);
    await first;
    expect(ipc.sessionTasks).toHaveBeenCalledTimes(1);
  });

  it("a failed refresh keeps what was shown and says so", async () => {
    vi.mocked(ipc.sessionTasks).mockResolvedValueOnce(data);
    await useSessionTasksStore.getState().load("s1", "claude");
    vi.mocked(ipc.sessionTasks).mockRejectedValueOnce(new Error("gone"));
    await useSessionTasksStore.getState().load("s1", "claude");
    const e = useSessionTasksStore.getState().bySession.s1;
    expect(e.data).toEqual(data);
    expect(e.error).toContain("gone");
    expect(e.loading).toBe(false);
  });

  it("a task with no end is running only if the agent's own process is found alive", async () => {
    const open = {
      supported: true,
      truncated: false,
      tasks: [
        {
          id: "t",
          kind: "command" as const,
          title: "x",
          detail: "sleep 9",
          status: "open",
          background: true,
          startedMs: 1,
        },
      ],
    };
    const alive = () => useSessionTasksStore.getState().bySession.s1.agentAlive;
    vi.mocked(ipc.sessionTasks).mockResolvedValue(open);
    // Another conversation's agent is alive; this one's is not.
    vi.mocked(ipc.termAgentSessions).mockResolvedValueOnce([{ termKey: "k", sessionId: "other" }]);
    await useSessionTasksStore.getState().load("s1", "claude");
    expect(alive()).toBe(false);
    vi.mocked(ipc.termAgentSessions).mockResolvedValueOnce([{ termKey: "k", sessionId: "s1" }]);
    await useSessionTasksStore.getState().load("s1", "claude");
    expect(alive()).toBe(true);
    // The probe failing is "cannot tell", which is not "running".
    vi.mocked(ipc.termAgentSessions).mockRejectedValueOnce(new Error("no claude"));
    await useSessionTasksStore.getState().load("s1", "claude");
    expect(alive()).toBe(false);
  });
});
