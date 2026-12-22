import { create } from "zustand";
import { isTabEnabled, useModulesStore } from "./modulesStore";
import { useWorkbenchStore } from "./workbenchStore";
import {
  destinationForTab,
  firstTabOf,
  destinationDef,
  type Destination,
} from "../app/v2/destinations";
import type { WorkbenchTab } from "../lib/workbenchTabs";

const KEY = "agent-console:shell-v2";

interface ShellState {
  destination: Destination;
  /// Last tab opened inside each destination, so going back lands where you left.
  lastTab: Partial<Record<Destination, WorkbenchTab>>;
  /// Whether the list pane (second column) is open.
  listOpen: boolean;
  /// Whether the terminal drawer under the conversation is open. Open by
  /// default (2026-10-19, Carlos): the CLI is where trust, login, approvals
  /// and the agent's words happen today; the rendered chat is the companion.
  drawerOpen: boolean;
  /// Drawer height as a percentage of the Sessions centre (DRAWER_LIMITS).
  drawerPct: number;
  /// Hide the rendered conversation so the terminal takes the whole centre.
  chatCollapsed: boolean;
  setDrawerPct: (pct: number | null) => void;
  toggleChat: () => void;
  /// Column widths in px (list pane, inspector), drag-resizable, persisted.
  listWidth: number;
  inspectorWidth: number;
  setWidth: (col: "list" | "inspector", px: number | null) => void;
  /// The Stopped group of the session list: true/false once the human has
  /// folded or unfolded it, null while the list decides (folded when it is
  /// long and something is live). Persisted.
  stoppedOpen: boolean | null;
  setStoppedOpen: (open: boolean) => void;
  /// Focus mode: the terminal alone — rail, list, inspector, top bar and
  /// chat out of the way. Session-only: the app always starts in full view.
  focus: boolean;
  toggleFocus: () => void;
  /// The new-session chooser (the "+" and Ctrl+T open the same one); not persisted.
  chooserOpen: boolean;
  setChooserOpen: (v: boolean) => void;
  /// Every "new session" entry (the "+", Ctrl+T, the palette, the Inbox and
  /// the empty states) lands here: Sessions up, the list pane showing, the
  /// chooser open. Enter in it starts with the agent and model used last.
  openChooser: () => void;
  /// The project switcher at the head of the list pane; not persisted.
  projectSwitcherOpen: boolean;
  setProjectSwitcherOpen: (v: boolean) => void;
  /// Sessions up, the list pane showing, the switcher open. It only opens
  /// the list: which project to go to is picked by a person in it.
  openProjectSwitcher: () => void;
  /// Someone asked for the session list's filter (the palette, an agent):
  /// the list focuses it and clears the flag. Not persisted.
  sessionFilterAsked: boolean;
  /// Sessions up, the list pane showing, the filter asked for.
  askSessionFilter: () => void;
  clearSessionFilterAsk: () => void;
  /// What the right column shows under Sessions: the project's threads
  /// (sessions and team jobs at a glance) or the detail of what is selected
  /// in the centre (a turn, or a file while Changes is up). Persisted.
  rightPanel: RightPanel;
  setRightPanel: (p: RightPanel) => void;
  /// Turn selected in the ledger minimap (Proof destination); not persisted.
  selectedTurnId: string | null;
  selectTurn: (id: string | null) => void;
  goTo: (d: Destination) => void;
  toggleList: () => void;
  toggleDrawer: () => void;
}

export type RightPanel = "threads" | "detail";

/// Whether the chat is folded away right now. "Console first" is a
/// preference for when there is a terminal to look at: with the active
/// session stopped (every session, right after the app opens), none
/// selected, or the drawer hidden, the terminal has nothing to show and the
/// conversation keeps the centre — otherwise the centre is an empty pane and
/// the sessions read as not loaded. Focus mode is the terminal alone, always.
export function chatFolded(
  s: Pick<ShellState, "chatCollapsed" | "focus" | "drawerOpen">,
  terminalLive: boolean,
): boolean {
  if (s.focus) return true;
  return s.chatCollapsed && s.drawerOpen && terminalLive;
}

export const COLUMN_DEFAULTS = { list: 288, inspector: 360 } as const;
export const DRAWER_DEFAULT_PCT = 60;
export const DRAWER_LIMITS = [25, 90] as const;
export const COLUMN_LIMITS = { list: [200, 420], inspector: [280, 560] } as const;

type Persisted = Pick<
  ShellState,
  | "destination"
  | "lastTab"
  | "listOpen"
  | "drawerOpen"
  | "drawerPct"
  | "chatCollapsed"
  | "listWidth"
  | "inspectorWidth"
  | "stoppedOpen"
  | "rightPanel"
>;

/// Exported for tests: what the shell starts from, given what was saved.
export function loadShellState(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ShellState> & { consoleFirst?: boolean };
      return {
        destination: p.destination ?? "inbox",
        lastTab: p.lastTab ?? {},
        listOpen: p.listOpen ?? true,
        drawerOpen: p.drawerOpen ?? true,
        drawerPct: p.drawerPct ?? DRAWER_DEFAULT_PCT,
        // Console first: the terminal is the stage and the chat is one click
        // away. A state saved before that default existed carries no marker
        // and takes it once; after that the person's own choice is kept.
        chatCollapsed: p.consoleFirst === true ? (p.chatCollapsed ?? true) : true,
        listWidth: p.listWidth ?? COLUMN_DEFAULTS.list,
        inspectorWidth: p.inspectorWidth ?? COLUMN_DEFAULTS.inspector,
        stoppedOpen: typeof p.stoppedOpen === "boolean" ? p.stoppedOpen : null,
        rightPanel: p.rightPanel === "detail" ? "detail" : "threads",
      };
    }
  } catch {
    /* ignore */
  }
  return {
    destination: "inbox",
    lastTab: {},
    listOpen: true,
    drawerOpen: true,
    drawerPct: DRAWER_DEFAULT_PCT,
    chatCollapsed: true,
    listWidth: COLUMN_DEFAULTS.list,
    inspectorWidth: COLUMN_DEFAULTS.inspector,
    stoppedOpen: null,
    rightPanel: "threads",
  };
}

function save(s: Persisted) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, consoleFirst: true }));
  } catch {
    /* ignore */
  }
}

/// Where the v2 shell is. The workbench tab stays the routing currency: picking
/// a destination opens its last (or first enabled) tab, and a tab opened by
/// the palette or a deep link pulls the shell to that tab's destination.
export const useShellStore = create<ShellState>((set, get) => ({
  ...loadShellState(),
  selectedTurnId: null,
  // Picking a turn is asking for its detail: the right column shows it.
  selectTurn: (selectedTurnId) => {
    if (selectedTurnId === null || get().rightPanel === "detail") {
      set({ selectedTurnId });
      return;
    }
    set({ selectedTurnId, rightPanel: "detail" });
    save(get());
  },
  setRightPanel: (rightPanel) => {
    set({ rightPanel });
    save(get());
  },
  chooserOpen: false,
  setChooserOpen: (chooserOpen) => set({ chooserOpen }),
  openChooser: () => {
    // The chooser lives in the list pane: a closed pane or focus mode would
    // open it where nobody can see it.
    set({ destination: "sessions", listOpen: true, focus: false, chooserOpen: true });
    save(get());
  },
  projectSwitcherOpen: false,
  setProjectSwitcherOpen: (projectSwitcherOpen) => set({ projectSwitcherOpen }),
  openProjectSwitcher: () => {
    // Like the chooser, the switcher lives in the list pane.
    set({ destination: "sessions", listOpen: true, focus: false, projectSwitcherOpen: true });
    save(get());
  },
  sessionFilterAsked: false,
  askSessionFilter: () => {
    // Like the chooser, the filter lives in the list pane.
    set({ destination: "sessions", listOpen: true, focus: false, sessionFilterAsked: true });
    save(get());
  },
  clearSessionFilterAsk: () => set({ sessionFilterAsked: false }),
  focus: false,
  toggleFocus: () => {
    const entering = !get().focus;
    // Focus is about the terminal: land in Sessions with the drawer open.
    set((s) => ({
      focus: entering,
      destination: entering ? "sessions" : s.destination,
      drawerOpen: entering ? true : s.drawerOpen,
    }));
    save(get());
  },
  goTo: (destination) => {
    const def = destinationDef(destination);
    if (def.sections.length > 0) {
      const remembered = get().lastTab[destination];
      const tab =
        remembered && isTabEnabled(remembered)
          ? remembered
          : (def.sections.flatMap((s) => s.tabs).find(isTabEnabled) ?? firstTabOf(destination));
      if (tab) useWorkbenchStore.getState().setTab(tab);
    }
    set({ destination });
    save(get());
  },
  toggleList: () => {
    set((s) => ({ listOpen: !s.listOpen }));
    save(get());
  },
  toggleDrawer: () => {
    set((s) => ({ drawerOpen: !s.drawerOpen }));
    save(get());
  },
  setDrawerPct: (pct) => {
    const [min, max] = DRAWER_LIMITS;
    const v = pct === null ? DRAWER_DEFAULT_PCT : Math.max(min, Math.min(max, Math.round(pct)));
    set({ drawerPct: v });
    save(get());
  },
  toggleChat: () => {
    // Hiding the chat means the terminal is the stage: make sure it shows.
    set((s) => ({
      chatCollapsed: !s.chatCollapsed,
      drawerOpen: s.chatCollapsed ? s.drawerOpen : true,
    }));
    save(get());
  },
  setStoppedOpen: (stoppedOpen) => {
    set({ stoppedOpen });
    save(get());
  },
  setWidth: (col, px) => {
    const [min, max] = COLUMN_LIMITS[col];
    const w = px === null ? COLUMN_DEFAULTS[col] : Math.max(min, Math.min(max, Math.round(px)));
    set(col === "list" ? { listWidth: w } : { inspectorWidth: w });
    save(get());
  },
}));

/// A destination whose panels are all switched off has nothing to show: the
/// rail leaves it out (Work, on a new install) and the shell never rests there.
export function destinationVisible(d: Destination): boolean {
  const { sections } = destinationDef(d);
  return sections.length === 0 || sections.some((s) => s.tabs.some(isTabEnabled));
}

/// Keep destination ↔ tab coherent when the tab changes from outside (palette,
/// Getting Started deep links, onOpenRoom).
export function attachShellListeners(): () => void {
  const follow = (tab: WorkbenchTab) => {
    const dest = destinationForTab(tab);
    const st = useShellStore.getState();
    const lastTab = { ...st.lastTab, [dest]: tab };
    useShellStore.setState({ destination: dest, lastTab });
    save({ ...st, destination: dest, lastTab });
  };
  const unsub = useWorkbenchStore.subscribe((s, prev) => {
    if (s.tab !== prev.tab) follow(s.tab);
  });
  // A deep link to the tab already selected still has to pull the shell to
  // its destination (e.g. "Open Turns" from the Inbox with Turns remembered).
  const onOpen = (e: Event) => {
    const tab = (e as CustomEvent<WorkbenchTab>).detail;
    if (tab && isTabEnabled(tab)) follow(tab);
  };
  window.addEventListener("ac:open-workbench-tab", onOpen);
  // The last module of the destination on screen was switched off (or it was
  // remembered from before): fall back to the Inbox instead of an empty pane.
  const leaveEmpty = () => {
    if (!destinationVisible(useShellStore.getState().destination))
      useShellStore.getState().goTo("inbox");
  };
  leaveEmpty();
  const unsubModules = useModulesStore.subscribe(leaveEmpty);
  return () => {
    unsub();
    unsubModules();
    window.removeEventListener("ac:open-workbench-tab", onOpen);
  };
}
