import { pickFolder } from "../ipc/tauri";
import { confirmDialog } from "../stores/confirmStore";
import { useSessionStore } from "../stores/sessionStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import type { RecentProject } from "../types/domain";

/// "3 h ago" for the list; the exact time is not what is being chosen.
export function openedAgo(ms: number, now: number): string {
  const min = Math.floor(Math.max(0, now - ms) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} d ago`;
}

export function matchProjects(recent: RecentProject[], query: string): RecentProject[] {
  const q = query.trim().toLowerCase();
  if (!q) return recent;
  return recent.filter((r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q));
}

/// Sessions with a running terminal in the open project. Leaving the project
/// ends their processes (one project is open at a time), so a person is asked
/// before that happens.
export function liveSessionCount(): number {
  return useTerminalsStore.getState().sessions.filter((s) => s.status === "live").length;
}

function leaveMessage(live: number): string {
  const what = live === 1 ? "1 live session" : `${live} live sessions`;
  const they = live === 1 ? "It is saved and can be resumed" : "They are saved and can be resumed";
  return `${what} in this project will stop: an agent in the middle of a turn is interrupted. ${they} when you come back.`;
}

/// Save the sessions and ask before stopping live ones. False = stay.
async function leaveCurrent(confirmLabel: string): Promise<boolean> {
  const live = liveSessionCount();
  if (live > 0) {
    const ok = await confirmDialog({
      title: "Leave this project?",
      message: leaveMessage(live),
      confirmLabel,
      cancelLabel: "Stay here",
    });
    if (!ok) return false;
  }
  // Bounded like the window close: a wedged write must not trap the person
  // in the project; the periodic persist already covers the last seconds.
  await Promise.race([
    useTerminalsStore
      .getState()
      .persist()
      .catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  return true;
}

/// Go from the open project to `path`. Same route as Close followed by a
/// pick in the start screen (the only one the bootstrap is built for): if
/// the folder cannot be opened, the start screen shows why. Returns whether
/// the switch was started.
export async function switchProject(path: string): Promise<boolean> {
  const { project, closeProject, openProject } = useSessionStore.getState();
  if (project?.root === path) return false;
  if (project && !(await leaveCurrent("Stop and switch"))) return false;
  if (project) closeProject();
  await openProject(path);
  return true;
}

/// "Open folder…" from the switcher: the native folder dialog, then a switch.
export async function switchToPickedFolder(): Promise<boolean> {
  const path = await pickFolder();
  if (!path) return false;
  return switchProject(path);
}

/// "Close project": back to the start screen.
export async function closeCurrentProject(): Promise<boolean> {
  if (!(await leaveCurrent("Stop and close"))) return false;
  useSessionStore.getState().closeProject();
  return true;
}
