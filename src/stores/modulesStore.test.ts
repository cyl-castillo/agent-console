import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/// The store reads localStorage at import time; give the module a fresh stub
/// and a fresh import per test so each case starts from its own stored state.
/// An install that existed before the core profile: it has left a trace.
const EXISTING = { "agent-console:theme": "dark" };

function stubStorage(initial: Record<string, string> = {}, existing = true) {
  const data = new Map(Object.entries(existing ? { ...EXISTING, ...initial } : initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  });
  return data;
}

async function freshStore() {
  vi.resetModules();
  return await import("./modulesStore");
}

beforeEach(() => {
  stubStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("modules store", () => {
  it("defaults to everything enabled except experimental modules", async () => {
    const { useModulesStore, isTabEnabled } = await freshStore();
    expect(useModulesStore.getState().disabled).toEqual(["watch", "assistant"]);
    expect(isTabEnabled("watch")).toBe(false);
    expect(useModulesStore.getState().isEnabled("notes")).toBe(true);
    expect(isTabEnabled("jira")).toBe(true);
    // Groupless tabs belong to no module and are always on.
    expect(isTabEnabled("transfer")).toBe(true);
  });

  it("toggling a module persists the disabled set and gates its tabs", async () => {
    const data = stubStorage();
    const { useModulesStore, isTabEnabled } = await freshStore();
    useModulesStore.getState().setEnabled("tasks", false);
    expect(isTabEnabled("jira")).toBe(false);
    expect(isTabEnabled("agenda")).toBe(false);
    expect(isTabEnabled("notes")).toBe(true);
    expect(JSON.parse(data.get("agent-console.modules.v1")!)).toEqual(["tasks"]);
    expect(useModulesStore.getState().disabled).toEqual(["watch", "assistant", "tasks"]);
    useModulesStore.getState().setEnabled("tasks", true);
    expect(isTabEnabled("jira")).toBe(true);
    expect(JSON.parse(data.get("agent-console.modules.v1")!)).toEqual([]);
  });

  it("trust is locked on — setEnabled(false) is a no-op", async () => {
    const { useModulesStore, isTabEnabled } = await freshStore();
    useModulesStore.getState().setEnabled("trust", false);
    expect(useModulesStore.getState().isEnabled("trust")).toBe(true);
    expect(isTabEnabled("permissions")).toBe(true);
    expect(isTabEnabled("vault")).toBe(true);
  });

  it("ignores unknown and locked keys found in storage", async () => {
    stubStorage({
      "agent-console.modules.v1": JSON.stringify(["trust", "gone-module", "room"]),
    });
    const { useModulesStore } = await freshStore();
    expect(useModulesStore.getState().disabled).toEqual(["room", "watch", "assistant"]);
  });

  it("an experimental module is born off, opts in, and stays in after a reload", async () => {
    const data = stubStorage();
    let store = await freshStore();
    expect(store.isTabEnabled("watch")).toBe(false);
    store.useModulesStore.getState().setEnabled("watch", true);
    expect(store.isTabEnabled("watch")).toBe(true);
    expect(JSON.parse(data.get("agent-console.modules.optin.v1")!)).toEqual(["watch"]);
    // The off-list never learns about experimental modules.
    expect(data.get("agent-console.modules.v1")).toBeUndefined();
    store = await freshStore();
    expect(store.isTabEnabled("watch")).toBe(true);
    store.useModulesStore.getState().setEnabled("watch", false);
    expect(store.isTabEnabled("watch")).toBe(false);
    expect(JSON.parse(data.get("agent-console.modules.optin.v1")!)).toEqual([]);
    // A non-experimental key in the opt-in list is ignored.
    data.set("agent-console.modules.optin.v1", JSON.stringify(["room", "nope"]));
    store = await freshStore();
    expect(store.useModulesStore.getState().disabled).toEqual(["watch", "assistant"]);
  });

  it("survives corrupt storage and a missing localStorage", async () => {
    stubStorage({ "agent-console.modules.v1": "not json{" });
    let store = await freshStore();
    expect(store.useModulesStore.getState().disabled).toEqual(["watch", "assistant"]);
    vi.unstubAllGlobals(); // node env: bare localStorage access now throws
    store = await freshStore();
    expect(store.useModulesStore.getState().disabled).toEqual(["watch", "assistant"]);
    expect(() => store.useModulesStore.getState().setEnabled("room", false)).not.toThrow();
  });

  it("a new install starts with the core, Context and Add-ons; the rest is one switch away", async () => {
    const data = stubStorage({}, false);
    let store = await freshStore();
    expect(store.useModulesStore.getState().profile).toBe("core");
    expect(data.get("agent-console.modules.profile.v1")).toBe("core");
    const on = ["turns", "proof", "permissions", "vault", "context", "plugins", "mcp"] as const;
    const off = ["jira", "agenda", "teams", "notes", "skills", "roundtable", "jobs", "schedule"];
    for (const t of on) expect(store.isTabEnabled(t), t).toBe(true);
    for (const t of off) expect(store.isTabEnabled(t as never), t).toBe(false);
    expect(store.isTabEnabled("watch")).toBe(false);
    // Groupless tabs stay reachable.
    expect(store.isTabEnabled("transfer")).toBe(true);
    // Switching one on is remembered, and so is the profile: the keys written
    // since do not turn this install into an "existing" one.
    store.useModulesStore.getState().setEnabled("notes", true);
    store = await freshStore();
    expect(store.useModulesStore.getState().profile).toBe("core");
    expect(store.isTabEnabled("notes")).toBe(true);
    expect(store.isTabEnabled("teams")).toBe(false);
    // A module that is on in the core profile still switches off, and stays off.
    store.useModulesStore.getState().setEnabled("context", false);
    store = await freshStore();
    expect(store.isTabEnabled("context")).toBe(false);
    expect(store.isTabEnabled("notes")).toBe(true);
  });

  it("an install that was already in use keeps everything it had", async () => {
    const data = stubStorage({ "agent-console.modules.v1": JSON.stringify(["teams"]) });
    const store = await freshStore();
    expect(store.useModulesStore.getState().profile).toBe("full");
    expect(data.get("agent-console.modules.profile.v1")).toBe("full");
    expect(store.useModulesStore.getState().disabled).toEqual(["teams", "watch", "assistant"]);
    expect(store.defaultDisabled("full")).toEqual(["watch", "assistant"]);
  });

  it("firstEnabledTab walks the strip order and skips disabled groups", async () => {
    const { useModulesStore, firstEnabledTab } = await freshStore();
    expect(firstEnabledTab()).toBe("jira"); // tasks is the first group
    useModulesStore.getState().setEnabled("tasks", false);
    expect(firstEnabledTab()).toBe("teams");
    useModulesStore.getState().setEnabled("teams", false);
    expect(firstEnabledTab()).toBe("notes");
  });
});
