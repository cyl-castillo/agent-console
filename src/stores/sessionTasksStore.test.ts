import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({ ipc: { sessionTasks: vi.fn() } }));

import { ipc } from "../ipc/tauri";
import { useSessionTasksStore } from "./sessionTasksStore";

const data = { supported: true, truncated: false, tasks: [] };

beforeEach(() => {
  useSessionTasksStore.setState({ bySession: {} });
  vi.mocked(ipc.sessionTasks).mockReset();
});

describe("sessionTasksStore", () => {
  it("loads a session's tasks", async () => {
    vi.mocked(ipc.sessionTasks).mockResolvedValueOnce(data);
    await useSessionTasksStore.getState().load("s1", "claude");
    expect(ipc.sessionTasks).toHaveBeenCalledWith("s1", "claude");
    expect(useSessionTasksStore.getState().bySession.s1).toEqual({
      data,
      loading: false,
      error: null,
    });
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
});
