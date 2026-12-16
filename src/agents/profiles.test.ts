import { describe, expect, it } from "vitest";

import {
  COORDINATOR_MCP_ENV,
  profileFor,
  isSafeSessionId,
  reconcileSwitchedModel,
  reportedMode,
} from "./profiles";

const UUID = "0198c2f2-8a25-7e11-b3a4-8d6a3d5c2f10";

describe("OPENCODE buildLaunch", () => {
  const opencode = profileFor("opencode");

  it("resumes by the id the witness plugin reported, with the model", () => {
    const { cmd, note } = opencode.buildLaunch({
      agentSessionId: "ses_e95b4caa1ffeDKYZHm9HVqo7e7",
      model: "opencode/big-pickle",
      hasScrollback: true,
    });
    expect(cmd).toBe("opencode -s ses_e95b4caa1ffeDKYZHm9HVqo7e7 --model opencode/big-pickle");
    expect(note).toBe("auto-resuming");
  });

  it("starts fresh without an id — never the global --continue", () => {
    const { cmd, note } = opencode.buildLaunch({ hasScrollback: true });
    expect(cmd).toBe("opencode");
    expect(cmd).not.toContain("--continue");
    expect(note).toContain("no session id");
  });
});

describe("CODEX buildLaunch", () => {
  const codex = profileFor("codex");

  it("resumes by id when the hook captured one", () => {
    const { cmd, note } = codex.buildLaunch({ agentSessionId: UUID, hasScrollback: true });
    expect(cmd).toBe(`codex resume ${UUID}`);
    expect(note).toBe("auto-resuming");
  });

  it("starts fresh without an id — and never uses global --last", () => {
    const { cmd, note } = codex.buildLaunch({ hasScrollback: true });
    expect(cmd).toBe("codex");
    expect(cmd).not.toContain("--last");
    expect(note).toContain("no session id");
  });

  it("encodes the chosen effort as a config override, on fresh and resume", () => {
    expect(codex.buildLaunch({ model: "high", hasScrollback: false }).cmd).toBe(
      "codex -c model_reasoning_effort=high",
    );
    expect(codex.buildLaunch({ agentSessionId: UUID, model: "low", hasScrollback: true }).cmd).toBe(
      `codex resume ${UUID} -c model_reasoning_effort=low`,
    );
  });

  it("rejects a shell-unsafe session id (falls back to fresh)", () => {
    const { cmd } = codex.buildLaunch({
      agentSessionId: "bad; rm -rf /",
      hasScrollback: true,
    });
    expect(cmd).toBe("codex");
  });
});

describe("CLAUDE buildLaunch", () => {
  const claude = profileFor("claude");

  it("resumes by id with model flag", () => {
    const { cmd } = claude.buildLaunch({
      agentSessionId: UUID,
      model: "opus",
      hasScrollback: true,
    });
    expect(cmd).toBe(`claude --resume ${UUID} --model opus`);
  });

  it("rejects a shell-unsafe session id (falls back to fresh)", () => {
    const { cmd } = claude.buildLaunch({ agentSessionId: "$(evil)", hasScrollback: true });
    expect(cmd).toBe("claude");
    // …even when the id is "ours" and unused: never interpolate it.
    const fresh = claude.buildLaunch({
      agentSessionId: "$(evil)",
      transcriptExists: false,
      hasScrollback: false,
    });
    expect(fresh.cmd).toBe("claude");
  });

  it("reserves an id the console assigned when no conversation exists for it yet (T1)", () => {
    const { cmd, note } = claude.buildLaunch({
      agentSessionId: UUID,
      transcriptExists: false,
      model: "sonnet",
      hasScrollback: false,
    });
    expect(cmd).toBe(`claude --session-id ${UUID} --model sonnet`);
    expect(note).toBe("starting");
  });

  it("resumes when the transcript exists — or when nobody could tell", () => {
    expect(
      claude.buildLaunch({ agentSessionId: UUID, transcriptExists: true, hasScrollback: true }).cmd,
    ).toBe(`claude --resume ${UUID}`);
    expect(
      claude.buildLaunch({ agentSessionId: UUID, transcriptExists: undefined, hasScrollback: true })
        .cmd,
    ).toBe(`claude --resume ${UUID}`);
  });

  it("names the honest note when our id had no conversation but the terminal has history", () => {
    const { note } = claude.buildLaunch({
      agentSessionId: UUID,
      transcriptExists: false,
      hasScrollback: true,
    });
    expect(note).toContain("no conversation on disk");
  });
});

describe("CODEX ignores transcriptExists (no --session-id equivalent)", () => {
  it("still resumes by id whatever the flag says", () => {
    const { cmd } = profileFor("codex").buildLaunch({
      agentSessionId: UUID,
      transcriptExists: false,
      hasScrollback: true,
    });
    expect(cmd).toBe(`codex resume ${UUID}`);
  });
});

describe("isSafeSessionId", () => {
  it("accepts UUIDs and rejects shell metacharacters", () => {
    expect(isSafeSessionId(UUID)).toBe(true);
    expect(isSafeSessionId("thread-name_1.2")).toBe(true);
    expect(isSafeSessionId("a b")).toBe(false);
    expect(isSafeSessionId("x;y")).toBe(false);
    expect(isSafeSessionId("")).toBe(false);
    expect(isSafeSessionId(undefined)).toBe(false);
  });
});

describe("reconcileSwitchedModel", () => {
  it("keeps the preset alias when the CLI reports the same family", () => {
    // `opus` already means "newest Opus"; pinning claude-opus-5 would freeze
    // the session on one release at the next resume.
    expect(reconcileSwitchedModel("claude", "opus", "claude-opus-5")).toBeNull();
    expect(reconcileSwitchedModel("claude", "claude-opus-5", "claude-opus-5-20260101")).toBeNull();
    expect(reconcileSwitchedModel("claude", "haiku", "claude-haiku-4-5")).toBeNull();
  });

  it("adopts the preset when the family actually changed", () => {
    expect(reconcileSwitchedModel("claude", "opus", "claude-haiku-4-5")).toBe("haiku");
    expect(reconcileSwitchedModel("claude", undefined, "claude-sonnet-5")).toBe("sonnet");
    expect(reconcileSwitchedModel("claude", "opus", "claude-fable-5")).toBe("fable");
  });

  it("keeps an unknown model verbatim rather than guessing a preset", () => {
    expect(reconcileSwitchedModel("claude", "opus", "claude-quasar-6")).toBe("claude-quasar-6");
    expect(reconcileSwitchedModel("claude", "claude-quasar-6", "claude-quasar-6")).toBeNull();
  });

  it("ignores a name that could not go into the launch command", () => {
    expect(reconcileSwitchedModel("claude", "opus", "$(rm -rf /)")).toBeNull();
    expect(reconcileSwitchedModel("claude", "opus", "")).toBeNull();
  });

  it("leaves agents that never report their loaded model alone", () => {
    // Codex has no model-switch event; if one ever arrived, its effort presets
    // ("low"/"high") must not be matched against a model name.
    expect(reconcileSwitchedModel("codex", "high", "gpt-5-low-latency")).toBe("gpt-5-low-latency");
  });
});

describe("U3c: mode and effort on the launch command", () => {
  const claude = profileFor("claude");
  const codex = profileFor("codex");
  const opencode = profileFor("opencode");
  const base = { agentSessionId: "0000-aaaa", transcriptExists: true, hasScrollback: true };

  it("Claude: flags ride with --resume (checked on 2.1.333)", () => {
    const l = claude.buildLaunch({ ...base, model: "haiku", mode: "plan", effort: "high" });
    expect(l.cmd).toBe(
      "claude --resume 0000-aaaa --model haiku --permission-mode plan --effort high",
    );
  });

  it("Codex: sandbox / reviewer flags with resume; Plan has no launch flag", () => {
    expect(codex.buildLaunch({ ...base, mode: "read-only" }).cmd).toBe(
      "codex resume 0000-aaaa -s read-only",
    );
    expect(codex.buildLaunch({ ...base, mode: "approve-for-me" }).cmd).toBe(
      "codex resume 0000-aaaa --approve-for-me",
    );
    expect(codex.buildLaunch({ ...base, mode: "plan" }).cmd).toBe("codex resume 0000-aaaa");
  });

  it("OpenCode: the agent is the mode; no effort flag exists", () => {
    expect(opencode.buildLaunch({ ...base, mode: "plan", effort: "high" }).cmd).toBe(
      "opencode -s 0000-aaaa --agent plan",
    );
  });

  it("a stored value that is no preset adds nothing — never interpolated", () => {
    for (const p of [claude, codex, opencode]) {
      const plain = p.buildLaunch(base).cmd;
      const odd = p.buildLaunch({ ...base, mode: "plan; rm -rf ~", effort: "$(x)" }).cmd;
      expect(odd).toBe(plain);
    }
    expect(claude.buildLaunch({ ...base, mode: "bypassPermissions" }).cmd).toBe(
      "claude --resume 0000-aaaa",
    );
  });

  it("no profile offers a mode that switches the gates off", () => {
    for (const p of [claude, codex, opencode]) {
      for (const m of p.modes) {
        const text = `${m.value} ${m.launchArgs ?? ""} ${m.liveInput ?? ""}`;
        expect(text).not.toMatch(/bypass|danger|dontAsk|--auto\b|yolo|never/i);
      }
    }
  });

  it("only Claude's own report of its mode is specific enough to show", () => {
    expect(reportedMode(claude, "acceptEdits")?.label).toBe("Accept edits");
    expect(reportedMode(claude, "bypassPermissions")).toBeUndefined();
    expect(reportedMode(codex, "default")).toBeUndefined();
  });
});

describe("explain-simply mode: engine parity", () => {
  it("is offered where the engine has a prompt hook, and says why not elsewhere", () => {
    expect(profileFor("claude").explainUnsupported).toBeUndefined();
    expect(profileFor("codex").explainUnsupported).toBeUndefined();
    expect(profileFor("opencode").explainUnsupported).toMatch(/OpenCode/);
  });
});

describe("coordinator launch", () => {
  const claude = profileFor("claude");

  it("Claude loads the console's server from the variable, never a typed path", () => {
    const { cmd, label } = claude.buildLaunch({
      agentSessionId: UUID,
      transcriptExists: true,
      hasScrollback: true,
      coordinator: true,
    });
    expect(cmd).toBe(`claude --resume ${UUID} --mcp-config "$${COORDINATOR_MCP_ENV}"`);
    expect(label).toContain("coordinator");
  });

  it("cmd.exe writes the variable its own way", () => {
    const { cmd } = claude.buildLaunch({
      hasScrollback: false,
      coordinator: true,
      windowsShell: true,
    });
    expect(cmd).toBe(`claude --mcp-config "%${COORDINATOR_MCP_ENV}%"`);
  });

  it("a plain session carries no MCP flag", () => {
    expect(claude.buildLaunch({ hasScrollback: false }).cmd).toBe("claude");
  });

  it("Codex and OpenCode say they cannot, and add nothing to the launch", () => {
    for (const kind of ["codex", "opencode"] as const) {
      const profile = profileFor(kind);
      expect(profile.coordinatorUnsupported).toBeTruthy();
      const { cmd } = profile.buildLaunch({ hasScrollback: false, coordinator: true });
      expect(cmd).not.toContain("mcp");
    }
    expect(claude.coordinatorUnsupported).toBeUndefined();
  });
});
