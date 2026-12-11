import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/tauri", () => ({ ipc: { prStatus: vi.fn(), prCheckouts: vi.fn() } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ipc } from "../ipc/tauri";
import { usePrStore } from "./prStore";
import type { CheckoutPrs, PrOverview } from "../types/domain";

const overview = (number: number, termId: string): PrOverview =>
  ({
    branch: `b${number}`,
    gh: "ok",
    pr: { number, ci: "green", headSha: "h", url: "u", comments: [], checks: [] },
    evidence: { commits: [{ sha: "s", subject: "x", termId, verification: "verified" }] },
  }) as unknown as PrOverview;
const list = (number: number): CheckoutPrs => ({
  gh: "ok",
  checkouts: [
    {
      path: "/p",
      branch: "main",
      pr: { number, url: "u", title: "t", isDraft: false, headSha: "h", ci: "pending" },
    },
  ],
});
const state = () => usePrStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  usePrStore.setState({
    projectRoot: null,
    overview: null,
    checkouts: [],
    evidenceTerms: {},
    loading: false,
    error: null,
    loadedAt: null,
  });
});

describe("prStore (U6b)", () => {
  it("reads the stage's overview and the per-checkout list together", async () => {
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(41, "s-root"));
    vi.mocked(ipc.prCheckouts).mockResolvedValueOnce(list(41));
    await state().load("/p");
    expect(state().overview?.pr?.number).toBe(41);
    expect(state().checkouts[0].pr?.number).toBe(41);
    expect(state().evidenceTerms).toEqual({ 41: ["s-root"] });
  });

  it("an overview that cannot be read does not keep the checkouts from updating", async () => {
    // The session on stage is in a folder that is not a repo.
    vi.mocked(ipc.prStatus).mockRejectedValueOnce(new Error("not a git repository"));
    vi.mocked(ipc.prCheckouts).mockResolvedValueOnce(list(52));
    await state().load("/p");
    expect(state().checkouts[0].pr?.number).toBe(52);
    expect(state().overview).toBeNull();
    expect(state().error).toContain("not a git repository");
    expect(state().loading).toBe(false);
  });

  it("gh failing keeps the last known checkouts; the overview still lands", async () => {
    usePrStore.setState({ projectRoot: "/p", checkouts: list(41).checkouts });
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(41, "s-root"));
    vi.mocked(ipc.prCheckouts).mockResolvedValueOnce({ gh: "error", error: "x", checkouts: [] });
    await state().load("/p");
    expect(state().checkouts[0].pr?.number).toBe(41);
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(41, "s-root"));
    vi.mocked(ipc.prCheckouts).mockRejectedValueOnce(new Error("old gh"));
    await state().load("/p");
    expect(state().checkouts[0].pr?.number).toBe(41);
    expect(state().overview?.pr?.number).toBe(41);
  });

  it("remembers whose commits are on each pull request when the stage moves on", async () => {
    vi.mocked(ipc.prCheckouts).mockResolvedValue(list(41));
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(41, "s-root"));
    await state().load("/p");
    // A worktree session goes on stage: the overview is now another PR's.
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(52, "s-wt"));
    await state().load("/p");
    expect(state().overview?.pr?.number).toBe(52);
    expect(state().evidenceTerms).toEqual({ 41: ["s-root"], 52: ["s-wt"] });
  });

  it("a reload asked for while one is in flight runs after it; another project starts clean", async () => {
    let release: (v: PrOverview) => void = () => {};
    vi.mocked(ipc.prCheckouts).mockResolvedValue(list(41));
    vi.mocked(ipc.prStatus)
      .mockReturnValueOnce(new Promise((r) => (release = r)))
      .mockResolvedValueOnce(overview(52, "s-wt"));
    const first = state().load("/p");
    await state().load("/p");
    release(overview(41, "s-root"));
    await first;
    expect(ipc.prStatus).toHaveBeenCalledTimes(2);
    expect(state().overview?.pr?.number).toBe(52);
    vi.mocked(ipc.prStatus).mockResolvedValueOnce(overview(7, "s"));
    vi.mocked(ipc.prCheckouts).mockResolvedValueOnce({ gh: "error", checkouts: [] });
    await state().load("/other");
    expect(state().checkouts).toEqual([]);
    expect(state().evidenceTerms).toEqual({ 7: ["s"] });
  });
});
