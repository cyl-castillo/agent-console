import { describe, expect, it } from "vitest";
import { sessionLine, type SessionLineTurn } from "./sessionLine";

const turn = (over: Partial<SessionLineTurn> = {}): SessionLineTurn => ({
  toolResults: 0,
  tools: [],
  files: [],
  filesTruncated: false,
  summary: "",
  failed: false,
  interrupted: false,
  ...over,
});

describe("sessionLine", () => {
  it("needs you: names the tool to approve, never its input", () => {
    expect(sessionLine({ state: "needs-you", approvalTools: ["Bash"] })).toEqual({
      text: "Approve · Bash",
      tone: "strong",
    });
    expect(sessionLine({ state: "needs-you", approvalTools: ["Bash", "Edit", "Edit"] })?.text).toBe(
      "Approve · Bash (+2)",
    );
  });

  it("needs you: a plan is said as a plan", () => {
    expect(sessionLine({ state: "needs-you", approvalTools: ["ExitPlanMode"] })?.text).toBe(
      "Plan ready for your review",
    );
  });

  it("needs you: the CLI's own prompt is said by its kind, with a fallback", () => {
    expect(sessionLine({ state: "needs-you", waitingKind: "agent_needs_input" })?.text).toBe(
      "Asked you a question",
    );
    expect(sessionLine({ state: "needs-you", waitingKind: "permission_prompt" })?.text).toBe(
      "Asks permission in the terminal",
    );
    expect(sessionLine({ state: "needs-you", waitingKind: "something_new" })?.text).toBe(
      "Waits for you in the terminal",
    );
    expect(sessionLine({ state: "needs-you" })?.text).toBe("Waits for you in the terminal");
    // The kind is the engine's string: a property of Object is not a label.
    for (const kind of ["constructor", "toString", "__proto__", ""]) {
      expect(sessionLine({ state: "needs-you", waitingKind: kind })?.text).toBe(
        "Waits for you in the terminal",
      );
    }
  });

  it("a tool name is one bounded line", () => {
    const text = sessionLine({
      state: "needs-you",
      approvalTools: [`mcp__server__${"x".repeat(80)}\nrm -rf /`],
    })!.text;
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThanOrEqual("Approve · ".length + 40);
    expect(text.endsWith("…")).toBe(true);
  });

  it("working: counts the tool calls and names the last one", () => {
    expect(sessionLine({ state: "working" })?.text).toBe("No tool calls yet");
    expect(sessionLine({ state: "working", turn: turn() })?.text).toBe("No tool calls yet");
    expect(
      sessionLine({
        state: "working",
        turn: turn({ toolResults: 1, tools: [{ tool: "Read" }] }),
      }),
    ).toEqual({ text: "1 tool call · last Read", tone: "muted" });
    expect(
      sessionLine({
        state: "working",
        turn: turn({ toolResults: 2, tools: [{ tool: "Read" }, { tool: "Edit" }] }),
      })?.text,
    ).toBe("2 tool calls · last Edit");
  });

  it("working: past the timeline's cap it stops naming a last tool", () => {
    expect(
      sessionLine({
        state: "working",
        turn: turn({ toolResults: 75, tools: [{ tool: "Read" }, { tool: "Edit" }] }),
      })?.text,
    ).toBe("75 tool calls");
  });

  it("done: what the turn left — files, then the first line of what it said", () => {
    expect(sessionLine({ state: "done" })?.text).toBe("Finished");
    expect(sessionLine({ state: "done", turn: turn() })?.text).toBe("Finished");
    expect(
      sessionLine({
        state: "done",
        turn: turn({
          files: [1, 2, 3],
          summary: "\n  Added a token bucket per API key.\nSecond paragraph.",
        }),
      }),
    ).toEqual({ text: "3 files changed · Added a token bucket per API key.", tone: "muted" });
    expect(sessionLine({ state: "done", turn: turn({ files: [1] }) })?.text).toBe("1 file changed");
    expect(
      sessionLine({ state: "done", turn: turn({ files: [1], filesTruncated: true }) })?.text,
    ).toBe("1+ files changed");
  });

  it("done: a refused or interrupted turn says so", () => {
    expect(
      sessionLine({ state: "done", turn: turn({ failed: true, error: "rate_limit" }) }),
    ).toEqual({ text: "Failed · rate_limit", tone: "strong" });
    expect(
      sessionLine({ state: "done", turn: turn({ interrupted: true, files: [1, 2] }) })?.text,
    ).toBe("Interrupted · 2 files changed");
  });

  it("idle and stopped have nothing to say", () => {
    expect(sessionLine({ state: "idle" })).toBeNull();
    expect(sessionLine({ state: "stopped", turn: turn({ summary: "x" }) })).toBeNull();
  });
});
