/// What the composer's microphone is and does in each state of voice mode.
/// Exported for tests — pure.
export function micState(v: {
  phase: "off" | "loading" | "ready" | "listening" | "transcribing";
  speaking: boolean;
  approval: boolean;
  pct: number | null;
}): { kind: "enable" | "busy" | "talk" | "stop" | "hush"; label: string; hint: string } {
  if (v.phase === "off")
    return {
      kind: "enable",
      label: "Turn on voice",
      hint: "Turn on voice (Ctrl+Shift+M). The first time it downloads the speech model (~190 MB); after that it runs on this machine.",
    };
  if (v.phase === "loading")
    return {
      kind: "busy",
      label: v.pct != null ? `Voice is loading, ${v.pct}%` : "Voice is loading",
      hint: "Getting the speech model ready…",
    };
  if (v.phase === "transcribing")
    return { kind: "busy", label: "Transcribing", hint: "Turning what you said into text…" };
  if (v.phase === "listening")
    return {
      kind: "stop",
      label: "Stop and write what I said",
      hint: "Listening — click again when you are done",
    };
  if (v.speaking)
    return {
      kind: "hush",
      label: "Silence the console",
      hint: "The console is talking — click to silence it",
    };
  if (v.approval)
    return {
      kind: "busy",
      label: "Voice is asking about an approval",
      hint: "The console is asking you about an approval",
    };
  return {
    kind: "talk",
    label: "Dictate the prompt",
    hint: "Dictate: click, talk, click again. The words land in the prompt for you to read and send. Hold Ctrl+Space for voice commands.",
  };
}
