import { beforeEach, describe, expect, it } from "vitest";

// localStorage stand-in: the store persists on every change.
const mem = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
});

import {
  chatFolded,
  COLUMN_DEFAULTS,
  COLUMN_LIMITS,
  loadShellState,
  useShellStore,
} from "./shellStore";

describe("shellStore column widths", () => {
  beforeEach(() => {
    mem.clear();
    useShellStore.getState().setWidth("list", null);
    useShellStore.getState().setWidth("inspector", null);
  });

  it("defaults, clamps to the column's limits and persists", () => {
    const s = useShellStore.getState();
    expect(s.listWidth).toBe(COLUMN_DEFAULTS.list);
    expect(s.inspectorWidth).toBe(COLUMN_DEFAULTS.inspector);
    s.setWidth("list", 10_000);
    expect(useShellStore.getState().listWidth).toBe(COLUMN_LIMITS.list[1]);
    s.setWidth("inspector", 1);
    expect(useShellStore.getState().inspectorWidth).toBe(COLUMN_LIMITS.inspector[0]);
    s.setWidth("list", 301.4);
    expect(useShellStore.getState().listWidth).toBe(301);
    const persisted = JSON.parse(mem.get("agent-console:shell-v2") ?? "{}");
    expect(persisted.listWidth).toBe(301);
    expect(persisted.inspectorWidth).toBe(COLUMN_LIMITS.inspector[0]);
  });

  it("null resets to the default (double-click on the handle)", () => {
    useShellStore.getState().setWidth("inspector", 500);
    useShellStore.getState().setWidth("inspector", null);
    expect(useShellStore.getState().inspectorWidth).toBe(COLUMN_DEFAULTS.inspector);
  });
});

describe("chatFolded", () => {
  const base = { chatCollapsed: true, focus: false, drawerOpen: true };

  it("folds the chat when a running terminal takes the stage", () => {
    expect(chatFolded(base, true)).toBe(true);
  });

  it("keeps the chat when the active session is stopped or none is selected", () => {
    expect(chatFolded(base, false)).toBe(false);
  });

  it("keeps the chat when the terminal drawer is hidden", () => {
    expect(chatFolded({ ...base, drawerOpen: false }, true)).toBe(false);
  });

  it("never folds a chat the person asked to see", () => {
    expect(chatFolded({ ...base, chatCollapsed: false }, true)).toBe(false);
  });

  it("focus mode is the terminal alone", () => {
    expect(chatFolded({ ...base, chatCollapsed: false, focus: true }, false)).toBe(true);
  });
});

describe("shellStore console first", () => {
  const KEY = "agent-console:shell-v2";
  beforeEach(() => mem.clear());

  it("a fresh install opens on the terminal, the chat folded", () => {
    expect(loadShellState().chatCollapsed).toBe(true);
  });

  it("a state saved before the default existed takes it once", () => {
    mem.set(KEY, JSON.stringify({ destination: "sessions", chatCollapsed: false }));
    expect(loadShellState().chatCollapsed).toBe(true);
    expect(loadShellState().destination).toBe("sessions");
  });

  it("after that, the person's own choice is kept", () => {
    useShellStore.setState({ chatCollapsed: true });
    useShellStore.getState().toggleChat();
    expect(JSON.parse(mem.get(KEY)!)).toMatchObject({ chatCollapsed: false, consoleFirst: true });
    expect(loadShellState().chatCollapsed).toBe(false);
    useShellStore.getState().toggleChat();
    expect(loadShellState().chatCollapsed).toBe(true);
  });

  it("the right column starts on the project's threads and keeps the person's pick", () => {
    mem.delete(KEY);
    expect(loadShellState().rightPanel).toBe("threads");
    useShellStore.getState().setRightPanel("detail");
    expect(loadShellState().rightPanel).toBe("detail");
    useShellStore.getState().setRightPanel("threads");
    expect(loadShellState().rightPanel).toBe("threads");
  });

  it("picking a turn brings its detail up", () => {
    useShellStore.setState({ rightPanel: "threads", selectedTurnId: null });
    useShellStore.getState().selectTurn("turn-1");
    expect(useShellStore.getState().rightPanel).toBe("detail");
    useShellStore.getState().setRightPanel("threads");
    useShellStore.getState().selectTurn(null);
    expect(useShellStore.getState().rightPanel).toBe("threads");
  });
});
