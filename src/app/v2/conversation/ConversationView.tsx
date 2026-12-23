import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowDown,
  Clock,
  MessageSquare,
  Paperclip,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { typeIntoActiveSession } from "../../../lib/termInput";
import { cn } from "@/lib/cn";
import type { TermInputDetail } from "../../../components/Terminal";
import { useChangesStore } from "../../../stores/changesStore";
import { ipc, pickAttachFiles } from "../../../ipc/tauri";
import { useBudgetStore } from "../../../stores/budgetStore";
import { useSessionStore } from "../../../stores/sessionStore";
import { useTerminalsStore } from "../../../stores/terminalsStore";
import { useShellStore } from "../../../stores/shellStore";
import { useToastStore } from "../../../stores/toastStore";
import type { TimelineTurn } from "../../../stores/proofStore";
import { useUIStore } from "../../../stores/uiStore";
import { useWorkbenchStore } from "../../../stores/workbenchStore";
import { queueFor, sentFor, usePromptQueueStore } from "../../../stores/promptQueueStore";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { Kbd } from "../../../ui/Kbd";
import { Textarea } from "../../../ui/Field";
import { Tooltip } from "../../../ui/Tooltip";
import { IconButton } from "../../../ui/IconButton";
import { newSession } from "../../actions";
import { TurnBlock } from "./blocks";
import { StatusGlyph } from "../../../ui/StatusGlyph";
import { useSessionTimeline } from "./useSessionTimeline";
import { useTranscriptWatch } from "./useTranscriptWatch";
import { saidText, streamFor } from "./stream";
import { draftWithDropped } from "./dropPaths";
import { SessionCards } from "./SessionCards";
import { ComposerSuggest } from "./ComposerSuggest";
import { ComposerSettings } from "./ComposerSettings";
import { ComposerMic } from "./ComposerMic";
import { useVoiceStore } from "../../../stores/voiceStore";
import { useComposerSuggest } from "./useComposerSuggest";
import { useApprovalStore } from "../../../stores/approvalStore";
import { useHooksHealthStore } from "../../../stores/hooksHealthStore";
import {
  BOOT_TIMEOUT_MS,
  isBooting,
  signalsFor,
  useTermSignalsStore,
} from "../../../stores/termSignalsStore";
import { INTERRUPT_GRACE_MS, UNWITNESSED_GRACE_MS, holdsQueue } from "./pendingPrompts";
import { hasLiveTurn } from "../../../lib/promptQueueDrain";
import { copyText } from "../../../lib/clipboard";

/// Closer than this to the end counts as "reading the latest".
const NEAR_BOTTOM_PX = 80;
/// A turn's height before it is measured (prompt + a few tool calls).
const TURN_ESTIMATE_PX = 180;

/// The conversation the app renders itself (F4): the session's turns from the
/// ledger, newest at the bottom and kept in view, a composer that types into
/// the PTY, and the terminal one keystroke away in the drawer.
export function ConversationView() {
  const { session, turns } = useSessionTimeline();
  // F5: the agent's words as the CLI writes them, per turn. Memoised per
  // turn so the clock tick does not hand every row a new object.
  const transcript = useTranscriptWatch(session);
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const setCenterTab = useUIStore((s) => s.setTab);
  const selectFile = useChangesStore((s) => s.setSelected);
  const setWorkbenchTab = useWorkbenchStore((s) => s.setTab);
  const drawerOpen = useShellStore((s) => s.drawerOpen);
  const toggleDrawer = useShellStore((s) => s.toggleDrawer);
  const showToast = useToastStore((s) => s.show);
  // The draft, the queue and the echoes belong to the session, not to this
  // view: switching session shows that session's own, and never sends what
  // was being written for another agent.
  const sessionKey = session?.id ?? "";
  const draft = usePromptQueueStore((s) => s.drafts[sessionKey] ?? "");
  // Read at call time: the drop listener below is registered once, and a
  // file dropped after switching session must land in the session on screen.
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const setDraft = useCallback((next: string | ((d: string) => string)) => {
    const store = usePromptQueueStore.getState();
    const key = sessionKeyRef.current;
    store.setDraft(key, typeof next === "function" ? next(store.drafts[key] ?? "") : next);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Files dropped on the conversation land in the draft as quoted paths —
  // what dropping on the terminal does, for the view that stands in for it.
  // Tauri intercepts webview drag&drop, so HTML5 drop events never fire and
  // this webview event (which carries real OS paths) is the only source. The
  // element under the cursor decides: a drop on the terminal drawer, or on a
  // dialog above this view, is not ours.
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type !== "drop") return;
        const root = rootRef.current;
        const box = draftRef.current;
        if (!root || !box || box.disabled) return;
        const scale = window.devicePixelRatio || 1;
        const under = document.elementFromPoint(
          e.payload.position.x / scale,
          e.payload.position.y / scale,
        );
        if (!under || !root.contains(under)) return;
        const paths = e.payload.paths;
        setDraft((d) => draftWithDropped(d, paths));
        box.focus();
      })
      .then((un) => {
        if (gone) un();
        else off = un;
      })
      .catch(() => {});
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  const goTo = useShellStore((s) => s.goTo);
  // Ctrl+E / palette "compose prompt": the conversation's draft IS the
  // composer — bring Sessions up and focus it.
  useEffect(
    () =>
      useUIStore.subscribe((s, prev) => {
        if (!s.composerOpen || prev.composerOpen) return;
        goTo("sessions");
        useUIStore.getState().setComposerOpen(false);
        window.setTimeout(() => draftRef.current?.focus(), 0);
      }),
    [goTo],
  );
  // What was sent and not yet witnessed as a prompt: shown at once, so the
  // click never looks like nothing happened (the ledger line arrives through
  // the hook a moment later, or never if the hooks are off — then the echo
  // stays with its note).
  // Kept per session and pruned by the queue's drain as the ledger witnesses
  // each one.
  const pending = usePromptQueueStore((s) => sentFor(s.sent, session?.id));

  const last = turns.length > 0 ? turns[turns.length - 1] : null;
  const lastOpen = last !== null && last.endTs === null;
  const hasTurns = turns.length > 0;
  const streams = useMemo(() => turns.map((t) => streamFor(transcript, t)), [transcript, turns]);
  const selectedTurnId = useShellStore((s) => s.selectedTurnId);
  const selectTurn = useShellStore((s) => s.selectTurn);
  // A closed turn only needs the clock for "today / yesterday": once a minute.
  const minuteNow = Math.floor(now / 60_000) * 60_000;

  // F6: the thread is virtualised — 200 turns render a screenful.
  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => TURN_ESTIMATE_PX,
    overscan: 4,
    getItemKey: (i) => turns[i].turnId ?? `i${i}`,
  });
  const totalSize = virtualizer.getTotalSize();

  // Announce a turn closing to assistive tech (role="log" is polite by
  // default, but a virtualised row may never enter the DOM).
  const [announce, setAnnounce] = useState("");
  const closedRef = useRef<{ id: string | null; endTs: number | null }>({ id: null, endTs: null });
  useEffect(() => {
    if (!last) return;
    const prev = closedRef.current;
    if (prev.id === last.turnId && prev.endTs === null && last.endTs !== null) {
      setAnnounce(
        `Turn finished${last.summary ? `: ${last.summary.slice(0, 160)}` : ""}${last.failed ? " (failed)" : ""}`,
      );
    }
    closedRef.current = { id: last.turnId, endTs: last.endTs };
  }, [last]);

  // A launch with no banner yet: the boot card's deadlines run on the clock.
  const bootPending = useTermSignalsStore((s) => {
    const g = signalsFor(s.bySession, session?.id);
    return g.booting && !g.ready;
  });
  // The clock ticks only while something is moving: the live turn's
  // duration, an unwitnessed echo, an Interrupt in its grace, a boot.
  useEffect(() => {
    if (!lastOpen && pending.length === 0 && !bootPending) {
      setNow(Date.now());
      return;
    }
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lastOpen, pending.length, bootPending]);

  // Interrupt, taken at its word: Codex closes the turn through its hook,
  // Claude never does. Pressing it marks the open turn "stopping"; after the
  // grace with no close the turn shows as cut short and liveTurn lets go.
  const stopping = usePromptQueueStore((s) => (session ? s.interrupted[session.id] : undefined));
  const setStopping = usePromptQueueStore((s) => s.setInterrupted);
  useEffect(() => {
    if (session && stopping && (!lastOpen || last?.turnId !== stopping.turnId))
      setStopping(session.id, null);
  }, [session, stopping, setStopping, lastOpen, last?.turnId]);
  const stoppedLocally = !!stopping && lastOpen && now - stopping.at >= INTERRUPT_GRACE_MS;
  // The same rule the drain applies to a session that is not on screen.
  const liveTurn = hasLiveTurn(turns, stopping, now);

  // End-anchored. Whether the reader is at the end is measured when THEY
  // scroll (before anything grows under them), never after the DOM grew —
  // measured after, a long reply had already pushed the end out of reach and
  // the view stayed put without a word. Away from the end, growth raises a
  // pill instead of moving the view.
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(false);
  // While following the end, only a scroll UP lets go: the virtualised rows
  // measure themselves as they come in and the list shifts under the view
  // (down, never up), which must not read as the human leaving the end.
  const lastTop = useRef(0);
  const measure = () => {
    const el = listRef.current;
    if (!el || el.clientHeight === 0) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    const up = el.scrollTop < lastTop.current - 1;
    lastTop.current = el.scrollTop;
    atBottom.current = atBottom.current ? !(up && !near) : near;
    if (atBottom.current) setUnseen(false);
  };
  const toBottom = () => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    atBottom.current = true;
    setUnseen(false);
  };
  const shown = useRef({ turns: 0, height: 0 });
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const first = shown.current.turns === 0 && turns.length > 0;
    const grew = el.scrollHeight > shown.current.height;
    shown.current = { turns: turns.length, height: el.scrollHeight };
    if (first || atBottom.current) toBottom();
    else if (grew && el.clientHeight > 0) setUnseen(true);
  }, [turns, pending, totalSize]);
  // The Sessions zone stays mounted while hidden (display:none → 0 px tall),
  // and the drawer changes the list's height: re-anchor to the end when the
  // box becomes visible for the first time or resizes while at the bottom.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let anchoredVisible = el.clientHeight > 0;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === 0) return;
      if (!anchoredVisible || atBottom.current) el.scrollTop = el.scrollHeight;
      anchoredVisible = true;
    });
    ro.observe(el);
    return () => ro.disconnect();
    // Re-attach once turns exist: the first anchoring needs real content.
  }, [hasTurns]);

  // D10: a different identity reads what the turn changed and argues
  // against it; the verdict lands in the ledger and the Inbox.
  const review = (termId: string, turnId: string) => {
    const root = useSessionStore.getState().project?.root;
    if (!root) return;
    showToast("Review requested — the verdict will land in the Inbox", "info");
    ipc
      .reviewTurn(root, termId, turnId)
      .catch((e) => showToast(`Review failed: ${String(e)}`, "error"));
  };

  const deliver = async (text: string): Promise<boolean> => {
    const ok = await typeIntoActiveSession(text, { submit: true });
    if (ok && session) usePromptQueueStore.getState().markSent(session.id, text, Date.now());
    return ok;
  };
  const resume = useTerminalsStore((s) => s.resume);
  const send = async () => {
    if (budgetPaused) {
      showToast("Budget reached — decide in the card before sending more", "error");
      return;
    }
    const text = draft.trim();
    if (!text) return;
    if (session && !sessionLive) {
      // F4: a stopped session resumes from the composer; the prompt waits
      // for the CLI and goes out as its own turn.
      resume(session.id);
      enqueue(session.id, text);
      setDraft("");
      showToast("Resuming the session — your prompt goes out when the CLI is up", "info");
      draftRef.current?.focus();
      return;
    }
    if (booting && session) {
      enqueue(session.id, text);
      setDraft("");
      showToast("Queued — the CLI is still starting; it goes out at the prompt", "info");
      return;
    }
    // Sending is reading the latest: the echo lands in view.
    atBottom.current = true;
    // The delivery takes a beat: clear the draft of the session it went to,
    // not of whichever one is on screen by then.
    const sentFrom = sessionKey;
    const ok = await deliver(text);
    if (ok) {
      usePromptQueueStore.getState().setDraft(sentFrom, "");
      showToast(`Sent to ${session?.name ?? "the session"}`, "success");
      draftRef.current?.focus();
    } else showToast("No live session to send to — copied to the clipboard instead", "info");
  };

  // Ctrl+Enter: queue for later. The prompt waits here, visible and
  // removable, and goes out on its own when the session is live and has no
  // live turn — one at a time, so each lands as its own turn.
  const sessionLive = session?.status === "live";
  // F2: a breached budget is a hard pause — the turn was interrupted and
  // nothing more goes to the agent until the card's decision is recorded.
  const budgetPaused = useBudgetStore((s) =>
    session ? s.breached[session.id] !== undefined : false,
  );
  // F3: while the CLI boots, nothing is typed at the shell — sends queue.
  const sig = useTermSignalsStore((s) => signalsFor(s.bySession, session?.id));
  const booting = sessionLive && isBooting(sig, now);
  // A boot that ran out its deadline is over in the store too, so the clock
  // above stops ticking for it.
  const sessionId = session?.id;
  const bootExpired = sig.booting && !sig.ready && now - (sig.bootedAt ?? now) >= BOOT_TIMEOUT_MS;
  useEffect(() => {
    if (sessionId && bootExpired) useTermSignalsStore.getState().clear(sessionId, []);
  }, [sessionId, bootExpired]);
  const waitingApproval = useApprovalStore((s) => s.queue.some((r) => r.termId === session?.id));
  const hooksVerdict = useHooksHealthStore((s) => s.verdict.kind);
  const queued = usePromptQueueStore((s) => queueFor(s.bySession, session?.id));
  const enqueue = usePromptQueueStore((s) => s.enqueue);
  const removeQueued = usePromptQueueStore((s) => s.remove);
  const queueLater = () => {
    const text = draft.trim();
    if (!text || !session) return;
    enqueue(session.id, text);
    setDraft("");
    showToast(
      !sessionLive
        ? "Queued — goes out when the session is live again"
        : liveTurn
          ? "Queued — goes out when this turn ends"
          : "Queued — going out now",
      "info",
    );
    draftRef.current?.focus();
  };
  // The last send holds the queue until it is witnessed, or for the grace
  // period when nothing witnesses it (hooks off). Sending the queue is the
  // drain's job (lib/promptQueueDrain.ts), for this session and the others.
  const queueHeld = holdsQueue(pending, now);
  // U3b: `@` finds a project file, `/` an installed skill or command.
  const projectRoot = useSessionStore((s) => s.project?.root ?? null);
  // U3c: what the engine said its mode was on the latest witnessed prompt.
  const lastTurn = turns[turns.length - 1];
  const lastReportedMode = useMemo(
    () =>
      lastTurn?.permissionMode ? { mode: lastTurn.permissionMode, ts: lastTurn.ts } : undefined,
    [lastTurn?.permissionMode, lastTurn?.ts],
  );
  const suggest = useComposerSuggest({ draft, setDraft, box: draftRef, session, projectRoot });
  // Attach: the same quoted paths a drop writes, from a file dialog or from an
  // image on the clipboard (saved to a temp file, as the terminal's paste does).
  // Both wait (a dialog, a file being written): what comes back goes to the
  // session it was asked for, not to whichever one is on screen by then.
  const appendTo = (key: string, paths: string[]) => {
    const store = usePromptQueueStore.getState();
    store.setDraft(key, draftWithDropped(store.drafts[key] ?? "", paths));
  };
  const attach = async () => {
    const key = sessionKey;
    try {
      const paths = await pickAttachFiles();
      if (paths.length > 0) appendTo(key, paths);
    } catch (e) {
      showToast(`Couldn't open the file dialog: ${String(e)}`, "error");
    }
    draftRef.current?.focus();
  };
  const pasteImage = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    // Text wins, like a native field: only an image-only clipboard is ours.
    if (dt.getData("text/plain")) return;
    const file = Array.from(dt.items)
      .find((it) => it.type.startsWith("image/"))
      ?.getAsFile();
    if (!file) return;
    e.preventDefault();
    const subtype = file.type.split("/")[1] ?? "png";
    const ext = subtype === "jpeg" ? "jpg" : subtype;
    const key = sessionKey;
    file
      .arrayBuffer()
      .then((buf) => ipc.termSavePasteImage(new Uint8Array(buf), ext))
      .then((path) => appendTo(key, [path]))
      .catch((err) => showToast(`Couldn't attach the image: ${String(err)}`, "error"));
  };
  // A take for this session's prompt says so above the box, for the eye and
  // for a screen reader: the microphone's icon alone is easy to miss.
  const voicePhase = useVoiceStore((s) => s.phase);
  const dictating = useVoiceStore(
    (s) =>
      s.pttTarget === "composer" &&
      s.pttSession === sessionKey &&
      (s.phase === "listening" || s.phase === "transcribing"),
  );
  // The box is one line tall and grows with what is written, up to its cap.
  // Measured again when the view's own box changes: the Sessions zone stays
  // mounted while hidden (nothing to measure there), and a narrower column
  // wraps the same text onto more lines.
  const fitDraft = useCallback(() => {
    const el = draftRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, []);
  useLayoutEffect(fitDraft, [fitDraft, draft, sessionKey]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fitDraft);
    ro.observe(root);
    return () => ro.disconnect();
  }, [fitDraft, sessionKey]);
  const interrupt = () => {
    if (!session) return;
    const detail: TermInputDetail = { sessionId: session.id, data: "\x1b" };
    window.dispatchEvent(new CustomEvent("ac:term-input", { detail }));
    setStopping(session.id, { turnId: last?.turnId ?? null, at: Date.now() });
  };
  const openTerminal = useCallback(() => {
    if (!useShellStore.getState().drawerOpen) useShellStore.getState().toggleDrawer();
  }, []);
  const openFile = useCallback(
    (path: string) => {
      void selectFile(path);
      setCenterTab("changes");
    },
    [selectFile, setCenterTab],
  );
  const rerun = (prompt: string) => {
    setDraft(prompt);
  };
  const copy = (text: string) => {
    void copyText(text).then(
      () => showToast("Summary copied", "success"),
      () => showToast("Couldn't copy", "error"),
    );
  };
  // F6: one function per action for every row (memo keeps closed turns
  // still); they read the latest `copy`/`review` through a ref.
  const latest = useRef({ copy, review, rerun });
  latest.current = { copy, review, rerun };
  const copyTurn = useCallback(
    (t: TimelineTurn) =>
      latest.current.copy(saidText(streamFor(transcriptRef.current, t), t.summary)),
    [],
  );
  const rerunTurn = useCallback((t: TimelineTurn) => latest.current.rerun(t.prompt), []);
  const ledgerTurn = useCallback(() => setWorkbenchTab("proof"), [setWorkbenchTab]);
  const reviewTurn = useCallback((t: TimelineTurn) => {
    if (t.termId && t.turnId) latest.current.review(t.termId, t.turnId);
  }, []);
  const selectTurnBlock = useCallback((t: TimelineTurn) => selectTurn(t.turnId), [selectTurn]);

  if (!session) {
    return (
      <EmptyState
        className="h-full"
        icon={<MessageSquare />}
        title="No session selected"
        description="Pick a session on the left, or start one; its turns, tool calls, diffs and proof land here."
        action={
          <Button variant="primary" onClick={newSession}>
            New session
          </Button>
        }
      />
    );
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" data-testid="conversation">
      <div className="relative min-h-0 flex-1">
        <div
          ref={listRef}
          onScroll={measure}
          className="h-full overflow-auto"
          role="log"
          aria-label="Conversation"
          data-testid="conversation-log"
        >
          {turns.length === 0 ? (
            <EmptyState
              className="h-full"
              icon={<MessageSquare />}
              title="No turns yet"
              description={
                hooksVerdict === "off"
                  ? "The hooks are not installed, so nothing the agent does can land here. Install them, or work in the terminal."
                  : "Send a prompt below. Each turn lands here as it happens: prompt, tools, files, tests, proof."
              }
              action={
                <div className="flex items-center gap-2">
                  {hooksVerdict === "off" && (
                    <Button
                      variant="primary"
                      onClick={() =>
                        void ipc
                          .hooksInstall()
                          .then(() => showToast("Hooks installed", "success"))
                          .catch((e) => showToast(`Couldn't install hooks: ${String(e)}`, "error"))
                      }
                    >
                      Install hooks
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    icon={<TerminalSquare size={14} />}
                    onClick={openTerminal}
                  >
                    Open terminal
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="relative w-full" style={{ height: totalSize }} data-testid="turn-list">
              {virtualizer.getVirtualItems().map((vi) => {
                const i = vi.index;
                const t = turns[i];
                const isLast = i === turns.length - 1;
                // Interrupt taken at its word: the open turn reads as cut short
                // once the grace passed with no close from the ledger.
                const turn =
                  isLast && stoppedLocally && stopping
                    ? { ...t, endTs: stopping.at, interrupted: true }
                    : t;
                return (
                  <div
                    key={vi.key}
                    data-index={i}
                    ref={virtualizer.measureElement}
                    className="absolute left-0 top-0 w-full"
                    style={{ transform: `translateY(${vi.start}px)` }}
                  >
                    <TurnBlock
                      turn={turn}
                      live={isLast && liveTurn}
                      waitingApproval={isLast && liveTurn && waitingApproval}
                      now={isLast && liveTurn ? now : minuteNow}
                      stream={streams[i]}
                      onCopyText={copy}
                      onOpenFile={openFile}
                      onCopy={copyTurn}
                      onRerun={rerunTurn}
                      onLedger={ledgerTurn}
                      onReview={t.termId && t.turnId ? reviewTurn : undefined}
                      onMore={openTerminal}
                      selected={!!t.turnId && t.turnId === selectedTurnId}
                      onSelect={selectTurnBlock}
                    />
                  </div>
                );
              })}
            </div>
          )}
          <div className="mx-auto w-full max-w-[52rem]">
            <SessionCards session={session} now={now} lastTurnTs={last?.ts ?? null} />
          </div>
          {pending.map((p) => (
            <div
              key={p.ts}
              className="mx-auto flex w-full max-w-[52rem] flex-col items-end gap-1 px-5 py-2 font-sans text-body"
              data-testid="pending-prompt"
              aria-live="polite"
            >
              <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-3 bg-surface-2 px-3 py-2 text-foreground">
                {p.text}
              </div>
              <div className="flex items-center gap-2 text-caption text-faint-foreground">
                <StatusGlyph state="working" />
                <span>sent to the terminal</span>
                {now - p.ts > UNWITNESSED_GRACE_MS && (
                  <>
                    <span className="text-warn">· not witnessed yet</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={openTerminal}
                      data-testid="echo-open-terminal"
                    >
                      Open terminal
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="sr-only" aria-live="polite" data-testid="turn-announcer">
          {announce}
        </div>
        {unseen && (
          <button
            type="button"
            onClick={toBottom}
            className="unbutton absolute bottom-2 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-pill border border-border bg-surface-2 px-3 py-1 font-sans text-small text-foreground shadow-md hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            data-testid="new-reply-pill"
          >
            <ArrowDown size={14} aria-hidden />
            New reply
          </button>
        )}
      </div>
      {!sessionLive && (
        <div
          className="flex shrink-0 items-center gap-3 border-t border-border bg-surface-1 px-3 py-2 font-sans text-small text-muted-foreground"
          data-testid="resume-banner"
          role="status"
        >
          <span>
            This session is stopped. Resume relaunches its shell and agent with the saved
            scrollback; sending a prompt resumes it too.
          </span>
          <Button size="sm" variant="primary" onClick={() => resume(session.id)}>
            Resume session
          </Button>
        </div>
      )}
      <form
        className="mx-auto flex w-full max-w-[52rem] shrink-0 flex-col gap-2 px-3 pb-3 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        data-testid="composer"
      >
        {suggest.open && suggest.trigger && (
          <ComposerSuggest
            id={suggest.listId}
            trigger={suggest.trigger}
            items={suggest.items}
            index={suggest.index}
            note={suggest.note}
            onPick={suggest.pick}
            onHover={suggest.setIndex}
          />
        )}
        {dictating && (
          <div
            className="flex items-center gap-2 font-sans text-small text-muted-foreground"
            role="status"
            data-testid="composer-voice"
          >
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-pill",
                voicePhase === "listening"
                  ? "bg-danger motion-safe:animate-pulse"
                  : "bg-muted-foreground",
              )}
            />
            {voicePhase === "listening"
              ? "Listening… talk, then click the microphone again"
              : "Writing what you said…"}
          </div>
        )}
        {queued.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="prompt-queue">
            {queued.map((q, i) => (
              <li
                key={q.id}
                className="flex items-start gap-2 rounded-2 border border-dashed border-border px-2 py-1 font-sans text-small text-muted-foreground"
              >
                <Clock size={14} className="mt-0.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 whitespace-pre-wrap text-foreground">{q.text}</span>
                <span className="shrink-0 text-caption text-faint-foreground">
                  {i !== 0
                    ? `#${i + 1}`
                    : !sessionLive
                      ? "waiting for the session to resume"
                      : liveTurn
                        ? "next, when this turn ends"
                        : queueHeld
                          ? "next, after the last send"
                          : "sending…"}
                </span>
                <IconButton
                  size="sm"
                  label="Remove from queue"
                  icon={<X size={14} />}
                  onClick={() => session && removeQueued(session.id, q.id)}
                />
              </li>
            ))}
          </ul>
        )}
        {/* One box holds the prompt and everything that goes with it: the
            text has no border of its own, the box takes the focus ring while
            the caret is in it, and the settings sit under the text instead of
            in a strip of their own. */}
        <div
          className="flex flex-col gap-1 rounded-3 border border-border bg-background px-2 py-1.5 transition-colors dur-2 hover:border-[var(--hover-border)] has-[textarea:focus]:border-primary has-[textarea:focus]:outline-2 has-[textarea:focus]:outline-offset-[-1px] has-[textarea:focus]:outline-ring"
          data-testid="composer-box"
        >
          {/* The prompt and its actions share a line: the box starts one line
              tall and grows with the text, so a short prompt leaves the room to
              the thread. Send is always at the box's bottom right, the
              microphone and Interrupt beside it. In a column too narrow for
              both, the actions drop under the box instead of squeezing it. */}
          <div className="flex flex-wrap items-end justify-end gap-2">
            <Textarea
              ref={draftRef}
              aria-label="Prompt for the agent"
              aria-autocomplete="list"
              aria-controls={suggest.open && suggest.items.length > 0 ? suggest.listId : undefined}
              aria-activedescendant={suggest.activeId}
              disabled={budgetPaused}
              placeholder={
                budgetPaused
                  ? "Budget reached — decide in the card above"
                  : !sessionLive
                    ? "Stopped — Enter resumes the session and sends"
                    : liveTurn
                      ? "Queue the next prompt, or interrupt"
                      : "Tell the agent what to do next…"
              }
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                suggest.onCaret(e.target.selectionStart);
              }}
              onSelect={(e) => suggest.onCaret(e.currentTarget.selectionStart)}
              onPaste={pasteImage}
              rows={1}
              className="max-h-48 min-h-8 min-w-56 flex-1 resize-none border-0 bg-transparent px-1 focus:outline-0 placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap"
              onKeyDown={(e) => {
                if (suggest.onKeyDown(e)) return;
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                // Enter sends, like the terminal it stands in for. Ctrl/Cmd+Enter
                // queues for later (sent when the turn ends). Shift/Alt+Enter
                // adds a line.
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  queueLater();
                } else if (!e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex shrink-0 items-center gap-1">
              <ComposerMic sessionId={session.id} disabled={budgetPaused} />
              {liveTurn && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Square size={12} />}
                  onClick={interrupt}
                  disabled={!!stopping}
                  data-testid="interrupt"
                >
                  {stopping ? "Stopping…" : "Interrupt"}
                </Button>
              )}
              <Tooltip content="Queue for later (Ctrl+Enter): sent on its own when the current turn ends">
                <IconButton
                  label="Queue for later"
                  icon={<Clock size={16} />}
                  disabled={!draft.trim()}
                  onClick={queueLater}
                  data-testid="composer-queue"
                />
              </Tooltip>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!draft.trim()}
                trailing={<Kbd>⏎</Kbd>}
                title="Enter sends · Ctrl+Enter queues for later · Shift+Enter adds a line"
              >
                Send
              </Button>
            </div>
          </div>
          {/* Boxless controls carry their own padding: no gap between them. */}
          <div className="-mx-1 flex flex-wrap items-center">
            <Tooltip
              content={drawerOpen ? "Hide the terminal (Ctrl+`)" : "Show the terminal (Ctrl+`)"}
            >
              <IconButton
                label="Toggle terminal"
                icon={<TerminalSquare size={16} />}
                active={drawerOpen}
                onClick={toggleDrawer}
                data-testid="toggle-drawer"
              />
            </Tooltip>
            <Tooltip content="Attach files — their paths go into the prompt. Type @ to find a project file, / for a skill or command">
              <IconButton
                label="Attach files"
                icon={<Paperclip size={16} />}
                onClick={() => void attach()}
                disabled={budgetPaused}
                data-testid="composer-attach"
              />
            </Tooltip>
            <ComposerSettings
              session={session}
              projectRoot={projectRoot}
              lastReportedMode={lastReportedMode}
              turnRunning={liveTurn}
              booting={booting}
            />
          </div>
        </div>
      </form>
    </div>
  );
}
