/// Agent profiles — the single place that knows how each supported coding agent
/// is launched, which "models" it exposes, and what it can/can't do. The rest of
/// the app stays agent-neutral: it carries an `agent` kind per session and asks
/// the profile to build the launch command and supply the model presets.
///
/// To add an agent, add one entry to PROFILES — nothing else in the UI
/// hardcodes a specific CLI. OpenCode is the third: its model list is live
/// (`provider/model` ids per configured provider), see `modelCatalog.ts`.

export type AgentKind = "claude" | "codex" | "opencode";

/// Default when a session predates the agent field (all old sessions were Claude).
export const DEFAULT_AGENT: AgentKind = "claude";

/// A model/tuning preset surfaced in the chooser and the status-bar pill. `value`
/// is what we store on the session and feed back into buildLaunch; it must be
/// shell-safe (validated by isValidModel before it ever reaches a PTY command).
export interface AgentModelPreset {
  value: string;
  /// Short label for the value itself (shown in the pill).
  label: string;
  /// What you'd use it for — the primary line in the picker.
  intent: string;
  /// Leading glyph for quick visual scanning.
  icon: string;
}

/// A permission/collaboration mode an engine offers, under the engine's own
/// name for it — the composer never invents a shared vocabulary. Every string
/// here is a constant of this file: what reaches the PTY is looked up by
/// `value`, never interpolated from stored or model-derived text.
///
/// Modes that would switch the gates off (`bypassPermissions`, `dontAsk`,
/// `:danger-full-access`, OpenCode's `--auto`) are deliberately absent.
export interface AgentModePreset {
  value: string;
  label: string;
  /// What it means, in one line (the menu's secondary text).
  intent: string;
  /// Flags appended to the launch command (` --permission-mode plan`).
  /// Absent ⇒ the engine has no launch flag for this mode.
  launchArgs?: string;
  /// Text that, typed and submitted, sets exactly this mode in a running TUI, whatever mode it was
  /// in. Absent ⇒ nothing deterministic exists (a cycling key is not it), so
  /// the mode only applies at the next launch.
  liveInput?: string;
}

/// A reasoning-effort level an engine takes at launch.
export interface AgentEffortPreset {
  value: string;
  label: string;
  launchArgs: string;
}

/// Everything Terminal needs to type the (re)launch command into the PTY.
export interface AgentLaunch {
  cmd: string;
  label: string;
  note: string;
}

/// Minimal session shape buildLaunch needs — kept structural to avoid a cyclic
/// import with terminalsStore (which imports AgentKind from here).
export interface LaunchContext {
  /// The agent session id this terminal owns. Claude: assigned by the console
  /// at first launch (`--session-id`, T1) — so the id exists before any prompt
  /// — or captured from the UserPromptSubmit hook / `claude agents` for
  /// sessions started by hand. Codex: hook-captured only.
  agentSessionId?: string;
  /// Claude only. Whether a transcript for `agentSessionId` exists on disk
  /// (asked of the backend right before launch). `false` ⇒ the id is ours
  /// but unused yet, so launch with `--session-id` and let the CLI create the
  /// conversation under it; `true`/unknown ⇒ `--resume`. Guessing wrong fails
  /// loudly either way ("No conversation found" / "already in use"), which
  /// is why this is a real question and not a flag on the session.
  transcriptExists?: boolean;
  /// Chosen model/tuning value, or undefined for the account/config default.
  model?: string;
  /// Chosen mode (`AgentModePreset.value`), or undefined to let the engine
  /// decide (its own default, or the mode it saved with the conversation).
  mode?: string;
  /// Chosen effort (`AgentEffortPreset.value`), or undefined for the default.
  effort?: string;
  /// Whether this terminal has prior scrollback (affects the "fresh"/"resuming" note).
  hasScrollback: boolean;
  /// The session is the project's coordinator: its CLI loads the console's
  /// MCP server from the file the backend prepared for this terminal.
  coordinator?: boolean;
  /// The terminal's shell is cmd.exe (Windows): how a variable is written.
  windowsShell?: boolean;
}

/// The PTY variable that holds the coordinator's MCP config path. Lockstep
/// with `coordinator_service::MCP_ENV`. The launch command names the
/// variable and the shell expands it inside quotes: no path of the machine
/// is ever typed.
export const COORDINATOR_MCP_ENV = "AGENT_CONSOLE_COORDINATOR_MCP";

/// The constant a coordinator launch adds, per shell family.
export function coordinatorLaunchArgs(windowsShell: boolean): string {
  return windowsShell
    ? ` --mcp-config "%${COORDINATOR_MCP_ENV}%"`
    : ` --mcp-config "$${COORDINATOR_MCP_ENV}"`;
}

export interface AgentProfile {
  kind: AgentKind;
  /// Human-facing name ("Claude", "Codex").
  label: string;
  /// Glyph for the agent chooser.
  icon: string;
  /// Bare binary name — resolved from the user's PATH by the login shell that
  /// runs the PTY (we type this as text, we do not spawn it ourselves).
  binName: string;
  /// Command that repairs authentication interactively (browser OAuth can't be
  /// fixed headless). Typed into a fresh PTY by the "fix login" flow. This is
  /// the floor: it must work on every version of the CLI we might meet.
  loginCmd: string;
  /// Better login command, available only on recent CLIs — used when a runtime
  /// probe proves the CLI understands it (see resolveLoginCmd). Undefined when
  /// the agent has nothing newer to offer.
  modernLoginCmd?: string;
  /// Model/tuning presets for the chooser and the pill.
  models: AgentModelPreset[];
  /// What the model selector is called for this engine ("Model"; Codex's
  /// presets are reasoning-effort levels of one model, so there it is "Effort").
  modelNoun: string;
  /// Modes the composer offers for this engine, in menu order.
  modes: AgentModePreset[];
  /// Shown with the mode menu: what this engine cannot do, said plainly.
  modeNote?: string;
  /// Effort levels the composer offers. Empty ⇒ `effortNote` says why.
  efforts: AgentEffortPreset[];
  effortNote?: string;
  /// Explain-simply mode: the console adds a fixed instruction to each
  /// prompt through the engine's prompt hook. Set ⇒ the engine has no such
  /// hook and the composer says this instead of offering the switch.
  explainUnsupported?: string;
  /// Map a canonical model name the CLI reports (Claude's PostModelSwitch hook
  /// sends ids like `claude-opus-5`) back to one of our preset values, or
  /// undefined when it matches no preset. Absent on agents that never report
  /// what they loaded — then we only ever know our own intent.
  matchModelPreset?: (canonical: string) => string | undefined;
  /// Coordinator sessions: set ⇒ this engine cannot start one, and the
  /// chooser says this instead of offering the option.
  coordinatorUnsupported?: string;
  /// Whether "Rewind to this turn" can fork this agent's conversation by
  /// truncating its transcript (M9). Claude-only: the fork copies
  /// `~/.claude/projects/<slug>/<sid>.jsonl` cut at a turn boundary and
  /// resumes the copy; Codex has no known equivalent, so on Codex sessions
  /// the action is not offered at all (same criterion as StopFailure).
  supportsTranscriptFork: boolean;
  /// Build the command typed into the PTY when this terminal spawns/resumes.
  buildLaunch: (ctx: LaunchContext) => AgentLaunch;
}

const CLAUDE_MODELS: AgentModelPreset[] = [
  { value: "fable", label: "Fable", intent: "Hardest problems / deep work", icon: "🌌" },
  { value: "opus", label: "Opus", intent: "Plan / architecture", icon: "🧠" },
  { value: "sonnet", label: "Sonnet", intent: "Implement", icon: "🔨" },
  { value: "haiku", label: "Haiku", intent: "Quick edits / format", icon: "⚡" },
];

/// Codex tunes a single model via reasoning effort rather than swapping models,
/// so the "model" we store is the effort level and we encode it as a config
/// override. This avoids guessing model ids while still giving the same
/// plan/implement/quick spectrum as Claude.
const CODEX_MODELS: AgentModelPreset[] = [
  { value: "high", label: "High effort", intent: "Plan / architecture", icon: "🧠" },
  { value: "medium", label: "Medium effort", intent: "Implement", icon: "🔨" },
  { value: "low", label: "Low effort", intent: "Quick edits / format", icon: "⚡" },
];

/// Claude Code 2.1.333, checked on a real session: `--permission-mode` and
/// `--effort` are accepted together with `--resume` and keep the session id;
/// `/plan` switches a running session to plan mode. The other modes can only
/// be reached live with Shift+Tab, which cycles — so they apply at launch.
const CLAUDE_MODES: AgentModePreset[] = [
  {
    value: "default",
    label: "Ask",
    intent: "Asks before edits and commands",
    launchArgs: " --permission-mode default",
  },
  {
    value: "acceptEdits",
    label: "Accept edits",
    intent: "Edits files without asking; still asks for commands",
    launchArgs: " --permission-mode acceptEdits",
  },
  {
    value: "plan",
    label: "Plan",
    intent:
      "Reads and proposes a plan; no edits until you approve it. The plan shows as a card; you approve it in Claude's own dialog and the ledger records it",
    launchArgs: " --permission-mode plan",
    liveInput: "/plan",
  },
  {
    value: "auto",
    label: "Auto",
    intent: "Claude's classifier decides what to ask; needs an account that has it",
    launchArgs: " --permission-mode auto",
  },
];

const CLAUDE_EFFORTS: AgentEffortPreset[] = ["low", "medium", "high", "xhigh", "max"].map((v) => ({
  value: v,
  label: v,
  launchArgs: ` --effort ${v}`,
}));

/// Codex 0.172, checked on a real TUI: `/permissions <profile>` sets the
/// profile whatever the current one is, and `-s` / `--approve-for-me` are
/// accepted by `codex resume`. Plan is a separate "collaboration mode" with
/// no launch flag: `/plan` enters it and only Shift+Tab leaves it.
const CODEX_MODES: AgentModePreset[] = [
  {
    value: "read-only",
    label: "Read only",
    intent: "Reads; asks before any edit or command",
    launchArgs: " -s read-only",
    liveInput: "/permissions :read-only",
  },
  {
    value: "workspace",
    label: "Workspace",
    intent: "Edits inside the workspace; asks you for the rest",
    launchArgs: " -s workspace-write",
    liveInput: "/permissions :workspace --reviewer=user",
  },
  {
    value: "approve-for-me",
    label: "Workspace, auto review",
    intent: "Codex's automatic reviewer answers its approval requests",
    launchArgs: " --approve-for-me",
    liveInput: "/permissions :workspace --reviewer=auto_review",
  },
  {
    value: "plan",
    label: "Plan",
    intent:
      "Sent now as /plan; Codex has no launch flag for it. Codex asks to implement the plan in its own dialog: no plan card here, and that answer is not in the ledger",
    liveInput: "/plan",
  },
];

/// OpenCode 1.19: the agent is chosen with `--agent` at launch; in a running
/// TUI only Tab (which cycles) or a picker changes it.
const OPENCODE_MODES: AgentModePreset[] = [
  {
    value: "build",
    label: "Build",
    intent: "The build agent: edits and runs under your permission rules",
    launchArgs: " --agent build",
  },
  {
    value: "plan",
    label: "Plan",
    intent:
      "The plan agent: reads and proposes, does not edit. OpenCode presents the plan as a message: no plan card here, and nothing about it in the ledger",
    launchArgs: " --agent plan",
  },
];

const CLAUDE: AgentProfile = {
  kind: "claude",
  label: "Claude",
  icon: "✶",
  binName: "claude",
  // Fallback for old CLIs: plain interactive claude detects broken credentials
  // and walks through the re-login itself. Claude Code 2.1.41 added the real
  // thing — `claude auth login` goes straight to the OAuth flow instead of
  // booting a whole TUI session, so we prefer it whenever it exists.
  loginCmd: "claude",
  modernLoginCmd: "claude auth login",
  models: CLAUDE_MODELS,
  // No live switch for model or effort: typed `/model` and `/effort` save the
  // value as the user's default for every project, which is more than "this
  // session". Both go on the launch command instead.
  modelNoun: "Model",
  modes: CLAUDE_MODES,
  modeNote: "Plan is sent to the running session. The other modes start with the next launch.",
  efforts: CLAUDE_EFFORTS,
  // Claude reports canonical ids (`claude-opus-5`, `claude-haiku-4-5`); the
  // preset value is the family word inside them. Family names are distinct
  // enough that a substring match can't confuse two of them.
  matchModelPreset: (canonical) => {
    const c = canonical.toLowerCase();
    return CLAUDE_MODELS.find((p) => c.includes(p.value))?.value;
  },
  supportsTranscriptFork: true,
  buildLaunch: (ctx) => {
    // Only do precise --resume when we captured a session id (from the hook).
    // Never `claude --continue`: it picks the LAST claude session globally, so
    // multiple stopped terminals would all converge on the same conversation.
    let cmd: string;
    let label: string;
    let note: string;
    if (isSafeSessionId(ctx.agentSessionId) && ctx.transcriptExists === false) {
      // Our id, no conversation under it yet: reserve it. From here on every
      // hook event, the rewind fork and the Testigo ledger agree on the id
      // from turn 0 — nothing waits for a hook to learn it.
      cmd = `claude --session-id ${ctx.agentSessionId}`;
      label = `claude (${ctx.agentSessionId.slice(0, 8)}…)`;
      note = ctx.hasScrollback
        ? "starting fresh (no conversation on disk for this id)"
        : "starting";
    } else if (isSafeSessionId(ctx.agentSessionId)) {
      cmd = `claude --resume ${ctx.agentSessionId}`;
      label = `claude (${ctx.agentSessionId.slice(0, 8)}…)`;
      note = "auto-resuming";
    } else {
      cmd = "claude";
      label = "claude";
      note = ctx.hasScrollback ? "starting fresh (no session id)" : "starting";
    }
    if (isValidModel(ctx.model)) {
      cmd += ` --model ${ctx.model}`;
      label += ` · ${ctx.model}`;
    }
    if (ctx.coordinator) {
      cmd += coordinatorLaunchArgs(ctx.windowsShell === true);
      label += " · coordinator";
    }
    return withModeAndEffort({ cmd, label, note }, CLAUDE, ctx);
  },
};

const CODEX: AgentProfile = {
  kind: "codex",
  label: "Codex",
  icon: "◆",
  binName: "codex",
  loginCmd: "codex login",
  models: CODEX_MODELS,
  // The presets are effort levels, applied on (re)launch. (`/model <id>
  // --reasoning=<level>` exists but needs the model id, which we don't hold.)
  modelNoun: "Effort",
  modes: CODEX_MODES,
  modeNote:
    "Sent to the running session. Codex does not report its mode back, and it leaves Plan only with Shift+Tab in the terminal.",
  efforts: [],
  coordinatorUnsupported:
    "Not available for Codex: it has no launch flag that loads an MCP server from a file.",
  // No known way to rewind/fork a Codex rollout at a turn boundary.
  supportsTranscriptFork: false,
  buildLaunch: (ctx) => {
    // Precise resume by id, mirroring Claude: the session id is captured by the
    // UserPromptSubmit hook (Codex ships the same hooks system now). Never
    // `codex resume --last`: like `claude --continue` it's global and would make
    // several stopped terminals converge on the same conversation.
    let cmd: string;
    let label: string;
    let note: string;
    if (isSafeSessionId(ctx.agentSessionId)) {
      cmd = `codex resume ${ctx.agentSessionId}`;
      label = `codex (${ctx.agentSessionId.slice(0, 8)}…)`;
      note = "auto-resuming";
    } else {
      cmd = "codex";
      label = "codex";
      note = ctx.hasScrollback ? "starting fresh (no session id)" : "starting";
    }
    // Encode the chosen effort as a config override rather than a model id
    // (Codex tunes one model — currently GPT-5.x — via reasoning effort).
    if (isValidModel(ctx.model)) {
      cmd += ` -c model_reasoning_effort=${ctx.model}`;
      label += ` · ${ctx.model}`;
    }
    return withModeAndEffort({ cmd, label, note }, CODEX, ctx);
  },
};

/// OpenCode: an open-source CLI over many providers. Models are
/// `provider/model` ids read from the CLI per project (no static presets);
/// `#variant` picks a reasoning variant where the model offers one. It has
/// no hooks; the console's witness plugin (installed into OpenCode's config)
/// reports the session id with the first prompt, so a terminal session
/// resumes by id (`opencode -s <id>`) exactly like Claude and Codex.
const OPENCODE: AgentProfile = {
  kind: "opencode",
  label: "OpenCode",
  icon: "⬡",
  binName: "opencode",
  loginCmd: "opencode auth login",
  models: [],
  modelNoun: "Model",
  modes: OPENCODE_MODES,
  modeNote:
    "Starts with the next launch. In the terminal, Tab switches agent; OpenCode does not report it back.",
  efforts: [],
  effortNote:
    "OpenCode has no launch flag for the reasoning variant. Ctrl+T cycles it in the terminal.",
  explainUnsupported:
    "Not available for OpenCode: it has no prompt hook the console can add the instruction through.",
  coordinatorUnsupported:
    "Not available for OpenCode: it has no launch flag that loads an MCP server from a file.",
  supportsTranscriptFork: false,
  buildLaunch: (ctx) => {
    let cmd = "opencode";
    let label = "opencode";
    let note = "starting";
    // Precise resume by id, as for Claude and Codex: the id comes from our
    // own plugin's prompt event (never `--continue`, which is global).
    if (isSafeSessionId(ctx.agentSessionId)) {
      cmd += ` -s ${ctx.agentSessionId}`;
      note = "auto-resuming";
    } else if (ctx.hasScrollback) {
      note = "starting fresh (no session id captured — the plugin reports it on the first prompt)";
    }
    if (isValidModel(ctx.model)) {
      cmd += ` --model ${ctx.model}`;
      label += ` · ${ctx.model}`;
    }
    return withModeAndEffort({ cmd, label, note }, OPENCODE, ctx);
  },
};

/// Append the chosen mode's and effort's launch flags. Both are looked up in
/// the profile's own presets: a stored value that matches none (a hand-edited
/// sessions file, a preset a later build dropped) adds nothing.
function withModeAndEffort(
  launch: AgentLaunch,
  profile: AgentProfile,
  ctx: LaunchContext,
): AgentLaunch {
  let { cmd, label } = launch;
  const mode = modePreset(profile, ctx.mode);
  if (mode?.launchArgs) {
    cmd += mode.launchArgs;
    label += ` · ${mode.label}`;
  }
  const effort = profile.efforts.find((e) => e.value === ctx.effort);
  if (effort) {
    cmd += effort.launchArgs;
    label += ` · ${effort.label} effort`;
  }
  return { ...launch, cmd, label };
}

/// The profile's preset for a stored mode value, or undefined.
export function modePreset(
  profile: AgentProfile,
  mode: string | undefined | null,
): AgentModePreset | undefined {
  return mode ? profile.modes.find((m) => m.value === mode) : undefined;
}

/// What an engine's own report of its mode (`permission_mode` in a hook)
/// means in this profile's vocabulary. Only Claude's report is specific
/// enough to use: Codex says `default` for every profile and for Plan, and
/// OpenCode says nothing. A mode we never offer (`bypassPermissions`) has no
/// preset and is shown verbatim by the caller.
export function reportedMode(
  profile: AgentProfile,
  reported: string | undefined | null,
): AgentModePreset | undefined {
  return profile.kind === "claude" ? modePreset(profile, reported) : undefined;
}

const PROFILES: Record<AgentKind, AgentProfile> = {
  claude: CLAUDE,
  codex: CODEX,
  opencode: OPENCODE,
};

/// All profiles in display order (used by the agent chooser).
export const AGENT_PROFILES: AgentProfile[] = [CLAUDE, CODEX, OPENCODE];

/// The glyph of an engine, for feeds that mark who spoke.
export function engineGlyph(engine: AgentKind | string | null | undefined): string {
  return profileFor(asAgentKind(engine ?? undefined)).icon;
}

/// Resolve a profile, falling back to the default agent for undefined/unknown.
export function profileFor(agent: AgentKind | undefined): AgentProfile {
  return PROFILES[agent ?? DEFAULT_AGENT] ?? PROFILES[DEFAULT_AGENT];
}

/// Narrow a persisted/free-form string to a known AgentKind, or undefined.
export function asAgentKind(s: string | undefined | null): AgentKind | undefined {
  return s === "claude" || s === "codex" || s === "opencode" ? s : undefined;
}

/// Model/tuning values are interpolated into a shell command written to the PTY,
/// so they must be shell-safe. Presets and full ids are `[A-Za-z0-9._-]+`;
/// OpenCode ids add `/` (`provider/model`) and `#` (a reasoning variant),
/// both inert to the shell inside a word. Anything else is rejected
/// (treated as "no model").
const MODEL_RE = /^[A-Za-z0-9._\-/#]+$/;

export function isValidModel(model: string | undefined | null): model is string {
  return (
    typeof model === "string" && model.length > 0 && model.length <= 96 && MODEL_RE.test(model)
  );
}

/// Session ids also end up interpolated into the PTY launch command
/// (`claude --resume <id>` / `codex resume <id>`). They come from our own hook
/// events, but the events file is world-writable state — validate before the
/// shell ever sees one. Claude and Codex ids are UUID-ish; same charset as
/// models is exactly right.
export function isSafeSessionId(id: string | undefined | null): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 128 && MODEL_RE.test(id);
}

/// What to store on a session after its CLI reports it switched to `canonical`
/// — or null when what we already hold is right and must be left alone.
///
/// We store *intent* (the preset the user picked, e.g. `opus`, which always
/// tracks the newest Opus). A switch report is the first time we learn what is
/// actually loaded, and the two only need reconciling when they disagree:
///
/// - Same family (`opus` vs `claude-opus-5`) ⇒ null. Our alias already says the
///   truth, and replacing it with a pinned id would quietly freeze the session
///   on one release of that model at the next resume.
/// - Different family ⇒ the preset value for it, so the pill reads "Haiku" and
///   `--model haiku` resumes into the same place.
/// - No matching preset (a model this build has never heard of) ⇒ the canonical
///   id verbatim: shown as-is in the pill and replayed exactly on resume. Better
///   an unfamiliar name than a familiar lie.
///
/// A name we couldn't safely put in the launch command is ignored entirely —
/// the event comes from a world-writable events file, same rule as session ids.
export function reconcileSwitchedModel(
  agent: AgentKind | undefined,
  current: string | undefined,
  canonical: string,
): string | null {
  if (!isValidModel(canonical)) return null;
  const profile = profileFor(agent);
  const preset = profile.matchModelPreset?.(canonical);
  if (preset && current && profile.matchModelPreset?.(current) === preset) return null;
  const next = preset ?? canonical;
  return current === next ? null : next;
}

/// Human-facing label for a model value within a given agent. Known presets get
/// their label; custom values are shown verbatim.
export function modelLabel(model: string | undefined | null, agent?: AgentKind): string {
  if (!model) return "default";
  const preset = profileFor(agent).models.find((p) => p.value === model);
  return preset ? preset.label : model;
}
