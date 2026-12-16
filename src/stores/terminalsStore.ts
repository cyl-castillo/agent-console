import { create } from "zustand";
import { mintAgentId } from "../lib/perimeter";
import { ipc } from "../ipc/tauri";
import { useToastStore } from "./toastStore";
import type { PersistedSession, WorktreeRef, RunsIn } from "../types/domain";
import { asAgentKind, type AgentKind } from "../agents/profiles";
import { tailWellFormed } from "../lib/wellFormed";

const MAX_SCROLLBACK = 50_000;

/// Stopped sessions untouched this long get auto-archived on hydrate.
const AUTO_ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/// Consecutive sessionsSave failures. Persisting is best-effort per call, but
/// SILENT persistent failure means every close loses all session history with
/// zero signal (the invisible half of issue #72) — so the first failure and
/// every 10th after it surface a toast.
let persistFailures = 0;
let persistInFlight: Promise<void> | null = null;
let persistDirty = false;

/// The model, mode and effort a live session's process is running with, as
/// far as the console knows (what it put on the launch command or sent live).
export interface LaunchedWith {
  model?: string;
  mode?: string;
  effort?: string;
}

export type SessionRole = "coordinator";

export interface TerminalSession {
  id: string;
  name: string;
  cwd: string;
  createdAtMs: number;
  /// Saved output from a previous run, replayed when the user resumes.
  initialScrollback: string;
  /// Live scrollback captured while running. Updated by Terminal via setScrollback.
  liveScrollback: string;
  /// "stopped" = not spawned yet (from disk); "live" = PTY currently running.
  status: "live" | "stopped";
  /// Which coding agent this terminal launches. Undefined = Claude (the default
  /// and the only option for sessions created before agent selection existed).
  agent?: AgentKind;
  /// Agent-side session id captured from the UserPromptSubmit hook — both
  /// Claude and Codex emit it (Codex since the hooks bridge landed). When set,
  /// resuming this terminal auto-runs `claude --resume <id>` /
  /// `codex resume <id>` after spawn.
  agentSessionId?: string;
  /// True after the very first auto-suggestion fires for this session. Keeps
  /// us from re-suggesting on every subsequent prompt.
  nameSuggested?: boolean;
  /// Model alias or full id chosen for this session. Passed as
  /// `claude --model <model>` on launch; undefined = account default.
  model?: string;
  /// Mode chosen in the composer (a value of the agent profile's `modes`).
  /// Undefined = the engine decides. Becomes launch flags; never typed raw.
  mode?: string;
  /// Effort chosen in the composer (a value of the profile's `efforts`).
  effort?: string;
  /// Explain-simply mode: while true, the console adds one fixed instruction
  /// to every prompt of this session (through the prompt hook), asking for an
  /// explanation in plain words. The backend reads it from the saved session.
  explain?: boolean;
  /// What the running process was started with (or told live, for the
  /// choices an engine takes live). A choice that differs from it is waiting
  /// for the next launch — the composer says so. Never persisted.
  launchedWith?: LaunchedWith;
  /// When the mode was last set from here (picked, sent live, or put on a
  /// launch). An engine's report of its mode only counts if it is newer.
  /// Never persisted.
  modeSetAtMs?: number;
  /// Isolated worktree this session runs in (cwd === worktree.path).
  /// Undefined = the session runs directly in the project checkout.
  worktree?: WorktreeRef;
  /// D14: the agent's own id, minted with the session; never the human's.
  agentId?: string;
  /// D14: local | worktree | microvm | cloud (derived from the worktree).
  runsIn?: RunsIn;
  /// D14: network perimeter the approval gate enforces for this session.
  allowedHosts?: string[];
  /// One-shot workspace install command (from .claude/worktree-setup.json),
  /// typed into the terminal before the agent launches on the FIRST spawn
  /// only. Never persisted — resumed sessions are already set up.
  setupCmd?: string;
  /// One-shot prompt to type into the agent's input after it boots, on the
  /// FIRST spawn only (e.g. a Jira ticket's context). Typed WITHOUT a trailing
  /// newline so the human reviews and sends it. Never persisted.
  seedPrompt?: string;
  /// Run the profile's loginCmd instead of the normal agent launch — the
  /// "fix login" flow. Transient by nature; never persisted.
  loginOnly?: boolean;
  /// Plain-shell session: type this command into the terminal WITHOUT Enter
  /// and never auto-launch an agent — the review-first contract for the setup
  /// doctor's installers. Transient; never persisted.
  shellCmd?: string;
  /// "coordinator": the project's coordinator — the same CLI in the
  /// terminal, started with the console's MCP server attached under its own
  /// identity (read and navigate; it starts nothing). Persisted.
  role?: SessionRole;
  /// Archived = hidden from the main list, shown in the History section.
  archived?: boolean;
  /// Last real activity; drives auto-archiving of stale stopped sessions.
  lastActiveMs?: number;
}

interface TerminalsState {
  projectRoot: string | null;
  sessions: TerminalSession[];
  activeId: string | null;
  /// True only after a successful hydrate for the current project. While false
  /// (initial state, or after a failed load) persist() is blocked so a failed
  /// read can never overwrite the saved history with an empty/partial list.
  ready: boolean;

  hydrate: (projectRoot: string) => Promise<void>;
  clear: () => void;
  /// Adds a new session (status "live"). Caller is responsible for spawning the PTY.
  add: (
    cwd: string,
    name?: string,
    model?: string,
    agent?: AgentKind,
    worktree?: WorktreeRef,
    setupCmd?: string,
    seedPrompt?: string,
    loginOnly?: boolean,
    shellCmd?: string,
    role?: SessionRole,
  ) => string;
  /// Marks a stopped session as live again so Terminal mounts and spawns.
  resume: (id: string) => void;
  setActive: (id: string) => void;
  rename: (id: string, name: string) => void;
  /// Mark session live (e.g., after spawn succeeded).
  markLive: (id: string) => void;
  /// Mark a live session stopped — its PTY exited (shell died, user typed
  /// `exit`). Folds the live scrollback into initialScrollback so resume
  /// replays it and persist keeps it. No-op for stopped/unknown ids, so the
  /// exit event of a session being close()d can't resurrect it.
  markStopped: (id: string) => void;
  /// Tag a terminal session with the agent's session id from the hook.
  setAgentSessionId: (id: string, agentSessionId: string) => void;
  /// Set (or clear, with undefined) the model for a session and persist it.
  setModel: (id: string, model: string | undefined) => void;
  /// Set (or clear) the composer's mode / effort for a session and persist it.
  setMode: (id: string, mode: string | undefined) => void;
  setEffort: (id: string, effort: string | undefined) => void;
  /// Switch explain-simply mode for a session and persist it right away: the
  /// backend serves it from the saved session on the next prompt.
  setExplain: (id: string, explain: boolean) => void;
  /// Record what the session's process is running with (see `launchedWith`).
  /// Merges; not persisted.
  noteLaunched: (id: string, patch: LaunchedWith) => void;
  /// D14: declare (or clear) the session's network perimeter and persist it.
  setAllowedHosts: (id: string, hosts: string[]) => void;
  /// Silently rename a session that still wears its default "shell N" name —
  /// derived from its first prompt. Never touches a user-chosen name, never
  /// fires twice (nameSuggested marker), never asks.
  autoName: (id: string, name: string) => void;
  /// Hide a stopped session in the History section (nothing is deleted).
  archive: (id: string) => void;
  /// Bring an archived session back to the list, stopped and selected:
  /// nothing is started (that is `resume`).
  restore: (id: string) => void;
  /// Buffer output bytes into the live scrollback (called frequently — does not notify subscribers).
  appendOutput: (id: string, chunk: string) => void;
  /// Remove session entirely (kill+delete).
  close: (id: string) => Promise<void>;
  /// Persist current session list (metadata + scrollback) for this project.
  persist: () => Promise<void>;
  /// The actual write — always go through `persist`, which serializes calls.
  _persistNow: () => Promise<void>;
}

const ACTIVE_KEY = "agent-console:active-session:";
function loadActive(root: string): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY + root);
  } catch {
    return null;
  }
}
function saveActive(root: string | null, id: string | null) {
  if (!root) return;
  try {
    if (id) localStorage.setItem(ACTIVE_KEY + root, id);
    else localStorage.removeItem(ACTIVE_KEY + root);
  } catch {
    /* ignore */
  }
}

function genId(): string {
  return `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function nextName(existing: TerminalSession[]): string {
  const used = new Set(existing.map((s) => s.name));
  for (let i = 1; i < 100; i++) {
    const n = `shell ${i}`;
    if (!used.has(n)) return n;
  }
  return `shell ${Date.now()}`;
}

export const useTerminalsStore = create<TerminalsState>((set, get) => ({
  projectRoot: null,
  sessions: [],
  activeId: null,
  ready: false,

  hydrate: async (projectRoot) => {
    let persisted: PersistedSession[];
    try {
      persisted = await ipc.sessionsList(projectRoot);
    } catch (e) {
      // Read failed (corrupt/unreadable file). Do NOT touch the saved history:
      // leave ready=false so persist() is blocked and the app won't auto-spawn
      // a session that would otherwise overwrite the file on the next save.
      // This state disables ALL saving — it must never be silent again: the
      // user works normally, closes, and loses everything with no signal
      // (issue #72, round two).
      console.error("[sessions] hydrate failed; not overwriting saved history:", e);
      useToastStore
        .getState()
        .show(
          `Session history couldn't be read — new sessions are NOT being saved. ${String(e).slice(0, 100)}`,
          "error",
        );
      set({ projectRoot, sessions: [], activeId: null, ready: false });
      return;
    }
    const now = Date.now();
    const sessions: TerminalSession[] = persisted.map((p) => {
      const lastActiveMs = p.lastActiveMs ?? p.createdAtMs;
      return {
        id: p.id,
        name: p.name,
        cwd: p.cwd,
        createdAtMs: p.createdAtMs,
        nameSuggested: p.nameSuggested,
        initialScrollback: p.scrollback,
        liveScrollback: "",
        status: "stopped" as const,
        agentId: p.agentId ?? mintAgentId(),
        runsIn: p.runsIn ?? (p.worktree ? "worktree" : "local"),
        allowedHosts: p.allowedHosts,
        agent: asAgentKind(p.agent),
        agentSessionId: p.agentSessionId,
        model: p.model,
        mode: p.mode,
        effort: p.effort,
        explain: p.explain || undefined,
        role: p.role === "coordinator" ? "coordinator" : undefined,
        worktree: p.worktree,
        lastActiveMs,
        // Auto-archive: stopped and untouched for 7 days -> History. Hidden,
        // never deleted; resuming brings it right back.
        archived: p.archived || now - lastActiveMs > AUTO_ARCHIVE_AFTER_MS,
      };
    });
    // F4: come back where you left — the last active session is selected
    // again (stopped, with its history; Resume is one Enter away).
    const remembered = loadActive(projectRoot);
    const activeId =
      remembered && sessions.some((s) => s.id === remembered && !s.archived) ? remembered : null;
    set({ projectRoot, sessions, activeId, ready: true });
  },

  clear: () => {
    set({ projectRoot: null, sessions: [], activeId: null, ready: false });
  },

  add: (cwd, name, model, agent, worktree, setupCmd, seedPrompt, loginOnly, shellCmd, role) => {
    const id = genId();
    const { sessions } = get();
    const session: TerminalSession = {
      id,
      name: name ?? nextName(sessions),
      cwd,
      createdAtMs: Date.now(),
      initialScrollback: "",
      liveScrollback: "",
      status: "live",
      agent,
      model,
      worktree,
      setupCmd,
      seedPrompt,
      loginOnly,
      shellCmd,
      role,
      lastActiveMs: Date.now(),
      agentId: mintAgentId(),
      runsIn: worktree ? "worktree" : "local",
    };
    set({ sessions: [...sessions, session], activeId: id });
    saveActive(get().projectRoot, id);
    return id;
  },

  setAllowedHosts: (id, hosts) => {
    const { sessions } = get();
    set({
      sessions: sessions.map((s) =>
        s.id === id ? { ...s, allowedHosts: hosts.length ? hosts : undefined } : s,
      ),
    });
    void get().persist();
  },

  resume: (id) => {
    const { sessions } = get();
    set({
      sessions: sessions.map((s) =>
        s.id === id
          ? { ...s, status: "live" as const, archived: false, lastActiveMs: Date.now() }
          : s,
      ),
      activeId: id,
    });
    saveActive(get().projectRoot, id);
  },

  setActive: (id) => {
    set({ activeId: id });
    saveActive(get().projectRoot, id);
  },

  rename: (id, name) => {
    const { sessions } = get();
    set({
      // Manual rename also closes the auto-name window for this session.
      sessions: sessions.map((s) => (s.id === id ? { ...s, name, nameSuggested: true } : s)),
    });
  },

  autoName: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target) return;
    if (target.nameSuggested) return; // one shot per session
    // Only a default name gets replaced — a user-chosen or ticket name never.
    if (!/^shell \d+$/.test(target.name)) return;
    set({
      sessions: sessions.map((s) =>
        s.id === id ? { ...s, name: trimmed, nameSuggested: true } : s,
      ),
    });
    get().persist();
  },

  archive: (id) => {
    const { sessions, activeId } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.status !== "stopped") return;
    set({
      sessions: sessions.map((s) => (s.id === id ? { ...s, archived: true } : s)),
      activeId: activeId === id ? null : activeId,
    });
    get().persist();
  },

  restore: (id) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || !target.archived) return;
    set({
      // Coming back is a use: without the stamp, a session archived for its
      // age would be archived again on the next hydrate.
      sessions: sessions.map((s) =>
        s.id === id ? { ...s, archived: false, lastActiveMs: Date.now() } : s,
      ),
      activeId: id,
    });
    saveActive(get().projectRoot, id);
    get().persist();
  },

  markLive: (id) => {
    const { sessions } = get();
    set({
      sessions: sessions.map((s) =>
        s.id === id ? { ...s, status: "live" as const, lastActiveMs: Date.now() } : s,
      ),
    });
  },

  markStopped: (id) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.status !== "live") return;
    // Everything the user saw this run (previous replay + live output) becomes
    // the resume-replay source. Live persist only saves liveScrollback, so
    // without this fold the record would go blank the moment we flip status.
    const merged = target.initialScrollback + target.liveScrollback;
    set({
      sessions: sessions.map((s) =>
        s.id === id
          ? {
              ...s,
              status: "stopped" as const,
              initialScrollback: tailWellFormed(merged, MAX_SCROLLBACK),
              liveScrollback: "",
              launchedWith: undefined,
              lastActiveMs: Date.now(),
            }
          : s,
      ),
      // activeId stays put on purpose: the terminal pane shows the
      // "session ended" state with a resume button for it.
    });
    get().persist();
  },

  setAgentSessionId: (id, agentSessionId) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.agentSessionId === agentSessionId) return;
    set({
      sessions: sessions.map((s) => (s.id === id ? { ...s, agentSessionId } : s)),
    });
    // Persist immediately so a crash doesn't lose the association.
    get().persist();
  },

  setModel: (id, model) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.model === model) return;
    set({
      sessions: sessions.map((s) => (s.id === id ? { ...s, model } : s)),
    });
    get().persist();
  },

  setMode: (id, mode) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.mode === mode) return;
    set({
      sessions: sessions.map((s) => (s.id === id ? { ...s, mode, modeSetAtMs: Date.now() } : s)),
    });
    get().persist();
  },

  setEffort: (id, effort) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || target.effort === effort) return;
    set({ sessions: sessions.map((s) => (s.id === id ? { ...s, effort } : s)) });
    get().persist();
  },

  setExplain: (id, explain) => {
    const { sessions } = get();
    const target = sessions.find((s) => s.id === id);
    if (!target || !!target.explain === explain) return;
    set({
      sessions: sessions.map((s) => (s.id === id ? { ...s, explain: explain || undefined } : s)),
    });
    get().persist();
  },

  noteLaunched: (id, patch) => {
    const { sessions } = get();
    if (!sessions.some((s) => s.id === id)) return;
    set({
      sessions: sessions.map((s) =>
        s.id === id
          ? {
              ...s,
              launchedWith: { ...s.launchedWith, ...patch },
              modeSetAtMs: "mode" in patch ? Date.now() : s.modeSetAtMs,
            }
          : s,
      ),
    });
  },

  // Mutates in place — frequent calls (output streaming) should not trigger React re-renders.
  // We never depend on liveScrollback in selectors; it's only read at persist() time.
  appendOutput: (id, chunk) => {
    const { sessions } = get();
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const target = sessions[idx];
    const next = target.liveScrollback + chunk;
    // Cut on a code point boundary: a slice by code unit can leave half an
    // emoji at the head, and serde_json then refuses the whole save (#138).
    target.liveScrollback =
      next.length > MAX_SCROLLBACK ? tailWellFormed(next, MAX_SCROLLBACK) : next;
  },

  close: async (id) => {
    const { sessions, activeId } = get();
    const remaining = sessions.filter((s) => s.id !== id);
    const nextActive = activeId === id ? (remaining[remaining.length - 1]?.id ?? null) : activeId;
    set({ sessions: remaining, activeId: nextActive });
    await get().persist();
  },

  persist: async () => {
    // One write in flight at a time. `sessions_save` runs off the main thread
    // now, so two overlapping calls (interval tick + close) would race on the
    // backend and the OLDER payload could land last. Coalesce instead: a call
    // that arrives mid-write marks the store dirty and the in-flight write
    // re-runs once with the latest state.
    if (persistInFlight) {
      persistDirty = true;
      return persistInFlight;
    }
    persistInFlight = (async () => {
      try {
        do {
          persistDirty = false;
          await get()._persistNow();
        } while (persistDirty);
      } finally {
        persistInFlight = null;
      }
    })();
    return persistInFlight;
  },

  _persistNow: async () => {
    const { projectRoot, sessions, ready } = get();
    // Block until a successful hydrate: persisting while !ready could overwrite
    // saved history that we failed to (or haven't yet) read back.
    if (!projectRoot || !ready) return;
    const payload: PersistedSession[] = sessions.map((s) => {
      const scrollback = s.status === "live" ? s.liveScrollback : s.initialScrollback;
      // Also repairs a scrollback that was cut badly before this fix, so a
      // session already stuck on a lone surrogate saves again.
      const trimmed = tailWellFormed(scrollback, MAX_SCROLLBACK);
      return {
        id: s.id,
        name: s.name,
        cwd: s.cwd,
        createdAtMs: s.createdAtMs,
        scrollback: trimmed,
        agent: s.agent,
        agentSessionId: s.agentSessionId,
        nameSuggested: s.nameSuggested,
        model: s.model,
        mode: s.mode,
        effort: s.effort,
        explain: s.explain || undefined,
        role: s.role,
        worktree: s.worktree,
        agentId: s.agentId,
        runsIn: s.runsIn,
        allowedHosts: s.allowedHosts,
        archived: s.archived || undefined,
        // A live session is active right now — stamp it at save time so the
        // 7-day auto-archive clock starts from the last real use.
        lastActiveMs: s.status === "live" ? Date.now() : s.lastActiveMs,
      };
    });
    try {
      await ipc.sessionsSave(projectRoot, payload);
      persistFailures = 0;
    } catch (e) {
      persistFailures += 1;
      console.error("[sessions] persist failed:", e);
      if (persistFailures === 1 || persistFailures % 10 === 0) {
        useToastStore
          .getState()
          .show(`Session history isn't saving: ${String(e).slice(0, 120)}`, "error");
      }
    }
  },
}));
