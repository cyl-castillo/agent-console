import { beforeEach, describe, expect, it, vi } from "vitest";

const openProject = vi.fn(async () => {});
const closeProject = vi.fn();
const persist = vi.fn(async () => {});
const confirm = vi.fn(async (_req: { message: string }) => true);
let project: { root: string } | null = { root: "/work/a" };
let sessions: { status: string }[] = [];

vi.mock("../ipc/tauri", () => ({ pickFolder: vi.fn(async () => null) }));
vi.mock("../stores/confirmStore", () => ({
  confirmDialog: (r: { message: string }) => confirm(r),
}));
vi.mock("../stores/sessionStore", () => ({
  useSessionStore: { getState: () => ({ project, openProject, closeProject }) },
}));
vi.mock("../stores/terminalsStore", () => ({
  useTerminalsStore: { getState: () => ({ sessions, persist }) },
}));

import { closeCurrentProject, matchProjects, openedAgo, switchProject } from "./switchProject";

beforeEach(() => {
  vi.clearAllMocks();
  confirm.mockResolvedValue(true);
  project = { root: "/work/a" };
  sessions = [];
});

describe("switchProject", () => {
  it("does nothing for the project already open", async () => {
    expect(await switchProject("/work/a")).toBe(false);
    expect(closeProject).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
  });

  it("saves, closes and opens without asking when nothing is live", async () => {
    sessions = [{ status: "stopped" }];
    expect(await switchProject("/work/b")).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(closeProject).toHaveBeenCalledTimes(1);
    expect(openProject).toHaveBeenCalledWith("/work/b");
    expect(persist.mock.invocationCallOrder[0]).toBeLessThan(
      closeProject.mock.invocationCallOrder[0],
    );
  });

  it("asks before stopping live sessions and stays when the answer is no", async () => {
    sessions = [{ status: "live" }, { status: "live" }, { status: "stopped" }];
    confirm.mockResolvedValue(false);
    expect(await switchProject("/work/b")).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining("2 live sessions"),
    });
    expect(persist).not.toHaveBeenCalled();
    expect(closeProject).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
  });

  it("switches after a yes", async () => {
    sessions = [{ status: "live" }];
    expect(await switchProject("/work/b")).toBe(true);
    expect(openProject).toHaveBeenCalledWith("/work/b");
  });

  it("still switches when saving fails", async () => {
    persist.mockRejectedValueOnce(new Error("disk"));
    expect(await switchProject("/work/b")).toBe(true);
    expect(openProject).toHaveBeenCalledWith("/work/b");
  });
});

describe("closeCurrentProject", () => {
  it("asks first when a session is live", async () => {
    sessions = [{ status: "live" }];
    confirm.mockResolvedValue(false);
    expect(await closeCurrentProject()).toBe(false);
    expect(closeProject).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    expect(await closeCurrentProject()).toBe(true);
    expect(closeProject).toHaveBeenCalledTimes(1);
  });
});

describe("list helpers", () => {
  const recent = [
    { path: "/work/agent-console", name: "agent-console", lastOpenedMs: 0 },
    { path: "/work/clients/fixy", name: "fixy", lastOpenedMs: 0 },
  ];
  it("filters by name or path, ignoring case", () => {
    expect(matchProjects(recent, " ")).toHaveLength(2);
    expect(matchProjects(recent, "FIX").map((r) => r.name)).toEqual(["fixy"]);
    expect(matchProjects(recent, "clients").map((r) => r.name)).toEqual(["fixy"]);
    expect(matchProjects(recent, "nope")).toEqual([]);
  });
  it("says how long ago in words", () => {
    const now = 10 * 24 * 3_600_000;
    expect(openedAgo(now, now)).toBe("just now");
    expect(openedAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(openedAgo(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(openedAgo(now - 30 * 3_600_000, now)).toBe("yesterday");
    expect(openedAgo(now - 4 * 24 * 3_600_000, now)).toBe("4 d ago");
    expect(openedAgo(now + 1000, now)).toBe("just now");
  });
});
