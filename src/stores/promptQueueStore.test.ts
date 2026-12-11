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

describe("a prompt never reaches plain storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("queue, draft and echoes stay in memory", () => {
    const written: string[] = [];
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: (k: string, v: string) => void written.push(`${k}=${v}`),
      removeItem: () => {},
    });
    const s = usePromptQueueStore.getState();
    const q = s.enqueue("a", "deploy with token sk-live-123");
    s.setDraft("a", "a draft");
    s.markSent("a", "sent", 1);
    s.remove("a", q.id);
    s.forget("a");
    expect(written).toEqual([]);
  });

  it("forgetting a session leaves nothing of it", () => {
    const s = usePromptQueueStore.getState();
    s.enqueue("a", "x");
    s.setDraft("a", "d");
    s.markSent("a", "sent", 1);
    s.setInterrupted("a", { turnId: "t", at: 1 });
    s.enqueue("b", "keep");
    s.forget("a");
    const st = usePromptQueueStore.getState();
    expect([st.bySession.a, st.drafts.a, st.sent.a, st.interrupted.a]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(queueFor(st.bySession, "b").map((x) => x.text)).toEqual(["keep"]);
  });
});
