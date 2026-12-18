import {
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { Maximize2, Minimize2, PanelBottomClose, PanelBottomOpen } from "lucide-react";
import { Terminal } from "../../components/Terminal";
import { cn } from "@/lib/cn";
import { DRAG_SLOP_PX, pctFromKey, pctFromPointer } from "../../lib/drawerResize";
import { chatFolded, DRAWER_LIMITS, useShellStore } from "../../stores/shellStore";
import { useTerminalsStore, type TerminalSession } from "../../stores/terminalsStore";
import { useUIStore } from "../../stores/uiStore";
import { sessionWaiting } from "../../lib/attention";
import { trustNeedsDecision } from "../../lib/trust";
import { useApprovalStore } from "../../stores/approvalStore";
import { useBudgetStore } from "../../stores/budgetStore";
import { useTrustStore } from "../../stores/trustStore";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { Kbd } from "../../ui/Kbd";
import { Tooltip } from "../../ui/Tooltip";

/// The PTYs, mounted once and for the session's whole life (a closed drawer
/// only hides them). The terminal is the stage: it takes the whole centre
/// by default, and the rendered conversation is the companion one click
/// away ("Show chat"), above it. Drag the strip to resize, or use the arrow
/// keys on its separator; Ctrl+` hides.
export function TerminalDrawer({
  liveTerminals,
  activeTerminal,
  activeStopped,
  shown = true,
  containerRef,
}: {
  liveTerminals: TerminalSession[];
  activeTerminal: TerminalSession | undefined;
  activeStopped: boolean;
  /// False while the Sessions zone itself is hidden (another destination is
  /// up): the PTYs stay mounted, xterm just stops fitting an invisible box.
  shown?: boolean;
  /// The Sessions centre, to size the drawer against while dragging.
  containerRef?: RefObject<HTMLDivElement | null>;
}) {
  const open = useShellStore((s) => s.drawerOpen);
  const pct = useShellStore((s) => s.drawerPct);
  const focus = useShellStore((s) => s.focus);
  const toggleFocus = useShellStore((s) => s.toggleFocus);
  // Folded only while there is a running terminal to put on the stage.
  const terminalLive = activeTerminal?.status === "live";
  const chatCollapsed = useShellStore((s) => chatFolded(s, terminalLive));
  const toggleChat = useShellStore((s) => s.toggleChat);
  // The conversation carries its own Resume, but only its tab shows it: on
  // Changes or Preview, or with the chat folded away, this drawer's is the one.
  const conversationShown = useUIStore((s) => s.tab === "terminal") && !chatCollapsed;
  const setDrawerPct = useShellStore((s) => s.setDrawerPct);
  const approvals = useApprovalStore((s) => s.queue);
  const breached = useBudgetStore((s) => s.breached);
  const trustStatus = useTrustStore((s) => s.status);
  const activeId = useTerminalsStore((s) => s.activeId);
  const resume = useTerminalsStore((s) => s.resume);
  const [dragging, setDragging] = useState(false);
  const pending = useRef<number | null>(null);
  // Where the strip was pressed: the pointer's y, and how far that is below
  // the drawer's top edge. The edge follows the pointer from there.
  const grab = useRef<{ y: number; offset: number } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const stackId = useId();

  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (chatCollapsed || !terminalLive) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    pending.current = null;
    const top = sectionRef.current?.getBoundingClientRect().top ?? e.clientY;
    grab.current = { y: e.clientY, offset: e.clientY - top };
  };
  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!dragging || !grab.current) return;
    // No button held: the press ended somewhere this strip did not hear of.
    if (e.buttons === 0) return cancelDrag();
    // A press that has not travelled is a click, not a drag: nothing moves.
    if (pending.current === null && Math.abs(e.clientY - grab.current.y) < DRAG_SLOP_PX) return;
    const box = containerRef?.current?.getBoundingClientRect();
    if (!box) return;
    const p = pctFromPointer(e.clientY, grab.current.offset, box, DRAWER_LIMITS);
    if (p === null) return;
    pending.current = p;
    if (sectionRef.current) sectionRef.current.style.height = `${p}%`;
  };
  const endDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
    // Only a drag wrote the height by hand; a click left it alone. Leave what
    // React will render for the saved value: when a drag ends on the height it
    // started from nothing re-renders, and a removed height would stay removed.
    if (pending.current !== null) {
      setDrawerPct(pending.current);
      restoreHeight();
    }
    pending.current = null;
    grab.current = null;
  };
  // The height a drag wrote by hand goes back to what React renders: the
  // saved percentage while the drawer still resizes, none once it does not
  // (the session ended or the drawer was hidden with the strip held).
  const restoreHeight = () => {
    const el = sectionRef.current;
    if (!el) return;
    const s = useShellStore.getState();
    if (s.drawerOpen && !chatFolded(s, terminalLive) && terminalLive) {
      el.style.height = `${s.drawerPct}%`;
    } else el.style.removeProperty("height");
  };
  // A press the system took away (pointercancel) saves nothing.
  const cancelDrag = () => {
    setDragging(false);
    if (pending.current !== null) restoreHeight();
    pending.current = null;
    grab.current = null;
  };
  // The smallest percentage that still changes the height: under it the
  // drawer's minimum in px (`min-h-40`) is what shows.
  const floorPct = () => {
    const h = containerRef?.current?.getBoundingClientRect().height ?? 0;
    return h > 0
      ? Math.min(DRAWER_LIMITS[1], Math.max(DRAWER_LIMITS[0], Math.ceil((160 / h) * 100)))
      : DRAWER_LIMITS[0];
  };
  // The same resize without a mouse: the separator takes focus, the arrows
  // move its edge a step, Home and End go to the limits, Enter resets (what
  // a double-click does).
  const keyResize = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      setDrawerPct(null);
      return;
    }
    const floor = floorPct();
    const next = pctFromKey(e.key, Math.max(pct, floor), [floor, DRAWER_LIMITS[1]]);
    if (next === null) return;
    e.preventDefault();
    setDrawerPct(next);
  };

  const waiting = sessionWaiting({
    sessionId: activeTerminal?.id,
    live: activeTerminal?.status === "live",
    approvalTermIds: approvals.map((r) => r.termId),
    breached: Boolean(activeTerminal && breached[activeTerminal.id]),
    trustNeeded: trustNeedsDecision(trustStatus),
  });
  const full = chatCollapsed;
  // A stopped session (or none) has no terminal to show: the drawer is its
  // strip and the "exited" line, and the conversation keeps the rest.
  const sized = open && !full && terminalLive;
  return (
    <section
      ref={sectionRef}
      aria-label="Terminal"
      data-testid="terminal-drawer"
      data-open={open || undefined}
      data-full={full || undefined}
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-t border-border bg-background",
        !open && "h-0 border-t-0",
        open && full && "min-h-0 flex-1",
        sized && "min-h-40",
      )}
      style={sized ? { height: `${pct}%` } : undefined}
    >
      <div
        className={cn(
          "flex h-7 shrink-0 select-none items-center gap-2 border-b border-border bg-surface-1 px-2 font-sans text-caption text-muted-foreground",
          sized && "cursor-row-resize",
          dragging && "bg-[var(--hover)]",
        )}
        data-testid="drawer-strip"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={cancelDrag}
        onDoubleClick={() => sized && setDrawerPct(null)}
        title={
          sized
            ? "Drag or use the arrow keys to resize · double-click or Enter to reset"
            : undefined
        }
      >
        {/* The grip is the separator; the buttons are its neighbours, not
            its children (a separator may not contain focusable content).
            While it resizes it takes focus and says where it is. */}
        <div
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          role={sized ? "separator" : undefined}
          aria-orientation={sized ? "horizontal" : undefined}
          aria-label={sized ? "Resize the terminal" : undefined}
          aria-controls={sized ? stackId : undefined}
          aria-valuenow={sized ? pct : undefined}
          aria-valuemin={sized ? DRAWER_LIMITS[0] : undefined}
          aria-valuemax={sized ? DRAWER_LIMITS[1] : undefined}
          aria-valuetext={sized ? `Terminal ${pct}% of the height` : undefined}
          tabIndex={sized ? 0 : undefined}
          onKeyDown={sized ? keyResize : undefined}
          data-testid="drawer-separator"
        >
          <span className="font-medium text-foreground">Terminal</span>
          {activeTerminal && <span className="truncate">{activeTerminal.name}</span>}
        </div>
        {/* Console first: the cards that hold a session (folder trust, an
            approval, a budget stop) live in the chat. With the chat folded
            the strip says so, or the terminal reads as stuck. */}
        {chatCollapsed && !focus && waiting > 0 && (
          <Chip tone="warn" role="status" data-testid="chat-waiting">
            {waiting} waiting for you in the chat
          </Chip>
        )}
        <Tooltip
          content={
            chatCollapsed
              ? "Show the conversation above the terminal"
              : terminalLive
                ? "Hide the conversation: the terminal takes the whole centre"
                : "The conversation stays while this terminal has nothing running"
          }
        >
          <Button
            size="sm"
            variant="ghost"
            disabled={focus || !terminalLive}
            icon={chatCollapsed ? <PanelBottomClose size={14} /> : <PanelBottomOpen size={14} />}
            onClick={toggleChat}
            onPointerDown={(e) => e.stopPropagation()}
            data-testid="toggle-chat"
          >
            {chatCollapsed ? "Show chat" : "Hide chat"}
          </Button>
        </Tooltip>
        <Tooltip
          content={
            focus
              ? "Leave focus mode: bring the rail, lists and chat back"
              : "Focus mode: the terminal alone — rail, lists, chat and top bar out of the way (Ctrl+Shift+F)"
          }
        >
          <Button
            size="sm"
            variant="ghost"
            icon={focus ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            onClick={toggleFocus}
            onPointerDown={(e) => e.stopPropagation()}
            data-testid="toggle-focus"
          >
            {focus ? "Leave focus" : "Focus"}
          </Button>
        </Tooltip>
        <Tooltip content="Hide or show the terminal">
          <span className="inline-flex items-center gap-0.5">
            <Kbd>Ctrl</Kbd>
            <Kbd>`</Kbd>
          </span>
        </Tooltip>
      </div>
      {activeStopped && activeTerminal && (
        <div className="flex items-center gap-3 px-3 py-2 font-sans text-small text-muted-foreground">
          <span>
            “{activeTerminal.name}” exited.
            {conversationShown
              ? " Its scrollback comes back when you resume it above."
              : " Resume relaunches its shell and agent with the saved scrollback."}
          </span>
          {/* One Resume per screen: the conversation has it when it shows. */}
          {!conversationShown && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => resume(activeTerminal.id)}
              data-testid="drawer-resume"
            >
              Resume session
            </Button>
          )}
        </div>
      )}
      <div
        id={stackId}
        className="terminals-stack"
        style={{ display: activeStopped ? "none" : undefined }}
      >
        {liveTerminals.map((s) => (
          <Terminal key={s.id} session={s} visible={shown && open && s.id === activeId} />
        ))}
      </div>
    </section>
  );
}
