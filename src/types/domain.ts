// Domain types shared with the Rust backend.
// Keep field names in sync with `serde(rename_all = "camelCase")` on Rust structs.

export interface Project {
  root: string;
  name: string;
  language: string | null;
  framework: string | null;
}

export interface FileNode {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileNode[];
}

export interface GitFileChange {
  path: string;
  code: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  changes: GitFileChange[];
}

export interface PreflightTool {
  name: string;
  found: boolean;
  version: string | null;
  /// Official installer for this OS — present only when the tool is missing.
  /// Typed into a visible terminal without Enter (review-first), never run
  /// behind the user's back.
  fixCommand: string | null;
  /// Caveat shown next to the fix ("needs Node", "Debian/Ubuntu", …).
  fixNote: string | null;
}

/// Login state of an installed engine. `loggedIn: null` = the question could
/// not be answered (probe timeout, CLI too old) — render as unknown, never as
/// logged out.
export interface EngineAuth {
  engine: string;
  loggedIn: boolean | null;
  detail: string | null;
}

export interface Preflight {
  tools: PreflightTool[];
  auth: EngineAuth[];
}

/// Structured login state reported by `claude auth status --json`. The IPC call
/// returns `null` when the CLI can't answer (missing, or older than 2.1.41) —
/// that is "unknown", never "logged out".
export interface ClaudeAuthStatus {
  loggedIn: boolean;
  method: string | null;
  account: string | null;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastCommitMs: number;
  lastSubject: string;
}

export interface GitCommitInfo {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  dateMs: number;
}

export interface Snapshot {
  id: string;
  commitSha: string;
}

export interface RecentProject {
  path: string;
  name: string;
  lastOpenedMs: number;
}

export interface FileContent {
  content: string;
  isBinary: boolean;
  sizeBytes: number;
  truncated: boolean;
}

export interface WorkspaceContext {
  root: string;
  language: string | null;
  framework: string | null;
  fileCount: number;
  packageScripts: string[];
  entryPoints: string[];
  readmePreview: string | null;
}

/// A discovered Claude Code unit: skill, slash-command, or agent definition.
export interface Skill {
  name: string;
  kind: "skill" | "command" | "agent";
  source: "project" | "user";
  path: string;
  description: string | null;
  allowedTools: string[];
  /// Provenance stamp ("2026-09-04" / "advisor"|"coach"|"curator") from the
  /// generating pipeline; null on hand-written or pre-stamp entries.
  generatedAt?: string | null;
  generatedBy?: string | null;
}

/// Isolated worktree a session runs in: its checkout path, the `agent/<name>`
/// branch, and the base branch it merges back into.
/// A folder linked to the open project through the native picker; sessions can
/// run in it instead of the project checkout.
export interface LinkedFolder {
  /// Canonical absolute path.
  path: string;
  /// Last path component.
  name: string;
  lastUsedMs: number;
}

export interface WorktreeRef {
  path: string;
  branch: string;
  baseBranch: string;
}

export interface WorktreeStatusInfo {
  dirtyFiles: number;
  ahead: number;
  behind: number;
}

/// U6b: one linked worktree in the worktrees view (`worktree_overview`).
export interface WorktreeRow extends WorktreeStatusInfo {
  path: string;
  branch: string;
  /// Made by a session of this console; only these can be merged or removed.
  managed: boolean;
  /// Why its numbers could not be read (they are zero then).
  error?: string;
}

export interface WorktreeOverview {
  /// The branch the project's checkout is on; empty on a detached HEAD.
  baseBranch: string;
  worktrees: WorktreeRow[];
}

export interface MergeOutcome {
  merged: boolean;
  mergeCommit: string | null;
  conflictFiles: string[];
  detail: string;
}

export interface WorktreeCreated {
  info: WorktreeRef;
  /// Untracked files copied in from the main checkout (.env etc.).
  copied: string[];
  /// Configured install command; the UI runs it visibly in the session
  /// terminal — the backend never runs it implicitly.
  setupCommand: string | null;
}

export interface WorktreeSetupConfig {
  copy: string[];
  setup: string | null;
}

export interface PersistedSession {
  id: string;
  name: string;
  cwd: string;
  createdAtMs: number;
  scrollback: string;
  /// Which agent this session launches ("claude" | "codex" | "opencode"). Undefined = Claude.
  agent?: string;
  /// Agent-side session id (Claude or Codex) used to resume the conversation.
  /// The backend still reads the legacy `claudeSessionId` key from old files.
  agentSessionId?: string;
  nameSuggested?: boolean;
  /// Archived = lives in the sidebar's History section, not the main list.
  archived?: boolean;
  /// Last real activity (spawn/resume/prompt/live persist); drives auto-archive.
  lastActiveMs?: number;
  /// Model alias / tuning value last chosen for this session, encoded by the
  /// agent profile on launch. Undefined = account/config default.
  model?: string;
  /// Mode / effort last chosen in the composer: a preset value of the agent
  /// profile, turned into launch flags by it. Undefined = the engine decides.
  mode?: string;
  effort?: string;
  /// Explain-simply mode (composer switch). The inject endpoint reads it and
  /// adds its fixed instruction to each prompt of the session. Absent = off.
  explain?: boolean;
  /// "coordinator" for the project's coordinator session. Absent = plain.
  role?: string;
  /// Isolated worktree this session runs in. Undefined = runs in the project checkout.
  worktree?: WorktreeRef;
  /// D14: the agent's own id (`urn:agent-console:agent:<uuid>`).
  agentId?: string;
  /// D14: where it runs — local | worktree | microvm | cloud.
  runsIn?: RunsIn;
  /// D14: hosts the console's gates let this session reach (exact or `.suffix`).
  allowedHosts?: string[];
}

export type RunsIn = "local" | "worktree" | "microvm" | "cloud";

export type RiskLevel = "low" | "medium" | "high";

/// D11: the sponsor policy of a product (mirrors the Rust Sponsor).
export interface Sponsor {
  objective: string;
  owner: string;
  /// 0 = no budget declared.
  weeklyBudgetUsd: number;
  /// Decisions up to this tier may be taken by the policy.
  riskThreshold: RiskLevel;
  autoApprove: boolean;
}

/// D14: an A2A-shaped agent card (mirrors the Rust AgentCard).
export interface AgentCard {
  type: string;
  agentId: string;
  name: string;
  kind: "session" | "reviewer" | "mcp";
  engine?: string | null;
  model?: string | null;
  principal: { principalType: string; principalId: string };
  runsIn: RunsIn;
  cwd?: string | null;
  allowedHosts: string[];
  budgetUsd?: number | null;
  createdAtMs: number;
  issuer: string;
}

export interface SignedAgentCard {
  card: AgentCard;
  signature: string;
  keyId: string;
  publicKey: string;
}

/// Outcome of `git_push` (P1).
export interface PushResult {
  branch: string;
  remote: string;
  setUpstream: boolean;
  defaultBranch?: string | null;
  /// "Create PR/MR" link for GitHub/GitLab; null on the default branch or an
  /// unknown host.
  prUrl?: string | null;
}

/// What git_attach_proof committed onto the branch (P2 proof-on-PR).
export interface AttachProofSummary {
  caseId: string;
  /// Repo-relative path of the committed packet.
  path: string;
  commitSha: string;
  eventCount: number;
  redactionCount: number;
  /// The packet's gitCommit subject (the case's last recorded commit).
  gitCommit?: string | null;
}

export interface HooksStatus {
  sessionDir: string;
  scriptPath: string;
  pretooluseScriptPath: string;
  installed: boolean;
  /// Claude approvals bridge on — either generation.
  pretooluseInstalled: boolean;
  /// The PermissionRequest generation specifically (modal only when Claude
  /// would ask). False on CLIs below the verified floor, which keep PreToolUse.
  permissionrequestInstalled: boolean;
  permissionrequestSupported: boolean;
  /// `claude --version` as the console sees it; null when the probe failed,
  /// in which case only the base hook events are written.
  claudeVersion: string | null;
  notificationInstalled: boolean;
  /// Our statusLine stand-in is configured (chains to the user's own line).
  statuslineInstalled: boolean;
  posttooluseInstalled: boolean;
  settingsPath: string;
  /// Codex mirror: same bridge scripts, wired via ~/.codex/hooks.json.
  codexAvailable: boolean;
  codexInstalled: boolean;
  codexPretooluseInstalled: boolean;
  codexHooksPath: string;
  /// OpenCode witness plugin (OpenCode has no hooks; the plugin writes the
  /// same event lines into the session dir).
  opencodeAvailable: boolean;
  opencodePluginInstalled: boolean;
  opencodePluginPath: string;
}

/// One link in the Testigo evidence chain (mirrors the Rust ProofEvent):
/// hash-chained, append-only record of a prompt, approval, snapshot, or turn
/// boundary, grouped by case (intent thread, e.g. "jira:FIXY-1").
/// U5b: one file's diff between a turn's two snapshots (`git_diff_turn_file`).
export interface TurnFileDiff {
  diff: string;
  /// The diff was cut to fit; the rest is in git.
  truncated: boolean;
}

/// U4b: something an agent session delegated or left running, as the CLI's
/// transcript records it (`session_tasks`). Claude only.
export interface SessionTask {
  /// The tool call that started it.
  id: string;
  kind: "subagent" | "command";
  /// What the agent called it.
  title: string;
  /// Subagent: its type. Command: the command line, secrets redacted.
  detail: string;
  /// `open` (no end recorded), `completed`, `failed`, `stopped`, or the
  /// CLI's own word.
  status: string;
  background: boolean;
  startedMs: number;
  endedMs?: number;
}

export interface SessionTasks {
  /// False when this engine's transcript is not read for tasks.
  supported: boolean;
  /// Oldest first, the most recent ones.
  tasks: SessionTask[];
  /// Older tasks were dropped to fit the cap.
  truncated: boolean;
}

export interface ProofEvent {
  /// The line format the record was written in. Absent means 1 (every line
  /// up to v0.98); the backend omits it for those so their bytes round-trip.
  schemaVersion?: number;
  seq: number;
  ts: number;
  caseId: string;
  turnId?: string;
  kind: string;
  termId?: string;
  sessionId?: string;
  actor: string;
  payload: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

/// Outcome of "Rewind to this turn" (mirrors the Rust TurnRewindResult). The
/// file restore succeeded if this came back at all; the transcript fork is
/// best-effort on top — forkError says why the agent's memory was NOT rewound
/// when forkSessionId is null, and the UI must surface it.
export interface TurnRewindResult {
  backupSha: string | null;
  forkSessionId: string | null;
  forkError: string | null;
}

/// The ledger lines past an offset (mirrors the Rust LedgerTail): what the
/// live views read on every appended line instead of the whole ledger.
export interface LedgerTail {
  events: ProofEvent[];
  /// Byte offset to ask from next time.
  cursor: number;
  /// `events` is the whole ledger: replace what was held instead of adding.
  reset: boolean;
}

/// Result of walking a project's Testigo chain (mirrors the Rust VerifyReport).
export interface TestigoVerifyReport {
  ok: boolean;
  total: number;
  brokenAtSeq?: number;
  tornTail: boolean;
  /// First line written in a format newer than this build knows. With `ok`
  /// the bytes hash and link, but this build cannot vouch for what they
  /// mean; with `ok` false and `brokenAtSeq` equal to it, the line could not
  /// be read at all (see `unreadableNewerFormatSeq`).
  newerSchemaAtSeq?: number;
}

/// Result of exporting a signed proof packet (mirrors the Rust ExportSummary).
export interface TestigoExportSummary {
  path: string;
  verifierPath: string;
  eventCount: number;
  stubCount: number;
  redactionCount: number;
  keyId: string;
  subjectDigest: string;
  chainOk: boolean;
  /// TSA that timestamped the packet signature (RFC 3161), when opted in.
  timestampTsa?: string;
}

/// Whether this install can sign packets (mirrors the Rust SigningKeyStatus).
/// `missing`: it signed before and the keychain no longer has that key.
/// `mismatch`: the keychain holds `keyId`, but this install signed with
/// `recordedKeyId`; nothing is signed until the human accepts the change.
export interface SigningKeyStatus {
  state: "ready" | "none" | "missing" | "mismatch";
  keyId?: string;
  /// The key this install last signed with, when it is not `keyId`.
  recordedKeyId?: string;
}

/// D3: an IETF Agent Audit Trail export (draft-sharif-agent-audit-trail-08):
/// one JSONL chain per session plus index, README and a standalone verifier.
export interface AatExportSummary {
  dir: string;
  sessions: number;
  records: number;
  files: string[];
  draft: string;
}

/// F11: the compliance pack the console wrote (mirrors Rust ComplianceSummary).
export interface ComplianceSummary {
  path: string;
  bytes: number;
  sha256: string;
  draft: string;
  sessions: number;
  records: number;
  aatOk: boolean;
  weeks: number;
  policyHash?: string;
  files: string[];
  lastSeq: number;
}

/// Section 6.3 verification of one exported chain.
export interface AatVerifyReport {
  ok: boolean;
  records: number;
  brokenAt: number | null;
  tailClosed: boolean;
  problems: string[];
}

/// D10: one finding of the reviewer agent (rule or model).
export interface ReviewFinding {
  severity: "block" | "high" | "medium" | "low" | string;
  rule: string;
  title: string;
  detail: string;
  file?: string;
  deterministic: boolean;
}

export type ReviewVerdictKind = "approve" | "request_changes" | "block";

/// D10: the reviewer agent's verdict on one turn (mirrors the Rust
/// ReviewVerdict); witnessed as `review_verdict` under `agent:reviewer:*`.
export interface ReviewVerdict {
  verdict: ReviewVerdictKind;
  findings: ReviewFinding[];
  reviewer: string;
  reviewerEngine: "claude" | "codex" | "opencode";
  reviewerModel?: string | null;
  producerModel?: string | null;
  termId: string;
  turnId: string;
  caseId: string;
  files: number;
  tokens: number;
  costUsd: number;
  rationale: string;
  seq?: number | null;
}

/// Per-project Testigo policy (mirrors the Rust TestigoSettings). Witnessing
/// is local-only and on by default; repo marks (trailers + anchor ref) touch
/// the project's git and are opt-in, as is the RFC 3161 timestamp (it sends
/// a signature hash to the TSA at export).
export interface TestigoSettings {
  witness: boolean;
  repoMarks: boolean;
  timestampTsa?: string;
}

/// One reviewable entry of a pending export (mirrors the Rust PreviewEntry).
export interface TestigoPreviewEntry {
  seq: number;
  ts: number;
  kind: string;
  actor: string;
  stub: boolean;
  autoRedacted: boolean;
  line?: string;
}

/// The pre-sign export review (mirrors the Rust ExportPreview).
export interface TestigoExportPreview {
  caseId?: string;
  entries: TestigoPreviewEntry[];
}

/// One per-project sticky note (mirrors the Rust Note).
/// F4: what a folder would inject into the agents launched in it, hashed,
/// and the human's last word on it (mirrors the Rust TrustStatus).
export interface TrustSurfaceFile {
  path: string;
  sha256: string;
  bytes: number;
  /// hooks · mcp · plugins · rules · instructions · skills · setup
  category: string;
}
export interface TrustSurfaceCounts {
  hooks: number;
  mcp: number;
  plugins: number;
  rules: number;
  instructions: number;
  skills: number;
  setup: number;
}
export interface TrustStatus {
  surface: {
    files: TrustSurfaceFile[];
    counts: TrustSurfaceCounts;
    digest: string;
    /// Hooks, plugins, setup or MCP present: runs code when an agent starts.
    executes: boolean;
  };
  decision: { decision: string; digest: string; ts: number; counts: TrustSurfaceCounts } | null;
  /// undecided · trusted · declined · changed
  state: string;
}

/// A history no folder is using (mirrors the Rust HistoryCandidate).
export interface HistoryCandidate {
  key: string;
  name: string;
  formerPaths: string[];
  ledgerEvents: number;
  lastTs: number | null;
}
export interface AdoptableHistories {
  /// Ledger records this folder already has under its own history.
  currentEvents: number;
  candidates: HistoryCandidate[];
  /// After an adoption: why its history_adopted record is not in the ledger
  /// yet. It is written before the next record.
  recordPending?: string;
}

/// F7: the checked-out branch's pull request as the ledger sees it (mirrors
/// the Rust PrOverview): CI and comments through the user's own `gh`, and
/// the evidence behind every commit of the branch.
export interface PrCheck {
  name: string;
  /// pending · success · failure · skipped
  status: string;
  url?: string;
}
export interface PrComment {
  id: number;
  author: string;
  bot: boolean;
  /// inline · review · issue
  kind: string;
  body: string;
  path?: string;
  line?: number;
  url?: string;
  createdAt: string;
}
export interface PrInfo {
  number: number;
  url: string;
  title: string;
  /// OPEN · MERGED · CLOSED
  state: string;
  isDraft: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  mergeState: string;
  reviewDecision: string;
  checks: PrCheck[];
  /// none · pending · green · red
  ci: string;
  comments: PrComment[];
}
export interface CommitEvidence {
  sha: string;
  subject: string;
  caseId?: string;
  turnId?: string;
  termId?: string;
  actor?: string;
  /// verified · checked · no_claim · accepted · unverified_claim · stale_check ·
  /// claim_contradicted · unverified · unbound
  verification: string;
}
export interface BranchEvidence {
  branch: string;
  base: string;
  commits: CommitEvidence[];
  verified: number;
  accepted: number;
  unverified: number;
  contradicted: number;
  unbound: number;
  allVerified: boolean;
}
/// U6a: the pull request the console proposes for the checked-out branch
/// (`pr_draft`): what the human edits before creating it.
export interface PrDraft {
  branch: string;
  base: string;
  title: string;
  body: string;
  /// Commits on the branch that are not on the base.
  commits: number;
}

/// U6b: an open pull request, as listed for the branch it was opened from.
export interface BranchPr {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
  headSha: string;
  /// green · red · pending · none
  ci: string;
}

/// U6b: one checkout of the project (its root or a worktree), the branch it
/// is on and that branch's open pull request (`pr_checkouts`).
export interface CheckoutPr {
  path: string;
  /// Empty on a detached HEAD.
  branch: string;
  pr?: BranchPr;
  /// The branch's pull request was merged and the checkout still stands on
  /// the merged commit (worktrees only, and only with no open pull request).
  merged?: MergedPr;
}

export interface MergedPr {
  number: number;
  url: string;
  title: string;
  mergedAt: string;
  /// The merged commit: a cleanup is refused if the worktree left it.
  headSha: string;
}

export interface CheckoutPrs {
  /// ok · missing (gh not installed) · error
  gh: string;
  error?: string;
  checkouts: CheckoutPr[];
}

/// U6a: a pull request's text with credentials masked (`pr_redact`).
export interface PrText {
  title: string;
  body: string;
  /// Something was masked: the text differs from what was given.
  changed: boolean;
}

export interface PrOverview {
  branch: string;
  pr?: PrInfo;
  evidence: BranchEvidence;
  /// ok · no_pr · missing · error
  gh: string;
  error?: string;
}

/// F9: a fan-out — N agents on the same prompt in twin worktrees (mirrors Rust).
export interface FanOutConfig {
  problem: string;
  participants: RoundtableParticipant[];
}
export interface FanOutCandidate {
  participant: RoundtableParticipant;
  branch: string;
  worktree: string;
  /// running · done · error
  status: string;
  error?: string;
  summary: string;
  files: string[];
  insertions: number;
  deletions: number;
  commands: number;
  checks: { passed: number; failed: number; unknown: number };
  /// F1c status from the candidate's own activity and words.
  verification: string;
  verificationReason: string;
  tokens: number;
  costUsd: number;
  durationMs: number;
}
export interface FanOut {
  id: string;
  project: string;
  problem: string;
  baseBranch: string;
  startedAtMs: number;
  finishedAtMs?: number;
  candidates: FanOutCandidate[];
  applied?: string;
  closed: boolean;
}

/// F8: a paired device that may answer decisions from afar (mirrors Rust).
export type DeviceScope = "readOnly" | "readApprovals" | "full";
export interface PairedDevice {
  id: string;
  label: string;
  publicKey: string;
  scope: DeviceScope;
  pairedAtMs: number;
  lastSeenMs?: number;
  /// MOVIL F1b: the device asked to be pushed "N decisions wait". Only the
  /// push service's host is shown; the endpoint is a capability URL.
  push?: { endpoint: string; p256dh: string; auth: string };
}
export interface PendingPairing {
  id: string;
  label: string;
  publicKey: string;
  proposedScope: DeviceScope;
  createdMs: number;
  /// F6: the four words the device shows too; approve only if they match.
  sas: string;
}
export interface PairingStartResult {
  uri: string;
  qrSvg: string;
  ttlSecs: number;
  expiresAtMs: number;
}
/// MOVIL F0: the decisions of the last `windowDays` that never reached the
/// console, from the ledger (mirrors Rust `DecisionGap`).
export interface DecisionGap {
  windowDays: number;
  requests: number;
  decided: number;
  pending: number;
  unseen: number;
  p90WaitMs?: number;
  maxWaitMs?: number;
}
export interface RemoteStatus {
  running: boolean;
  /// MOVIL F1b: the desktop's VAPID public key (base64url, 65 bytes) — what
  /// a browser passes as `applicationServerKey` to subscribe.
  pushPublicKey?: string;
  addr?: string;
  /// loopback · lan
  bind?: string;
  /// keyring · file — where the desktop's pairing identity lives; absent
  /// (with `identityError`) when the keystore holds it but could not be read.
  identityStore?: "keyring" | "file";
  identityError?: string;
  devices: PairedDevice[];
  pending: PendingPairing[];
  gap?: DecisionGap;
}

/// SEGURIDAD-MOVIL F2: the engine's sandbox for the open project (mirrors
/// Rust `SandboxStatus`). On, the agent's shell cannot write the console's
/// answer files: a forged approval is impossible instead of detected.
export interface SandboxStatus {
  enabled?: boolean | null;
  source?: "project-local" | "project" | "user" | string;
  projectSettings: string;
}

/// Firewall mode (mirrors Rust `FirewallStatus`): the console's hooks and a
/// baseline policy in Claude Code's managed settings, where the agent cannot
/// edit them. Claude only; `engines` says so for Codex and OpenCode.
///
/// `enforced` means the drop-in is installed, intact, owned by the
/// administrator and not overridden by a later drop-in in the same directory.
/// It does not prove Claude Code applies it: a higher-priority managed source
/// (server-managed settings or MDM) replaces the file tier and cannot be seen
/// from disk. The Claude `note` says so and points at Claude Code's `/status`.
/// `drifted` also covers a later drop-in that undoes one of the locks.
export interface FirewallEngineCoverage {
  engine: "claude" | "codex" | "opencode" | string;
  covered: boolean;
  note: string;
}
export interface FirewallStatus {
  state: "unsupported" | "off" | "enforced" | "drifted" | "unsafe" | string;
  problems: string[];
  dropinPath?: string;
  bridgePath?: string;
  /// The drop-in this version would install, and its sha256.
  expected?: string;
  expectedSha256?: string;
  engines: FirewallEngineCoverage[];
}

/// F6: the project's approval policy as code (mirrors the Rust PolicyStatus).
export interface PolicyRule {
  effect: "allow" | "ask" | "block" | string;
  tool: "shell" | "edit" | "read" | "fetch" | "mcp" | string;
  pattern: string;
  note?: string;
}
export interface PolicyStatus {
  path: string;
  exists: boolean;
  policy: { version: number; rules: PolicyRule[] };
  hash: string;
  compiled: {
    claude: { allow: string[]; ask: string[]; deny: string[] };
    codexRules: string[];
    opencodePermission: Record<string, Record<string, string>>;
    skipped: string[];
  };
  errors: string[];
}

export interface StickyNote {
  id: string;
  text: string;
  /// Preset color key; unknown values render as yellow.
  color: string;
  createdAtMs: number;
  updatedAtMs: number;
}

/// Whether Jira is connected, and the non-secret config (token never leaves
/// the backend/keychain). Mirrors the Rust JiraStatus.
export interface JiraStatus {
  configured: boolean;
  /// The active site.
  siteUrl: string;
  email: string;
  activeId: string | null;
  /// Every connected site, for the switcher.
  sites: JiraSiteInfo[];
}

export interface JiraSiteInfo {
  id: string;
  siteUrl: string;
  email: string;
  /// "cloud" = *.atlassian.net (REST v3, API token); "server" = self-hosted
  /// (REST v2, personal access token or password).
  kind: "cloud" | "server";
  connected: boolean;
}

/// What the Jira connect form can prefill (git user.email, the site the
/// project mentions). Mirrors the Rust JiraDefaults.
export interface JiraDefaults {
  email: string | null;
  siteUrl: string | null;
}

/// One assigned Jira issue, flattened for the UI. Mirrors the Rust JiraIssue.
export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  /// statusCategory key: "new" | "indeterminate" | "done".
  statusCategory: string;
  priority: string | null;
  issueType: string;
  dueDate: string | null;
  project: string;
  updated: string | null;
  url: string;
}

/// Whether Teams is connected, and the non-secret config (tokens never leave
/// the backend/keychain). Mirrors the Rust TeamsStatus.
export interface TeamsStatus {
  configured: boolean;
  clientId: string;
  tenant: string;
  account: string;
  /// This build ships a public client id: no fields, just "Sign in".
  hasDefaultClientId: boolean;
}

/// First half of the Teams device-code login. Mirrors Rust DeviceLoginStart.
export interface TeamsDeviceLogin {
  userCode: string;
  verificationUri: string;
  message: string;
  intervalMs: number;
  expiresInSecs: number;
}

/// One poll of the pending Teams login. Mirrors the Rust LoginPoll enum.
export type TeamsLoginPoll =
  | { state: "pending" }
  | { state: "connected"; account: string }
  | { state: "failed"; message: string };

/// One Teams chat, flattened for the UI. Mirrors the Rust TeamsChat.
export interface TeamsChat {
  id: string;
  title: string;
  /// "oneOnOne" | "group" | "meeting".
  chatType: string;
  lastPreview: string;
  lastActivity: string;
}

/// One Teams message (plain text, newest first). Mirrors the Rust TeamsMessage.
export interface TeamsMessage {
  id: string;
  from: string;
  created: string;
  body: string;
}

/// A PreToolUse approval request emitted by the bridge hook.
export interface ApprovalRequest {
  id: string;
  ts: number;
  sessionDir: string;
  cwd: string;
  tool: string;
  input: Record<string, unknown>;
  /// Terminal-session id of the PTY that launched the agent (from
  /// AGENT_CONSOLE_TERM_ID). Missing for claudes launched before the hook
  /// captured it — the UI then falls back to cwd matching.
  termId?: string;
  /// How long the hook waits for a decision before falling back to the
  /// terminal prompt (AGENT_CONSOLE_APPROVAL_TIMEOUT_MS, default 90s).
  /// Missing on requests from older hook scripts.
  timeoutMs?: number;
  /// Which bridge raised it. `permission_request` (Claude 2.1.248+) fires only
  /// when Claude was about to ask — a real decision point. Missing/`undefined`
  /// = the legacy PreToolUse bridge (every tool call; Codex still uses it).
  source?: "permission_request";
  /// PermissionRequest only: the CLI's permission mode at the time.
  permissionMode?: string;
  /// PermissionRequest only: the "always allow"-style updates the CLI itself
  /// would offer for this request (permission update entries, verbatim).
  permissionSuggestions?: unknown[];
  /// Agent session id the request belongs to (PermissionRequest only).
  sessionId?: string;
  /// The model the engine reported with the request, and its context window
  /// in tokens, as the ledger records them on `approval_request`. Claude
  /// reports them from 2.1.345 on; Codex and OpenCode report none.
  model?: string;
  contextWindow?: number;
}

export interface StoredRule {
  scope: "project" | "global";
  effect: "allow" | "deny" | "ask";
  raw: string;
  source: "agent-console" | "external";
  createdAtMs: number | null;
  settingsPath: string;
  /// Which agent enforces this rule: "claude" = settings.json permissions,
  /// "codex" = execpolicy prefix_rule in a .codex/rules/*.rules file.
  engine: "claude" | "codex";
}

export interface PermissionsSnapshot {
  rules: StoredRule[];
  projectSettingsPath: string | null;
  globalSettingsPath: string;
}

/// Stat record returned by the Context service.
export interface ContextFileStat {
  path: string;
  exists: boolean;
  sizeBytes: number;
  modifiedMs: number;
}

export interface ContextDirStat {
  path: string;
  exists: boolean;
  entryCount: number;
}

export interface ContextStatus {
  projectClaudeMd: ContextFileStat | null;
  globalClaudeMd: ContextFileStat;
  memoryDir: ContextDirStat;
}

/// One entry inside the project's memory directory.
export interface MemoryEntry {
  name: string;
  kind: string | null;
  description: string | null;
  sizeBytes: number;
  modifiedMs: number;
  isIndex: boolean;
  /// Provenance stamp from the generating pipeline; null when hand-written.
  generatedAt?: string | null;
  generatedBy?: string | null;
}

/// A Vault entry as exposed to the UI — never contains the value, only
/// metadata. Use `vaultGetValue` to fetch one on demand (reveal action).
export interface VaultEntryView {
  key: string;
  scope: "project" | "global";
  description: string;
  secret: boolean;
  hasValue: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

/// A skill recommendation returned by the Advisor analysis.
export interface AdvisorRecommendation {
  name: string;
  description: string;
  whyItFits: string;
  scope: "project" | "user";
  skillMdContent: string;
  /// An installed skill that is semantically close to this suggestion.
  similarTo?: string;
  similarity?: number;
}

export interface AdvisorAnalysisResult {
  recommendations: AdvisorRecommendation[];
  rawExcerpt: string;
}

/// One improvement proposed by "learning mode" from observed daily activity.
/// kind: "skill" | "memory" | "plugin" | "hook" | "friction".
/// plugin = package a cross-project workflow as a shareable plugin (applyable);
/// hook = a hand-enforced rule a Claude Code hook could automate (report-only).
export interface LearningSuggestion {
  kind: "skill" | "memory" | "plugin" | "hook" | "friction" | "profile";
  title: string;
  rationale: string;
  evidence: string[];
  skillName?: string;
  skillMdContent?: string;
  memoryName?: string;
  memoryContent?: string;
  pluginName?: string;
  pluginDescription?: string;
  pluginSkillMd?: string;
  /// kind = "profile": section heading + the one line to append to the
  /// global work profile.
  profileSection?: string;
  profileLine?: string;
  /// Existing corpus content semantically close to this suggestion.
  similarTo?: string;
  similarity?: number;
}

export interface ReflectionResult {
  suggestions: LearningSuggestion[];
  eventsAnalyzed: number;
  rawExcerpt: string;
}

/// One curation action proposed over the *existing* corpus (mirrors the Rust
/// CurationSuggestion). action: "merge" | "refactor" | "archive" | "rerank".
export interface CurationSuggestion {
  action: "merge" | "refactor" | "archive" | "rerank";
  targetKind: "skill" | "memory";
  targets: string[];
  title: string;
  rationale: string;
  evidence: string[];
  newName?: string;
  newContent?: string;
}

export interface CurationResult {
  suggestions: CurationSuggestion[];
  skillsAnalyzed: number;
  memoriesAnalyzed: number;
  rawExcerpt: string;
}

/// What makes a scheduled job fire (mirrors the Rust `Trigger` enum; tagged by
/// `type`). Daily/weekly `hour`/`minute` are UTC — the panel converts to/from
/// the user's local zone for display and editing.
export type Trigger =
  | { type: "interval"; everyMs: number }
  | { type: "daily"; hour: number; minute: number }
  | { type: "weekly"; weekday: number; hour: number; minute: number }
  | { type: "event"; name: string };

/// A gate on a pipeline step, evaluated against the previous executed step's
/// (status, output) (mirrors the Rust `StepCondition`).
export type StepCondition =
  { type: "contains"; text: string } | { type: "prevFailed" } | { type: "prevOk" };

/// One pipeline step: an action plus an optional condition (mirrors the Rust
/// `PipelineStep`). No condition = run only if the prior step succeeded.
export interface PipelineStep {
  action: Action;
  when?: StepCondition;
}

/// What a scheduled job does when it fires (mirrors the Rust `Action` enum).
/// Every leaf runs through plan-mode `claude` (suggest-only).
export type Action =
  | { type: "skill"; name: string; args?: string }
  | { type: "prompt"; text: string }
  | { type: "pipeline"; steps: PipelineStep[] }
  /// D12: one harness-lab experiment (nightly is the point).
  | { type: "harnessExperiment" };

/// D12: a hidden task of the harness lab (mirrors the Rust HeldOutTask).
export interface HeldOutTask {
  id: string;
  prompt: string;
  check: string;
}
export interface HeldOut {
  version: number;
  tasks: HeldOutTask[];
}
export interface LabBudget {
  idleMinutes: number;
  maxTokens: number;
}
export interface LabConfig {
  metric: string;
  editable: string[];
  budget: LabBudget;
  focus: string;
}
export interface LabScore {
  passed: number;
  total: number;
  tasks: { id: string; passed: boolean; excerpt: string }[];
}
export interface Experiment {
  id: string;
  parentId?: string | null;
  createdMs: number;
  finishedMs?: number | null;
  metric: string;
  hypothesis: string;
  branch: string;
  status: "planned" | "running" | "kept" | "reverted" | "rejected" | "failed";
  stopReason?: string | null;
  heldoutVersion: number;
  selectedTasks: string[];
  baseline?: LabScore | null;
  score?: LabScore | null;
  filesChanged: string[];
  outsideFiles: string[];
  tokens: number;
  costUsd: number;
  prUrl?: string | null;
  commit?: string | null;
}
export interface LabSummary {
  config: LabConfig;
  heldout: HeldOut;
  experiments: Experiment[];
  cleanRuns: number;
  kept: number;
  /// Editable paths git ignores here: the lab can neither see nor score them.
  ignoredEditable: string[];
}

/// What to do with a firing missed because the app was closed.
export type OnMissed = "catchup" | "skip";

/// One scheduled job (mirrors the Rust `Job`).
export interface Job {
  id: string;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  action: Action;
  onMissed: OnMissed;
  cooldownMs: number;
  createdAtMs: number;
  lastRunMs?: number;
  nextDueMs?: number;
  /// Consecutive failed runs (drives backoff). 0 when healthy.
  consecutiveFailures: number;
  /// Epoch ms until which the job is held back after failures, if any.
  backoffUntilMs?: number;
}

/// One recorded execution of a job (mirrors the Rust `RunRecord`).
export interface RunRecord {
  jobId: string;
  jobName: string;
  startedMs: number;
  finishedMs: number;
  /// "ok" | "error" | "missed"
  status: string;
  summary: string;
  outputExcerpt: string;
  /// What the run cost, as the engine reports it (T6). Absent on older records.
  tokens?: number;
  costUsd?: number;
}

/// A persisted activity-ledger record (mirrors the Rust ActivityEvent).
export interface ActivityEvent {
  ts: number;
  kind: string;
  prompt?: string;
  skill?: string;
  termId?: string;
  sessionId?: string;
  snapshotSha?: string;
}

/// A user_prompt event observed by the hook watcher.
export interface HookUserPromptEvent {
  type: "user_prompt";
  ts: number;
  prompt: string;
  skill?: string;
  sessionId?: string;
  /// Frontend terminal-session id the prompt came from (from AGENT_CONSOLE_TERM_ID).
  /// When present, the claude session id is bound to exactly this terminal.
  termId?: string;
  /// The permission mode the engine reported with this prompt (Claude:
  /// `default`, `acceptEdits`, `plan`, `auto`…; Codex only `default` or
  /// `bypassPermissions`; OpenCode never sends it).
  permissionMode?: string;
}

export type FeedbackCategory = "bug" | "feature" | "ux" | "other";
export type FeedbackSeverity = "low" | "medium" | "high";

export interface FeedbackInput {
  title: string;
  description: string;
  category: FeedbackCategory;
  severity: FeedbackSeverity;
}

export interface FeedbackContext {
  appVersion: string;
  os: string;
  projectName: string | null;
  branch: string | null;
}

export interface InstalledPlugin {
  /// Full id, e.g. "rust-analyzer-lsp@claude-plugins-official".
  id: string;
  name: string;
  marketplace: string | null;
  version: string | null;
  scope: string | null;
  enabled: boolean;
  path: string | null;
}

export interface MarketplacePlugin {
  /// Id passed to `claude plugin install`, e.g. "name@marketplace".
  installId: string;
  name: string;
  marketplace: string;
  description: string;
  author: string | null;
  category: string | null;
  homepage: string | null;
}

export interface AvailableSnapshot {
  /// Names of configured marketplaces (empty => none added yet).
  marketplaces: string[];
  plugins: MarketplacePlugin[];
}

export interface McpServer {
  name: string;
  scope: string | null; // local | user | project
  transport: string | null; // stdio | http | sse
  command: string | null;
  args: string | null;
  url: string | null;
  env: string[];
  status: string; // connected | failed | pending | unknown
  connected: boolean;
}

export interface McpAddInput {
  name: string;
  transport: "stdio" | "http" | "sse";
  scope: "local" | "user" | "project";
  commandOrUrl: string;
  env: string[];
  headers: string[];
}

/// Aggregated token usage for a Claude session, read from its transcript.
/// `contextTokens` is the latest turn's input+cache footprint (how full the
/// model context is); the totals are cumulative across the session.
export interface SessionUsage {
  contextTokens: number;
  inputTotal: number;
  outputTotal: number;
  cacheReadTotal: number;
  cacheCreationTotal: number;
  contextWindow: number;
}

// ----- Agent Room: N agents + the human converse about a problem (read-only) -----

export interface RoundtableParticipant {
  /// Stable key ("p1", "p2", …).
  id: string;
  /// Display name on this participant's messages.
  name: string;
  /// Which CLI backs this participant. Omitted = "claude" (backend default).
  engine?: "claude" | "codex" | "opencode";
  /// Claude: model alias ("opus"|"sonnet"). Codex: reasoning effort
  /// ("low"|"medium"|"high").
  model: string;
  /// Optional role/lens framing ("the skeptic", "the implementer", …).
  role: string;
  /// Connector roles ("organizer" | "implementer" | "reviewer" | "planner" |
  /// "consultant"): what this participant can be delegated and whether it may
  /// record a review. Empty/omitted = plain assistant.
  roles?: string[];
}

export interface RoundtableConfig {
  /// The problem the room is working on.
  problem: string;
  /// Two or more agents; round-robin order is list order.
  participants: RoundtableParticipant[];
  /// Total AI turns across the conversation. Hard stop.
  maxTurns: number;
  /// Cumulative token ceiling across all agents. 0 = unlimited.
  tokenBudget: number;
  /// Working room: agents may edit the code in an isolated worktree
  /// (AcceptEdits), each turn auto-committed on a room/<id> branch for the human
  /// to review and merge. Off = conversation-only, read-only. Kept for older
  /// callers; `mode` is what the room reads first.
  allowEdits: boolean;
  /// SALAS-2026-11: what the agents may do — converse (read-only), act (edit
  /// in the folder + the user's MCP servers, no branch) or branch (the
  /// working room). Omitted = converse, or branch when allowEdits is set.
  mode?: RoomMode;
  /// Branch mode in a folder that is not itself a repo: the nested repo to
  /// branch off (one of `repos_in`).
  repo?: string;
  /// Job mode: the organizer gets the objective and drives the work through the
  /// connector; the room runs only the turns the queue asks for and, once it
  /// drains, reviews (if required) and closes. Omitted = conversation.
  jobMode?: boolean;
  /// Job mode: a reviewer must approve before the job closes.
  reviewRequired?: boolean;
  /// Job mode: how many "changes" verdicts the job absorbs before stopping.
  maxCorrections?: number;
  /// Working-room jobs: "confirm" (default) waits for you to land the merged,
  /// reviewed branch; "auto" lands by itself.
  closure?: "confirm" | "auto";
  /// Job mode: how many participants the room may hold once the organizer
  /// adds agents by itself (`spawn_agent`). 0 or omitted = the team is fixed.
  maxAgents?: number;
}

export type RoomMode = "converse" | "act" | "branch";

/// A git repository one level inside the open folder (a workspace that holds
/// several projects). Mirrors the Rust NestedRepo.
export interface NestedRepo {
  path: string;
  name: string;
  branch: string | null;
}

/// Job-mode state persisted with a room.
export interface PersistedJob {
  reviewRequired: boolean;
  maxCorrections: number;
  kickedOff: boolean;
  done?: boolean;
}

/// Job-mode phase change, emitted over `roundtable://job`.
export interface RoundtableJobEvent {
  id: string;
  /// "kick-off" | "implementing" | "correcting" | "consulting" | "reviewing" |
  /// "settling" | "completed" | "blocked"
  phase: string;
  corrections: number;
  maxCorrections: number;
}

/// One message (agent turn or human injection), emitted over `roundtable://turn`.
export interface RoundtableTurn {
  id: string;
  authorId: string;
  authorName: string;
  /// null for the human.
  engine: "claude" | "codex" | "opencode" | null;
  model: string;
  text: string;
  turn: number;
  isHuman: boolean;
  totalTokens: number;
  costUsd: number;
  /// Why the connector ran this turn: "delegated" | "return" | "question" |
  /// "answer" | "kickoff" | "review" | "consult" | "correction"; "" for an
  /// ordinary turn or human message.
  kind: string;
}

/// A live activity line within a turn, emitted over `roundtable://activity`
/// as the agent works (so the feed streams what it's doing in real time).
export interface RoundtableActivity {
  id: string;
  authorId: string;
  turn: number;
  /// "thinking" | "tool" | "tool_result" | "text" | "permission" | "denied"
  kind: string;
  /// For "tool" and "denied": the tool name. Empty otherwise.
  label: string;
  /// For "tool": short arg summary. For "denied": what the agent tried and
  /// the room's permissions refused. For "thinking"/"text": the content.
  text: string;
}

/// Lifecycle transition, emitted over `roundtable://status`.
export interface RoundtableStatus {
  id: string;
  /// "running" | "paused" | "done" | "stopped" | "error"
  status: string;
  turn: number;
  totalTokens: number;
  message: string | null;
}

// ----- Persisted rooms: a finished/in-progress room recoverable as history -----

/// One stored message in a room's transcript (agent turn or human injection).
export interface PersistedMessage {
  authorId: string;
  authorName: string;
  /// null for the human.
  engine: "claude" | "codex" | "opencode" | null;
  model: string;
  text: string;
  turn: number;
  /// See RoundtableTurn.kind. Omitted for rooms saved before the connector.
  kind?: string;
}

/// Full saved state of a room — fetched only when one is opened, for read-only
/// re-hydration of the panel. Never auto-resumes the underlying engines.
export interface PersistedRoom {
  version: number;
  id: string;
  problem: string;
  participants: RoundtableParticipant[];
  transcript: PersistedMessage[];
  /// Per-participant opaque engine resume references (not used until Fase B).
  resume: Record<string, string>;
  lastSeen: Record<string, number>;
  /// True if this was a working room (agents edited a room/<id> branch) — drives
  /// whether the reopened room can Share/Sync. Defaults false for older rooms.
  allowEdits: boolean;
  totalTokens: number;
  updatedAtMs: number;
  /// Job-mode state; absent for conversation rooms and rooms saved before it.
  job?: PersistedJob | null;
  /// Follow-up job: the room it was approved from.
  originRoomId?: string;
}

// ----- Connector: what agents did through the agent_console MCP server -----

export interface ConnectorTeamMember {
  id: string;
  roles: string[];
}

export interface ConnectorTeam {
  jobId: string;
  members: ConnectorTeamMember[];
  revision: string;
}

/// A task one agent delegated to another. Stage follows the queue:
/// queued → executing → ready → delivering → delivered (or delivery_failed / cancelled).
export interface ConnectorTask {
  id: string;
  jobId: string;
  sender: string;
  recipient: string;
  requestKey: string;
  instructions: string;
  kind: "task" | "consult" | "discussion" | "review" | "correction";
  stage:
    "queued" | "executing" | "ready" | "delivering" | "delivered" | "delivery_failed" | "cancelled";
  outcome?: "succeeded" | "failed";
  result?: string;
  deliveryResult?: string;
  error?: string;
  createdMs: number;
  updatedMs: number;
}

export interface ConnectorQuestionOption {
  id: string;
  label: string;
  description: string;
}

export interface ConnectorAnswer {
  body: string;
  choiceId?: string;
  answeredMs: number;
  delivered: boolean;
}

/// An `ask_user` question: the room waits while `status` is "waiting".
export interface ConnectorQuestion {
  id: string;
  jobId: string;
  sender: string;
  body: string;
  options: ConnectorQuestionOption[];
  status: "waiting" | "answered";
  answer?: ConnectorAnswer;
  createdMs: number;
}

export interface ConnectorReview {
  id: string;
  jobId: string;
  participant: string;
  revision: string;
  verdict: "approved" | "changes";
  body: string;
  createdMs: number;
}

/// Work an agent split off with `create_task`, waiting for the human.
export interface ConnectorPendingJob {
  id: string;
  sourceJobId: string;
  creator: string;
  instructions: string;
  requestKey: string;
  status: "pending_approval" | "approved" | "discarded";
  approvedJobId?: string;
  createdMs: number;
}

// ----- Jobs board: the project's job queue (port of ai-connector's job manager) -----

export type JobStatus =
  | "queued"
  | "running"
  | "paused"
  | "needs_attention"
  | "awaiting_confirmation"
  | "completed"
  | "closed";

export type JobColumn = "queued" | "running" | "needs_attention" | "completed" | "closed";

export interface JobCard {
  id: string;
  problem: string;
  participantNames: string[];
  status: JobStatus;
  column: JobColumn;
  reason?: string;
  phase: string;
  rank: number;
  allowEdits: boolean;
  originRoomId?: string;
  lastTurn: number;
  updatedAtMs: number;
  /// Live in this app session (vs. saved only).
  live: boolean;
}

export interface JobPendingCard {
  pending: ConnectorPendingJob;
  sourceProblem: string;
}

export interface JobSettings {
  parallelJobs: number;
}

export interface JobsBoard {
  project: string;
  settings: JobSettings;
  cards: JobCard[];
  pending: JobPendingCard[];
  busy: number;
}

/// Emitted over `roundtable://jobs` when a project's board changes.
export interface JobsChanged {
  project: string;
}

export interface ConnectorView {
  team: ConnectorTeam | null;
  tasks: ConnectorTask[];
  questions: ConnectorQuestion[];
  reviews: ConnectorReview[];
  pendingJobs: ConnectorPendingJob[];
}

/// One OpenCode model of the open project (live from the CLI).
export interface OpencodeModel {
  /// `provider/model` — what `--model` takes.
  id: string;
  name: string;
  provider: string;
  variants: string[];
}

/// Lightweight sidebar entry for a saved room (no transcript).
export interface RoomSummary {
  id: string;
  problem: string;
  participantNames: string[];
  messageCount: number;
  lastTurn: number;
  totalTokens: number;
  updatedAtMs: number;
  /// Job-mode room (the organizer drives it).
  jobMode: boolean;
  /// Job-mode room that reached its approved end.
  jobDone: boolean;
  /// Follow-up job: the room it was approved from.
  originRoomId?: string;
}

/// Local voice input (push-to-talk → Whisper → composer).
export interface VoiceStatus {
  enabled: boolean;
  capturing: boolean;
  modelPresent: boolean;
  modelFile: string;
  language: string;
  /// Spoken-output engine in use: "piper" | "spd-say" | "say" | "sapi" | "none".
  ttsEngine: string;
  ttsVoice: string | null;
}

/// Payload of the `voice://model-progress` event during model download.
export interface VoiceModelProgress {
  downloaded: number;
  total: number | null;
}

/// Which blocks of "work" to bundle into an exported workspace archive.
export interface ExportOptions {
  sessions: boolean;
  rooms: boolean;
  schedules: boolean;
  learning: boolean;
  /// Include the raw activity ledger inside the learning block (off by default).
  includeActivity: boolean;
}

/// What an `exportWork` call wrote — a summary for the confirmation toast.
export interface ExportResult {
  path: string;
  bytes: number;
  sessions: number;
  rooms: number;
  schedules: number;
  skills: number;
  memory: number;
}

/// Per-block import decision: skip it, merge (keep existing on collision), or
/// replace (overwrite colliding items). Mirrors the Rust `Decision` enum.
export type ImportDecision = "skip" | "merge" | "replace";

/// One decision per block, sent to `importWorkApply`.
export interface ImportDecisions {
  sessions: ImportDecision;
  rooms: ImportDecision;
  schedules: ImportDecision;
  skills: ImportDecision;
  memory: ImportDecision;
}

/// What one block of an archive contains and how it overlaps the destination.
export interface BlockManifest {
  present: boolean;
  total: number;
  collisions: number;
}

/// Preview of an archive against the current project (from `importWorkPreview`).
export interface ImportManifest {
  sourceProjectName: string;
  createdAtMs: number;
  sessions: BlockManifest;
  rooms: BlockManifest;
  schedules: BlockManifest;
  skills: BlockManifest;
  memory: BlockManifest;
}

/// What an import actually applied (from `importWorkApply`).
export interface ImportResult {
  sessions: number;
  rooms: number;
  schedules: number;
  skills: number;
  memory: number;
}

/** Outcome of sharing a working room's branch with collaborators (push + MR/PR
 * link). Mirrors `ShareResult` in roundtable_service.rs. */
export interface ShareResult {
  branch: string;
  remote: string;
  prUrl: string | null;
  message: string;
}

/** Outcome of syncing a colleague's commits into a live working room. Mirrors
 * `SyncResult` in roundtable_service.rs. `conflicts` is non-empty exactly when
 * the merge was aborted and needs human resolution. */
export interface SyncResult {
  branch: string;
  remote: string;
  mergedCommits: number;
  conflicts: string[];
  message: string;
}

/// One semantic search result over the project's memories and skills.
export interface SemanticHit {
  id: string;
  kind: "memory" | "skill" | string;
  title: string;
  snippet: string;
  score: number;
}

/// One memory-injection event: which notes were fed to the agent alongside a
/// prompt (E1 of the knowledge flywheel). Mirrors the backend InjectionRecord.
export interface InjectedHit {
  /// Corpus doc id ("memory:<file>", "skill:…") — what verdicts attach to.
  /// `kind: "mode"` is a session mode's fixed instruction
  /// ("mode:explain-simply"), not a doc: no verdicts.
  id: string;
  title: string;
  kind: "memory" | "skill" | "profile" | "mode" | string;
  score: number;
}

/// Outcome stats for one corpus doc (E2): usage plus explicit verdicts.
export interface DocFeedback {
  docId: string;
  injectedCount: number;
  helpful: number;
  unhelpful: number;
  lastInjectedMs: number;
  excluded: boolean;
  /// Pinned by the user: policy, not preference — exempt from exclusion and
  /// negative nudges. Only the user sets or clears it.
  pinned: boolean;
}

export interface InjectionRecord {
  tsMs: number;
  projectRoot: string;
  promptHead: string;
  termId: string | null;
  hits: InjectedHit[];
}

/// Flywheel metrics (E4): is the corpus actually learning? Mirrors the Rust
/// FlywheelMetrics; null rates mean "not enough data to be honest".
export interface FlywheelDay {
  startMs: number;
  count: number;
}

export interface FlywheelMetrics {
  corpusMemories: number;
  corpusSkills: number;
  excludedDocs: number;
  injectionsTotal: number;
  days: FlywheelDay[];
  helpfulTotal: number;
  unhelpfulTotal: number;
  usefulnessPct: number | null;
  verdictCoveragePct: number | null;
}

/// One row of the daily worklog digest: a ticket with witnessed activity.
export interface WorklogDigestEntry {
  issueKey: string;
  seconds: number;
  events: number;
  logged: boolean;
  loggedSeconds?: number | null;
}

/// A terminal and the live Claude session it is actually running, matched by
/// process ancestry (`claude agents --json` + the PTY's shell pid). Present
/// only for terminals with exactly one live agent underneath them.
export interface AgentSessionBinding {
  termKey: string;
  sessionId: string;
}

/// What an agent needs to drive this console over MCP (`console_mcp_config`).
export interface ConsoleMcpConfig {
  command: string;
  args: string[];
  claudeAdd: string;
  codexToml: string;
  tools: string[];
}

/// One reply of the console's assistant (`assistant_ask`).
export interface AssistantReply {
  text: string;
  /// The engine's session id: pass it back to continue the conversation.
  sessionId: string | null;
  tokens: number;
  costUsd: number;
  /// False when the turn ran without the console's tools (no hook bridge).
  toolsAttached: boolean;
  /// The turn's id in the learning log, when the human keeps one.
  logId?: string | null;
}

/// One gap the assistant's learning log points at (`assistant_propose`).
export interface AssistantProposal {
  /// "product" | "guide" | "tooling" | "voice".
  kind: string;
  title: string;
  rationale: string;
  evidence: string[];
}

export interface AssistantProposalSet {
  at: number;
  /// How many logged turns the engine read.
  analyzed: number;
  proposals: AssistantProposal[];
}

/// The assistant's learning log of the open project (`assistant_log_summary`).
export interface AssistantLogSummary {
  entries: number;
  failed: number;
  ratedUp: number;
  ratedDown: number;
  /// Where the JSONL file is on this machine.
  path: string;
  lastProposals: AssistantProposalSet | null;
}

/// Goal watch (experimental; mirrors the Rust `watch_service`). An alert is
/// what the human is told, with the ledger lines that justify it.
export interface WatchAlert {
  id: string;
  /// Which rule fired. Only "check_failed" exists.
  condition: string;
  key: string;
  ts: number;
  lastTs: number;
  turnId?: string | null;
  termId?: string | null;
  caseId: string;
  command: string;
  checkKind: string;
  exitCode?: number | null;
  /// The snapshot the run started from, when the ledger has one.
  revision?: string | null;
  /// `seq` of every check_run line that fed this alert.
  evidenceSeqs: number[];
  /// "new" | "seen" | "dismissed"
  state: string;
  notified: boolean;
  /// Found on the catch-up pass after launch (it happened while closed).
  recovered: boolean;
}

/// One question and its answer, kept so the thread survives a restart.
export interface WatchExchange {
  ts: number;
  question: string;
  answer: string;
  /// "run_summary" | "status" | "ambiguous" | "no_alerts" | "unknown"
  intent: string;
  alertId?: string | null;
  evidenceSeqs: number[];
  missing: string[];
  /// Alert ids to choose from when "that run" could be more than one.
  candidates: string[];
}

export interface WatchGoal {
  id: string;
  title: string;
  /// "ledger" | "demo"
  source: string;
  /// "active" | "paused" | "stopped"
  status: string;
  conditions: string[];
  createdMs: number;
  cursorSeq?: number | null;
  alerts: WatchAlert[];
  thread: WatchExchange[];
}

export interface WatchSource {
  /// False when witnessing is off for the project: nothing can be followed.
  witness: boolean;
  headSeq?: number | null;
}
