// The shell, surface by surface: rail → list → centre → inspector over the
// fixture project. Every workbench tab has a story so each of the 19 panels
// stays on the visual and a11y contract.
import type { Meta, StoryObj } from "@storybook/react-vite";
import App from "../App";
import {
  approvalEdit,
  approvalFetch,
  approvalHigh,
  approvalPlan,
  approvalWithModel,
  pendingApproval,
  ROOT,
  prOpenRed,
  gitStatus,
  defaultFixtures,
  NOW,
  sessions,
  proofEvents,
  prOverview,
  teamDemo,
  teamClosedDemo,
} from "../dev/fixtures/defaults";
import { useBudgetStore } from "../stores/budgetStore";
import { useLiveStatusStore } from "../stores/liveStatusStore";
import { useDeclinesStore } from "../stores/declinesStore";
import { useMemoryProposalsStore } from "../stores/memoryProposalsStore";
import { useReviewsStore } from "../stores/reviewsStore";
import { useSponsorStore } from "../stores/sponsorStore";
import { useOnboardingStore } from "../stores/onboardingStore";
import { useTermSignalsStore } from "../stores/termSignalsStore";
import type { FixtureMap } from "../dev/fixtures/registry";
import { useApprovalStore } from "../stores/approvalStore";
import { usePaletteStore } from "../stores/paletteStore";
import { useSessionStore } from "../stores/sessionStore";
import { useShellStore } from "../stores/shellStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { useToastStore } from "../stores/toastStore";
import { useUIStore, type CenterTab } from "../stores/uiStore";
import { useWorkbenchStore } from "../stores/workbenchStore";
import { defaultDisabled, useModulesStore } from "../stores/modulesStore";
import { useWatchStore } from "../stores/watchStore";
import { useAssistantStore } from "../stores/assistantStore";
import { useRoundtableStore } from "../stores/roundtableStore";
import { useVoiceStore } from "../stores/voiceStore";
import { usePromptQueueStore } from "../stores/promptQueueStore";
import { WORKBENCH_TABS, type WorkbenchTab } from "../lib/workbenchTabs";
import { destinationForTab } from "../app/v2/destinations";
import type { Destination } from "../app/v2/destinations";
import { manyEvents, manyId, manySessions } from "../dev/fixtures/manySessions";
import { LONG_ID, longEvents, longSession } from "../dev/fixtures/longThread";
import { beginScenario, settle, sleep } from "./scenario";

interface Opts {
  fixtures?: FixtureMap;
  theme?: "dark" | "light";
  destination?: Destination;
  /// Let the shell land on its own (F4): no explicit goTo in play.
  landing?: boolean;
  tab?: WorkbenchTab;
  centerTab?: CenterTab;
  liveTerminal?: boolean;
  /// A new install (core profile). Every other story is an install that was
  /// already in use: nothing switched off except the experimental modules.
  newInstall?: boolean;
  /// Leave the chat folded, as the app starts (console first).
  consoleFirst?: boolean;
  /// Leave the right column on the project's threads, as the app starts.
  threads?: boolean;
  after?: () => Promise<void> | void;
}

function scenario(opts: Opts = {}): StoryObj {
  const { liveTerminal = true } = opts;
  return {
    loaders: [
      async () => {
        beginScenario(opts.fixtures, opts.theme);
        useSessionStore.getState().closeProject();
        useTerminalsStore.getState().clear();
        useUIStore.getState().setTab("terminal");
        // Stories show the conversation unless they are about the default
        // (console first: the chat folded, one click away).
        useShellStore.setState({
          chatCollapsed: opts.consoleFirst === true,
          // The right column shows the detail unless the story is about the
          // default (the project's threads).
          rightPanel: opts.threads ? "threads" : "detail",
          projectSwitcherOpen: false,
        });
        useApprovalStore.setState({ queue: [] });
        useVoiceStore.setState({
          phase: "off",
          speaking: false,
          approvalStage: null,
          pttTarget: null,
          pttSession: null,
        });
        usePaletteStore.getState().close();
        useToastStore.setState({ toasts: [] });
        const profile = opts.newInstall ? "core" : "full";
        useModulesStore.setState({ profile, disabled: defaultDisabled(profile) });
        if (opts.tab) localStorage.setItem(`agent-console:workbench-tab:${ROOT}`, opts.tab);
        await useSessionStore.getState().openProject(ROOT);
        return {};
      },
    ],
    play: async () => {
      await sleep(150);
      if (liveTerminal) {
        const st = useTerminalsStore.getState();
        const first = st.sessions[0];
        if (first) await st.resume(first.id);
      }
      if (opts.tab) useWorkbenchStore.getState().setTab(opts.tab);
      if (!opts.landing) useShellStore.getState().goTo(opts.destination ?? "inbox");
      if (opts.centerTab) useUIStore.getState().setTab(opts.centerTab);
      await opts.after?.();
      await settle();
    },
  };
}

const meta: Meta = { title: "App v2", component: App, parameters: { layout: "fullscreen" } };
export default meta;

export const Inbox = scenario({
  fixtures: { approvals_pending: [pendingApproval] },
  after: () => useApprovalStore.setState({ queue: [pendingApproval] }),
});
/// A request that reported its model next to one that reported none: the
/// first card says who is asking, the second says nothing about it.
export const InboxApprovalModel = scenario({
  fixtures: { approvals_pending: [approvalWithModel, pendingApproval] },
  after: () => useApprovalStore.setState({ queue: [approvalWithModel, pendingApproval] }),
});
/// U4a: a plan the agent presented, waiting for the human.
export const InboxPlan = scenario({
  fixtures: { approvals_pending: [approvalPlan] },
  after: () => useApprovalStore.setState({ queue: [approvalPlan] }),
});
/// A plan that arrives while the human is elsewhere: the fallback modal
/// shows the same plan card, never the tool-call buttons.
export const ProofPlanModal = scenario({
  destination: "proof",
  fixtures: { approvals_pending: [approvalPlan] },
  after: () => useApprovalStore.setState({ queue: [approvalPlan] }),
});
export const InboxDecisions = scenario({
  fixtures: { approvals_pending: [pendingApproval, approvalHigh, approvalEdit, approvalFetch] },
  after: () => {
    useApprovalStore.setState({
      queue: [pendingApproval, approvalHigh, approvalEdit, approvalFetch],
    });
    const b = useBudgetStore.getState();
    b.setCap("sess-auth", 5);
    b.markBreached("sess-auth", 5.12);
    useLiveStatusStore
      .getState()
      .note({ ts: Date.now(), termId: "sess-auth", costUsd: 5.12, usedPct: 31 });
    useReviewsStore.getState().add(
      ROOT,
      {
        verdict: "block",
        findings: [
          {
            severity: "block",
            rule: "test_edited",
            title: "1 test file changed together with 1 source file",
            detail:
              "The prompt did not ask for test changes. A test edited alongside the code it covers is how an agent makes a failing change look green.",
            file: "tests/auth.test.ts",
            deterministic: true,
          },
          {
            severity: "medium",
            rule: "model",
            title: "Retry ceiling is hard-coded",
            detail:
              "src/retry.ts caps at 5 attempts with no configuration hook, unlike the summary claims.",
            file: "src/retry.ts",
            deterministic: false,
          },
        ],
        reviewer: "reviewer:codex",
        reviewerEngine: "codex",
        reviewerModel: null,
        producerModel: "claude-opus-5-5",
        termId: "sess-auth",
        turnId: "turn-001",
        caseId: "case-2026-10-13",
        files: 2,
        tokens: 812,
        costUsd: 0.01,
        rationale:
          "The assertion in tests/auth.test.ts went from toEqual to toBeTruthy, which would pass on the old bug too.",
        seq: 777,
      },
      Date.now() - 120_000,
    );
    useDeclinesStore.getState().add({
      seq: 99,
      ts: Date.now() - 60_000,
      caller: "claude-desktop",
      kind: "escalate",
      reason: "The fix needs the production database URL, which I will not guess.",
      suggestion: "Put it in the vault as DATABASE_URL, or run the migration yourself.",
      session: "sess-auth",
      project: ROOT,
    });
    useMemoryProposalsStore.getState().add({
      ts: Date.now() - 30_000,
      caller: "claude-desktop",
      project: ROOT,
      title: "Package manager",
      body: "This project uses pnpm. Do not run npm install: it rewrites the lockfile.",
      why: "the user stopped an npm install and said to use pnpm",
      session: "sess-auth",
      name: "package-manager.md",
      fileContent:
        '---\ndescription: "Package manager"\ntype: feedback\n---\n\nThis project uses pnpm. Do not run npm install: it rewrites the lockfile.\n',
    });
  },
});
/// F7: the PR as a decision — CI red, two review comments, one commit the
/// ledger never saw: Auto-fix hands the comments to the agent, the merge
/// needs the human's word.
export const InboxPullRequest = scenario({
  fixtures: { pr_status: prOpenRed },
});
export const InboxEmpty = scenario({
  fixtures: {
    sessions_list: [],
    jobs_board: { project: ROOT, settings: { parallelJobs: 1 }, cards: [], pending: [], busy: 0 },
  },
  liveTerminal: false,
});
/// First run after the wizard: the empty Inbox teaches with the checklist,
/// and a non-empty one keeps a single dismissable line (onboarding folded
/// into the shell, no banner above the top bar).
export const InboxOnboarding = scenario({
  fixtures: {
    sessions_list: [],
    jobs_board: { project: ROOT, settings: { parallelJobs: 1 }, cards: [], pending: [], busy: 0 },
  },
  liveTerminal: false,
  after: () => useOnboardingStore.setState({ bannerDismissed: false }),
});
export const InboxOnboardingHint = scenario({
  fixtures: { approvals_pending: [pendingApproval] },
  after: () => {
    useApprovalStore.setState({ queue: [pendingApproval] });
    useOnboardingStore.setState({ bannerDismissed: false });
  },
});
export const Sessions = scenario({ destination: "sessions" });
/// The project switcher at the head of the list pane, open: recent projects,
/// what leaving costs (the live session stops), a folder picker and Close.
export const SessionsProjectSwitcher = scenario({
  destination: "sessions",
  after: () => useShellStore.getState().openProjectSwitcher(),
});
export const SessionsDrawerOpen = scenario({
  destination: "sessions",
  after: () => {
    if (!useShellStore.getState().drawerOpen) useShellStore.getState().toggleDrawer();
  },
});
/// Dictating: the microphone beside Send is open for this session's prompt,
/// the composer says so, and the box has grown with what is already written.
export const SessionsDictating = scenario({
  destination: "sessions",
  after: () => {
    const id = useTerminalsStore.getState().activeId;
    if (!id) return;
    usePromptQueueStore
      .getState()
      .setDraft(
        id,
        "Make the backoff configurable:\n- read it from retry.config.ts\n- keep 3 as the default",
      );
    useVoiceStore.setState({ phase: "listening", pttTarget: "composer", pttSession: id });
  },
});
/// The terminal as the whole stage: chat folded away.
export const SessionsTerminalOnly = scenario({
  destination: "sessions",
  after: () => {
    if (!useShellStore.getState().chatCollapsed) useShellStore.getState().toggleChat();
  },
});
/// Console first, the default: the terminal is the stage, and the strip
/// says when the folded chat holds something for this session.
export const SessionsConsoleFirst = scenario({
  destination: "sessions",
  consoleFirst: true,
  fixtures: { approvals_pending: [pendingApproval] },
  after: () => useApprovalStore.setState({ queue: [pendingApproval] }),
});
/// The app as it starts: the terminal in the centre and the project's
/// threads on the right — every session and team job with its state.
export const SessionsThreads = scenario({
  destination: "sessions",
  consoleFirst: true,
  threads: true,
});
/// F3: what only the terminal showed, as cards in the thread.
export const SessionsTrustPrompt = scenario({
  destination: "sessions",
  after: () =>
    useTermSignalsStore
      .getState()
      .note("sess-auth", "Quick safety check: Is this a project you created or one you trust?"),
});
export const SessionsApprovalInline = scenario({
  destination: "sessions",
  fixtures: { approvals_pending: [pendingApproval] },
  after: () => useApprovalStore.setState({ queue: [pendingApproval] }),
});
/// U4b: the session's subagents and background commands, read-only.
export const SessionsAgentTasks = scenario({
  destination: "sessions",
  centerTab: "agentTasks",
  // The demo session's agent process is alive: its open tasks are running.
  fixtures: {
    term_agent_sessions: [{ termKey: "sess-auth", sessionId: sessions[0].agentSessionId }],
  },
});
export const SessionsBooting = scenario({
  destination: "sessions",
  // A fresh shell, no CLI banner yet: the launch was typed and nothing came
  // back — the moment the boot card is for.
  fixtures: {
    testigo_list: [],
    term_spawn: (args: Record<string, unknown>) => `term-${String(args.termKey ?? "x")}`,
  },
  after: () => useTermSignalsStore.getState().markBooting("sess-auth"),
});
/// The folder changed since it was trusted: the agent is held in its
/// terminal and the trust decision sits at the top of the conversation
/// (a session started from the Jira queue landed exactly here).
export const SessionsTrustFolder = scenario({
  destination: "sessions",
  fixtures: {
    testigo_list: [],
    term_spawn: (args: Record<string, unknown>) => `term-${String(args.termKey ?? "x")}`,
    trust_status: {
      ...(defaultFixtures.trust_status as Record<string, unknown>),
      state: "changed",
      decision: {
        decision: "trusted",
        digest: "old-digest",
        ts: NOW - 3 * 86_400_000,
        counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
      },
    },
  },
});
/// Focus mode: the terminal alone.
export const SessionsFocus = scenario({
  destination: "sessions",
  after: () => {
    if (!useShellStore.getState().focus) useShellStore.getState().toggleFocus();
  },
});
/// F4: coming back — every session stopped, the last active one selected.
export const SessionsAllStopped = scenario({ destination: "sessions", liveTerminal: false });
/// The app as it opens after a restart: every session is stopped and the
/// chat is folded (console first). The session's conversation must still
/// show — a stopped terminal has nothing to put on the stage.
export const SessionsStoppedConsoleFirst = scenario({
  destination: "sessions",
  liveTerminal: false,
  consoleFirst: true,
  threads: true,
  after: () => {
    const st = useTerminalsStore.getState();
    if (st.sessions[0]) st.setActive(st.sessions[0].id);
  },
});
/// Console first with the terminal hidden (Ctrl+`): the centre is never
/// left empty, the conversation takes it.
export const SessionsConsoleFirstDrawerClosed = scenario({
  destination: "sessions",
  consoleFirst: true,
  // Set, not toggled: a toggle is saved and would follow into other stories.
  after: () => useShellStore.setState({ drawerOpen: false }),
});
/// F4: first launch with nothing to decide lands in Sessions, not an empty Inbox.
export const LandingFresh = scenario({
  landing: true,
  fixtures: {
    sessions_list: [],
    jobs_board: { project: ROOT, settings: { parallelJobs: 1 }, cards: [], pending: [], busy: 0 },
  },
  liveTerminal: false,
});
export const SessionsNoTurns = scenario({
  destination: "sessions",
  fixtures: { testigo_list: [] },
});
export const SessionsChanges = scenario({ destination: "sessions", centerTab: "changes" });
/// U6b: two sessions, two branches, two pull requests — each row its own.
export const SessionsTwoPrs = scenario({
  destination: "sessions",
  fixtures: {
    pr_checkouts: {
      gh: "ok",
      checkouts: [
        { path: ROOT, branch: "main" },
        {
          path: sessions[1].worktree?.path ?? "",
          branch: "ac/retry-path",
          pr: {
            number: 52,
            url: "https://github.com/demo/demo-playground/pull/52",
            title: "Retry path regression",
            isDraft: false,
            headSha: "c".repeat(40),
            ci: "green",
          },
        },
      ],
    },
  },
});
/// U6b: the worktree session's pull request was merged — putting it away
/// is offered on its bar.
export const SessionsPrMerged = scenario({
  destination: "sessions",
  fixtures: {
    pr_checkouts: {
      gh: "ok",
      checkouts: [
        { path: ROOT, branch: "main" },
        {
          path: sessions[1].worktree?.path ?? "",
          branch: "ac/retry-path",
          merged: {
            number: 52,
            url: "https://github.com/demo/demo-playground/pull/52",
            title: "Retry path regression",
            mergedAt: "2026-12-04T02:24:10Z",
            headSha: "5e1f9d2c".repeat(5),
          },
        },
      ],
    },
  },
  after: async () => {
    useTerminalsStore.getState().setActive("sess-retry");
    await sleep(200);
  },
});
/// U6a: a pushed branch with no pull request yet — it can be created here.
export const SessionsChangesNoPr = scenario({
  destination: "sessions",
  centerTab: "changes",
  fixtures: { pr_status: { ...prOverview("pending", []), pr: undefined, gh: "no_pr" } },
});
/// U6a: the checked-out branch is the one that already has a pull request.
export const SessionsChangesWithPr = scenario({
  destination: "sessions",
  centerTab: "changes",
  fixtures: { pr_status: { ...prOverview("pending", []), branch: gitStatus.branch } },
});
/// U5b: the ledger holds both snapshots of each finished turn, so the diff
/// can be scoped to the last one.
export const SessionsChangesLastTurn = scenario({
  destination: "sessions",
  centerTab: "changes",
  fixtures: {
    testigo_list: proofEvents.map((e) =>
      e.kind === "turn_end"
        ? { ...e, payload: { ...e.payload, preSha: "a1".repeat(20), postSha: "b2".repeat(20) } }
        : e,
    ),
  },
});
/// Two hundred turns in one live session: the thread at the scale a long day
/// reaches (CHAT-2026-10 F6 gate: virtualised, no long tasks at rest).
export const SessionsLongThread = scenario({
  destination: "sessions",
  fixtures: { sessions_list: [longSession], testigo_list: longEvents },
  after: async () => {
    const st = useTerminalsStore.getState();
    await st.resume(LONG_ID);
    st.setActive(LONG_ID);
  },
});

/// Thirty sessions, eight live, three mid-turn: the list at the scale a week
/// reaches (CHAT-2026-10 F1 gate).
export const SessionsMany = scenario({
  destination: "sessions",
  fixtures: { sessions_list: manySessions, testigo_list: manyEvents },
  after: async () => {
    const st = useTerminalsStore.getState();
    for (let k = 2; k <= 8; k++) await st.resume(manyId(k));
    st.setActive(manyId(1));
  },
});
export const WorkJobs = scenario({ destination: "work", tab: "jobs" });
export const WorkRoom = scenario({ destination: "work", tab: "roundtable" });
/// A running job shown as a team: one card per agent with its state — who
/// is working, who waits in the queue and who is waiting for the human.
export const WorkRoomTeam = scenario({
  destination: "work",
  tab: "roundtable",
  fixtures: { roundtable_connector_state: teamDemo.connector },
  after: () =>
    useRoundtableStore.setState({
      runId: "room-job-429",
      phase: "running",
      readOnly: false,
      problem: "Honour Retry-After on 429 responses",
      jobMode: true,
      turn: 2,
      targetTurns: 12,
      totalTokens: 27_900,
      approxCostUsd: 0.25,
      roster: teamDemo.roster,
      connector: teamDemo.connector,
      activities: teamDemo.activities,
      turns: teamDemo.turns,
      view: "team",
    }),
});
/// A closed job where one delegation failed: the failed agent keeps its
/// state and reason, the organizer's last word is the result, and the
/// steps are listed in order.
export const WorkRoomTeamClosed = scenario({
  destination: "work",
  tab: "roundtable",
  fixtures: { roundtable_connector_state: teamClosedDemo.connector },
  after: () =>
    useRoundtableStore.setState({
      runId: "room-job-ui",
      phase: "done",
      readOnly: false,
      problem: "Find how to make the agents panel read as a professional tool",
      jobMode: true,
      turn: 4,
      targetTurns: 6,
      totalTokens: 62_400,
      approxCostUsd: 0.57,
      roster: teamClosedDemo.roster,
      connector: teamClosedDemo.connector,
      activities: teamClosedDemo.activities,
      turns: teamClosedDemo.turns,
      view: "team",
    }),
});
/// SALAS-2026-11: the open folder is a workspace of repos, not a repo —
/// "Act in the folder" works as is; "Edit code on a branch" asks which repo.
export const WorkRoomWorkspace = scenario({
  destination: "work",
  tab: "roundtable",
  fixtures: { git_status: { ...gitStatus, isRepo: false, branch: null, changes: [] } },
});
/// D11: a sponsor that decides low-risk requests alone, with a weekly budget.
export const WorkJobsSponsor = scenario({
  destination: "work",
  tab: "jobs",
  fixtures: {
    sponsor_get: {
      objective: "Ship billing v2 without regressions",
      owner: "Carlos",
      weeklyBudgetUsd: 40,
      riskThreshold: "low",
      autoApprove: true,
    },
  },
  after: () => {
    useLiveStatusStore.getState().note({ ts: Date.now(), termId: "sess-auth", costUsd: 12.4 });
    useSponsorStore.setState({ autoApproved: 7 });
  },
});
export const ProofLedger = scenario({ destination: "proof", tab: "proof" });
export const ProofTurnSelected = scenario({
  destination: "proof",
  tab: "proof",
  after: () => useShellStore.getState().selectTurn("turn-001"),
});
/// U2: what a new install shows — four destinations, the core panels, and
/// Modules as the way to the rest.
export const NewInstall = scenario({ newInstall: true, destination: "settings" });
export const SettingsPermissions = scenario({ destination: "settings", tab: "permissions" });
export const SettingsSkills = scenario({ destination: "settings", tab: "skills" });
export const SettingsMcp = scenario({ destination: "settings", tab: "mcp" });
export const LightInbox = scenario({ theme: "light" });
export const LightSessions = scenario({ theme: "light", destination: "sessions" });

// ---- Every panel ------------------------------------------------------------

const covered = new Set<WorkbenchTab>([
  "jobs",
  "roundtable",
  "proof",
  "permissions",
  "skills",
  "mcp",
]);
const panel: Partial<Record<WorkbenchTab, StoryObj>> = {};
for (const tab of WORKBENCH_TABS) {
  if (!covered.has(tab)) panel[tab] = scenario({ destination: destinationForTab(tab), tab });
}
export const PanelTurns = panel.turns!;
export const PanelAdvisor = panel.advisor!;
export const PanelLearning = panel.learning!;
export const PanelContext = panel.context!;
export const PanelSchedule = panel.schedule!;
export const PanelVault = panel.vault!;
export const PanelPlugins = panel.plugins!;
export const PanelJira = panel.jira!;
export const PanelTeams = panel.teams!;
export const PanelAgenda = panel.agenda!;
export const PanelNotes = panel.notes!;
export const PanelTransfer = panel.transfer!;
export const PanelFeedback = panel.feedback!;
/// Watch is an experimental module (born off): the story switches it on and
/// opens the alert, so the evidence view is on the visual and a11y contract.
export const PanelWatch = scenario({
  destination: "work",
  after: async () => {
    useModulesStore.getState().setEnabled("watch", true);
    useWorkbenchStore.getState().setTab("watch");
    await sleep(200);
    await useWatchStore.getState().openAlert("goal-1", "alert-1");
  },
});
/// U6b: every worktree of the project — a session's own with its pull
/// request, one left with no session, and one the console did not make.
export const PanelWorktrees = scenario({
  destination: "work",
  fixtures: {
    worktree_overview: {
      baseBranch: "main",
      worktrees: [
        {
          path: sessions[1].worktree?.path ?? "",
          branch: "ac/retry-path",
          managed: true,
          dirtyFiles: 0,
          ahead: 2,
          behind: 0,
        },
        {
          path: "/home/demo/.cache/agent-console/worktrees/demo-playground-1a2b3c4d/flaky-login",
          branch: "agent/flaky-login",
          managed: true,
          dirtyFiles: 3,
          ahead: 1,
          behind: 4,
        },
        {
          path: "/tmp/agent-console-fanouts/fo-demo-1/p1",
          branch: "fanout/fo-demo-1/p1",
          managed: false,
          dirtyFiles: 0,
          ahead: 0,
          behind: 0,
        },
      ],
    },
    pr_checkouts: {
      gh: "ok",
      checkouts: [
        { path: ROOT, branch: "main" },
        {
          path: sessions[1].worktree?.path ?? "",
          branch: "ac/retry-path",
          pr: {
            number: 52,
            url: "https://github.com/demo/demo-playground/pull/52",
            title: "Retry path regression",
            isDraft: false,
            headSha: "5e1f9d2c",
            ci: "green",
          },
        },
      ],
    },
  },
  after: async () => {
    useWorkbenchStore.getState().setTab("worktrees");
    await sleep(200);
  },
});
/// The assistant is an experimental module (born off): the story switches it
/// on and asks once, so a real exchange is on the visual and a11y contract.
export const PanelAssistant = scenario({
  destination: "work",
  after: async () => {
    useModulesStore.getState().setEnabled("assistant", true);
    useWorkbenchStore.getState().setTab("assistant");
    await sleep(200);
    await useAssistantStore.getState().ask("Where do I see what the agent did in the last turn?");
  },
});
/// The learning log of the assistant: the opt-in, what it holds and the last
/// proposals drawn from it.
export const PanelAssistantLearning = scenario({
  destination: "work",
  after: async () => {
    useModulesStore.getState().setEnabled("assistant", true);
    useWorkbenchStore.getState().setTab("assistant");
    useAssistantStore.getState().setRemember(true);
    await sleep(200);
    await useAssistantStore.getState().ask("Where do I see what the agent did in the last turn?");
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (t) => t.textContent === "Learning",
    );
    tab?.click();
    await sleep(200);
  },
});
