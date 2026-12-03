import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({ ipc: { testigoReviewComments: vi.fn() } }));
vi.mock("./toastStore", () => ({
  useToastStore: { getState: () => ({ show: vi.fn() }) },
}));

import { ipc } from "../ipc/tauri";
import { COMMENTS_MAX } from "../lib/reviewComments";
import { usePromptQueueStore } from "./promptQueueStore";
import { useReviewCommentsStore } from "./reviewCommentsStore";

const at = (path: string, line: number, side: "new" | "old" = "new") => ({
  path,
  line,
  side,
  quote: `line ${line}`,
});
const store = () => useReviewCommentsStore.getState();
const queued = (id: string) =>
  (usePromptQueueStore.getState().bySession[id] ?? []).map((q) => q.text);

beforeEach(() => {
  useReviewCommentsStore.setState({ bySession: {} });
  usePromptQueueStore.setState({ bySession: {} });
  vi.mocked(ipc.testigoReviewComments)
    .mockReset()
    .mockResolvedValue(undefined as never);
});

describe("reviewCommentsStore", () => {
  it("gathers comments per session; an empty one is refused", () => {
    expect(store().add("s1", at("a.ts", 3), "rename")).toBe(true);
    expect(store().add("s1", at("a.ts", 4), "   ")).toBe(false);
    expect(store().add("s2", at("b.ts", 1), "other session")).toBe(true);
    expect(store().bySession.s1).toHaveLength(1);
    expect(store().bySession.s2).toHaveLength(1);
  });

  it("a review holds a bounded number of comments", () => {
    for (let i = 0; i < COMMENTS_MAX; i++)
      expect(store().add("s1", at("a", i + 1), "x")).toBe(true);
    expect(store().add("s1", at("a", 999), "one too many")).toBe(false);
  });

  it("three comments are sent as one queued prompt, in order, and recorded once", async () => {
    store().add("s1", at("src/b.ts", 4), "third");
    store().add("s1", at("src/a.ts", 40), "second");
    store().add("s1", at("src/a.ts", 7, "old"), "first");
    const prompt = await store().send({ id: "s1", agentSessionId: "conv" }, "/repo", [
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(queued("s1")).toEqual([prompt]);
    const refs = [...prompt!.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]);
    expect(refs).toEqual(["src/a.ts:7 (removed line)", "src/a.ts:40", "src/b.ts:4"]);
    expect(ipc.testigoReviewComments).toHaveBeenCalledTimes(1);
    expect(ipc.testigoReviewComments).toHaveBeenCalledWith("/repo", "s1", "conv", [
      { path: "src/a.ts", line: 7, side: "old", text: "first" },
      { path: "src/a.ts", line: 40, side: "new", text: "second" },
      { path: "src/b.ts", line: 4, side: "new", text: "third" },
    ]);
    // Sent is sent: the review starts empty again.
    expect(store().bySession.s1).toBeUndefined();
  });

  it("a ledger failure is said and does not keep the review from the agent", async () => {
    vi.mocked(ipc.testigoReviewComments).mockRejectedValueOnce(new Error("disk full"));
    store().add("s1", at("a.ts", 1), "still goes");
    expect(await store().send({ id: "s1" }, "/repo", [])).toContain("still goes");
    expect(queued("s1")).toHaveLength(1);
  });

  it("a comment added while the review is being recorded is kept for the next one", async () => {
    let recorded: () => void = () => {};
    vi.mocked(ipc.testigoReviewComments).mockReturnValueOnce(
      new Promise((r) => (recorded = () => r(undefined as never))),
    );
    store().add("s1", at("a.ts", 1), "first batch");
    const sending = store().send({ id: "s1" }, "/repo", []);
    store().add("s1", at("a.ts", 9), "written meanwhile");
    recorded();
    const prompt = await sending;
    expect(prompt).toContain("first batch");
    expect(prompt).not.toContain("written meanwhile");
    expect(store().bySession.s1.map((c) => c.text)).toEqual(["written meanwhile"]);
  });

  it("nothing to send sends nothing and records nothing", async () => {
    expect(await store().send({ id: "s1" }, "/repo", [])).toBeNull();
    expect(ipc.testigoReviewComments).not.toHaveBeenCalled();
    expect(queued("s1")).toEqual([]);
  });

  it("removes one comment, or discards the review", () => {
    store().add("s1", at("a.ts", 1), "one");
    store().add("s1", at("a.ts", 2), "two");
    store().remove("s1", store().bySession.s1[0].id);
    expect(store().bySession.s1.map((c) => c.text)).toEqual(["two"]);
    store().discard("s1");
    expect(store().bySession.s1).toBeUndefined();
  });
});
