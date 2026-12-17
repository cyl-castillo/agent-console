import { describe, expect, it } from "vitest";
import { micState } from "./micState";

const base = { phase: "ready", speaking: false, approval: false, pct: null } as const;

describe("micState (what the composer's microphone does on a press)", () => {
  it("turns voice on when it is off, and says what the first time costs", () => {
    const s = micState({ ...base, phase: "off" });
    expect(s.kind).toBe("enable");
    expect(s.hint).toContain("190 MB");
  });
  it("does nothing while the model loads or a take is transcribed", () => {
    expect(micState({ ...base, phase: "loading", pct: 42 })).toMatchObject({
      kind: "busy",
      label: "Voice is loading, 42%",
    });
    expect(micState({ ...base, phase: "transcribing" }).kind).toBe("busy");
  });
  it("opens a take when ready and closes it while listening", () => {
    expect(micState(base).kind).toBe("talk");
    expect(micState({ ...base, phase: "listening" }).kind).toBe("stop");
  });
  it("silences the console while it talks, and stays out of a spoken approval", () => {
    expect(micState({ ...base, speaking: true }).kind).toBe("hush");
    expect(micState({ ...base, approval: true }).kind).toBe("busy");
  });
});
