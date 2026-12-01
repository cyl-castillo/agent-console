import { describe, expect, it } from "vitest";
import { profileFor } from "../../../agents/profiles";
import type { TerminalSession } from "../../../stores/terminalsStore";
import { modeBlocked, modeLabel, pendingSettings, pickMode } from "./composerSettings";

const claude = profileFor("claude");
const codex = profileFor("codex");
const opencode = profileFor("opencode");
const mode = (p: typeof claude, v: string) => p.modes.find((m) => m.value === v)!;

function session(over: Partial<TerminalSession>): TerminalSession {
  return {
    id: "s1",
    name: "s",
    cwd: "/p",
    createdAtMs: 0,
    initialScrollback: "",
    liveScrollback: "",
    status: "live",
    ...over,
  };
}

describe("pickMode", () => {
  it("Claude Plan on an idle live session: sent now, stored, nothing pending", () => {
    expect(pickMode(mode(claude, "plan"), true, false)).toEqual({
      send: "/plan",
      store: "plan",
      applied: true,
    });
  });

  it("Claude Plan while a turn runs, or on a stopped session: stored for the launch", () => {
    expect(pickMode(mode(claude, "plan"), true, true)).toEqual({ store: "plan" });
    expect(pickMode(mode(claude, "plan"), false, false)).toEqual({ store: "plan" });
  });

  it("a Claude mode with no live input is never typed", () => {
    expect(pickMode(mode(claude, "acceptEdits"), true, false)).toEqual({ store: "acceptEdits" });
  });

  it("Codex profiles are sent live and stored; Codex Plan is sent and not stored", () => {
    expect(pickMode(mode(codex, "read-only"), true, false)).toEqual({
      send: "/permissions :read-only",
      store: "read-only",
      applied: true,
    });
    expect(pickMode(mode(codex, "plan"), true, false)).toEqual({ send: "/plan" });
  });

  it("OpenCode has nothing to type: the agent applies at launch", () => {
    expect(pickMode(mode(opencode, "plan"), true, false)).toEqual({ store: "plan" });
  });

  it("the default clears the stored mode", () => {
    expect(pickMode(null, true, false)).toEqual({ store: null });
  });
});

describe("modeBlocked", () => {
  it("a live-only mode needs a running, idle agent", () => {
    const plan = mode(codex, "plan");
    expect(modeBlocked(plan, false, false)).toMatch(/Start the session/);
    expect(modeBlocked(plan, true, true)).toMatch(/Wait for the turn/);
    expect(modeBlocked(plan, true, false)).toBeNull();
  });
  it("a mode with a launch flag can always be picked", () => {
    expect(modeBlocked(mode(claude, "auto"), false, true)).toBeNull();
  });
});

describe("pendingSettings", () => {
  it("names what the running process does not have yet", () => {
    const s = session({
      model: "opus",
      mode: "plan",
      effort: "high",
      launchedWith: { model: "opus", mode: undefined, effort: "low" },
    });
    expect(pendingSettings(s)).toEqual(["mode", "effort"]);
  });
  it("nothing is pending on a stopped session or one with no launch on record", () => {
    expect(pendingSettings(session({ status: "stopped", mode: "plan" }))).toEqual([]);
    expect(pendingSettings(session({ mode: "plan" }))).toEqual([]);
  });
  it("undefined and absent are the same choice", () => {
    expect(pendingSettings(session({ launchedWith: {} }))).toEqual([]);
  });
});

describe("modeLabel", () => {
  it("Claude's own report wins while nothing is pending", () => {
    expect(
      modeLabel(claude, { mode: "default", modeSetAtMs: 5 }, { mode: "acceptEdits", ts: 9 }, false),
    ).toEqual({
      label: "Accept edits",
      source: "reported",
    });
  });
  it("a reported mode we never offer is shown verbatim", () => {
    expect(modeLabel(claude, {}, { mode: "bypassPermissions", ts: 1 }, false).label).toBe(
      "bypassPermissions",
    );
  });
  it("a report older than the last pick describes the mode before it", () => {
    expect(
      modeLabel(claude, { mode: "plan", modeSetAtMs: 10 }, { mode: "acceptEdits", ts: 9 }, false),
    ).toEqual({ label: "Plan", source: "chosen" });
  });
  it("a pending choice is what the label shows", () => {
    expect(modeLabel(claude, { mode: "plan" }, { mode: "default", ts: 9 }, true)).toEqual({
      label: "Plan",
      source: "chosen",
    });
  });
  it("Codex's report is not specific: the choice, or the default", () => {
    expect(modeLabel(codex, { mode: "read-only" }, { mode: "default", ts: 9 }, false).label).toBe(
      "Read only",
    );
    expect(modeLabel(codex, {}, { mode: "default", ts: 9 }, false)).toEqual({
      label: "Default mode",
      source: "default",
    });
  });
});
