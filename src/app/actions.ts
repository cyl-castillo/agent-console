// Shell actions shared by the top bar, the empty states, the palette's window
// events and voice commands. They read the stores at call time so a listener
// registered once stays correct across project switches.
import { useSessionStore } from "../stores/sessionStore";
import { useToastStore } from "../stores/toastStore";
import { useShellStore } from "../stores/shellStore";
import { copyText } from "../lib/clipboard";

/// "New session" from anywhere that is not the "+" itself: the same chooser,
/// so the agent, model, folder and worktree are always a choice and Enter is
/// "what I used last". Starts nothing by itself.
export function newSession(): void {
  if (!useSessionStore.getState().project) return;
  useShellStore.getState().openChooser();
}

export function copyProjectPath(): void {
  const project = useSessionStore.getState().project;
  if (!project) return;
  const show = useToastStore.getState().show;
  copyText(project.root)
    .then(() => show("Project path copied", "success"))
    .catch(() => show("Could not copy project path", "error"));
}
