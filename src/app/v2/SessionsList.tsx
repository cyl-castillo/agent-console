import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ChevronRight,
  Copy,
  CopyPlus,
  FileText,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { AgentModelChooser } from "../../components/AgentModelChooser";
import { createSession } from "../../lib/createSession";
import { copyText } from "../../lib/clipboard";
import { useToastStore } from "../../stores/toastStore";
import { ContextMenu, Menu, type MenuItemDef } from "../../ui/Menu";
import { confirmDialog } from "../../stores/confirmStore";
import { useLiveStatusStore } from "../../stores/liveStatusStore";
import { useHandoffStore } from "../../stores/handoffStore";
import { useModelStore } from "../../stores/modelStore";
import { pickInitialAgent } from "../../lib/initialAgent";
import { sessionMatches } from "../../lib/sessionFilter";
import { sessionLine, type SessionLine } from "../../lib/sessionLine";
import { profileFor } from "../../agents/profiles";
import { useAgentStatusStore } from "../../stores/agentStatusStore";
import { usePreflightStore } from "../../stores/preflightStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useShellStore } from "../../stores/shellStore";
import { useTerminalsStore, type TerminalSession } from "../../stores/terminalsStore";
import { Button } from "../../ui/Button";
import { Badge, Chip } from "../../ui/Chip";
import { Input } from "../../ui/Field";
import { ciLabel, ciTone, sessionPr } from "../../lib/prInbox";
import { usePrStore } from "../../stores/prStore";
import { IconButton } from "../../ui/IconButton";
import { SectionHeader } from "../../ui/SectionHeader";
import { StatusGlyph, type AgentState } from "../../ui/StatusGlyph";
import { Tooltip } from "../../ui/Tooltip";
import { useInbox } from "./useInbox";
import { jobThreads, type JobThread } from "../../lib/projectThreads";
import { useRoundtableStore } from "../../stores/roundtableStore";
import { Row } from "../../ui/Row";

/// The vocabulary of a session's state, in the order a glance should read
/// it: ● needs you · ✻ working · ✓ ready (its turn closed) · ∙ idle (nothing
/// asked yet) · ○ stopped. Each group header carries its glyph, so the legend
/// is the list itself.
const GROUPS: { state: AgentState; title: string }[] = [
  { state: "needs-you", title: "Needs you" },
  { state: "working", title: "Working" },
  { state: "done", title: "Ready" },
  { state: "idle", title: "Idle" },
  { state: "stopped", title: "Stopped" },
];
/// Live sessions beyond which attention measurably degrades (2–4 in focus).
const WIP_SOFT_LIMIT = 4;
/// Stopped sessions up to which the group stays open on its own: folding two
/// rows behind a header saves nothing. Past it, the group folds while
/// something is live, so finished work does not push the running work away.
const STOPPED_INLINE_LIMIT = 5;
/// How long "Remove" can be undone before the session is really gone.
export const REMOVE_UNDO_MS = 5000;

function relative(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}
const absolute = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function SessionRow({
  session,
  state,
  line,
  cost,
  pr,
  lastActive,
  now,
  active,
  onActivate,
  renaming,
  onRenameStart,
  onRenameCommit,
  menu,
  tabIndex,
}: {
  session: TerminalSession;
  state: AgentState;
  /// Why it needs you, what it is doing, or what its last turn left.
  line: SessionLine | null;
  cost?: number;
  /// F7: the PR this session's commits are on, with its CI word.
  pr?: { number: number; ci: string };
  lastActive: number;
  now: number;
  active: boolean;
  onActivate: () => void;
  /// F6: the name is an input (double-click or F2 on the row).
  renaming: boolean;
  onRenameStart: () => void;
  onRenameCommit: (name: string | null) => void;
  /// Every action of the row, in the one "…" button and on right-click. The
  /// button has its own slot at the end of the row: it never covers the name.
  menu: MenuItemDef[];
  /// Roving: one row is the tab stop, ↑/↓ move between rows.
  tabIndex: 0 | -1;
}) {
  const [draft, setDraft] = useState(session.name);
  const engine = profileFor(session.agent).label;
  // A name in medium weight where the human is waited on.
  const attention = state === "needs-you";
  const ownLine = Boolean(pr || session.worktree || cost !== undefined);
  useEffect(() => {
    if (renaming) setDraft(session.name);
  }, [renaming, session.name]);
  return (
    <ContextMenu
      items={menu}
      className={cn(
        "group mx-1.5 flex items-stretch rounded-2 transition-colors dur-1 hover:bg-[var(--hover)]",
        active && "bg-[var(--accent-12)]",
      )}
      data-testid={`session-${session.id}`}
      data-state={state}
    >
      <button
        type="button"
        onClick={onActivate}
        onDoubleClick={(e) => {
          e.preventDefault();
          onRenameStart();
        }}
        onKeyDown={(e) => {
          if (e.key === "F2") {
            e.preventDefault();
            onRenameStart();
          }
        }}
        aria-current={active ? "true" : undefined}
        tabIndex={tabIndex}
        data-session-row
        className="unbutton flex min-h-9 min-w-0 flex-1 items-start gap-2 rounded-2 py-1.5 pl-1.5 pr-1 text-left font-sans text-body text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <StatusGlyph state={state} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          {renaming ? (
            <input
              aria-label={`Rename ${session.name}`}
              value={draft}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => onRenameCommit(draft.trim() || null)}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  onRenameCommit(draft.trim() || null);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  onRenameCommit(null);
                }
              }}
              className="block w-full rounded-1 border border-border bg-background px-1 font-sans text-body text-foreground outline-none focus:border-primary"
              data-testid="session-rename"
            />
          ) : (
            <span className="flex min-w-0 items-baseline gap-2">
              <span
                className={cn("min-w-0 flex-1 truncate", attention && "font-medium")}
                data-testid="session-name"
              >
                {session.name}
              </span>
              <span
                className="shrink-0 text-caption text-muted-foreground tabular-nums"
                title={`Last activity ${absolute(lastActive)}`}
              >
                {relative(lastActive, now)}
              </span>
            </span>
          )}
          {/* Who runs it and where: the engine by name, the branch when the
              session has its own, the PR its commits are on. The branch gives
              way first: the chip keeps its width. What the session is at
              follows on the same line; a row with a branch or a PR has no
              room for it there, so it takes a line of its own. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-small text-muted-foreground">
            <span
              className={cn("min-w-0 truncate", !ownLine && line && "max-w-[50%] shrink-0")}
              title={session.model ? `${engine} · ${session.model}` : undefined}
              data-testid="session-where"
            >
              {engine}
              {session.role === "coordinator" && " · coordinator"}
              {session.worktree && (
                <>
                  {" · "}
                  <span className="font-code">{session.worktree.branch}</span>
                </>
              )}
            </span>
            {pr && (
              // Neutral text, coloured dot: a tinted chip over the active
              // row's wash fails contrast in the light theme (axe).
              <Chip
                mono
                className="inline-flex shrink-0 items-center gap-1"
                data-testid="session-pr"
                title={`PR #${pr.number} · ${ciLabel(pr.ci)}`}
              >
                <span
                  aria-hidden
                  className={cn(
                    "inline-block size-1.5 rounded-full",
                    ciTone(pr.ci) === "ok" && "bg-ok",
                    ciTone(pr.ci) === "warn" && "bg-warn",
                    ciTone(pr.ci) === "danger" && "bg-danger",
                    ciTone(pr.ci) === "neutral" && "bg-muted-foreground",
                  )}
                />
                #{pr.number} · {ciLabel(pr.ci)}
              </Chip>
            )}
            {cost !== undefined && (
              <span className="shrink-0 tabular-nums" data-testid="session-cost">
                ${cost.toFixed(2)}
              </span>
            )}
            {line && (
              <>
                {!ownLine && <span aria-hidden>·</span>}
                <span
                  className={cn(
                    "min-w-0 truncate",
                    ownLine ? "basis-full" : "flex-1",
                    // Foreground, not a tint, for the same reason as the chip.
                    line.tone === "strong" ? "text-foreground" : "text-muted-foreground",
                  )}
                  data-testid="session-line"
                >
                  {line.text}
                </span>
              </>
            )}
          </span>
        </span>
      </button>
      {/* Its own slot: shown on hover, on keyboard focus, on the active row
          and while its menu is open — the name and the age stay readable. */}
      <span
        className={cn(
          "flex shrink-0 items-start pr-1 pt-1 opacity-0 transition-opacity dur-1 focus-within:opacity-100 group-hover:opacity-100 has-[[data-popup-open]]:opacity-100",
          active && "opacity-100",
        )}
        data-testid="session-actions"
      >
        <Menu
          items={menu}
          trigger={
            <IconButton
              size="sm"
              label={`Actions for ${session.name}`}
              icon={<MoreHorizontal size={14} />}
              data-testid="session-menu"
            />
          }
        />
      </span>
    </ContextMenu>
  );
}

/// The header of a group that folds (Stopped, History): a real button, so
/// Enter and Space fold it and a screen reader hears the state.
function FoldHeader({
  title,
  count,
  open,
  onToggle,
  leading,
  hint,
  testId,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  leading?: React.ReactNode;
  /// Said at the right while folded (how recent what is inside is).
  hint?: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      data-testid={testId}
      className="unbutton flex h-7 w-full items-center gap-1.5 px-3 text-left font-sans text-small font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <ChevronRight
        size={12}
        className={cn("shrink-0 transition-transform dur-1", open && "rotate-90")}
        aria-hidden
      />
      {leading}
      {title}
      <span className="text-caption font-normal tabular-nums">{count}</span>
      {hint && !open && <span className="ml-auto text-caption font-normal">{hint}</span>}
    </button>
  );
}

/// The Sessions list of the v2 shell: grouped by attention state; each row
/// names its engine and branch and says why it needs you, what it is doing
/// or what its last turn left; cost and age, a visible WIP count. Stopped folds once it
/// is long, History holds the archived ones. A click selects — a stopped
/// session opens to be read, and only Resume starts its process. Rename in
/// place, one menu per row, ↑/↓ between rows. The project files live under
/// Preview.
export function SessionsList() {
  const project = useSessionStore((s) => s.project);
  const { byState, lastActive, lastTurn, approvals, now, activeId, jobs } = useInbox();
  const waiting = useAgentStatusStore((s) => s.waiting);
  const lineFor = (id: string, state: AgentState) =>
    sessionLine({
      state,
      approvalTools: approvals.filter((r) => r.termId === id).map((r) => r.tool),
      waitingKind: waiting?.termId === id ? waiting.kind : undefined,
      turn: lastTurn.get(id),
    });
  const byTerm = useLiveStatusStore((s) => s.byTerm);
  const prOverview = usePrStore((s) => s.overview);
  const prCheckouts = usePrStore((s) => s.checkouts);
  // F7 + U6b: each row carries its own pull request — a worktree session
  // its branch's, a session in the project's checkout the one its commits
  // are on.
  const prEvidence = usePrStore((s) => s.evidenceTerms);
  const prChip = (session: TerminalSession) =>
    sessionPr(session, project?.root ?? null, prOverview, prCheckouts, prEvidence);
  const sessions = useTerminalsStore((s) => s.sessions);
  const setActive = useTerminalsStore((s) => s.setActive);
  const archive = useTerminalsStore((s) => s.archive);
  const restore = useTerminalsStore((s) => s.restore);
  const resume = useTerminalsStore((s) => s.resume);
  const close = useTerminalsStore((s) => s.close);
  const requestHandoff = useHandoffStore((s) => s.request);
  const defaultAgentFor = useModelStore((s) => s.defaultAgentFor);
  const defaultFor = useModelStore((s) => s.defaultFor);
  const preflight = usePreflightStore((s) => s.result);
  const choosing = useShellStore((s) => s.chooserOpen);
  const setChoosing = useShellStore((s) => s.setChooserOpen);
  const rename = useTerminalsStore((s) => s.rename);
  const goTo = useShellStore((s) => s.goTo);
  const showToast = useToastStore((s) => s.show);
  const stoppedChoice = useShellStore((s) => s.stoppedOpen);
  const setStoppedOpen = useShellStore((s) => s.setStoppedOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  // F6: "Remove" hides the row at once and really closes after the undo
  // window; Undo cancels the timer and the row comes back.
  const [removing, setRemoving] = useState<Set<string>>(() => new Set());
  const timers = useRef(new Map<string, number>());
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => window.clearTimeout(id));
  }, []);
  const listRef = useRef<HTMLDivElement>(null);
  // The filter: by name, branch, engine or model. While it holds text, the
  // folds do not apply — a match in Stopped or History shows where it is.
  const [query, setQuery] = useState("");
  const filtering = query.trim() !== "";
  const filterRef = useRef<HTMLInputElement>(null);
  const matches = (s: TerminalSession) =>
    sessionMatches(query, {
      name: s.name,
      engine: profileFor(s.agent).label,
      branch: s.worktree?.branch,
      model: s.model,
    });
  // The palette (or an agent) asked for the filter: focus it once the list
  // is on screen and whatever asked has given the focus back.
  const filterAsked = useShellStore((s) => s.sessionFilterAsked);
  useEffect(() => {
    if (!filterAsked) return;
    // The ask is cleared when it is served, not before: clearing it re-runs
    // this effect, and its cleanup would cancel the focus.
    const t = window.setTimeout(() => {
      filterRef.current?.focus();
      useShellStore.getState().clearSessionFilterAsk();
    }, 50);
    return () => window.clearTimeout(t);
  }, [filterAsked]);
  const focusRow = (which: "first" | "stop") => {
    const rows = listRef.current?.querySelectorAll<HTMLButtonElement>("[data-session-row]");
    if (!rows || rows.length === 0) return;
    const stop = Array.from(rows).find((r) => r.tabIndex === 0);
    (which === "stop" && stop ? stop : rows[0]).focus();
  };

  const live = sessions.filter((s) => s.status === "live" && !s.archived).length;
  // Team jobs sit under the sessions with the same states: one place to
  // see all the work of the project. A click opens the job's room on its
  // team; nothing is started, resumed or approved from here.
  const teamJobs = jobThreads(jobs).filter(
    (t) => !filtering || t.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const attachRoom = useRoundtableStore((s) => s.attachRoom);
  const setRoomView = useRoundtableStore((s) => s.setView);
  const openJob = async (t: JobThread) => {
    await attachRoom(t.id, t.status);
    setRoomView("team");
    window.dispatchEvent(new CustomEvent("ac:open-workbench-tab", { detail: "roundtable" }));
  };
  const archived = sessions.filter((s) => s.archived && !removing.has(s.id) && matches(s));
  // Stopped folds on its own once it is long and something is live; the
  // human's own fold or unfold wins from then on. Folded, it still shows the
  // selected session: what is open in the centre never leaves the list.
  const stoppedCount = (byState.get("stopped") ?? []).filter((s) => !removing.has(s.id)).length;
  const stoppedOpen = stoppedChoice ?? (live === 0 || stoppedCount <= STOPPED_INLINE_LIMIT);
  const groupOf = (state: AgentState) =>
    (byState.get(state) ?? []).filter((s) => !removing.has(s.id) && matches(s));
  const rowsOf = (state: AgentState) => {
    const list = groupOf(state);
    return state === "stopped" && !stoppedOpen && !filtering
      ? list.filter((s) => s.id === activeId)
      : list;
  };
  // The row that holds the tab stop: the active one, else the first shown.
  const shown = GROUPS.flatMap(({ state }) => rowsOf(state));
  const stopId = shown.some((s) => s.id === activeId) ? activeId : (shown[0]?.id ?? null);

  const commitRename = (id: string, name: string | null) => {
    setRenaming(null);
    if (name) rename(id, name);
  };
  const removeSession = (s: TerminalSession) => {
    setRemoving((prev) => new Set(prev).add(s.id));
    const timer = window.setTimeout(() => {
      timers.current.delete(s.id);
      void close(s.id).finally(() =>
        setRemoving((prev) => {
          const next = new Set(prev);
          next.delete(s.id);
          return next;
        }),
      );
    }, REMOVE_UNDO_MS);
    timers.current.set(s.id, timer);
    showToast(`Removed "${s.name}"`, "info", {
      timeoutMs: REMOVE_UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          const t = timers.current.get(s.id);
          if (t !== undefined) {
            window.clearTimeout(t);
            timers.current.delete(s.id);
          }
          setRemoving((prev) => {
            const next = new Set(prev);
            next.delete(s.id);
            return next;
          });
        },
      },
    });
  };
  const openInTerminal = (s: TerminalSession) => {
    if (s.status === "stopped") resume(s.id);
    else setActive(s.id);
    goTo("sessions");
    if (!useShellStore.getState().drawerOpen) useShellStore.getState().toggleDrawer();
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("ac:focus-terminal")), 50);
  };
  const duplicate = (s: TerminalSession) => {
    const { add, persist, setActive: activate } = useTerminalsStore.getState();
    const id = add(s.cwd, `${s.name} (copy)`, s.model, s.agent, s.worktree);
    activate(id);
    void persist();
  };
  const menuFor = (s: TerminalSession): MenuItemDef[] => [
    { label: "Rename", icon: <Pencil />, hint: "F2", onSelect: () => setRenaming(s.id) },
    ...(s.status === "stopped" && !s.archived
      ? [{ label: "Resume", icon: <Play />, onSelect: () => resume(s.id) }]
      : []),
    { label: "Open in terminal", icon: <TerminalSquare />, onSelect: () => openInTerminal(s) },
    ...(s.status === "live" && s.agent
      ? [
          {
            label: "Ask for a handoff note",
            icon: <FileText />,
            title: "Saved as a memory when the agent's turn ends",
            onSelect: () => requestHandoff(s.id),
          },
        ]
      : []),
    { label: "Duplicate", icon: <CopyPlus />, onSelect: () => duplicate(s) },
    {
      label: "Copy id",
      icon: <Copy />,
      onSelect: () =>
        void copyText(s.agentSessionId ?? s.id).then(
          () => showToast("Session id copied", "success"),
          (e) => showToast(`Copy failed: ${String(e)}`, "error"),
        ),
    },
    s.archived
      ? {
          label: "Restore",
          icon: <RotateCcw />,
          title: "Back to the list, stopped — Resume starts it",
          onSelect: () => restore(s.id),
        }
      : {
          label: "Archive",
          icon: <Archive />,
          disabled: s.status === "live",
          title: s.status === "live" ? "Close the session first" : undefined,
          onSelect: () => archive(s.id),
        },
    s.status === "live"
      ? {
          label: "Close",
          icon: <X />,
          danger: true,
          separatorBefore: true,
          onSelect: () => void closeSession(s),
        }
      : {
          label: "Remove",
          icon: <Trash2 />,
          danger: true,
          separatorBefore: true,
          hint: "undo 5 s",
          onSelect: () => removeSession(s),
        },
  ];
  // ↑/↓ move between rows (roving tab stop); Home/End jump; "/" goes to the
  // filter.
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      filterRef.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("[data-session-row]") ?? [],
    );
    if (rows.length === 0) return;
    const i = rows.findIndex((r) => r === document.activeElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? rows.length - 1
          : e.key === "ArrowDown"
            ? Math.min(rows.length - 1, i + 1)
            : Math.max(0, i - 1);
    e.preventDefault();
    rows[next]?.focus();
  };
  const overWip = live > WIP_SOFT_LIMIT;

  const closeSession = async (s: TerminalSession) => {
    if (
      s.status === "live" &&
      !(await confirmDialog({
        title: "Close session",
        message: `Close session "${s.name}"? Process will be killed.`,
        confirmLabel: "Close",
        danger: true,
      }))
    )
      return;
    await close(s.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="sessions-list">
      <div className="flex h-10 shrink-0 items-center gap-2 pl-3 pr-1.5 font-sans">
        <span className="text-body font-semibold text-foreground">Sessions</span>
        <Tooltip
          content={
            overWip
              ? `${live} live sessions — past ${WIP_SOFT_LIMIT}, attention splits`
              : `${live} live session${live === 1 ? "" : "s"}`
          }
        >
          <span>
            <Badge
              count={live}
              className={cn(overWip ? "bg-warn text-background" : "bg-surface-3 text-foreground")}
            />
          </span>
        </Tooltip>
        <span className="ml-auto" />
        <Tooltip content="New session · Ctrl+T — Enter starts with the last agent and model">
          <Button
            size="sm"
            variant="ghost"
            aria-label="New session"
            aria-pressed={choosing}
            icon={<Plus size={14} />}
            onClick={() => setChoosing(!choosing)}
            data-testid="sessions-new"
          >
            New
          </Button>
        </Tooltip>
      </div>
      {choosing && project && (
        <div
          className="border-b border-border px-2 pb-2"
          data-testid="session-chooser"
          tabIndex={-1}
          ref={(el) => el?.focus()}
          onKeyDown={(e) => {
            // One path, one key: Enter starts with what you used last.
            if (e.key === "Enter" && e.target === e.currentTarget) {
              e.preventDefault();
              const agent = pickInitialAgent(defaultAgentFor(project.root), preflight);
              void createSession(agent, defaultFor(project.root, agent)).then(
                (ok) => ok && setChoosing(false),
              );
            }
            if (e.key === "Escape") setChoosing(false);
          }}
        >
          <AgentModelChooser
            projectRoot={project.root}
            lastAgent={pickInitialAgent(defaultAgentFor(project.root), preflight)}
            onPick={(agent, model, wt, folder, coordinator) => {
              void createSession(agent, model, wt, folder, coordinator).then(
                (ok) => ok && setChoosing(false),
              );
            }}
            onCancel={() => setChoosing(false)}
          />
        </div>
      )}
      {sessions.length > 0 && (
        <div className="relative shrink-0 px-2 pb-1">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute left-4 top-2 text-muted-foreground"
          />
          <Input
            ref={filterRef}
            type="text"
            aria-label="Filter sessions"
            placeholder="Filter by name, branch or engine"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                // First Escape empties it; the next one goes back to the list.
                e.preventDefault();
                if (query) setQuery("");
                else focusRow("stop");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                focusRow("first");
              } else if (e.key === "Enter" && filtering) {
                // Enter opens the first match — selected, never started. A
                // match that is only in History comes back to the list.
                e.preventDefault();
                if (shown.length > 0) setActive(shown[0].id);
                else if (archived.length > 0) restore(archived[0].id);
              }
            }}
            className="h-8 border-transparent bg-[var(--hover)] pl-7 text-small"
            data-testid="sessions-filter"
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto" ref={listRef} onKeyDown={onListKeyDown}>
        {filtering && shown.length === 0 && archived.length === 0 && teamJobs.length === 0 && (
          <div
            className="flex flex-col items-start gap-2 px-3 py-2 font-sans text-small text-muted-foreground"
            role="status"
            data-testid="sessions-no-match"
          >
            <span>No session matches “{query.trim()}”.</span>
            <Button
              size="sm"
              onClick={() => {
                setQuery("");
                filterRef.current?.focus();
              }}
            >
              Clear filter
            </Button>
          </div>
        )}
        {GROUPS.map(({ state, title }) => {
          const all = groupOf(state);
          if (all.length === 0) return null;
          const list = rowsOf(state);
          return (
            <section key={state} className="pt-2" data-testid={`sessions-${state}`}>
              {state === "stopped" && !filtering ? (
                <FoldHeader
                  title={title}
                  count={all.length}
                  open={stoppedOpen}
                  onToggle={() => setStoppedOpen(!stoppedOpen)}
                  hint={`last ${relative(lastActive.get(all[0].id) ?? all[0].createdAtMs, now)}`}
                  testId="sessions-stopped-toggle"
                />
              ) : (
                <SectionHeader title={title} count={all.length} />
              )}
              {list.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  state={state}
                  line={lineFor(s.id, state)}
                  cost={byTerm[s.id]?.costUsd}
                  pr={prChip(s)}
                  lastActive={lastActive.get(s.id) ?? s.createdAtMs}
                  now={now}
                  active={s.id === activeId}
                  // A click selects. A stopped session opens to be read: its
                  // process starts only on Resume (the conversation's banner,
                  // the composer, the row's menu).
                  onActivate={() => setActive(s.id)}
                  renaming={renaming === s.id}
                  onRenameStart={() => setRenaming(s.id)}
                  onRenameCommit={(name) => commitRename(s.id, name)}
                  menu={menuFor(s)}
                  tabIndex={s.id === stopId ? 0 : -1}
                />
              ))}
            </section>
          );
        })}
        {teamJobs.length > 0 && (
          <section className="px-1.5 pt-2" data-testid="sessions-team-jobs" aria-label="Team jobs">
            <SectionHeader title="Team jobs" count={teamJobs.length} className="px-1.5" />
            {teamJobs.map((t) => (
              <Row
                key={t.id}
                leading={<StatusGlyph state={t.state} />}
                title={t.followUp ? `↳ ${t.title}` : t.title}
                subtitle={`${t.line} · ${t.agents} agent${t.agents === 1 ? "" : "s"}`}
                trailing={relative(t.updatedAtMs, now)}
                onClick={() => void openJob(t)}
                className="rounded-2 px-1.5 py-1.5"
                data-testid={`team-job-${t.id}`}
              />
            ))}
          </section>
        )}
        {archived.length > 0 && (
          <section className="pt-2">
            {filtering ? (
              <SectionHeader title="History" count={archived.length} />
            ) : (
              <FoldHeader
                title="History"
                count={archived.length}
                open={historyOpen}
                onToggle={() => setHistoryOpen((v) => !v)}
                testId="sessions-history-toggle"
              />
            )}
            {(historyOpen || filtering) &&
              archived.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  state="stopped"
                  line={null}
                  lastActive={lastActive.get(s.id) ?? s.createdAtMs}
                  now={now}
                  active={false}
                  // An archived session is not in the list to be selected:
                  // a click brings it back, stopped and selected, as the
                  // menu's Restore. Nothing is started.
                  onActivate={() => restore(s.id)}
                  renaming={renaming === s.id}
                  onRenameStart={() => setRenaming(s.id)}
                  onRenameCommit={(name) => commitRename(s.id, name)}
                  menu={menuFor(s)}
                  tabIndex={-1}
                />
              ))}
          </section>
        )}
      </div>
      {sessions.length > 0 && (
        // The keys of the list, where they are used: nothing to discover.
        <div
          className="flex h-7 shrink-0 items-center truncate px-3 font-sans text-caption text-muted-foreground"
          data-testid="sessions-keys"
        >
          ↑↓ move · Enter open · F2 rename · / filter
        </div>
      )}
    </div>
  );
}
