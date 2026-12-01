import { beforeEach, describe, expect, it, vi } from "vitest";

// The handler reaches the palette and git stores; neither needs a backend to
// answer "was this key taken".
vi.mock("../ipc/tauri", () => ({
  ipc: new Proxy({}, { get: () => () => Promise.resolve(null) }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { shortcutHandler, type ShortcutEvent } from "../hooks/useKeyboardShortcuts";
import { useShellStore } from "../stores/shellStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { SHORTCUT_GROUPS } from "./shortcuts";

const fired: string[] = [];
vi.stubGlobal("window", {
  dispatchEvent: (e: Event) => {
    fired.push(e.type);
    return true;
  },
});

const session = (id: string) =>
  ({ id, name: id, status: "live" }) as ReturnType<
    typeof useTerminalsStore.getState
  >["sessions"][number];

/// "Ctrl+Shift+F" → the event the browser would deliver.
function press(keys: string, target: EventTarget | null = null) {
  const parts = keys.split("+");
  const key = parts[parts.length - 1];
  let prevented = false;
  const e: ShortcutEvent = {
    key: key.length === 1 ? key.toLowerCase() : key,
    ctrlKey: parts.includes("Ctrl"),
    metaKey: false,
    shiftKey: parts.includes("Shift"),
    target,
    preventDefault: () => (prevented = true),
  };
  const setTab = vi.fn();
  shortcutHandler(setTab)(e);
  return { prevented, setTab };
}

const inside = (selector: string, tagName = "DIV") =>
  ({ tagName, closest: (s: string) => (s === selector ? {} : null) }) as unknown as EventTarget;

const globalRows = SHORTCUT_GROUPS.flatMap((g) => g.rows).filter((r) => r.global);

beforeEach(() => {
  fired.length = 0;
  useTerminalsStore.setState({ sessions: [session("a"), session("b")], activeId: "a" });
  useShellStore.setState({ destination: "inbox", chooserOpen: false });
});

describe("the shortcuts dialog and the handler say the same thing", () => {
  it.each(globalRows.map((r) => r.keys))("%s is bound", (keys) => {
    expect(press(keys).prevented).toBe(true);
  });

  it("no key is bound without a row in the dialog", () => {
    const listed = new Set(globalRows.map((r) => r.keys.split("+").pop()!.toLowerCase()));
    const candidates = [
      ..."abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./",
      "Tab",
      "Enter",
      "Escape",
      " ",
    ];
    const unlisted = candidates.filter(
      (key) =>
        !listed.has(key.toLowerCase()) &&
        (press(`Ctrl+${key}`).prevented || press(`Ctrl+Shift+${key}`).prevented),
    );
    expect(unlisted).toEqual([]);
  });

  it("the dialog names each key once per group", () => {
    for (const g of SHORTCUT_GROUPS) {
      const keys = g.rows.map((r) => r.keys);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("shortcuts work from every destination", () => {
  it.each([
    ["Ctrl+1", "terminal"],
    ["Ctrl+2", "changes"],
    ["Ctrl+3", "preview"],
  ])("%s opens the tab and brings Sessions up", (keys, tab) => {
    for (const destination of ["inbox", "proof", "settings", "work"] as const) {
      useShellStore.setState({ destination });
      const { setTab } = press(keys);
      expect(setTab).toHaveBeenCalledWith(tab);
      expect(useShellStore.getState().destination).toBe("sessions");
    }
  });

  it("cycling to another live session brings Sessions up", () => {
    press("Ctrl+]");
    expect(useTerminalsStore.getState().activeId).toBe("b");
    expect(useShellStore.getState().destination).toBe("sessions");
  });

  it("Ctrl+K asks for the prompt, and leaves kill-line to the terminal", () => {
    expect(press("Ctrl+K").prevented).toBe(true);
    expect(fired).toEqual(["ac:toggle-composer"]);
    fired.length = 0;
    expect(press("Ctrl+K", inside(".terminal-host")).prevented).toBe(false);
    expect(fired).toEqual([]);
    // From another field it still works: that is what Ctrl+E cannot do.
    expect(press("Ctrl+K", inside("form", "TEXTAREA")).prevented).toBe(true);
    expect(press("Ctrl+E", inside("form", "TEXTAREA")).prevented).toBe(false);
  });

  it("Ctrl+T asks for the chooser and starts nothing", () => {
    press("Ctrl+T");
    expect(fired).toEqual(["ac:new-session-chooser"]);
    expect(useTerminalsStore.getState().sessions).toHaveLength(2);
  });
});
