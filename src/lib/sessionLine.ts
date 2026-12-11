import type { AgentState } from "../ui/StatusGlyph";
import { PLAN_TOOL } from "./planDecision";

/// What the list knows about a session's latest turn (a slice of the ledger's
/// `TimelineTurn`, so the function stays pure and testable without the stores).
export interface SessionLineTurn {
  toolResults: number;
  /// Capped in the timeline: past the cap the last entry is no longer the
  /// last tool, and the line stops naming one.
  tools: { tool: string }[];
  files: unknown[];
  filesTruncated: boolean;
  summary: string;
  failed: boolean;
  error?: string;
  interrupted: boolean;
}

export interface SessionLineInputs {
  state: AgentState;
  /// Tools of the approvals waiting on this session, oldest first.
  approvalTools?: string[];
  /// The notification the CLI raised at its own prompt, when it names this
  /// session.
  waitingKind?: string;
  turn?: SessionLineTurn;
}

export interface SessionLine {
  text: string;
  /// "strong" is a call to act (or a failure); "muted" is a report.
  tone: "strong" | "muted";
}

const TOOL_MAX = 40;
const SUMMARY_MAX = 160;

/// A tool's name is the engine's string: one line, bounded. Never its input —
/// a command line can carry a credential and the list is always on screen.
function toolName(raw: string): string {
  const one = raw.replace(/\s+/g, " ").trim();
  return one.length > TOOL_MAX ? `${one.slice(0, TOOL_MAX - 1)}…` : one;
}

function firstLine(raw: string): string {
  const line =
    raw
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/// By notification kind. A Map: the kind is the engine's string, and a plain
/// object would answer "constructor" with a function.
const WAITING = new Map<string, string>([
  ["permission_prompt", "Asks permission in the terminal"],
  ["agent_needs_input", "Asked you a question"],
  ["elicitation_dialog", "Asks for input in the terminal"],
  ["elicitation_url_dialog", "Asks for input in the terminal"],
]);

/// The row's third line: why the session needs you, what it is doing, or what
/// its last turn left. Null when there is nothing to say (idle, stopped).
export function sessionLine(i: SessionLineInputs): SessionLine | null {
  const { turn } = i;
  switch (i.state) {
    case "needs-you": {
      const tools = i.approvalTools ?? [];
      if (tools.length > 0) {
        const first = tools[0];
        const more = tools.length > 1 ? ` (+${tools.length - 1})` : "";
        return {
          text:
            first === PLAN_TOOL
              ? `Plan ready for your review${more}`
              : `Approve · ${toolName(first)}${more}`,
          tone: "strong",
        };
      }
      return {
        text: WAITING.get(i.waitingKind ?? "") ?? "Waits for you in the terminal",
        tone: "strong",
      };
    }
    case "working": {
      if (!turn || turn.toolResults === 0) return { text: "No tool calls yet", tone: "muted" };
      // Past the timeline's cap the list of tools is no longer complete.
      const last =
        turn.toolResults === turn.tools.length
          ? turn.tools[turn.tools.length - 1]?.tool
          : undefined;
      return {
        text: `${plural(turn.toolResults, "tool call")}${last ? ` · last ${toolName(last)}` : ""}`,
        tone: "muted",
      };
    }
    case "done": {
      if (!turn) return { text: "Finished", tone: "muted" };
      if (turn.failed) {
        return {
          text: `Failed${turn.error ? ` · ${toolName(turn.error)}` : ""}`,
          tone: "strong",
        };
      }
      const files =
        turn.files.length > 0
          ? `${turn.files.length}${turn.filesTruncated ? "+" : ""} file${turn.files.length === 1 && !turn.filesTruncated ? "" : "s"} changed`
          : "";
      const said = firstLine(turn.summary);
      const parts = [turn.interrupted ? "Interrupted" : "", files, said].filter(Boolean);
      return { text: parts.length > 0 ? parts.join(" · ") : "Finished", tone: "muted" };
    }
    default:
      return null;
  }
}
