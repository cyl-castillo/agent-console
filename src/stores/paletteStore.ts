import { create } from "zustand";

import { ipc } from "../ipc/tauri";
import { useChangesStore } from "./changesStore";
import { usePreviewStore } from "./previewStore";
import { useSessionStore } from "./sessionStore";
import { useShellStore } from "./shellStore";
import { useSkillsStore } from "./skillsStore";
import { useTerminalsStore } from "./terminalsStore";
import { useThemeStore } from "./themeStore";
import { useToastStore } from "./toastStore";
import { useUpdaterStore } from "./updaterStore";
import { reportProblem } from "../lib/reportProblem";
import { isWorkbenchTab } from "../lib/workbenchTabs";
import { isTabEnabled } from "./modulesStore";
import { typeIntoActiveSession } from "../lib/termInput";
import { startLoginSession } from "../lib/loginSession";
import { confirmDialog } from "./confirmStore";
import { fuzzyScore, scoreFile } from "../lib/fuzzy";

export type PaletteItemKind = "file" | "action" | "session" | "branch";

export interface PaletteItem {
  id: string;
  kind: PaletteItemKind;
  label: string;
  hint?: string;
  badge?: string;
  warn?: string;
  score: number;
  run: () => void | Promise<void>;
}

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  keywords?: string[];
  available?: () => boolean;
  run: () => void | Promise<void>;
}

interface PaletteState {
  open: boolean;
  query: string;
  selectedIndex: number;
  files: string[];
  filesProjectRoot: string | null;
  filesLoading: boolean;
  filesError: string | null;
  pendingBranchSwitch: string | null;

  openPalette: () => void;
  close: () => void;
  setQuery: (q: string) => void;
  setSelectedIndex: (i: number) => void;
  reloadIndex: () => Promise<void>;
  ensureIndex: (projectRoot: string) => Promise<void>;
  resetForProject: (projectRoot: string | null) => void;
  results: () => PaletteItem[];
  execute: (item: PaletteItem) => Promise<void>;
}

const ACTIONS: PaletteAction[] = [
  {
    id: "nav.inbox",
    label: "Open Inbox",
    hint: "What is waiting on you: approvals, questions, finished work",
    keywords: ["decisions", "approvals", "pending", "attention"],
    run: () => useShellStore.getState().goTo("inbox"),
  },
  {
    id: "nav.sessions",
    label: "Open Sessions",
    hint: "The session list and the active conversation",
    keywords: ["agents", "conversation", "chat", "list"],
    run: () => useShellStore.getState().goTo("sessions"),
  },
  {
    id: "nav.turns",
    label: "Open Turns",
    hint: "Proof → Turns (what each turn did, with its evidence)",
    keywords: ["history", "timeline", "receipt", "evidence"],
    run: () => emit("ac:open-workbench-tab", "turns"),
  },
  {
    id: "nav.terminal",
    label: "Open Terminal",
    hint: "Sessions → the conversation and its terminal",
    keywords: ["shell", "console", "bash"],
    run: () => emit("ac:open-tab", "terminal"),
  },
  {
    id: "nav.changes",
    label: "Open Changes",
    hint: "Sessions → Changes",
    keywords: ["git", "diff"],
    run: () => emit("ac:open-tab", "changes"),
  },
  {
    id: "nav.preview",
    label: "Open Preview",
    hint: "Sessions → Preview",
    keywords: ["file"],
    run: () => emit("ac:open-tab", "preview"),
  },
  {
    id: "nav.agent_tasks",
    label: "Open Agent Tasks",
    hint: "Sessions → Agent tasks",
    keywords: ["subagent", "background", "command", "running"],
    run: () => emit("ac:open-tab", "agentTasks"),
  },
  {
    id: "nav.skills",
    label: "Open Skills",
    hint: "Settings → Skills",
    keywords: ["skills", "prompts"],
    run: () => emit("ac:open-workbench-tab", "skills"),
  },
  {
    id: "nav.permissions",
    label: "Open Permissions",
    hint: "Settings → Permissions",
    keywords: ["perms", "rules", "allow", "deny"],
    run: () => emit("ac:open-workbench-tab", "permissions"),
  },
  {
    id: "nav.advisor",
    label: "Open Advisor",
    hint: "Settings → Advisor",
    keywords: ["recommend", "analyze"],
    run: () => emit("ac:open-workbench-tab", "advisor"),
  },
  {
    id: "nav.vault",
    label: "Open Vault",
    hint: "Settings → Vault",
    keywords: ["secrets", "private"],
    run: () => emit("ac:open-workbench-tab", "vault"),
  },
  {
    id: "nav.context",
    label: "Open Context (CLAUDE.md & memories)",
    hint: "Settings → Context",
    keywords: ["claude", "md", "memory"],
    run: () => emit("ac:open-workbench-tab", "context"),
  },
  {
    id: "nav.plugins",
    label: "Open Plugins",
    hint: "Settings → Plugins",
    keywords: ["plugin", "marketplace"],
    run: () => emit("ac:open-workbench-tab", "plugins"),
  },
  {
    id: "nav.mcp",
    label: "Open MCP Servers",
    hint: "Settings → MCP",
    keywords: ["server", "connector", "tools"],
    run: () => emit("ac:open-workbench-tab", "mcp"),
  },
  {
    id: "nav.feedback",
    label: "Open Feedback",
    hint: "Settings → Feedback",
    keywords: ["dev", "report"],
    run: () => emit("ac:open-workbench-tab", "feedback"),
  },
  {
    id: "nav.tasks",
    label: "Open Tasks",
    hint: "Work → Tasks (your assigned Jira issues)",
    keywords: ["jira", "issues", "tickets", "queue"],
    run: () => emit("ac:open-workbench-tab", "jira"),
  },
  {
    id: "nav.teams",
    label: "Open Teams",
    hint: "Work → Teams (read your Microsoft Teams messages)",
    keywords: ["microsoft", "chat", "messages"],
    run: () => emit("ac:open-workbench-tab", "teams"),
  },
  {
    id: "nav.agenda",
    label: "Open Agenda",
    hint: "Work → Agenda (due dates + scheduled jobs)",
    keywords: ["calendar", "due", "upcoming"],
    run: () => emit("ac:open-workbench-tab", "agenda"),
  },
  {
    id: "nav.watch",
    label: "Open Watch",
    hint: "Work → Watch (experimental: follow a goal, one alert per failed run)",
    keywords: ["goal", "follow", "alert", "objetivo", "seguimiento"],
    run: () => emit("ac:open-workbench-tab", "watch"),
  },
  {
    id: "nav.worktrees",
    label: "Open Worktrees",
    hint: "Work → Worktrees (every worktree of the project: merge or discard)",
    keywords: ["branch", "merge", "discard", "clean", "checkout", "rama"],
    run: () => emit("ac:open-workbench-tab", "worktrees"),
  },
  {
    id: "nav.assistant",
    label: "Open Assistant",
    hint: "Work → Assistant (experimental: ask the console how it works or where to go)",
    keywords: ["help", "ask", "how", "ayuda", "asistente", "preguntar"],
    run: () => emit("ac:open-workbench-tab", "assistant"),
  },
  {
    id: "nav.notes",
    label: "Open Notes",
    hint: "Work → Notes (per-project scratchpad)",
    keywords: ["sticky", "scratchpad", "todo"],
    run: () => emit("ac:open-workbench-tab", "notes"),
  },
  {
    id: "nav.proof",
    label: "Open Proof",
    hint: "Proof → Proof (evidence ledger, signed packets)",
    keywords: ["testigo", "evidence", "ledger", "packet", "audit", "witness"],
    run: () => emit("ac:open-workbench-tab", "proof"),
  },
  {
    id: "nav.learning",
    label: "Open Learning",
    hint: "Settings → Learning (reflect on your activity)",
    keywords: ["reflect", "curator", "improve"],
    run: () => emit("ac:open-workbench-tab", "learning"),
  },
  {
    id: "nav.roundtable",
    label: "Open Room",
    hint: "Work → Room (you + N agents on one problem)",
    keywords: ["roundtable", "agents", "debate", "cowork"],
    run: () => emit("ac:open-workbench-tab", "roundtable"),
  },
  {
    id: "nav.jobs",
    label: "Open Jobs",
    hint: "Work → Jobs (the project's job board: queue, running, needs attention)",
    keywords: ["kanban", "board", "queue", "connector", "landing"],
    run: () => emit("ac:open-workbench-tab", "jobs"),
  },
  {
    id: "nav.schedule",
    label: "Open Schedule",
    hint: "Work → Schedule (suggest-only agentic jobs)",
    keywords: ["scheduler", "jobs", "cron", "recurring"],
    run: () => emit("ac:open-workbench-tab", "schedule"),
  },
  {
    id: "nav.transfer",
    label: "Open Transfer",
    hint: "Settings → Transfer (export / import your work)",
    keywords: ["export", "import", "backup", "migrate"],
    run: () => emit("ac:open-workbench-tab", "transfer"),
  },
  {
    id: "modules.configure",
    label: "Configure Modules",
    hint: "Settings → Modules: switch parts of the console on or off",
    keywords: ["modules", "enable", "disable", "hide", "toggle", "features"],
    run: () => emit("ac:open-modules", null),
  },
  {
    id: "git.commit",
    label: "Open Git Commit",
    hint: "Changes tab and focus the commit message",
    keywords: ["git", "message"],
    run: () => {
      emit("ac:open-tab", "changes");
      setTimeout(() => emit("ac:focus-commit", null), 50);
    },
  },
  {
    id: "git.push",
    label: "Push Branch",
    hint: "git push the current branch (sets the upstream on first push)",
    keywords: ["git", "upload", "remote", "origin"],
    run: async () => {
      await useChangesStore.getState().push();
    },
  },
  {
    id: "git.open_pr",
    label: "Open Pull Request",
    hint: "Open the PR/MR page for the current branch in your browser",
    keywords: ["git", "merge request", "review", "github", "gitlab"],
    run: async () => {
      await useChangesStore.getState().openPr();
    },
  },
  {
    id: "git.refresh",
    label: "Refresh Git Status",
    hint: "Re-runs git status (safe)",
    keywords: ["reload", "sync"],
    run: () => {
      void useChangesStore.getState().refresh();
    },
  },
  {
    id: "session.filter",
    label: "Filter Sessions",
    hint: "Find a session by name, branch or engine",
    keywords: ["search", "find", "list", "buscar", "filtrar"],
    run: () => useShellStore.getState().askSessionFilter(),
  },
  {
    id: "session.new",
    label: "New Session",
    hint: "Choose agent, model and folder — Enter starts with what you used last",
    keywords: ["terminal", "shell", "agent"],
    run: () => emit("ac:new-session", null),
  },
  {
    id: "session.close",
    label: "Close Active Session",
    hint: "Stops and removes the active terminal session",
    keywords: ["terminal", "kill", "remove"],
    available: () => !!useTerminalsStore.getState().activeId,
    run: async () => {
      const st = useTerminalsStore.getState();
      const active = st.sessions.find((s) => s.id === st.activeId);
      if (!active) return;
      if (
        active.status === "live" &&
        !(await confirmDialog({
          title: "Close session",
          message: `Close session "${active.name}"? Process will be killed.`,
          confirmLabel: "Close",
          danger: true,
        }))
      )
        return;
      await st.close(active.id);
    },
  },
  {
    id: "ui.focus_mode",
    label: "Focus mode: the terminal alone",
    hint: "Hide the rail, lists, chat and top bar; Ctrl+Shift+F toggles it",
    keywords: ["fullscreen", "zen", "terminal", "focus", "maximize"],
    run: () => emit("ac:toggle-focus", null),
  },
  {
    id: "ui.toggle_sidebar",
    label: "Toggle Workspace Sidebar",
    hint: "Show or hide Sessions, Changes, and Files",
    keywords: ["left", "workspace"],
    run: () => emit("ac:toggle-sidebar", null),
  },
  {
    id: "ui.toggle_right_panel",
    label: "Toggle Side Panel",
    hint: "Show or hide the right panel (Ctrl+J)",
    keywords: ["right", "inspector", "workbench", "skills"],
    run: () => emit("ac:toggle-right-panel", null),
  },
  {
    id: "ui.toggle_theme",
    label: "Toggle Theme",
    hint: "Switch between dark and light themes",
    keywords: ["dark", "light"],
    run: () => useThemeStore.getState().toggle(),
  },
  {
    id: "project.copy_path",
    label: "Copy Project Path",
    hint: "Copy the current project root to clipboard",
    keywords: ["cwd", "folder", "root"],
    available: () => !!useSessionStore.getState().project,
    run: () => emit("ac:copy-project-path", null),
  },
  {
    id: "project.adopt_history",
    label: "Adopt History of…",
    hint: "Give this project the ledger and activity of a folder that was moved or renamed",
    keywords: ["history", "ledger", "moved", "renamed", "orphan", "testigo", "adopt"],
    available: () => !!useSessionStore.getState().project,
    run: () => emit("ac:open-adopt-history", null),
  },
  {
    id: "project.switch",
    label: "Switch Project…",
    hint: "Open the project list: a person picks where to go",
    keywords: ["open", "folder", "recent", "repository", "repo", "change", "workspace"],
    available: () => !!useSessionStore.getState().project,
    run: () => useShellStore.getState().openProjectSwitcher(),
  },
  {
    id: "auth.claude_login",
    label: "Fix Claude login",
    hint: "Open a terminal running claude to repair an expired login",
    keywords: ["auth", "login", "oauth", "expired", "credentials", "authenticate"],
    available: () => !!useSessionStore.getState().project,
    run: () => startLoginSession("claude"),
  },
  {
    id: "auth.codex_login",
    label: "Fix Codex login",
    hint: "Open a terminal running codex login",
    keywords: ["auth", "login", "oauth", "expired", "credentials", "authenticate"],
    available: () => !!useSessionStore.getState().project,
    run: () => startLoginSession("codex"),
  },
  {
    id: "app.check_updates",
    label: "Check for Updates",
    hint: "Run the in-app update check",
    keywords: ["version", "upgrade"],
    run: async () => {
      await useUpdaterStore.getState().check({ silentIfNone: false });
      const phase = useUpdaterStore.getState().phase;
      if (phase === "uptodate")
        useToastStore.getState().show("Agent Console is up to date", "success");
      if (phase === "snap-managed")
        useToastStore.getState().show("Updates are managed by the Snap Store", "info");
    },
  },
  {
    id: "app.report_problem",
    label: "Report a Problem",
    hint: "Open a prefilled GitHub issue (version and platform included)",
    keywords: ["bug", "issue", "feedback", "broken", "help"],
    run: () => reportProblem(),
  },
  {
    id: "prompt.rerun_last",
    label: "Re-run Last Prompt",
    hint: "Type your most recent prompt into the active session (review, then send)",
    keywords: ["repeat", "again", "retry", "prompt", "history"],
    available: () => useSkillsStore.getState().recent.length > 0,
    run: async () => {
      const last = useSkillsStore.getState().recent[0];
      if (last?.prompt) await typeIntoActiveSession(last.prompt);
    },
  },
  {
    id: "prompt.composer",
    label: "Toggle Prompt Composer",
    hint: "Draft a multi-line prompt comfortably, then send it (Ctrl+E)",
    keywords: ["draft", "write", "multiline", "compose", "editor"],
    run: () => emit("ac:toggle-composer", null),
  },
  {
    id: "setup.wizard",
    label: "Run first-run setup wizard",
    hint: "Guided install + login for a coding agent (claude / codex)",
    keywords: ["welcome", "wizard", "setup", "install", "onboarding", "first"],
    run: () => emit("ac:open-wizard", null),
  },
  {
    id: "snapshot.restore_latest",
    label: "Restore Latest Snapshot",
    hint: "Discard ALL changes since the latest captured turn (a backup is taken first)",
    keywords: ["undo", "rollback", "restore"],
    available: () => useSkillsStore.getState().recent.some((e) => !!e.snapshotCommitSha),
    run: async () => {
      const event = useSkillsStore.getState().recent.find((e) => !!e.snapshotCommitSha);
      if (!event?.snapshotCommitSha) return;
      if (
        !(await confirmDialog({
          title: "Restore working tree",
          message:
            "Restore to before the latest turn?\n\n" +
            "This discards ALL changes made since that turn — not just the last one. " +
            "A backup is taken first, so you can undo from the command palette.",
          confirmLabel: "Restore",
          danger: true,
        }))
      )
        return;
      // restoreSnapshot handles the success/error toast and the undo backup.
      await useSkillsStore.getState().restoreSnapshot(event.snapshotCommitSha);
    },
  },
  {
    id: "snapshot.undo_restore",
    label: "Undo Last Restore",
    hint: "Re-apply the working tree from just before the last restore",
    keywords: ["undo", "redo", "restore", "snapshot", "revert"],
    available: () => !!useSkillsStore.getState().undoRestoreSha,
    run: async () => {
      const sha = useSkillsStore.getState().undoRestoreSha;
      if (!sha) return;
      await useSkillsStore.getState().restoreSnapshot(sha);
    },
  },
  {
    id: "help.getting_started",
    label: "Open Getting Started",
    hint: "Onboarding checklist",
    keywords: ["help", "guide", "tutorial"],
    run: () => emit("ac:open-getting-started", null),
  },
];

function emit(name: string, detail: unknown) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export const usePaletteStore = create<PaletteState>((set, get) => ({
  open: false,
  query: "",
  selectedIndex: 0,
  files: [],
  filesProjectRoot: null,
  filesLoading: false,
  filesError: null,
  pendingBranchSwitch: null,

  openPalette: () => {
    set({ open: true, query: "", selectedIndex: 0, pendingBranchSwitch: null });
    // Build the file index lazily, on first palette open, instead of eagerly on
    // project open. The index is a full-tree walk; doing it here keeps it off
    // the project-open critical path (a real win on Windows, where every
    // stat/readdir is intercepted by Defender). The palette shows an
    // "Indexing files…" state while it loads.
    const root = useSessionStore.getState().project?.root;
    if (root) void get().ensureIndex(root);
    // Lazy-load branches if not yet loaded (cheap, sync UI).
    const cs = useChangesStore.getState();
    if (cs.branches.length === 0 && !cs.branchesLoading) {
      void cs.loadBranches();
    }
  },
  close: () => set({ open: false, query: "", selectedIndex: 0, pendingBranchSwitch: null }),
  setQuery: (q) => set({ query: q, selectedIndex: 0, pendingBranchSwitch: null }),
  setSelectedIndex: (i) => set({ selectedIndex: i, pendingBranchSwitch: null }),

  ensureIndex: async (projectRoot) => {
    if (get().filesProjectRoot === projectRoot && get().files.length > 0) return;
    await get().reloadIndex();
  },

  reloadIndex: async () => {
    set({ filesLoading: true, filesError: null });
    try {
      const files = await ipc.paletteIndexFiles();
      const root = useSessionStore.getState().project?.root ?? null;
      set({ files, filesProjectRoot: root, filesLoading: false });
    } catch (e) {
      set({ filesLoading: false, filesError: String(e) });
    }
  },

  resetForProject: (projectRoot) => {
    set({
      files: [],
      filesProjectRoot: projectRoot,
      filesLoading: false,
      filesError: null,
      open: false,
      query: "",
      selectedIndex: 0,
      pendingBranchSwitch: null,
    });
  },

  results: () => {
    const { query, files } = get();
    const raw = query.trim();
    let mode: "all" | "action" | "session" | "branch" = "all";
    let q = raw;
    if (raw.startsWith(">")) {
      mode = "action";
      q = raw.slice(1).trim();
    } else if (raw.startsWith(":")) {
      mode = "session";
      q = raw.slice(1).trim();
    } else if (raw.startsWith("@")) {
      mode = "branch";
      q = raw.slice(1).trim();
    }

    const items: PaletteItem[] = [];

    if (mode === "all" || mode === "action") {
      for (const a of ACTIONS) {
        if (a.available && !a.available()) continue;
        // Workbench nav actions are named "nav.<tab id>" — hide the ones whose
        // module is switched off, same visibility rule as the strip.
        if (a.id.startsWith("nav.")) {
          const tab = a.id.slice(4);
          if (isWorkbenchTab(tab) && !isTabEnabled(tab)) continue;
        }
        const haystack = [a.label, ...(a.keywords ?? [])].join(" ");
        const s = q ? fuzzyScore(q, haystack) : 50;
        if (s < 0) continue;
        items.push({
          id: `action:${a.id}`,
          kind: "action",
          label: a.label,
          hint: a.hint,
          score: s + 10, // small boost so actions float up alongside files
          run: a.run,
        });
      }
    }

    if (mode === "all") {
      const limit = 200;
      const scored: { p: string; s: number }[] = [];
      if (!q) {
        // empty query: nothing to rank — show first N alphabetical-ish
        for (let i = 0; i < Math.min(files.length, 30); i++) {
          scored.push({ p: files[i], s: 10 });
        }
      } else {
        for (let i = 0; i < files.length; i++) {
          const s = scoreFile(q, files[i]);
          if (s >= 0) scored.push({ p: files[i], s });
          if (scored.length > limit * 4) break;
        }
      }
      scored.sort((a, b) => b.s - a.s);
      for (let i = 0; i < Math.min(scored.length, 30); i++) {
        const path = scored[i].p;
        const base = path.split("/").pop() ?? path;
        const dir = path.length > base.length ? path.slice(0, path.length - base.length - 1) : "";
        items.push({
          id: `file:${path}`,
          kind: "file",
          label: base,
          hint: dir || undefined,
          score: scored[i].s,
          run: async () => {
            const root = useSessionStore.getState().project?.root;
            if (!root) return;
            const abs = `${root}/${path}`;
            emit("ac:open-tab", "preview");
            await usePreviewStore.getState().open(abs);
          },
        });
      }
    }

    if (mode === "session" || (mode === "all" && raw === "")) {
      const sessions = useTerminalsStore.getState().sessions;
      const activeId = useTerminalsStore.getState().activeId;
      for (const s of sessions) {
        const haystack = `${s.name} ${s.cwd}`;
        const sc = q ? fuzzyScore(q, haystack) : 5;
        if (sc < 0) continue;
        items.push({
          id: `session:${s.id}`,
          kind: "session",
          label: s.name,
          hint: s.id === activeId ? "active" : s.status,
          score: sc,
          run: () => {
            useTerminalsStore.getState().setActive(s.id);
            emit("ac:open-tab", "terminal");
          },
        });
      }
    }

    if (mode === "branch") {
      const cs = useChangesStore.getState();
      const branches = cs.branches;
      const dirty = (cs.status?.changes.length ?? 0) > 0;
      const current = cs.status?.branch ?? null;
      for (const b of branches) {
        const sc = q ? fuzzyScore(q, b.name) : 5;
        if (sc < 0) continue;
        const isCurrent = b.name === current;
        items.push({
          id: `branch:${b.name}`,
          kind: "branch",
          label: b.name,
          hint: isCurrent ? "current" : undefined,
          badge: dirty && !isCurrent ? "⚠ uncommitted changes" : undefined,
          warn: dirty && !isCurrent ? "Press Enter again to confirm switch" : undefined,
          score: sc + (isCurrent ? -10 : 0),
          run: async () => {
            if (isCurrent) return;
            await cs.checkoutBranch(b.name);
          },
        });
      }
    }

    items.sort((a, b) => b.score - a.score);
    return items.slice(0, 60);
  },

  execute: async (item) => {
    // Branch safety: if there are uncommitted changes and item is a branch
    // switch to a different branch, require a second Enter to confirm.
    if (item.kind === "branch" && item.warn) {
      const { pendingBranchSwitch } = get();
      if (pendingBranchSwitch !== item.id) {
        set({ pendingBranchSwitch: item.id });
        return;
      }
    }
    try {
      await item.run();
    } finally {
      set({ open: false, query: "", selectedIndex: 0, pendingBranchSwitch: null });
    }
  },
}));

/// Actions a voice command may name right now (id + label; `available`
/// already applied). Read by the voice grammar, which maps spoken aliases
/// onto these ids.
/// Every registered action id, available or not — the contract the agent
/// bridge and the MCP server publish (see src/actions/ids.ts).
export function allPaletteActionIds(): string[] {
  return ACTIONS.map((a) => a.id);
}

export function availablePaletteActions(): { id: string; label: string }[] {
  return ACTIONS.filter((a) => (a.available ? a.available() : true)).map((a) => ({
    id: a.id,
    label: a.label,
  }));
}

/// Run a palette action by id. False when it doesn't exist or isn't
/// available right now.
export async function runPaletteAction(id: string): Promise<boolean> {
  const a = ACTIONS.find((x) => x.id === id);
  if (!a || (a.available && !a.available())) return false;
  await a.run();
  return true;
}
