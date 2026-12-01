import { useEffect } from "react";

import { useChangesStore } from "../stores/changesStore";
import { usePaletteStore } from "../stores/paletteStore";
import { useShellStore } from "../stores/shellStore";
import { useTerminalsStore } from "../stores/terminalsStore";

import type { CenterTab } from "../stores/uiStore";
import { confirmDialog } from "../stores/confirmStore";

interface Args {
  setTab: (tab: CenterTab) => void;
}

/// What the handler reads from a key event — a KeyboardEvent in the app, a
/// plain object in the test that keeps the shortcuts modal honest.
export interface ShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  preventDefault: () => void;
}

/// Global keyboard shortcuts. Most fire CustomEvents so the relevant component
/// (Terminal, the conversation) decides what to do — keeps coupling minimal.
/// Every binding here has a row in `src/lib/shortcuts.ts` (what Ctrl+/ shows);
/// `shortcuts.test.ts` fails when the two differ.
export function useKeyboardShortcuts({ setTab }: Args) {
  useEffect(() => {
    const handler = shortcutHandler(setTab);
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [setTab]);
}

export function shortcutHandler(setTab: (tab: CenterTab) => void): (e: ShortcutEvent) => void {
  // The three centre tabs and the session being cycled to live in Sessions:
  // from the Inbox, Proof or Settings the tab alone changes nothing on screen.
  const openTab = (tab: CenterTab) => {
    setTab(tab);
    useShellStore.getState().goTo("sessions");
  };
  const cycleSession = (direction: 1 | -1): boolean => {
    const terminals = useTerminalsStore.getState();
    const live = terminals.sessions.filter((s) => s.status === "live");
    if (live.length === 0) return false;
    const current = live.findIndex((s) => s.id === terminals.activeId);
    const idx = current >= 0 ? current : 0;
    const next = live[(idx + direction + live.length) % live.length];
    terminals.setActive(next.id);
    openTab("terminal");
    return true;
  };

  const closeActiveSession = async () => {
    const terminals = useTerminalsStore.getState();
    const active = terminals.sessions.find((s) => s.id === terminals.activeId);
    if (!active) return;
    if (
      active.status === "live" &&
      !(await confirmDialog({
        title: "Close session",
        message: `Close session "${active.name}"? Process will be killed.`,
        confirmLabel: "Close",
        danger: true,
      }))
    )
      return;
    void terminals.close(active.id);
  };

  return (e: ShortcutEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const target = e.target as HTMLElement | null;
    const inTerminal = !!target?.closest(".terminal-host");
    const inField =
      !!target && !inTerminal && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

    if (e.key === "Tab") {
      if (cycleSession(e.shiftKey ? -1 : 1)) e.preventDefault();
      return;
    }

    switch (e.key) {
      case "p":
      case "P":
        usePaletteStore.getState().openPalette();
        e.preventDefault();
        break;
      case "1":
        openTab("terminal");
        e.preventDefault();
        break;
      case "2":
        openTab("changes");
        e.preventDefault();
        break;
      case "3":
        openTab("preview");
        e.preventDefault();
        break;
      case "b":
      case "B":
        window.dispatchEvent(new CustomEvent("ac:toggle-sidebar"));
        e.preventDefault();
        break;
      case "j":
      case "J":
        // Ctrl+J is line-feed (LF) inside the terminal — leave it to the PTY.
        if (inTerminal) return;
        window.dispatchEvent(new CustomEvent("ac:toggle-right-panel"));
        e.preventDefault();
        break;
      case "t":
      case "T":
        // Ctrl+T is readline transpose-chars inside the terminal — don't steal it.
        if (inTerminal || inField) return;
        // The same chooser the "+" opens (F4): one path to a new session.
        window.dispatchEvent(new CustomEvent("ac:new-session-chooser"));
        e.preventDefault();
        break;
      case "f":
      case "F":
        // Ctrl+Shift+F: focus mode (the terminal alone). Plain Ctrl+F stays
        // the terminal's / page's own search.
        if (!e.shiftKey) return;
        window.dispatchEvent(new CustomEvent("ac:toggle-focus"));
        e.preventDefault();
        break;
      case "e":
      case "E":
        // Ctrl+E is readline end-of-line inside the terminal — don't steal it
        // there; anywhere else it toggles the prompt composer.
        if (inTerminal || inField) return;
        window.dispatchEvent(new CustomEvent("ac:toggle-composer"));
        e.preventDefault();
        break;
      case "`":
        // Ctrl+` — the terminal drawer of the v2 shell (no-op in v1).
        if (inTerminal) return;
        window.dispatchEvent(new CustomEvent("ac:toggle-terminal-drawer"));
        e.preventDefault();
        break;
      case "]":
        // Ctrl+] is a terminal control sequence — leave it to the PTY.
        if (inTerminal) return;
        if (cycleSession(1)) e.preventDefault();
        break;
      case "[":
        // Ctrl+[ is ESC inside the terminal (vim, readline) — never intercept it there.
        if (inTerminal) return;
        if (cycleSession(-1)) e.preventDefault();
        break;
      case "w":
      case "W":
        // Ctrl+W is readline delete-previous-word inside the terminal — don't steal it.
        if (inTerminal || inField) return;
        void closeActiveSession();
        e.preventDefault();
        break;
      case "/":
        window.dispatchEvent(new CustomEvent("ac:open-shortcuts"));
        e.preventDefault();
        break;
      case "k":
      case "K":
        // Ctrl+K is readline kill-line inside the terminal — leave it to the
        // PTY. Anywhere else it puts the cursor in the prompt, the same as
        // Ctrl+E but also from another field.
        if (inTerminal) return;
        window.dispatchEvent(new CustomEvent("ac:toggle-composer"));
        e.preventDefault();
        break;
      case "l":
      case "L":
        // Only intercept when focus is not inside the terminal (so bash's Ctrl+L still works there).
        if (!inTerminal) {
          window.dispatchEvent(new CustomEvent("ac:clear-terminal"));
          e.preventDefault();
        }
        break;
      case "r":
      case "R":
        // Don't preempt browser refresh in dev — only when not in an input field.
        if (inField) return;
        useChangesStore.getState().refresh();
        e.preventDefault();
        break;
    }
  };
}
