import {
  modePreset,
  reportedMode,
  type AgentModePreset,
  type AgentProfile,
} from "../../../agents/profiles";
import type { TerminalSession } from "../../../stores/terminalsStore";

/// U3c: what the composer's mode / model / effort selectors do with a pick.
/// Pure — the component sends the input and writes the store.
///
/// The rule (decided 2026-12-01): a choice goes on the launch command. It is
/// sent to the running agent only where the engine has an input that sets
/// exactly that value (Claude's `/plan`, Codex's `/permissions <profile>` and
/// `/plan`). Everything else waits for the next launch, and the row says so.

export type Setting = "mode" | "model" | "effort";

export interface ModePick {
  /// Type-and-submit this into the running session now.
  send?: string;
  /// Store this as the session's mode (`null` clears it). Absent ⇒ leave the
  /// stored mode alone (a mode the engine cannot be launched in).
  store?: string | null;
  /// The running process is now in this mode: nothing waits for a launch.
  applied?: boolean;
}

/// Why a mode cannot be picked right now, or null when it can.
export function modeBlocked(
  preset: AgentModePreset,
  live: boolean,
  turnRunning: boolean,
): string | null {
  if (preset.launchArgs) return null;
  // Live-only (Codex's Plan): needs a running, idle agent to be typed into.
  if (!live) return "Start the session first: this mode can only be sent to a running agent.";
  if (turnRunning) return "Wait for the turn to end: the agent only takes this between turns.";
  return null;
}

export function pickMode(
  preset: AgentModePreset | null,
  live: boolean,
  turnRunning: boolean,
): ModePick {
  if (!preset) return { store: null };
  const sendNow = live && !turnRunning && !!preset.liveInput;
  if (sendNow) {
    return preset.launchArgs
      ? { send: preset.liveInput, store: preset.value, applied: true }
      : { send: preset.liveInput };
  }
  return preset.launchArgs ? { store: preset.value } : {};
}

/// Which of the session's choices the running process does not have yet.
/// Empty for a stopped session (the next launch takes them all) and for one
/// the console did not launch an agent in.
export function pendingSettings(session: TerminalSession): Setting[] {
  const ran = session.launchedWith;
  if (session.status !== "live" || !ran) return [];
  const out: Setting[] = [];
  if ((session.mode ?? null) !== (ran.mode ?? null)) out.push("mode");
  if ((session.model ?? null) !== (ran.model ?? null)) out.push("model");
  if ((session.effort ?? null) !== (ran.effort ?? null)) out.push("effort");
  return out;
}

/// The label on the mode selector, and where it comes from.
///
/// - `reported`: the engine's own word on the session's latest witnessed
///   prompt (Claude only — see `reportedMode`). It wins while nothing is
///   pending and it is newer than the last pick made here, because the human
///   may have changed mode in the terminal. It is display only: the next
///   launch still uses the mode chosen here, if one was.
/// - `chosen`: what was picked here.
/// - `default`: nothing picked, nothing reported — the engine decides.
export interface ModeLabel {
  label: string;
  source: "reported" | "chosen" | "default";
}

export function modeLabel(
  profile: AgentProfile,
  session: Pick<TerminalSession, "mode" | "modeSetAtMs">,
  /// The latest witnessed prompt's mode and when it was submitted.
  lastReported: { mode: string; ts: number } | undefined,
  pending: boolean,
): ModeLabel {
  const chosen = modePreset(profile, session.mode);
  // A report older than the last pick describes the mode before it.
  const fresh = lastReported && lastReported.ts > (session.modeSetAtMs ?? 0);
  if (!pending && profile.kind === "claude" && lastReported && fresh) {
    const said = lastReported.mode;
    const known = reportedMode(profile, said);
    // A mode we never offer (bypassPermissions, dontAsk) is shown verbatim.
    return { label: known?.label ?? said, source: "reported" };
  }
  if (chosen) return { label: chosen.label, source: "chosen" };
  return { label: "Default mode", source: "default" };
}
