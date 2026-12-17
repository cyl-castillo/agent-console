import { Mic, MicOff, Square, Volume2 } from "lucide-react";
import { useVoiceStore } from "../../../stores/voiceStore";
import { IconButton } from "../../../ui/IconButton";
import { Spinner } from "../../../ui/Spinner";
import { Tooltip } from "../../../ui/Tooltip";
import { micState } from "./micState";

/// The microphone beside Send: voice mode's switch, its state, and dictation
/// into the prompt of the session on screen. It writes; it never sends.
export function ComposerMic({ sessionId, disabled }: { sessionId: string; disabled?: boolean }) {
  const phase = useVoiceStore((s) => s.phase);
  const speaking = useVoiceStore((s) => s.speaking);
  const approval = useVoiceStore((s) => s.approvalStage !== null);
  const progress = useVoiceStore((s) => s.progress);
  const pct = progress?.total ? Math.round((progress.downloaded / progress.total) * 100) : null;
  const st = micState({ phase, speaking, approval, pct });
  const press = () => {
    const v = useVoiceStore.getState();
    if (st.kind === "enable") void v.toggle();
    else if (st.kind === "talk") void v.pttStart("composer", sessionId);
    else if (st.kind === "stop") void v.pttStop();
    else if (st.kind === "hush") void v.hush();
  };
  return (
    <Tooltip content={st.hint}>
      <IconButton
        label={st.label}
        icon={
          st.kind === "busy" ? (
            <Spinner />
          ) : st.kind === "stop" ? (
            <Square />
          ) : st.kind === "hush" ? (
            <Volume2 />
          ) : st.kind === "enable" ? (
            <MicOff />
          ) : (
            <Mic />
          )
        }
        onClick={press}
        // Busy states stay focusable (aria-disabled): a control that drops
        // out of the tab order mid-take loses the keyboard's place.
        aria-disabled={st.kind === "busy" || undefined}
        disabled={disabled}
        className={st.kind === "stop" ? "bg-[var(--danger-08)] text-danger" : undefined}
        data-testid="composer-mic"
        data-voice={st.kind}
      />
    </Tooltip>
  );
}
