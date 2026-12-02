import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({
  ipc: { sessionsList: async () => [], sessionsSave: async () => {} },
}));
vi.mock("../stores/toastStore", () => ({
  useToastStore: { getState: () => ({ show: () => {} }) },
}));

import { useTerminalsStore } from "../stores/terminalsStore";
import { RELAUNCH_GAP_MS, relaunchSession } from "./relaunch";

const status = (id: string) =>
  useTerminalsStore.getState().sessions.find((s) => s.id === id)?.status;

beforeEach(async () => {
  vi.useFakeTimers();
  await useTerminalsStore.getState().hydrate("/repo");
  useTerminalsStore.setState({ sessions: [], activeId: null });
});
afterEach(() => vi.useRealTimers());

describe("relaunchSession", () => {
  it("stops the session (its terminal unmounts and kills the PTY), then resumes it", () => {
    const id = useTerminalsStore.getState().add("/repo", "w");
    useTerminalsStore.getState().setAgentSessionId(id, "conv-1");
    useTerminalsStore.getState().appendOutput(id, "kept");
    expect(relaunchSession(id)).toBe(true);
    expect(status(id)).toBe("stopped");
    vi.advanceTimersByTime(RELAUNCH_GAP_MS);
    expect(status(id)).toBe("live");
    const s = useTerminalsStore.getState().sessions.find((x) => x.id === id)!;
    expect(s.initialScrollback).toBe("kept");
  });

  it("does nothing to a stopped session", () => {
    const id = useTerminalsStore.getState().add("/repo", "w");
    useTerminalsStore.getState().markStopped(id);
    expect(relaunchSession(id)).toBe(false);
    vi.advanceTimersByTime(RELAUNCH_GAP_MS);
    expect(status(id)).toBe("stopped");
  });

  it("refuses without a conversation id: the launch would open a new conversation", () => {
    const id = useTerminalsStore.getState().add("/repo", "w");
    expect(relaunchSession(id)).toBe(false);
    vi.advanceTimersByTime(RELAUNCH_GAP_MS);
    expect(status(id)).toBe("live");
  });

  it("a session removed in the gap stays removed", async () => {
    const id = useTerminalsStore.getState().add("/repo", "w");
    useTerminalsStore.getState().setAgentSessionId(id, "conv-1");
    relaunchSession(id);
    await useTerminalsStore.getState().close(id);
    vi.advanceTimersByTime(RELAUNCH_GAP_MS);
    expect(status(id)).toBeUndefined();
  });
});
