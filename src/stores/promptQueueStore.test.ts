import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queueFor, usePromptQueueStore } from "./promptQueueStore";

describe("promptQueueStore (Ctrl+Enter = queue for later)", () => {
  beforeEach(() => usePromptQueueStore.setState({ bySession: {}, drafts: {} }));

  it("keeps order per session and hands prompts out one at a time", () => {
    const s = usePromptQueueStore.getState();
    s.enqueue("a", "first");
    s.enqueue("a", "second");
    s.enqueue("b", "other");
    expect(queueFor(usePromptQueueStore.getState().bySession, "a").map((q) => q.text)).toEqual([
      "first",
      "second",
    ]);
    expect(usePromptQueueStore.getState().shift("a")?.text).toBe("first");
    expect(queueFor(usePromptQueueStore.getState().bySession, "a").map((q) => q.text)).toEqual([
      "second",
    ]);
    expect(queueFor(usePromptQueueStore.getState().bySession, "b")).toHaveLength(1);
    expect(usePromptQueueStore.getState().shift("none")).toBeUndefined();
  });

  it("removes a single item and clears a session", () => {
    const s = usePromptQueueStore.getState();
    const x = s.enqueue("a", "x");
    s.enqueue("a", "y");
    usePromptQueueStore.getState().remove("a", x.id);
    expect(queueFor(usePromptQueueStore.getState().bySession, "a").map((q) => q.text)).toEqual([
      "y",
    ]);
    usePromptQueueStore.getState().clear("a");
    expect(queueFor(usePromptQueueStore.getState().bySession, "a")).toEqual([]);
    expect(queueFor({}, undefined)).toEqual([]);
  });

  it("keeps a draft per session", () => {
    const s = usePromptQueueStore.getState();
    s.setDraft("a", "for claude");
    s.setDraft("b", "for codex");
    expect(usePromptQueueStore.getState().drafts).toEqual({ a: "for claude", b: "for codex" });
  });
});

describe("the queue survives a restart, held", () => {
  const stub = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    return data;
  };
  const fresh = async () => {
    vi.resetModules();
    return await import("./promptQueueStore");
  };
  afterEach(() => vi.unstubAllGlobals());

  it("writes the queue on every change, and never the draft or the echoes", async () => {
    const data = stub();
    const { usePromptQueueStore: store, QUEUE_KEY } = await fresh();
    const a = store.getState().enqueue("a", "one");
    store.getState().enqueue("a", "two");
    store.getState().setDraft("a", "a draft");
    store.getState().markSent("a", "sent", 1);
    const saved = JSON.parse(data.get(QUEUE_KEY)!);
    expect(saved).toEqual({
      a: [{ id: a.id, text: "one", ts: a.ts }, expect.objectContaining({ text: "two" })],
    });
    expect(data.get(QUEUE_KEY)).not.toContain("a draft");
    store.getState().remove("a", a.id);
    expect(JSON.parse(data.get(QUEUE_KEY)!).a).toHaveLength(1);
    store.getState().forget("a");
    expect(JSON.parse(data.get(QUEUE_KEY)!)).toEqual({});
  });

  it("comes back held, drops what is too old or malformed, and releases on request", async () => {
    const now = Date.now();
    const { QUEUE_KEY, QUEUE_MAX_AGE_MS } = await fresh();
    const data = stub({
      [QUEUE_KEY]: JSON.stringify({
        a: [
          { id: "1", text: "recent", ts: now - 1000 },
          { id: "2", text: "stale", ts: now - QUEUE_MAX_AGE_MS - 1 },
          { id: 3, text: "bad id", ts: now },
          "nonsense",
        ],
        b: "not a list",
      }),
    });
    const { usePromptQueueStore: store, queueFor: q } = await fresh();
    expect(q(store.getState().bySession, "a")).toEqual([
      { id: "1", text: "recent", ts: now - 1000, held: true },
    ]);
    expect(q(store.getState().bySession, "b")).toEqual([]);
    store.getState().release("a");
    expect(q(store.getState().bySession, "a")[0].held).toBeUndefined();
    // A prompt queued in this sitting is not held.
    expect(store.getState().enqueue("a", "now").held).toBeUndefined();
    expect(JSON.parse(data.get(QUEUE_KEY)!).a).toHaveLength(2);
  });

  it("starts empty on corrupt storage or none", async () => {
    stub({ "agent-console:prompt-queue": "{not json" });
    expect((await fresh()).usePromptQueueStore.getState().bySession).toEqual({});
    vi.unstubAllGlobals();
    const { usePromptQueueStore: store } = await fresh();
    expect(store.getState().bySession).toEqual({});
    expect(() => store.getState().enqueue("a", "x")).not.toThrow();
  });
});
