import { isPlanRequest } from "../lib/planDecision";
import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { ipc } from "../ipc/tauri";
import { useApprovalStore } from "./approvalStore";
import { useToastStore } from "./toastStore";
import { assessCommand } from "../permissions/rules";
import type { ApprovalRequest, VoiceModelProgress } from "../types/domain";
import { parseYesNo } from "../voice/grammar";
import { askAssistantAloud, runVoiceCommand } from "../voice/execute";
import { turnAnnouncement } from "../voice/announce";
import { describeTurnFailure } from "../lib/turnFailure";
import { useTerminalsStore } from "./terminalsStore";
import { usePromptQueueStore } from "./promptQueueStore";
import { draftWithDictation } from "../voice/dictation";

export { parseYesNo };

export type VoicePhase = "off" | "loading" | "ready" | "listening" | "transcribing";

interface VoiceState {
  phase: VoicePhase;
  /// Model download progress while phase === "loading" (null otherwise).
  progress: VoiceModelProgress | null;
  /// Voice-input language reported by the backend ("es" by default).
  lang: string;
  /// Spoken-output engine the backend picked ("piper", "spd-say", "say", "sapi", "none").
  ttsEngine: string;
  /// True while the console is talking (any utterance).
  speaking: boolean;
  /// Non-null while an approval is being announced / spoken-confirmed.
  approvalStage: "speaking" | "listening" | null;
  error: string | null;
  toggle: () => Promise<void>;
  /// Who the take in progress is for: the grammar (null), the console's
  /// assistant (its own talk button), or the prompt being written for a
  /// session (the composer's microphone).
  pttTarget: "assistant" | "composer" | null;
  /// The session whose draft a composer take lands in: the one on screen
  /// when the microphone was pressed, not the one on screen when it ends.
  pttSession: string | null;
  pttStart: (to?: "assistant" | "composer", sessionId?: string) => Promise<void>;
  pttStop: () => Promise<void>;
  /// Abort a hold without typing anything (e.g. window lost focus mid-hold).
  pttCancel: () => Promise<void>;
  /// Say something and resolve once heard; false = cut short.
  say: (text: string) => Promise<boolean>;
  /// Silence the console.
  hush: () => Promise<void>;
}

export const useVoiceStore = create<VoiceState>((set, get) => ({
  phase: "off",
  progress: null,
  lang: "es",
  ttsEngine: "none",
  speaking: false,
  approvalStage: null,
  error: null,
  pttTarget: null,
  pttSession: null,

  toggle: async () => {
    const { phase } = get();
    if (phase === "loading" || phase === "transcribing") return;
    if (phase === "off") {
      set({ phase: "loading", error: null, progress: null });
      try {
        const status = await ipc.voiceEnable();
        set({ phase: "ready", progress: null, lang: status.language, ttsEngine: status.ttsEngine });
      } catch (e) {
        set({ phase: "off", error: String(e), progress: null });
        useToastStore.getState().show(`Voice: ${String(e)}`, "error");
      }
    } else {
      try {
        await ipc.voiceDisable();
      } catch {
        /* ignore */
      }
      set({
        phase: "off",
        progress: null,
        approvalStage: null,
        speaking: false,
        pttTarget: null,
        pttSession: null,
      });
    }
  },

  pttStart: async (to, sessionId) => {
    if (get().phase !== "ready" || get().approvalStage) return;
    if (to === "composer" && !sessionId) return;
    set({
      phase: "listening",
      speaking: false,
      pttTarget: to ?? null,
      pttSession: to === "composer" ? (sessionId ?? null) : null,
    });
    try {
      // The backend cuts off any speech before opening the mic (barge-in);
      // the cue tells the user the floor is theirs.
      await ipc.voiceEarcon("listen").catch(() => {});
      await ipc.voicePttStart();
    } catch (e) {
      set({ phase: "ready", error: String(e), pttTarget: null, pttSession: null });
      useToastStore.getState().show(`Voice: ${String(e)}`, "error");
    }
  },

  pttStop: async () => {
    if (get().phase !== "listening") return;
    const to = get().pttTarget;
    const draftFor = get().pttSession;
    set({ phase: "transcribing" });
    try {
      const text = (await ipc.voicePttStop()).trim();
      // A command when it reads like one (keys, a panel, a session, yes/no to
      // a question on screen); dictation into the composer otherwise. A
      // silent take (released too early, mic still opening) says so instead
      // of doing nothing.
      if (text) {
        void ipc.voiceEarcon("done").catch(() => {});
        // The assistant's turn is not awaited: the mic is free meanwhile.
        if (to === "assistant") void askAssistantAloud(text);
        else if (to === "composer" && draftFor) {
          // The composer's microphone only writes: the words wait in the
          // prompt for the human to read and send. Nothing is typed into the
          // agent and no command is run from here.
          const q = usePromptQueueStore.getState();
          q.setDraft(draftFor, draftWithDictation(q.drafts[draftFor] ?? "", text));
        } else await runVoiceCommand(text);
      } else {
        void ipc.voiceEarcon("error").catch(() => {});
        useToastStore
          .getState()
          .show(get().lang.startsWith("es") ? "No escuché nada" : "Didn't hear anything", "info");
      }
    } catch (e) {
      useToastStore.getState().show(`Voice: ${String(e)}`, "error");
    } finally {
      set({ phase: "ready", pttTarget: null, pttSession: null });
    }
  },

  pttCancel: async () => {
    if (get().phase !== "listening") return;
    try {
      await ipc.voicePttStop();
    } catch {
      /* ignore */
    }
    set({ phase: "ready", pttTarget: null, pttSession: null });
  },

  say: async (text) => {
    set({ speaking: true });
    try {
      return await ipc.voiceSpeak(text);
    } catch (e) {
      // A silent console is a bug the user can't see: name the cause.
      useToastStore.getState().show(`Voice: ${String(e)}`, "error");
      return false;
    } finally {
      set({ speaking: false });
    }
  },

  hush: async () => {
    await ipc.voiceStopSpeaking().catch(() => {});
    set({ speaking: false });
  },
}));

/// Spoken end of turn: what the agent said last, in two sentences, when voice
/// is on and nothing else is being announced. Failures say their reason.
async function announceTurn(
  payload: { termId?: string; summary?: string } | undefined,
): Promise<void> {
  const v = useVoiceStore.getState();
  if (v.phase !== "ready" || v.approvalStage) return;
  const termId = payload?.termId;
  const terms = useTerminalsStore.getState();
  const name = termId ? terms.sessions.find((t) => t.id === termId)?.name : undefined;
  const isActive = !termId || termId === terms.activeId;
  await v.say(turnAnnouncement(payload?.summary, name, isActive, v.lang.startsWith("es")));
}

async function announceFailure(
  payload: { termId?: string; error?: string } | undefined,
): Promise<void> {
  const v = useVoiceStore.getState();
  if (v.phase !== "ready" || v.approvalStage) return;
  const termId = payload?.termId;
  const name = termId
    ? useTerminalsStore.getState().sessions.find((t) => t.id === termId)?.name
    : undefined;
  await v.say(describeTurnFailure(payload?.error, name).message);
}

export async function attachVoiceListeners(): Promise<UnlistenFn> {
  const offs: UnlistenFn[] = [];
  offs.push(
    await listen<VoiceModelProgress>("voice://model-progress", (e) => {
      useVoiceStore.setState({ progress: e.payload });
    }),
  );
  offs.push(
    await listen<{ termId?: string; summary?: string }>("hook://turn_end", (e) => {
      void announceTurn(e.payload);
    }),
  );
  offs.push(
    await listen<{ termId?: string; error?: string }>("hook://turn_failed", (e) => {
      void announceFailure(e.payload);
    }),
  );
  return () => offs.forEach((u) => u());
}

// --- Spoken approvals ---------------------------------------------------------
// With voice mode on, an incoming approval request is announced aloud and a
// short mic window listens for "sí" / "no". Anything else (silence, ambiguity,
// voice off, dangerous commands) leaves the visual ApprovalModal in charge.

const handledApprovals = new Set<string>();

/// Watch the approval queue and voice-announce each new head request.
export function attachVoiceApprovalWatcher(): () => void {
  return useApprovalStore.subscribe((s) => {
    const head = s.queue[0];
    if (head) void announceApproval(head);
  });
}

async function announceApproval(req: ApprovalRequest): Promise<void> {
  const voice = useVoiceStore.getState();
  if (voice.phase !== "ready" || voice.approvalStage) return;
  if (handledApprovals.has(req.id)) return;
  if (handledApprovals.size > 500) handledApprovals.clear();
  handledApprovals.add(req.id);

  const es = voice.lang.startsWith("es");
  const stillPending = () => useApprovalStore.getState().queue.some((r) => r.id === req.id);
  // Same rule as the modal's Ctrl+Enter: dangerous commands need a deliberate
  // click — a spoken "sí" must not be able to bypass that gate.
  const cmd = typeof req.input?.command === "string" ? req.input.command : "";
  const dangerous = req.tool === "Bash" && assessCommand(cmd)?.level === "dangerous";

  try {
    useVoiceStore.setState({ approvalStage: "speaking" });
    const announce = speechFor(req, es);
    const { say } = useVoiceStore.getState();
    if (isPlanRequest(req)) {
      // U4a: a plan is read, not heard, and it is not approved by voice.
      await say(
        es
          ? "El agente presentó un plan: revísalo en pantalla."
          : "The agent presented a plan: review it on screen.",
      );
      return;
    }
    if (dangerous) {
      await say(
        es
          ? `${announce}. Esta acción es peligrosa: confírmala en pantalla.`
          : `${announce}. This action is dangerous: confirm it on screen.`,
      );
      return;
    }
    const heardOut = await say(es ? `${announce}. ¿Apruebo?` : `${announce}. Approve?`);
    // Cut short (the user grabbed the mic, or a newer announcement): the
    // question never landed, so don't listen for an answer to it.
    if (!heardOut || !stillPending()) return;
    useVoiceStore.setState({ approvalStage: "listening" });
    const heard = await ipc.voiceListen(4);
    if (!stillPending()) return;
    const verdict = parseYesNo(heard);
    if (verdict === "yes") {
      await useApprovalStore.getState().decide(req.id, "allow", "approved by voice");
      void say(es ? "Hecho." : "Done.").catch(() => {});
    } else if (verdict === "no") {
      await useApprovalStore.getState().decide(req.id, "deny", "denied by voice");
      void say(es ? "Denegado." : "Denied.").catch(() => {});
    } else {
      void say(es ? "No te entendí. Usa el modal." : "I didn't catch that. Use the modal.").catch(
        () => {},
      );
    }
  } catch {
    // TTS or mic hiccup — the visual modal is still there as fallback.
  } finally {
    useVoiceStore.setState({ approvalStage: null });
    // A request queued while we were busy never re-fires the subscriber.
    const next = useApprovalStore.getState().queue[0];
    if (next && !handledApprovals.has(next.id)) void announceApproval(next);
  }
}

/// Short spoken description of what the agent wants to do.
/// Exported for tests — pure.
export function speechFor(req: ApprovalRequest, es: boolean): string {
  const inp = req.input ?? {};
  if (req.tool === "Bash") {
    const desc = typeof inp.description === "string" && inp.description ? inp.description : null;
    const cmd = typeof inp.command === "string" ? inp.command : "";
    const what = desc ?? (cmd.length > 120 ? `${cmd.slice(0, 120)}…` : cmd);
    return es ? `El agente quiere ejecutar: ${what}` : `The agent wants to run: ${what}`;
  }
  if (typeof inp.file_path === "string") {
    const file = inp.file_path.split("/").pop() ?? inp.file_path;
    const verbEs: Record<string, string> = {
      Write: "escribir",
      Edit: "editar",
      MultiEdit: "editar",
      StrReplace: "editar",
      Read: "leer",
      NotebookEdit: "editar",
    };
    return es
      ? `El agente quiere ${verbEs[req.tool] ?? `usar ${req.tool} en`} el archivo ${file}`
      : `The agent wants to ${req.tool.toLowerCase()} the file ${file}`;
  }
  return es
    ? `El agente quiere usar la herramienta ${req.tool}`
    : `The agent wants to use the ${req.tool} tool`;
}
