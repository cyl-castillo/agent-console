// Typed wrappers around `invoke()`. One place to map Rust commands -> TS.

import { invoke } from "@tauri-apps/api/core";
import type { AgentKind } from "../agents/profiles";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type {
  WorktreeOverview,
  AssistantLogSummary,
  AssistantProposalSet,
  AssistantReply,
  ConsoleMcpConfig,
  LinkedFolder,
  DocFeedback,
  FlywheelMetrics,
  InjectionRecord,
  SemanticHit,
  WorklogDigestEntry,
  ActivityEvent,
  AdvisorAnalysisResult,
  AgentSessionBinding,
  ApprovalRequest,
  BranchInfo,
  ContextFileStat,
  ContextStatus,
  CurationResult,
  ExportOptions,
  ExportResult,
  ImportDecisions,
  ImportManifest,
  ImportResult,
  FeedbackContext,
  FeedbackInput,
  FileContent,
  FileNode,
  GitCommitInfo,
  GitStatus,
  HooksStatus,
  InstalledPlugin,
  AvailableSnapshot,
  JiraStatus,
  JiraDefaults,
  TeamsChat,
  TeamsDeviceLogin,
  TeamsLoginPoll,
  TeamsMessage,
  TeamsStatus,
  JiraIssue,
  Job,
  McpServer,
  McpAddInput,
  StickyNote,
  ProofEvent,
  SessionTasks,
  TurnFileDiff,
  TestigoVerifyReport,
  LedgerTail,
  TestigoExportSummary,
  SigningKeyStatus,
  TestigoExportPreview,
  TestigoSettings,
  TurnRewindResult,
  MemoryEntry,
  PermissionsSnapshot,
  Preflight,
  ClaudeAuthStatus,
  PersistedRoom,
  PersistedSession,
  Project,
  RecentProject,
  RoomSummary,
  RoundtableConfig,
  NestedRepo,
  ConnectorView,
  ConnectorPendingJob,
  JobsBoard,
  OpencodeModel,
  RunRecord,
  WatchExchange,
  WatchGoal,
  WatchSource,
  ShareResult,
  SyncResult,
  ReflectionResult,
  SessionUsage,
  Skill,
  StoredRule,
  VaultEntryView,
  VoiceStatus,
  WorkspaceContext,
  WorktreeCreated,
  WorktreeRef,
  WorktreeSetupConfig,
  WorktreeStatusInfo,
  MergeOutcome,
  PushResult,
  AttachProofSummary,
  AatExportSummary,
  AatVerifyReport,
  ComplianceSummary,
  ReviewVerdict,
  RunsIn,
  SignedAgentCard,
  Sponsor,
  Experiment,
  HeldOut,
  HeldOutTask,
  LabConfig,
  LabSummary,
  TrustStatus,
  AdoptableHistories,
  CheckoutPrs,
  PrDraft,
  PrText,
  PrOverview,
  RemoteStatus,
  FanOut,
  FanOutConfig,
  PairingStartResult,
  PairedDevice,
  DeviceScope,
  PolicyStatus,
  FirewallStatus,
  SandboxStatus,
} from "../types/domain";

export const ipc = {
  openProject: (path: string) => invoke<Project>("open_project", { path }),
  readTree: (path: string, depth = 3) => invoke<FileNode>("read_tree", { path, depth }),
  currentProject: () => invoke<Project | null>("current_project"),
  appBuildInfo: () =>
    invoke<{ commit: string; buildTimeSecs: number; debug: boolean; snap: boolean }>(
      "app_build_info",
    ),
  readFileText: (path: string) => invoke<FileContent>("read_file_text", { path }),
  workspaceContext: () => invoke<WorkspaceContext>("workspace_context"),

  termSpawn: (
    cwd: string,
    termKey?: string,
    agentId?: string,
    allowedHosts?: string[],
    coordinator?: boolean,
  ) =>
    invoke<string>("term_spawn", {
      cwd,
      termKey: termKey ?? null,
      agentId: agentId ?? null,
      allowedHosts: allowedHosts ?? null,
      coordinator: coordinator ?? null,
    }),
  /// D14: mint, sign and witness a session's agent card.
  identityCard: (
    projectRoot: string,
    session: {
      termId: string;
      agentId: string;
      name: string;
      agent?: string;
      model?: string;
      cwd?: string;
      runsIn?: RunsIn;
      allowedHosts?: string[];
      budgetUsd?: number;
    },
  ) => invoke<SignedAgentCard>("identity_card", { projectRoot, session }),
  identityVerify: (card: SignedAgentCard) => invoke<boolean>("identity_verify", { card }),
  termWrite: (id: string, data: string) => invoke<void>("term_write", { id, data }),
  // Save pasted image bytes to a temp file; returns its absolute path.
  // Raw-body invoke: bytes travel as the request body, ext as a header.
  termSavePasteImage: (bytes: Uint8Array, ext: string) =>
    invoke<string>("term_save_paste_image", bytes, {
      headers: { "x-image-ext": ext },
    }),
  termResize: (id: string, cols: number, rows: number) =>
    invoke<void>("term_resize", { id, cols, rows }),
  termKill: (id: string) => invoke<void>("term_kill", { id }),
  // Which live Claude session each terminal is really running, proven by
  // process ancestry. Terminals with no (or an ambiguous) match are absent.
  termAgentSessions: () => invoke<AgentSessionBinding[]>("term_agent_sessions"),

  gitStatus: () => invoke<GitStatus>("git_status"),
  gitDiffFile: (file: string) => invoke<string>("git_diff_file", { file }),
  /// U5b: what one file changed between a turn's pre- and post-turn snapshots.
  gitDiffTurnFile: (file: string, preSha: string, postSha: string) =>
    invoke<TurnFileDiff>("git_diff_turn_file", { file, preSha, postSha }),
  gitRevertFile: (file: string) => invoke<void>("git_revert_file", { file }),
  gitStageFile: (file: string) => invoke<void>("git_stage_file", { file }),
  gitUnstageFile: (file: string) => invoke<void>("git_unstage_file", { file }),
  gitCommit: (message: string) => invoke<string>("git_commit", { message }),
  gitAmendCommit: (message: string) => invoke<string>("git_amend_commit", { message }),
  gitRecentMessages: (limit = 10) => invoke<string[]>("git_recent_messages", { limit }),
  gitHeadMessage: () => invoke<string>("git_head_message"),
  gitFileLog: (file: string, limit = 5) => invoke<GitCommitInfo[]>("git_file_log", { file, limit }),
  gitBranches: () => invoke<BranchInfo[]>("git_branches"),
  gitPush: () => invoke<PushResult>("git_push"),
  gitPrUrl: () => invoke<string | null>("git_pr_url"),
  gitAttachProof: () => invoke<AttachProofSummary>("git_attach_proof"),
  gitCheckoutBranch: (name: string) => invoke<void>("git_checkout_branch", { name }),

  // Memory injection (E1): per-project toggle + the recent-injections feed.
  memoryInjectionEnabled: (projectRoot: string) =>
    invoke<boolean>("memory_injection_enabled", { projectRoot }),
  memoryInjectionSetEnabled: (projectRoot: string, enabled: boolean) =>
    invoke<void>("memory_injection_set_enabled", { projectRoot, enabled }),
  memoryInjectionRecent: () => invoke<InjectionRecord[]>("memory_injection_recent"),
  memoryFeedbackStats: (projectRoot: string) =>
    invoke<DocFeedback[]>("memory_feedback_stats", { projectRoot }),
  memoryFeedbackSet: (projectRoot: string, docId: string, helpful: boolean) =>
    invoke<DocFeedback>("memory_feedback_set", { projectRoot, docId, helpful }),
  flywheelMetrics: (projectRoot: string, dayStarts: number[]) =>
    invoke<FlywheelMetrics>("flywheel_metrics", { projectRoot, dayStarts }),
  workProfileGet: () => invoke<string>("work_profile_get"),
  workProfileSet: (content: string) => invoke<void>("work_profile_set", { content }),
  learningApplyProfile: (section: string, line: string) =>
    invoke<void>("learning_apply_profile", { section, line }),
  memoryFeedbackPin: (projectRoot: string, docId: string, pinned: boolean) =>
    invoke<DocFeedback>("memory_feedback_pin", { projectRoot, docId, pinned }),
  memoryFeedbackReset: (projectRoot: string, docId: string) =>
    invoke<DocFeedback>("memory_feedback_reset", { projectRoot, docId }),

  semanticSearch: (projectRoot: string, query: string, k?: number) =>
    invoke<SemanticHit[]>("semantic_search", { projectRoot, query, k: k ?? null }),
  semanticReindex: (projectRoot: string) =>
    invoke<{ indexed: number; reused: number; removed: number; total: number }>(
      "semantic_reindex",
      { projectRoot },
    ),
  /// Files under the project root, or under `root` when given: a checkout the
  /// backend already allows reading (a worktree of this project, a linked
  /// folder). Paths come back relative to that root.
  paletteIndexFiles: (limit?: number, root?: string) =>
    invoke<string[]>("palette_index_files", { limit: limit ?? null, root: root ?? null }),

  // Returns the "pre-restore" snapshot sha (a backup of the tree taken right
  // before the destructive restore), or null if the repo couldn't be snapshotted.
  snapshotRestore: (commitSha: string) => invoke<string | null>("snapshot_restore", { commitSha }),
  snapshotDelete: (id: string) => invoke<void>("snapshot_delete", { id }),

  // "Rewind to this turn": restore the tree of the turn's checkout to its
  // post-turn snapshot AND fork the Claude transcript truncated after that
  // turn (M9). The restore is the core action; a failed fork degrades into
  // forkError on the result instead of failing the call.
  /// Whether Claude has a transcript for this id on disk (see
  /// `claude_session_exists`). Decides `--resume` vs `--session-id` on launch.
  claudeSessionExists: (sessionId: string) =>
    invoke<boolean>("claude_session_exists", { sessionId }),
  turnRewind: (args: {
    repo?: string;
    commitSha: string;
    sessionId: string;
    cutoffMs: number;
    termId?: string;
    turnId?: string;
  }) =>
    invoke<TurnRewindResult>("turn_rewind", {
      repo: args.repo ?? null,
      commitSha: args.commitSha,
      sessionId: args.sessionId,
      cutoffMs: args.cutoffMs,
      termId: args.termId ?? null,
      turnId: args.turnId ?? null,
    }),

  preflightCheck: () => invoke<Preflight>("preflight_check"),

  // null = the CLI couldn't tell us (not installed, or predates `claude auth`).
  claudeAuthStatus: () => invoke<ClaudeAuthStatus | null>("claude_auth_status"),

  // Per-session isolated worktrees. Destructive ops (merge/discard) validate
  // on the Rust side that the path is a registered worktree of the repo.
  worktreeCreate: (name: string, base?: string, branch?: string) =>
    invoke<WorktreeCreated>("worktree_create", {
      name,
      base: base ?? null,
      branch: branch ?? null,
    }),
  worktreeSuggestBranch: (key: string, summary: string, issueType: string) =>
    invoke<string>("worktree_suggest_branch", { key, summary, issueType }),
  worktreeStatus: (wt: WorktreeRef) =>
    invoke<WorktreeStatusInfo>("worktree_status", {
      path: wt.path,
      branch: wt.branch,
      baseBranch: wt.baseBranch,
    }),
  worktreeMerge: (wt: WorktreeRef, deleteAfter: boolean) =>
    invoke<MergeOutcome>("worktree_merge", {
      path: wt.path,
      branch: wt.branch,
      baseBranch: wt.baseBranch,
      deleteAfter,
    }),
  worktreeDiscard: (wt: WorktreeRef, deleteBranch: boolean) =>
    invoke<void>("worktree_discard", {
      path: wt.path,
      branch: wt.branch,
      deleteBranch,
    }),
  worktreeDiscardMerged: (wt: WorktreeRef, expectedHead: string, acceptDirty: boolean) =>
    invoke<void>("worktree_discard_merged", {
      path: wt.path,
      branch: wt.branch,
      expectedHead,
      acceptDirty,
    }),
  worktreeOverview: () => invoke<WorktreeOverview>("worktree_overview"),
  worktreeSetupGet: () => invoke<WorktreeSetupConfig>("worktree_setup_get"),
  worktreeSetupSet: (config: WorktreeSetupConfig) => invoke<void>("worktree_setup_set", { config }),
  // Aim git/snapshot commands + the change watcher at the active session's
  // checkout (null = back to the project root).
  setActiveRepo: (path: string | null) => invoke<void>("set_active_repo", { path }),
  worktreePruneOrphans: (keep: string[]) => invoke<string[]>("worktree_prune_orphans", { keep }),
  // Per-session folders: the backend opens the native picker and links the
  // chosen folder to the open project (null = cancelled). Only linked folders
  // are accepted by setActiveRepo.
  folderPick: () => invoke<LinkedFolder | null>("folder_pick"),
  linkedFoldersList: () => invoke<LinkedFolder[]>("linked_folders_list"),
  // Take a folder off the list (only removes authority). true = it was there.
  linkedFolderUnlink: (path: string) => invoke<boolean>("linked_folder_unlink", { path }),
  // The ledger a session running in `cwd` writes its Testigo evidence to.
  ledgerRootFor: (cwd: string) => invoke<string>("ledger_root_for", { cwd }),

  projectsRecent: () => invoke<RecentProject[]>("projects_recent"),
  projectsLast: () => invoke<RecentProject | null>("projects_last"),
  projectsForget: (path: string) => invoke<void>("projects_forget", { path }),
  projectsRemember: (path: string) => invoke<void>("projects_remember", { path }),

  skillList: () => invoke<Skill[]>("skill_list"),
  skillRead: (path: string) => invoke<string>("skill_read", { path }),

  hooksStatus: () => invoke<HooksStatus>("hooks_status"),
  hooksInstall: () => invoke<HooksStatus>("hooks_install"),
  hooksUninstall: () => invoke<HooksStatus>("hooks_uninstall"),

  /// U4a: answer a plan — refuse it, or leave it to the agent's own dialog.
  planRespond: (id: string, decision: "reject" | "request_changes" | "terminal") =>
    invoke<void>("plan_respond", { id, decision }),

  approvalRespond: (
    id: string,
    decision: "allow" | "deny" | "ask",
    reason?: string,
    policy?: string,
  ) =>
    invoke<void>("approval_respond", {
      id,
      decision,
      reason: reason ?? null,
      policy: policy ?? null,
    }),
  /// D12: the harness lab.
  harnessLabGet: (projectRoot: string) => invoke<LabSummary>("harness_lab_get", { projectRoot }),
  harnessLabSetConfig: (projectRoot: string, config: LabConfig) =>
    invoke<LabConfig>("harness_lab_set_config", { projectRoot, config }),
  harnessLabSetHeldout: (projectRoot: string, tasks: HeldOutTask[]) =>
    invoke<HeldOut>("harness_lab_set_heldout", { projectRoot, tasks }),
  harnessLabRun: (projectRoot: string) => invoke<Experiment>("harness_lab_run", { projectRoot }),
  /// D11: the product's sponsor policy.
  /// F5: follow / stop following the CLI's transcript of an agent session.
  /// U4b: the subagents and background commands of an agent session.
  sessionTasks: (sessionId: string, engine: string) =>
    invoke<SessionTasks>("session_tasks", { sessionId, engine }),
  transcriptWatch: (sessionId: string, engine: string) =>
    invoke<void>("transcript_watch", { sessionId, engine }),
  transcriptUnwatch: (sessionId: string) => invoke<void>("transcript_unwatch", { sessionId }),
  sponsorGet: (projectRoot: string) => invoke<Sponsor>("sponsor_get", { projectRoot }),
  sponsorSet: (projectRoot: string, sponsor: Sponsor) =>
    invoke<Sponsor>("sponsor_set", { projectRoot, sponsor }),
  approvalsPending: () => invoke<ApprovalRequest[]>("approvals_pending"),
  /// SEGURIDAD-MOVIL F2: the engine's sandbox flag for a project.
  sandboxStatus: (projectRoot: string) => invoke<SandboxStatus>("sandbox_status", { projectRoot }),
  sandboxEnable: (projectRoot: string) => invoke<SandboxStatus>("sandbox_enable", { projectRoot }),
  firewallStatus: () => invoke<FirewallStatus>("firewall_status"),

  permissionsSnapshot: () => invoke<PermissionsSnapshot>("permissions_snapshot"),
  permissionsAdd: (
    scope: "project" | "global",
    effect: "allow" | "deny" | "ask",
    raw: string,
    engine: "claude" | "codex" = "claude",
  ) => invoke<StoredRule>("permissions_add", { scope, effect, raw, engine }),
  permissionsRemove: (
    scope: "project" | "global",
    effect: "allow" | "deny" | "ask",
    raw: string,
    engine: "claude" | "codex" = "claude",
  ) => invoke<void>("permissions_remove", { scope, effect, raw, engine }),

  sessionsList: (projectRoot: string) =>
    invoke<PersistedSession[]>("sessions_list", { projectRoot }),
  sessionsSave: (projectRoot: string, sessions: PersistedSession[]) =>
    invoke<void>("sessions_save", { projectRoot, sessions }),
  sessionUsage: (sessionId: string, projectRoot: string, agent?: string) =>
    invoke<SessionUsage | null>("session_usage", { sessionId, projectRoot, agent }),

  contextStatus: () => invoke<ContextStatus>("context_status"),
  contextReadMd: (scope: "project" | "global") => invoke<string>("context_read_md", { scope }),
  contextWriteMd: (scope: "project" | "global", content: string, expectedMtimeMs: number | null) =>
    invoke<ContextFileStat>("context_write_md", { scope, content, expectedMtimeMs }),
  contextOpenMdExternally: (scope: "project" | "global") =>
    invoke<void>("context_open_md_externally", { scope }),
  contextGenerateStarter: () => invoke<string>("context_generate_starter"),
  memoryList: () => invoke<MemoryEntry[]>("memory_list"),
  memoryRead: (name: string) => invoke<string>("memory_read", { name }),
  memoryDelete: (name: string) => invoke<void>("memory_delete", { name }),

  vaultList: () => invoke<VaultEntryView[]>("vault_list"),
  vaultUpsert: (params: {
    scope: "project" | "global";
    key: string;
    description: string;
    secret: boolean;
    value: string | null;
  }) => invoke<VaultEntryView>("vault_upsert", params),
  vaultDelete: (scope: "project" | "global", key: string) =>
    invoke<void>("vault_delete", { scope, key }),
  vaultGetValue: (scope: "project" | "global", key: string) =>
    invoke<string>("vault_get_value", { scope, key }),

  pluginsListInstalled: () => invoke<InstalledPlugin[]>("plugins_list_installed"),
  pluginsListAvailable: () => invoke<AvailableSnapshot>("plugins_list_available"),
  pluginsInstall: (installId: string, scope?: "user" | "project" | "local") =>
    invoke<string>("plugins_install", { installId, scope: scope ?? null }),
  pluginsUpdate: (id: string, scope?: "user" | "project" | "local") =>
    invoke<string>("plugins_update", { id, scope: scope ?? null }),
  pluginsUpdateMarketplaces: () => invoke<string>("plugins_update_marketplaces"),

  jiraStatus: () => invoke<JiraStatus>("jira_status"),
  jiraConnect: (siteUrl: string, email: string, token: string) =>
    invoke<string>("jira_connect", { siteUrl, email, token }),
  jiraDefaults: (projectRoot?: string) =>
    invoke<JiraDefaults>("jira_defaults", { projectRoot: projectRoot ?? null }),
  jiraDisconnect: () => invoke<void>("jira_disconnect"),
  jiraSwitch: (siteId: string) => invoke<void>("jira_switch", { siteId }),
  jiraForget: (siteId: string) => invoke<void>("jira_forget", { siteId }),
  jiraListIssues: (jql?: string) => invoke<JiraIssue[]>("jira_list_issues", { jql: jql ?? null }),
  jiraLogWork: (issueKey: string, duration: string, started: string, comment?: string) =>
    invoke<string>("jira_log_work", { issueKey, duration, started, comment: comment ?? null }),
  jiraDailyDigest: (projectRoot: string, dayStartMs: number, dayEndMs: number, date: string) =>
    invoke<WorklogDigestEntry[]>("jira_daily_digest", { projectRoot, dayStartMs, dayEndMs, date }),
  jiraLogDay: (
    projectRoot: string,
    date: string,
    entries: { issueKey: string; duration: string }[],
  ) =>
    invoke<{ issueKey: string; ok: boolean; message: string }[]>("jira_log_day", {
      projectRoot,
      date,
      entries,
    }),
  teamsStatus: () => invoke<TeamsStatus>("teams_status"),
  teamsBeginLogin: (clientId: string, tenant: string) =>
    invoke<TeamsDeviceLogin>("teams_begin_login", { clientId, tenant }),
  teamsPollLogin: () => invoke<TeamsLoginPoll>("teams_poll_login"),
  teamsCancelLogin: () => invoke<void>("teams_cancel_login"),
  teamsDisconnect: () => invoke<void>("teams_disconnect"),
  teamsListChats: () => invoke<TeamsChat[]>("teams_list_chats"),
  teamsListMessages: (chatId: string) => invoke<TeamsMessage[]>("teams_list_messages", { chatId }),

  jiraWorklogSuggestion: (
    projectRoot: string,
    issueKey: string,
    dayStartMs: number,
    dayEndMs: number,
  ) =>
    invoke<{ seconds: number; events: number; firstTs: number; lastTs: number } | null>(
      "jira_worklog_suggestion",
      { projectRoot, issueKey, dayStartMs, dayEndMs },
    ),

  /// F6: the project's approval policy, its hash and what it compiles to.
  policyStatus: (projectRoot: string) => invoke<PolicyStatus>("policy_status", { projectRoot }),
  policySave: (projectRoot: string, policyJson: string) =>
    invoke<PolicyStatus>("policy_save", { projectRoot, policyJson }),
  policyApply: (projectRoot: string) => invoke<PolicyStatus>("policy_apply", { projectRoot }),
  /// Histories no folder is using, and giving one to this project.
  projectHistoryAdoptable: (projectRoot: string) =>
    invoke<AdoptableHistories>("project_history_adoptable", { projectRoot }),
  projectHistoryAdopt: (projectRoot: string, key: string) =>
    invoke<AdoptableHistories>("project_history_adopt", { projectRoot, key }),
  /// F4: the folder's agent surface and the human's word on it.
  trustStatus: (projectRoot: string) => invoke<TrustStatus>("trust_status", { projectRoot }),
  trustDecide: (projectRoot: string, decision: "trusted" | "declined") =>
    invoke<TrustStatus>("trust_decide", { projectRoot, decision }),
  /// F7: the checked-out branch's PR, its CI and the evidence behind it.
  prStatus: () => invoke<PrOverview>("pr_status"),
  /// U6b: every checkout of the project with its branch's open pull request.
  prCheckouts: () => invoke<CheckoutPrs>("pr_checkouts"),
  /// U6a: the proposed pull request for the checked-out branch (read-only).
  prDraft: () => invoke<PrDraft>("pr_draft"),
  /// U6a: the text as it may leave the machine, with credentials masked.
  prRedact: (title: string, body: string) => invoke<PrText>("pr_redact", { title, body }),
  /// U6a: create the pull request through the user's `gh`. Returns its URL.
  prCreate: (title: string, body: string, base: string, draft: boolean) =>
    invoke<string>("pr_create", { title, body, base, draft }),
  prAutofix: (number: number, commentIds: number[]) =>
    invoke<void>("pr_autofix", { number, commentIds }),
  prMerge: (number: number, gate: "verified" | "human", reason?: string) =>
    invoke<string>("pr_merge", { number, gate, reason }),
  /// F8: the remote-decisions listener and the paired devices.
  remoteStatus: () => invoke<RemoteStatus>("remote_status"),
  remoteServerStart: (bind: "loopback" | "lan", port?: number) =>
    invoke<RemoteStatus>("remote_server_start", { bind, port }),
  remoteServerStop: () => invoke<RemoteStatus>("remote_server_stop"),
  /// The private address "listen on the LAN" would bind (null = none).
  remoteLanAddress: () => invoke<string | null>("remote_lan_address"),
  remotePairingStart: () => invoke<PairingStartResult>("remote_pairing_start"),
  remoteApprove: (pendingId: string, scope?: DeviceScope) =>
    invoke<PairedDevice>("remote_approve", { pendingId, scope }),
  remoteReject: (pendingId: string) => invoke<void>("remote_reject", { pendingId }),
  remoteRevoke: (id: string) => invoke<void>("remote_revoke", { id }),
  remoteSetScope: (id: string, scope: DeviceScope) =>
    invoke<void>("remote_set_scope", { id, scope }),
  notesList: (projectRoot: string) => invoke<StickyNote[]>("notes_list", { projectRoot }),
  notesSave: (projectRoot: string, notes: StickyNote[]) =>
    invoke<void>("notes_save", { projectRoot, notes }),

  testigoList: (projectRoot: string, caseId?: string, limit?: number) =>
    invoke<ProofEvent[]>("testigo_list", {
      projectRoot,
      caseId: caseId ?? null,
      limit: limit ?? null,
    }),
  /// The ledger lines past `cursor` (0 = the whole ledger); `afterSeq` is the
  /// last seq the caller holds, so a read that does not line up resets.
  testigoTail: (projectRoot: string, cursor: number, afterSeq: number | null) =>
    invoke<LedgerTail>("testigo_tail", { projectRoot, cursor, afterSeq }),
  testigoVerify: (projectRoot: string) =>
    invoke<TestigoVerifyReport>("testigo_verify", { projectRoot }),
  testigoLinkCase: (projectRoot: string, termId: string, ticket: string) =>
    invoke<void>("testigo_link_case", { projectRoot, termId, ticket }),
  testigoExport: (projectRoot: string, caseId?: string, destDir?: string, redactSeqs?: number[]) =>
    invoke<TestigoExportSummary>("testigo_export", {
      projectRoot,
      caseId: caseId ?? null,
      destDir: destDir ?? null,
      redactSeqs: redactSeqs ?? null,
    }),
  testigoExportAat: (projectRoot: string, caseId?: string, destDir?: string) =>
    invoke<AatExportSummary>("testigo_export_aat", {
      projectRoot,
      caseId: caseId ?? null,
      destDir: destDir ?? null,
    }),
  testigoVerifyAat: (dir: string) =>
    invoke<[string, AatVerifyReport][]>("testigo_verify_aat", { dir }),
  /// F11: the compliance pack (AAT + policy + weekly verification, one zip).
  testigoCompliancePack: (projectRoot: string, caseId?: string, destDir?: string) =>
    invoke<ComplianceSummary>("testigo_compliance_pack", {
      projectRoot,
      caseId: caseId ?? null,
      destDir: destDir ?? null,
    }),
  /// F10: the work moved to another engine/model (budget or quota).
  testigoHandoff: (
    projectRoot: string,
    termId: string,
    sessionId: string | undefined,
    reason: "budget" | "quota",
    from: string | undefined,
    to: string,
    toEngine: string,
    toTermId: string,
    context: Record<string, unknown>,
  ) =>
    invoke<ProofEvent>("testigo_handoff", {
      projectRoot,
      termId,
      sessionId: sessionId ?? null,
      reason,
      from: from ?? null,
      to,
      toEngine,
      toTermId,
      context,
    }),
  /// U5a: record a review sent to the agent (one `review_comment` line).
  testigoReviewComments: (
    projectRoot: string,
    termId: string | null,
    sessionId: string | null,
    comments: { path: string; line: number; side: "new" | "old"; text: string }[],
  ) => invoke<ProofEvent>("testigo_review_comments", { projectRoot, termId, sessionId, comments }),
  /// D5: `budget_reached` (no decision) or `budget_decision` into the ledger.
  testigoBudgetEvent: (
    projectRoot: string,
    termId: string,
    sessionId: string | undefined,
    spentUsd: number,
    capUsd: number,
    decision?: "stop" | "summary" | "raise" | "switch",
    newCapUsd?: number,
  ) =>
    invoke<ProofEvent>("testigo_budget_event", {
      projectRoot,
      termId,
      sessionId: sessionId ?? null,
      spentUsd,
      capUsd,
      decision: decision ?? null,
      newCapUsd: newCapUsd ?? null,
    }),
  /// D10: adversarial review of a finished turn by the reviewer agent.
  /// F9: `reviewer` = the human's "review by" choice; absent/"auto" = the
  /// console picks. The backend refuses a reviewer that is the producer.
  reviewTurn: (
    projectRoot: string,
    termId: string,
    turnId?: string,
    reviewer?: { engine?: string; model?: string },
  ) =>
    invoke<ReviewVerdict>("review_turn", {
      projectRoot,
      termId,
      turnId: turnId ?? null,
      reviewerEngine: reviewer?.engine ?? null,
      reviewerModel: reviewer?.model ?? null,
    }),
  /// F9: fan-outs.
  fanoutStart: (config: FanOutConfig) => invoke<string>("fanout_start", { config }),
  fanoutList: () => invoke<FanOut[]>("fanout_list"),
  fanoutGet: (id: string) => invoke<FanOut | null>("fanout_get", { id }),
  fanoutApply: (id: string, participantId: string, reason?: string) =>
    invoke<MergeOutcome>("fanout_apply", { id, participantId, reason: reason ?? null }),
  fanoutDiscard: (id: string) => invoke<void>("fanout_discard", { id }),
  reviewDecide: (
    projectRoot: string,
    termId: string,
    turnId: string,
    caseId: string,
    verdictSeq: number,
    decision: "accept" | "override",
    reason?: string,
  ) =>
    invoke<ProofEvent>("review_decide", {
      projectRoot,
      termId,
      turnId,
      caseId,
      verdictSeq,
      decision,
      reason: reason ?? null,
    }),
  /// F1d: the human's answer to the console's verification verdict on a turn.
  verificationDecide: (
    projectRoot: string,
    termId: string,
    turnId: string,
    caseId: string,
    verificationSeq: number,
    decision: "accept" | "evidence_requested",
    reason?: string,
  ) =>
    invoke<ProofEvent>("verification_decide", {
      projectRoot,
      termId,
      turnId,
      caseId,
      verificationSeq,
      decision,
      reason: reason ?? null,
    }),
  testigoExportPreview: (projectRoot: string, caseId?: string) =>
    invoke<TestigoExportPreview>("testigo_export_preview", {
      projectRoot,
      caseId: caseId ?? null,
    }),
  testigoPublicKey: () => invoke<{ keyId: string; publicKey: string }>("testigo_public_key"),
  testigoSigningKeyStatus: () => invoke<SigningKeyStatus>("testigo_signing_key_status"),
  testigoSigningKeyCreate: (projectRoot: string) =>
    invoke<SigningKeyStatus>("testigo_signing_key_create", { projectRoot }),
  testigoGetSettings: (projectRoot: string) =>
    invoke<TestigoSettings>("testigo_get_settings", { projectRoot }),
  testigoSetSettings: (projectRoot: string, settings: TestigoSettings) =>
    invoke<TestigoSettings>("testigo_set_settings", { projectRoot, settings }),

  mcpList: () => invoke<McpServer[]>("mcp_list"),
  /// The gh CLI's token, for a GitHub MCP server's env; null when gh is
  /// absent or logged out.
  ghAuthToken: () => invoke<string | null>("gh_auth_token"),
  mcpAdd: (input: McpAddInput) => invoke<string>("mcp_add", { input }),
  mcpRemove: (name: string, scope: string) => invoke<string>("mcp_remove", { name, scope }),

  feedbackDevEnabled: () => invoke<boolean>("feedback_dev_enabled"),
  feedbackContext: () => invoke<FeedbackContext>("feedback_context"),
  diagnosticsBundle: () => invoke<string>("diagnostics_bundle"),
  diagnosticsLogFile: () => invoke<string>("diagnostics_log_file"),
  feedbackSubmit: (input: FeedbackInput) => invoke<string>("feedback_submit", { input }),

  /// One turn of the console's assistant. `resume` is the previous reply's
  /// `sessionId`; null starts a new conversation.
  /// `remember` writes the turn to the local learning log (the human's
  /// opt-in); `spoken` marks a question that came by voice.
  assistantAsk: (
    message: string,
    engine: AgentKind,
    resume: string | null,
    remember = false,
    spoken = false,
  ) =>
    invoke<AssistantReply>("assistant_ask", {
      turn: { message, engine, model: null, resume, remember, spoken },
    }),
  assistantLogSummary: () => invoke<AssistantLogSummary>("assistant_log_summary"),
  assistantLogRate: (id: string, rating: "up" | "down" | null) =>
    invoke<void>("assistant_log_rate", { id, rating }),
  assistantLogClear: () => invoke<void>("assistant_log_clear"),
  /// One turn of the engine over the log: where the console falls short.
  assistantPropose: (engine: AgentKind) =>
    invoke<AssistantProposalSet>("assistant_propose", { engine, model: null }),

  advisorAnalyze: () => invoke<AdvisorAnalysisResult>("advisor_analyze"),
  advisorCreateSkill: (scope: "project" | "user", name: string, skillMdContent: string) =>
    invoke<string>("advisor_create_skill", { scope, name, skillMdContent }),

  learningReflect: (limit?: number) =>
    invoke<ReflectionResult>("learning_reflect", { limit: limit ?? null }),
  activityList: (limit?: number) =>
    invoke<ActivityEvent[]>("activity_list", { limit: limit ?? null }),
  learningCreateSkill: (name: string, skillMdContent: string) =>
    invoke<string>("learning_create_skill", { name, skillMdContent }),
  learningCreatePlugin: (name: string, description: string, skillMd: string) =>
    invoke<string>("learning_create_plugin", { name, description, skillMd }),
  /// `proposedBy`: the agent whose `memory_propose` this note comes from. The
  /// file is stamped with it and never replaces an existing note.
  learningSaveMemory: (name: string, content: string, proposedBy?: string) =>
    invoke<string>("learning_save_memory", { name, content, proposedBy: proposedBy ?? null }),
  learningCurate: () => invoke<CurationResult>("learning_curate", {}),
  learningApplyRefactor: (targetKind: "skill" | "memory", name: string, newContent: string) =>
    invoke<string>("learning_apply_refactor", { targetKind, name, newContent }),
  learningApplyMerge: (
    targetKind: "skill" | "memory",
    targets: string[],
    newName: string,
    newContent: string,
  ) => invoke<string>("learning_apply_merge", { targetKind, targets, newName, newContent }),
  learningApplyArchive: (targetKind: "skill" | "memory", name: string) =>
    invoke<string>("learning_apply_archive", { targetKind, name }),

  // --- scheduler (visual jobs on a clock; suggest-only via plan mode) ---
  schedulerList: () => invoke<Job[]>("scheduler_list"),
  schedulerCreate: (job: Job) => invoke<Job>("scheduler_create", { job }),
  schedulerUpdate: (job: Job) => invoke<Job>("scheduler_update", { job }),
  schedulerDelete: (id: string) => invoke<void>("scheduler_delete", { id }),
  schedulerSetEnabled: (id: string, enabled: boolean) =>
    invoke<Job>("scheduler_set_enabled", { id, enabled }),
  schedulerHistory: (limit?: number) =>
    invoke<RunRecord[]>("scheduler_history", { limit: limit ?? null }),
  schedulerFireEvent: (name: string) => invoke<void>("scheduler_fire_event", { name }),
  schedulerIsPaused: () => invoke<boolean>("scheduler_is_paused"),
  schedulerSetPaused: (paused: boolean) => invoke<void>("scheduler_set_paused", { paused }),
  schedulerRunNow: (id: string) => invoke<RunRecord>("scheduler_run_now", { id }),

  // --- goal watch (experimental; reads the ledger, never writes it) ---
  watchList: () => invoke<WatchGoal[]>("watch_list"),
  watchStart: (title: string, demo: boolean) => invoke<WatchGoal>("watch_start", { title, demo }),
  watchSetStatus: (id: string, status: "active" | "paused" | "stopped") =>
    invoke<WatchGoal>("watch_set_status", { id, status }),
  watchDelete: (id: string) => invoke<void>("watch_delete", { id }),
  watchSetAlertState: (goalId: string, alertId: string, alertState: "new" | "seen" | "dismissed") =>
    invoke<WatchGoal>("watch_set_alert_state", { goalId, alertId, alertState }),
  watchEvidence: (goalId: string, alertId: string) =>
    invoke<ProofEvent[]>("watch_evidence", { goalId, alertId }),
  watchAsk: (goalId: string, question: string, focus: string | null) =>
    invoke<WatchExchange>("watch_ask", { goalId, question, focus }),
  watchSource: () => invoke<WatchSource>("watch_source"),

  roundtableStart: (config: RoundtableConfig) => invoke<string>("roundtable_start", { config }),
  /// Git repos one level inside the open folder (a workspace of projects).
  reposIn: () => invoke<NestedRepo[]>("repos_in"),
  roundtablePause: (id: string) => invoke<void>("roundtable_pause", { id }),
  roundtableResume: (id: string) => invoke<void>("roundtable_resume", { id }),
  roundtableInject: (id: string, message: string) =>
    invoke<void>("roundtable_inject", { id, message }),
  roundtableContinue: (id: string, extra: number) =>
    invoke<void>("roundtable_continue", { id, extra }),
  roundtableStop: (id: string) => invoke<void>("roundtable_stop", { id }),
  roundtableDiscard: (id: string) => invoke<void>("roundtable_discard", { id }),
  roundtableShare: (id: string) => invoke<ShareResult>("roundtable_share", { id }),
  roundtableSync: (id: string) => invoke<SyncResult>("roundtable_sync", { id }),
  roundtableListRooms: () => invoke<RoomSummary[]>("roundtable_list_rooms"),
  roundtableGetRoom: (id: string) => invoke<PersistedRoom | null>("roundtable_get_room", { id }),
  roundtableDeleteRoom: (id: string) => invoke<void>("roundtable_delete_room", { id }),
  roundtableResumeRoom: (id: string) => invoke<string>("roundtable_resume_room", { id }),
  roundtableConnectorState: (id: string) =>
    invoke<ConnectorView>("roundtable_connector_state", { id }),
  roundtableAnswerQuestion: (
    id: string,
    questionId: string,
    body: string,
    choiceId: string | null,
  ) => invoke<void>("roundtable_answer_question", { id, questionId, body, choiceId }),
  roundtableResolvePending: (id: string, pendingId: string, approve: boolean) =>
    invoke<ConnectorPendingJob>("roundtable_resolve_pending", { id, pendingId, approve }),
  jobsBoard: () => invoke<JobsBoard>("jobs_board"),
  jobStartNow: (id: string) => invoke<void>("job_start_now", { id }),
  jobContinue: (id: string) => invoke<void>("job_continue", { id }),
  jobClose: (id: string) => invoke<void>("job_close", { id }),
  jobMove: (id: string, up: boolean) => invoke<void>("job_move", { id, up }),
  jobsSetParallel: (parallelJobs: number) => invoke<void>("jobs_set_parallel", { parallelJobs }),
  jobConfirmLanding: (id: string) => invoke<void>("job_confirm_landing", { id }),
  opencodeModels: () => invoke<OpencodeModel[]>("opencode_models"),

  voiceStatus: () => invoke<VoiceStatus>("voice_status"),
  voiceEnable: () => invoke<VoiceStatus>("voice_enable"),
  voiceDisable: () => invoke<VoiceStatus>("voice_disable"),
  voicePttStart: () => invoke<void>("voice_ptt_start"),
  voicePttStop: () => invoke<string>("voice_ptt_stop"),
  // Resolves when the utterance has been heard; false = cut short (barge-in
  // or a newer announcement), so a caller meaning to listen next knows.
  voiceSpeak: (text: string) => invoke<boolean>("voice_speak", { text }),
  voiceStopSpeaking: () => invoke<void>("voice_stop_speaking"),
  // The console as an MCP server (D9): the webview answers roundtrips and
  // the panel shows how to point an agent at it.
  consoleReply: (id: number, result: { ok: boolean; result?: unknown; error?: string }) =>
    invoke<void>("console_reply", { id, result }),
  consoleMcpConfig: (caller?: string) =>
    invoke<ConsoleMcpConfig>("console_mcp_config", { caller: caller ?? null }),

  voiceEarcon: (kind: "listen" | "done" | "ack" | "error") =>
    invoke<void>("voice_earcon", { kind }),
  voiceListen: (seconds: number) => invoke<string>("voice_listen", { seconds }),

  // Bundle the chosen blocks of work for `projectRoot` and write the archive to
  // `destPath` (a path from the save dialog). Returns counts for a confirmation.
  exportWork: (projectRoot: string, options: ExportOptions, destPath: string) =>
    invoke<ExportResult>("export_work", { projectRoot, options, destPath }),

  // Preview what importing `srcPath` into `projectRoot` would do (no mutation).
  importWorkPreview: (projectRoot: string, srcPath: string) =>
    invoke<ImportManifest>("import_work_preview", { projectRoot, srcPath }),

  // Apply `srcPath` into `projectRoot` with the user's per-block decisions.
  importWorkApply: (projectRoot: string, srcPath: string, decisions: ImportDecisions) =>
    invoke<ImportResult>("import_work_apply", { projectRoot, srcPath, decisions }),
};

export async function pickFolder(): Promise<string | null> {
  const result = await openDialog({ directory: true, multiple: false });
  if (Array.isArray(result)) return result[0] ?? null;
  return result ?? null;
}

/// Open-file picker for the composer's "Attach": any files, several at once.
/// Returns their absolute paths (empty when cancelled). Nothing is read or
/// copied — the paths go into the prompt for the human to review and send.
export async function pickAttachFiles(): Promise<string[]> {
  const result = await openDialog({ multiple: true, directory: false });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

/// Save-file picker for an export archive. Defaults the name and `.acwork`
/// extension; returns the chosen path or null if cancelled.
export async function pickSaveFile(defaultName: string): Promise<string | null> {
  const result = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: "Agent Console workspace", extensions: ["acwork"] }],
  });
  return result ?? null;
}

/// Open-file picker for an import archive (`.acwork`). Returns the chosen path
/// or null if cancelled.
export async function pickOpenFile(): Promise<string | null> {
  const result = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "Agent Console workspace", extensions: ["acwork"] }],
  });
  if (Array.isArray(result)) return result[0] ?? null;
  return result ?? null;
}

export interface TermOutput {
  id: string;
  data: string;
}
export interface TermExit {
  id: string;
  code: number | null;
}
