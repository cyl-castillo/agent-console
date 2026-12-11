import { beforeEach, describe, expect, it, vi } from "vitest";

const show = vi.fn();
vi.mock("../ipc/tauri", () => ({
  ipc: {
    gitAttachProof: vi.fn(),
    gitPush: vi.fn(),
    prCreate: vi.fn(),
    prRedact: vi.fn(),
    gitStatus: vi.fn().mockResolvedValue({ isRepo: true, changes: [] }),
    gitBranches: vi.fn().mockResolvedValue([]),
    gitDiffFile: vi.fn().mockResolvedValue(""),
  },
}));
vi.mock("./toastStore", () => ({ useToastStore: { getState: () => ({ show }) } }));

import { ipc } from "../ipc/tauri";
import { useChangesStore } from "./changesStore";

const pr = { title: "T", body: "B", base: "main", draft: false };
const pushed = { branch: "feat/x", remote: "origin", setUpstream: false };

beforeEach(() => {
  vi.clearAllMocks();
  useChangesStore.setState({ attachProof: false, creatingPr: false, pushing: false });
  vi.mocked(ipc.gitPush).mockResolvedValue(pushed as never);
  vi.mocked(ipc.prCreate).mockResolvedValue("https://github.com/o/r/pull/7");
  vi.mocked(ipc.prRedact).mockImplementation(async (title, body) => ({
    title,
    body,
    changed: false,
  }));
});

describe("createPr (U6a)", () => {
  it("publishes the branch, then asks gh for the pull request with the human's text", async () => {
    const order: string[] = [];
    vi.mocked(ipc.gitPush).mockImplementation(async () => {
      order.push("push");
      return pushed as never;
    });
    vi.mocked(ipc.prCreate).mockImplementation(async () => {
      order.push("create");
      return "https://github.com/o/r/pull/7";
    });
    expect(await useChangesStore.getState().createPr(pr)).toEqual({
      url: "https://github.com/o/r/pull/7",
    });
    expect(order).toEqual(["push", "create"]);
    expect(ipc.prCreate).toHaveBeenCalledWith("T", "B", "main", false);
    expect(ipc.gitAttachProof).not.toHaveBeenCalled();
    expect(useChangesStore.getState().lastPrUrl).toBe("https://github.com/o/r/pull/7");
    expect(useChangesStore.getState().creatingPr).toBe(false);
  });

  it("text that looks like it holds a credential is masked and handed back: nothing is pushed or created", async () => {
    const redacted = { title: "T", body: "key: [REDACTED]", changed: true };
    vi.mocked(ipc.prRedact).mockResolvedValueOnce(redacted);
    expect(await useChangesStore.getState().createPr({ ...pr, body: "key: sk-secret" })).toEqual({
      redacted,
    });
    expect(ipc.gitAttachProof).not.toHaveBeenCalled();
    expect(ipc.gitPush).not.toHaveBeenCalled();
    expect(ipc.prCreate).not.toHaveBeenCalled();
    expect(useChangesStore.getState().creatingPr).toBe(false);
  });

  it("a failed push creates nothing", async () => {
    vi.mocked(ipc.gitPush).mockRejectedValueOnce(new Error("rejected"));
    expect(await useChangesStore.getState().createPr(pr)).toBeNull();
    expect(ipc.prCreate).not.toHaveBeenCalled();
  });

  it("gh's refusal is said and leaves no pull request recorded here", async () => {
    vi.mocked(ipc.prCreate).mockRejectedValueOnce(new Error("already exists"));
    expect(await useChangesStore.getState().createPr(pr)).toBeNull();
    expect(show).toHaveBeenCalledWith(expect.stringContaining("already exists"), "error");
    expect(useChangesStore.getState().creatingPr).toBe(false);
  });

  it("with the proof packet on, it is attached first; failing to attach does not block", async () => {
    useChangesStore.setState({ attachProof: true });
    vi.mocked(ipc.gitAttachProof).mockRejectedValueOnce(new Error("no case for HEAD"));
    expect(await useChangesStore.getState().createPr(pr)).not.toBeNull();
    expect(ipc.gitAttachProof).toHaveBeenCalledTimes(1);
    expect(ipc.prCreate).toHaveBeenCalledTimes(1);
  });

  it("a second click while one is being created does nothing", async () => {
    useChangesStore.setState({ creatingPr: true });
    expect(await useChangesStore.getState().createPr(pr)).toBeNull();
    expect(ipc.gitPush).not.toHaveBeenCalled();
  });
});
