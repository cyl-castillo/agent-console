import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({
  ipc: new Proxy({}, { get: () => () => Promise.resolve(null) }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { INTERRUPT_GRACE_MS, UNWITNESSED_GRACE_MS } from "../app/v2/conversation/pendingPrompts";
import { useBudgetStore } from "../stores/budgetStore";
import { queueFor, sentFor, usePromptQueueStore } from "../stores/promptQueueStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import {
  attachPromptQueueDrain,
  drainOnce,
  hasLiveTurn,
  readyToSend,
  type DrainGate,
} from "./promptQueueDrain";
import { SUBMIT_DELAY_MS } from "./termInput";

const typed: { sessionId: string; data: string }[] = [];
vi.stubGlobal("window", {
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  dispatchEvent: (e: Event) => {
    if (e.type === "ac:term-input") typed.push((e as CustomEvent).detail);
    return true;
  },
});

type Session = ReturnType<typeof useTerminalsStore.getState>["sessions"][number];
const session = (id: string, status: "live" | "stopped" = "live") =>
  ({ id, name: id, status }) as Session;
const queue = (id: string) => queueFor(usePromptQueueStore.getState().bySession, id);
const delivered = () => new Promise((r) => setTimeout(r, SUBMIT_DELAY_MS + 30));

beforeEach(() => {
  typed.length = 0;
  usePromptQueueStore.setState({ bySession: {}, drafts: {}, sent: {}, interrupted: {} });
  useBudgetStore.setState({ breached: {} });
  useTerminalsStore.setState({
    projectRoot: "/p",
    ready: true,
    sessions: [session("a"), session("b")],
    activeId: "a",
  });
});

describe("when a queued prompt may go out", () => {
  const open: DrainGate = {
    next: { id: "q", text: "go", ts: 0 },
    live: true,
    booting: false,
    liveTurn: false,
    sent: [],
    budgetPaused: false,
    now: 100_000,
  };

  it("goes out when nothing holds it", () => {
    expect(readyToSend(open)).toBe(true);
  });

  it.each([
    ["the session is not live", { live: false }],
    ["the CLI is still starting", { booting: true }],
    ["a turn is running", { liveTurn: true }],
    ["the budget stopped the session", { budgetPaused: true }],
    ["the last send is not witnessed yet", { sent: [{ text: "x", ts: 100_000 - 1000 }] }],
    ["it came back from a previous run", { next: { id: "q", text: "go", ts: 0, held: true } }],
    ["there is nothing queued", { next: undefined }],
  ] as [string, Partial<DrainGate>][])("waits while %s", (_why, change) => {
    expect(readyToSend({ ...open, ...change })).toBe(false);
  });

  it("an unwitnessed send stops holding after the grace (hooks off)", () => {
    const sent = [{ text: "x", ts: open.now - UNWITNESSED_GRACE_MS - 1 }];
    expect(readyToSend({ ...open, sent })).toBe(true);
  });

  it("an interrupted turn counts as over after the grace, and only that turn", () => {
    const turns = [{ turnId: "t1", endTs: null }];
    expect(hasLiveTurn(turns, undefined, 10_000)).toBe(true);
    expect(hasLiveTurn(turns, { turnId: "t1", at: 9_000 }, 10_000)).toBe(true);
    expect(hasLiveTurn(turns, { turnId: "t1", at: 10_000 - INTERRUPT_GRACE_MS }, 10_000)).toBe(
      false,
    );
    expect(hasLiveTurn(turns, { turnId: "t0", at: 0 }, 10_000)).toBe(true);
    expect(hasLiveTurn([{ turnId: "t1", endTs: 5 }], undefined, 10_000)).toBe(false);
    expect(hasLiveTurn([], undefined, 10_000)).toBe(false);
  });
});

describe("the drain serves every session, not only the one on screen", () => {
  it("sends the background session's prompt to that session", async () => {
    usePromptQueueStore.getState().enqueue("b", "run the tests");
    drainOnce();
    await delivered();
    expect(typed).toEqual([
      { sessionId: "b", data: "run the tests" },
      { sessionId: "b", data: "\r" },
    ]);
    expect(queue("b")).toEqual([]);
    // The send is echoed on its own session, and holds that session's next.
    expect(sentFor(usePromptQueueStore.getState().sent, "b").map((p) => p.text)).toEqual([
      "run the tests",
    ]);
    expect(sentFor(usePromptQueueStore.getState().sent, "a")).toEqual([]);
  });

  it("one at a time per session: the second waits for the first to be witnessed", async () => {
    const q = usePromptQueueStore.getState();
    q.enqueue("a", "first");
    q.enqueue("a", "second");
    drainOnce();
    drainOnce();
    await delivered();
    drainOnce();
    await delivered();
    expect(typed.filter((t) => t.data !== "\r").map((t) => t.data)).toEqual(["first"]);
    expect(queue("a").map((x) => x.text)).toEqual(["second"]);
    // Past the grace with no witness (hooks off) the next one goes.
    drainOnce(Date.now() + UNWITNESSED_GRACE_MS + 1);
    await delivered();
    expect(typed.filter((t) => t.data !== "\r").map((t) => t.data)).toEqual(["first", "second"]);
  });

  it("a stopped session keeps its queue, untouched, until it is live", async () => {
    useTerminalsStore.setState({ sessions: [session("a", "stopped")] });
    usePromptQueueStore.getState().enqueue("a", "later");
    drainOnce();
    await delivered();
    expect(typed).toEqual([]);
    expect(queue("a").map((x) => x.text)).toEqual(["later"]);
    useTerminalsStore.setState({ sessions: [session("a")] });
    drainOnce();
    await delivered();
    expect(queue("a")).toEqual([]);
  });

  it("a breached budget holds the queue", async () => {
    useBudgetStore.setState({ breached: { a: 1 } });
    usePromptQueueStore.getState().enqueue("a", "more");
    drainOnce();
    await delivered();
    expect(typed).toEqual([]);
  });

  it("a prompt restored from a previous run is sent only after the human releases it", async () => {
    usePromptQueueStore.setState({
      bySession: { a: [{ id: "old", text: "from yesterday", ts: Date.now(), held: true }] },
    });
    drainOnce();
    await delivered();
    expect(typed).toEqual([]);
    usePromptQueueStore.getState().release("a");
    drainOnce();
    await delivered();
    expect(typed[0]).toEqual({ sessionId: "a", data: "from yesterday" });
  });

  it("forgets what belonged to a session that was removed", () => {
    const off = attachPromptQueueDrain();
    useBudgetStore.setState({ breached: { b: 1 } }); // keep b's queue from draining
    const q = usePromptQueueStore.getState();
    q.enqueue("b", "x");
    q.setDraft("b", "half a thought");
    useTerminalsStore.setState({ sessions: [session("a")] });
    expect(queue("b")).toEqual([]);
    expect(usePromptQueueStore.getState().drafts.b).toBeUndefined();
    // Closing the project is not removing its sessions: their queues stay.
    q.enqueue("a", "y");
    useBudgetStore.setState({ breached: { a: 1 } });
    useTerminalsStore.getState().clear();
    expect(queue("a").map((x) => x.text)).toEqual(["y"]);
    off();
  });
});
