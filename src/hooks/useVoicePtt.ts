import { useEffect } from "react";

import { useVoiceStore } from "../stores/voiceStore";

/// Push-to-talk: hold Ctrl+Space to record, release Space to transcribe into
/// the active session's composer. Ctrl+Shift+M toggles voice mode on/off.
/// (It was Ctrl+Shift+V, which is also "paste" in the terminal and "paste as
/// plain text" in every text field: each paste turned voice on by itself.)
/// Capture-phase listeners so the hold wins over xterm's own key handling
/// (Ctrl+Space would otherwise send NUL to the PTY) — but only while voice
/// mode is on; with voice off the terminal sees every key as before.

/// True for the chord that turns voice mode on/off. Exported for tests — pure.
export function isVoiceToggleKey(e: {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
}): boolean {
  return e.code === "KeyM" && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !e.repeat;
}

export function useVoicePtt() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isVoiceToggleKey(e)) {
        // Stopped here so xterm does not also send Ctrl+M (Enter) to the PTY.
        e.preventDefault();
        e.stopPropagation();
        void useVoiceStore.getState().toggle();
        return;
      }
      if (e.code === "Space" && (e.ctrlKey || e.metaKey) && !e.repeat) {
        const { phase, pttStart } = useVoiceStore.getState();
        if (phase === "ready") {
          e.preventDefault();
          e.stopPropagation();
          void pttStart();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const { phase, pttStop } = useVoiceStore.getState();
      if (phase === "listening") {
        e.preventDefault();
        e.stopPropagation();
        void pttStop();
      }
    };
    // Losing focus mid-hold means we'll never see the keyup — drop the take.
    const onBlur = () => {
      void useVoiceStore.getState().pttCancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}
