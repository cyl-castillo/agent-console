import { describe, expect, it } from "vitest";
import { profileFor } from "../../../agents/profiles";
import type { TerminalSession } from "../../../stores/terminalsStore";
import {
  agentState,
  modeBlocked,
  modeLabel,
  pendingSettings,
  pickMode,
  relaunchBlocked,
} from "./composerSettingsRules";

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
    expect(pickMode(mode(claude, "plan"), "ready", false)).toEqual({
      send: "/plan",
      store: "plan",
      applied: true,
    });
  });

  it("Claude Plan while a turn runs, or on a stopped session: stored for the launch", () => {
    expect(pickMode(mode(claude, "plan"), "ready", true)).toEqual({ store: "plan" });
    expect(pickMode(mode(claude, "plan"), "stopped", false)).toEqual({ store: "plan" });
  });

  it("a Claude mode with no live input is never typed", () => {
    expect(pickMode(mode(claude, "acceptEdits"), "ready", false)).toEqual({ store: "acceptEdits" });
  });

  it("Codex profiles are sent live and stored; Codex Plan is sent and not stored", () => {
    expect(pickMode(mode(codex, "read-only"), "ready", false)).toEqual({
      send: "/permissions :read-only",
      store: "read-only",
      applied: true,
    });
    expect(pickMode(mode(codex, "plan"), "ready", false)).toEqual({ send: "/plan" });
  });

  it("OpenCode has nothing to type: the agent applies at launch", () => {
    expect(pickMode(mode(opencode, "plan"), "ready", false)).toEqual({ store: "plan" });
  });

  it("the default clears the stored mode", () => {
    expect(pickMode(null, "ready", false)).toEqual({ store: null });
  });
});

describe("modeBlocked", () => {
  it("a live-only mode needs a running, idle agent", () => {
    const plan = mode(codex, "plan");
    expect(modeBlocked(plan, "stopped", false)).toMatch(/Start the session/);
    expect(modeBlocked(plan, "ready", true)).toMatch(/Wait for the turn/);
    expect(modeBlocked(plan, "ready", false)).toBeNull();
  });
  it("a live-only mode waits for an agent that is still starting", () => {
    expect(modeBlocked(mode(codex, "plan"), "starting", false)).toMatch(/finish starting/);
  });
  it("a mode with a launch flag can always be picked", () => {
    expect(modeBlocked(mode(claude, "auto"), "stopped", true)).toBeNull();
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

describe("agentState", () => {
  it("live is not ready: the PTY exists before the agent is launched", () => {
    // Setup command, folder-trust question or the bare shell is reading keys.
    expect(agentState(session({}), false)).toBe("starting");
  });
  it("launched but still booting is not ready either", () => {
    expect(agentState(session({ launchedWith: {} }), true)).toBe("starting");
  });
  it("launched and past its boot is ready; a stopped session is stopped", () => {
    expect(agentState(session({ launchedWith: {} }), false)).toBe("ready");
    expect(agentState(session({ status: "stopped", launchedWith: {} }), false)).toBe("stopped");
  });
  it("nothing is typed while the agent starts: the pick waits for the launch", () => {
    expect(pickMode(mode(claude, "plan"), "starting", false)).toEqual({ store: "plan" });
    expect(pickMode(mode(codex, "read-only"), "starting", false)).toEqual({ store: "read-only" });
    expect(pickMode(mode(codex, "plan"), "starting", false)).toEqual({});
  });
});

describe("relaunchBlocked", () => {
  it("needs the conversation id: without it the launch opens a new conversation", () => {
    expect(relaunchBlocked(session({}), "Codex", false)).toMatch(/new conversation/);
    expect(relaunchBlocked(session({ agentSessionId: "abc" }), "Codex", false)).toBeNull();
  });
  it("never while a turn runs", () => {
    expect(relaunchBlocked(session({ agentSessionId: "abc" }), "Codex", true)).toMatch(
      /turn is running/,
    );
  });
});
