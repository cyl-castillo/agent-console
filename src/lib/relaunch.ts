import { useTerminalsStore } from "../stores/terminalsStore";

/// How long the stopped state is held before resuming (ms): long enough for
/// React to unmount the session's Terminal, whose cleanup kills the PTY.
export const RELAUNCH_GAP_MS = 120;

/// Stop a live session's process and start it again with the session's
/// current model, mode and effort. The conversation is resumed by id, exactly
/// as the Resume button does; the scrollback is kept. The caller makes sure
/// no turn is running — this kills the agent process. Refused without a
/// conversation id: the launch would open a new conversation instead.
export function relaunchSession(id: string): boolean {
  const store = useTerminalsStore.getState();
  const s = store.sessions.find((t) => t.id === id);
  if (!s || s.status !== "live" || !s.agentSessionId) return false;
  store.markStopped(id);
  setTimeout(() => {
    const now = useTerminalsStore.getState();
    // Removed or resumed by hand in the gap: leave it as the human left it.
    if (now.sessions.find((t) => t.id === id)?.status === "stopped") now.resume(id);
  }, RELAUNCH_GAP_MS);
  return true;
}
