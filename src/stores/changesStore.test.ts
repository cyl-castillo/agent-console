import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GitFileChange, GitStatus } from "../types/domain";

// Isolate the backend, the tauri event bridge, and the scheduler side-effect so
// these tests exercise only the store's own logic. The focus is the destructive
// surface (revert / revertAll / checkoutBranch) plus the silent-correctness
// paths (stale-diff race guard, selection after refresh, commit gating).
vi.mock("../ipc/tauri", () => ({
  ipc: {
    gitStatus: vi.fn(),
    gitDiffFile: vi.fn(),
    gitRevertFile: vi.fn(),
    gitStageFile: vi.fn(),
    gitUnstageFile: vi.fn(),
    gitCommit: vi.fn(),
    gitAmendCommit: vi.fn(),
    gitRecentMessages: vi.fn(),
    gitHeadMessage: vi.fn(),
    gitBranches: vi.fn(),
    gitCheckoutBranch: vi.fn(),
    gitPush: vi.fn(),
    gitPrUrl: vi.fn(),
    gitAttachProof: vi.fn(),
  },
}));
const openUrl = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...a: unknown[]) => openUrl(...a),
}));
const showToast = vi.fn();
vi.mock("./toastStore", () => ({
  useToastStore: { getState: () => ({ show: showToast }) },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("./schedulerStore", () => ({
  fireSchedulerEvent: vi.fn(),
}));

import { ipc } from "../ipc/tauri";
import { fireSchedulerEvent } from "./schedulerStore";
import { useChangesStore } from "./changesStore";

const mockStatus = vi.mocked(ipc.gitStatus);
const mockDiff = vi.mocked(ipc.gitDiffFile);
const mockRevert = vi.mocked(ipc.gitRevertFile);
const mockCommit = vi.mocked(ipc.gitCommit);
const mockAmend = vi.mocked(ipc.gitAmendCommit);
const mockBranches = vi.mocked(ipc.gitBranches);
const mockPush = vi.mocked(ipc.gitPush);
const mockPrUrl = vi.mocked(ipc.gitPrUrl);
const mockAttach = vi.mocked(ipc.gitAttachProof);
const mockCheckout = vi.mocked(ipc.gitCheckoutBranch);
const mockFire = vi.mocked(fireSchedulerEvent);

function change(over: Partial<GitFileChange> = {}): GitFileChange {
  return {
    path: "src/a.ts",
    code: "M",
    staged: false,
    unstaged: true,
    untracked: false,
    ...over,
  };
}

function status(changes: GitFileChange[]): GitStatus {
  return { isRepo: true, branch: "main", changes };
}

const store = () => useChangesStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  // A clean baseline; individual tests seed `status` via setState where needed.
  useChangesStore.setState({
    status: null,
    selected: null,
    diff: "",
    loading: false,
    error: null,
    commitMessage: "",
    committing: false,
    recentMessages: [],
    branches: [],
    branchesLoading: false,
  });
  // Default: refresh() re-reads an empty tree unless a test overrides it.
  mockStatus.mockResolvedValue(status([]));
  mockDiff.mockResolvedValue("");
  mockRevert.mockResolvedValue(undefined);
  mockBranches.mockResolvedValue([]);
});

describe("revertAll (mass discard — UX P0.3)", () => {
  it("reverts every change, iterating all paths", async () => {
    const changes = [
      change({ path: "a.ts", untracked: false }),
      change({ path: "b.ts", untracked: true, code: "U" }), // a new file (rm on backend)
      change({ path: "c.ts", untracked: false }),
    ];
    useChangesStore.setState({ status: status(changes) });

    await store().revertAll(changes.map((c) => c.path));

    expect(mockRevert).toHaveBeenCalledTimes(3);
    expect(mockRevert).toHaveBeenCalledWith("a.ts");
    expect(mockRevert).toHaveBeenCalledWith("b.ts");
    expect(mockRevert).toHaveBeenCalledWith("c.ts");
  });

  it("keeps going when one revert throws, and still refreshes at the end", async () => {
    useChangesStore.setState({
      status: status([
        change({ path: "a.ts" }),
        change({ path: "b.ts" }),
        change({ path: "c.ts" }),
      ]),
    });
    mockRevert.mockRejectedValueOnce(new Error("locked")); // a.ts fails

    await store().revertAll(["a.ts", "b.ts", "c.ts"]);

    // The batch must not abort on the first failure.
    expect(mockRevert).toHaveBeenCalledTimes(3);
    // refresh() runs afterwards to re-read the (partially reverted) tree.
    expect(mockStatus).toHaveBeenCalled();
    // A partial discard says so instead of looking like a success.
    expect(showToast).toHaveBeenCalledWith("1 of 3 could not be discarded: a.ts", "error");
  });

  it("discards the confirmed set, not what the tree holds by then", async () => {
    // The dialog counted a.ts. While it was open the watcher refreshed the
    // status: the agent created new.ts. Confirming must not delete it.
    useChangesStore.setState({ status: status([change({ path: "a.ts" })]) });
    const confirmed = store().status!.changes.map((c) => c.path);
    useChangesStore.setState({
      status: status([change({ path: "a.ts" }), change({ path: "new.ts", untracked: true })]),
    });

    await store().revertAll(confirmed);

    expect(mockRevert).toHaveBeenCalledTimes(1);
    expect(mockRevert).toHaveBeenCalledWith("a.ts");
    expect(showToast).not.toHaveBeenCalled();
  });

  it("no-ops when nothing was confirmed", async () => {
    await store().revertAll([]);
    expect(mockRevert).not.toHaveBeenCalled();
    expect(mockStatus).not.toHaveBeenCalled();
  });
});

describe("revert (single file)", () => {
  it("reverts then refreshes", async () => {
    await store().revert("a.ts");
    expect(mockRevert).toHaveBeenCalledWith("a.ts");
    expect(mockStatus).toHaveBeenCalled();
  });

  it("records the error instead of throwing when the backend fails", async () => {
    mockRevert.mockRejectedValueOnce(new Error("boom"));
    await expect(store().revert("a.ts")).resolves.toBeUndefined();
    expect(store().error).toContain("boom");
  });
});

describe("refresh selection", () => {
  it("keeps the previously selected file when it still exists", async () => {
    useChangesStore.setState({ selected: "b.ts" });
    mockStatus.mockResolvedValueOnce(status([change({ path: "a.ts" }), change({ path: "b.ts" })]));
    await store().refresh();
    expect(store().selected).toBe("b.ts");
  });

  it("falls back to the first change when the selection is gone", async () => {
    useChangesStore.setState({ selected: "gone.ts" });
    mockStatus.mockResolvedValueOnce(status([change({ path: "a.ts" })]));
    await store().refresh();
    expect(store().selected).toBe("a.ts");
  });

  it("clears selection and diff when the tree is clean", async () => {
    useChangesStore.setState({ selected: "a.ts", diff: "old" });
    mockStatus.mockResolvedValueOnce(status([]));
    await store().refresh();
    expect(store().selected).toBeNull();
    expect(store().diff).toBe("");
  });

  it("records the error and stops loading when gitStatus fails", async () => {
    mockStatus.mockRejectedValueOnce(new Error("not a repo"));
    await store().refresh();
    expect(store().error).toContain("not a repo");
    expect(store().loading).toBe(false);
  });
});

describe("setSelected stale-diff race guard", () => {
  it("does not overwrite the diff with a stale result when selection moved on", async () => {
    let resolveA: (v: string) => void = () => {};
    mockDiff.mockImplementation((f: string) =>
      f === "a.ts"
        ? new Promise<string>((r) => {
            resolveA = r;
          })
        : Promise.resolve("diff-B"),
    );

    const pendingA = store().setSelected("a.ts"); // selects a.ts, diff still in flight
    await store().setSelected("b.ts"); // selection moves to b.ts, diff-B applied

    resolveA("diff-A"); // the slow a.ts diff finally resolves
    await pendingA;

    // The late a.ts diff must be discarded — we're on b.ts now.
    expect(store().selected).toBe("b.ts");
    expect(store().diff).toBe("diff-B");
  });
});

describe("checkoutBranch (destructive — UX P1.11)", () => {
  it("checks out then refreshes and reloads branches", async () => {
    mockCheckout.mockResolvedValueOnce(undefined);
    await store().checkoutBranch("feature");
    expect(mockCheckout).toHaveBeenCalledWith("feature");
    expect(mockStatus).toHaveBeenCalled();
    expect(mockBranches).toHaveBeenCalled();
  });

  it("re-throws on failure so the caller can surface it, and records the error", async () => {
    mockCheckout.mockRejectedValueOnce(new Error("dirty tree"));
    await expect(store().checkoutBranch("feature")).rejects.toThrow("dirty tree");
    expect(store().error).toContain("dirty tree");
  });
});

describe("commit", () => {
  it("returns null without touching the backend when the message is blank", async () => {
    useChangesStore.setState({ commitMessage: "   " });
    const sha = await store().commit();
    expect(sha).toBeNull();
    expect(mockCommit).not.toHaveBeenCalled();
  });

  it("commits, clears the message, fires the scheduler commit event, and returns the sha", async () => {
    useChangesStore.setState({ commitMessage: "feat: thing" });
    mockCommit.mockResolvedValueOnce("abc123");
    const sha = await store().commit();
    expect(sha).toBe("abc123");
    expect(mockCommit).toHaveBeenCalledWith("feat: thing");
    expect(store().commitMessage).toBe("");
    expect(mockFire).toHaveBeenCalledWith("commit");
  });

  it("amends when asked", async () => {
    useChangesStore.setState({ commitMessage: "reword" });
    mockAmend.mockResolvedValueOnce("def456");
    const sha = await store().commit({ amend: true });
    expect(sha).toBe("def456");
    expect(mockAmend).toHaveBeenCalledWith("reword");
    expect(mockCommit).not.toHaveBeenCalled();
  });

  it("keeps the message and records the error when the commit fails", async () => {
    useChangesStore.setState({ commitMessage: "feat: thing" });
    mockCommit.mockRejectedValueOnce(new Error("hook rejected"));
    const sha = await store().commit();
    expect(sha).toBeNull();
    expect(store().commitMessage).toBe("feat: thing");
    expect(store().error).toContain("hook rejected");
    expect(store().committing).toBe(false);
  });
});

describe("push + open PR (P1)", () => {
  beforeEach(() => {
    showToast.mockClear();
    mockPush.mockReset();
    mockPrUrl.mockReset();
    mockBranches.mockResolvedValue([]);
    // These tests cover the plain P1 loop; the P2 attach flow has its own
    // describe below.
    useChangesStore.setState({ pushing: false, lastPrUrl: null, attachProof: false });
  });

  it("push remembers the PR link and reports the upstream it set", async () => {
    mockPush.mockResolvedValue({
      branch: "feat/x",
      remote: "origin",
      setUpstream: true,
      defaultBranch: "main",
      prUrl: "https://github.com/acme/w/compare/feat/x?expand=1",
    });
    const r = await useChangesStore.getState().push();
    expect(r?.branch).toBe("feat/x");
    expect(useChangesStore.getState().lastPrUrl).toBe(
      "https://github.com/acme/w/compare/feat/x?expand=1",
    );
    expect(useChangesStore.getState().pushing).toBe(false);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("upstream set"), "success");
  });

  it("a failed push toasts the error and leaves no stale PR link", async () => {
    mockPush.mockRejectedValue(new Error("git push failed: rejected"));
    const r = await useChangesStore.getState().push();
    expect(r).toBeNull();
    expect(useChangesStore.getState().pushing).toBe(false);
    expect(useChangesStore.getState().lastPrUrl).toBeNull();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("rejected"), "error");
  });

  it("openPr without a link asks the backend, and says so when there is none", async () => {
    mockPrUrl.mockResolvedValue(null);
    await useChangesStore.getState().openPr();
    expect(mockPrUrl).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("push the branch first"),
      "info",
    );
  });

  it("push is single-flight", async () => {
    useChangesStore.setState({ pushing: true });
    const r = await useChangesStore.getState().push();
    expect(r).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("attach proof on Open PR (P2)", () => {
  const summary = {
    caseId: "jira:FIXY-9",
    path: ".testigo/proofs/jira-FIXY-9.proofpack.json",
    commitSha: "abc123",
    eventCount: 12,
    redactionCount: 2,
    gitCommit: "def456",
  };

  beforeEach(() => {
    showToast.mockClear();
    openUrl.mockClear();
    mockPush.mockReset();
    mockPrUrl.mockReset();
    mockAttach.mockReset();
    mockBranches.mockResolvedValue([]);
    useChangesStore.setState({ pushing: false, lastPrUrl: null, attachProof: true });
  });

  it("attaches, pushes the packet commit, and opens the PR from the push's link", async () => {
    mockAttach.mockResolvedValue(summary);
    mockPush.mockResolvedValue({
      branch: "feat/x",
      remote: "origin",
      setUpstream: false,
      defaultBranch: "main",
      prUrl: "https://github.com/acme/w/compare/feat/x?expand=1",
    });

    await useChangesStore.getState().openPr();

    expect(mockAttach).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("Proof packet attached: 12 events, 2 redacted"),
      "success",
    );
    expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/w/compare/feat/x?expand=1");
  });

  it("a failed attach degrades to a plain open — the packet is not a gate", async () => {
    mockAttach.mockRejectedValue("HEAD has no case in the ledger");
    mockPrUrl.mockResolvedValue("https://github.com/acme/w/compare/feat/x?expand=1");

    await useChangesStore.getState().openPr();

    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("No proof packet attached"),
      "info",
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/w/compare/feat/x?expand=1");
  });

  it("a failed push after attaching stops the flow (the packet commit never reached the remote)", async () => {
    mockAttach.mockResolvedValue(summary);
    mockPush.mockRejectedValue(new Error("rejected"));

    await useChangesStore.getState().openPr();

    expect(openUrl).not.toHaveBeenCalled();
  });

  it("openPr respects the toggle when off", async () => {
    // (localStorage persistence is a try/catch convenience — in this node
    // test env there is no storage, and the toggle must still work.)
    useChangesStore.getState().setAttachProof(false);
    expect(useChangesStore.getState().attachProof).toBe(false);
    mockPrUrl.mockResolvedValue("https://example.com/pr");

    await useChangesStore.getState().openPr();

    expect(mockAttach).not.toHaveBeenCalled();
    expect(openUrl).toHaveBeenCalledWith("https://example.com/pr");
  });
});
