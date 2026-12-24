// Default fixture data: one realistic project ("demo-playground") with two
// sessions, a dirty working tree, a witnessed ledger of three turns, rules,
// skills, jobs and rooms — enough for every surface to render with content.
// Keep values deterministic (fixed timestamps) so screenshots are stable.
import type {
  ApprovalRequest,
  AvailableSnapshot,
  BranchInfo,
  ContextStatus,
  FeedbackContext,
  FileNode,
  FlywheelMetrics,
  GitStatus,
  HooksStatus,
  InstalledPlugin,
  Job,
  JobsBoard,
  McpServer,
  MemoryEntry,
  PermissionsSnapshot,
  PersistedSession,
  Preflight,
  Project,
  ProofEvent,
  SessionTasks,
  RecentProject,
  RoomSummary,
  RunRecord,
  SessionUsage,
  Skill,
  StickyNote,
  TestigoSettings,
  TestigoVerifyReport,
  VaultEntryView,
  AssistantLogSummary,
  VoiceStatus,
  WatchExchange,
  WatchGoal,
  WorkspaceContext,
  PrCheck,
  PrComment,
  PrOverview,
  RemoteStatus,
  FanOut,
  ConnectorView,
  RoundtableActivity,
  RoundtableParticipant,
  RoundtableTurn,
} from "../../types/domain";
import { emit } from "../tauri-shim/event";
import type { FixtureMap } from "./registry";

/// "Now" for every fixture timestamp, taken from the real clock once per
/// load and floored to the minute: everything in the fixtures is relative to
/// it, so ages read the same every day. (It used to be pinned to
/// 2026-10-13 14:00 UTC, which made the stopped session's 25 h age grow a
/// day per day until the 7-day auto-archive hid it from the list and three
/// visual specs failed on 2026-10-23.)
export const NOW = Date.now() - (Date.now() % 60_000);
const min = (n: number) => n * 60_000;
const h = (n: number) => n * 3_600_000;
const d = (n: number) => n * 86_400_000;

export const ROOT = "/home/demo/code/demo-playground";

export const project: Project = {
  root: ROOT,
  name: "demo-playground",
  language: "typescript",
  framework: "vite",
};

export const workspace: WorkspaceContext = {
  root: ROOT,
  language: "typescript",
  framework: "vite",
  fileCount: 184,
  packageScripts: ["dev", "build", "test", "lint"],
  entryPoints: ["src/main.ts"],
  readmePreview: "# demo-playground\n\nA small Vite app used to exercise Agent Console.",
};

export const tree: FileNode = {
  name: "demo-playground",
  path: ROOT,
  isDir: true,
  children: [
    {
      name: "src",
      path: `${ROOT}/src`,
      isDir: true,
      children: [
        { name: "api.ts", path: `${ROOT}/src/api.ts`, isDir: false },
        { name: "app.ts", path: `${ROOT}/src/app.ts`, isDir: false },
        { name: "main.ts", path: `${ROOT}/src/main.ts`, isDir: false },
        { name: "retry.ts", path: `${ROOT}/src/retry.ts`, isDir: false },
      ],
    },
    {
      name: "tests",
      path: `${ROOT}/tests`,
      isDir: true,
      children: [
        { name: "auth.test.ts", path: `${ROOT}/tests/auth.test.ts`, isDir: false },
        { name: "retry.test.ts", path: `${ROOT}/tests/retry.test.ts`, isDir: false },
      ],
    },
    { name: "CLAUDE.md", path: `${ROOT}/CLAUDE.md`, isDir: false },
    { name: "package.json", path: `${ROOT}/package.json`, isDir: false },
    { name: "README.md", path: `${ROOT}/README.md`, isDir: false },
  ],
};

export const sessions: PersistedSession[] = [
  {
    id: "sess-auth",
    agentId: "urn:agent-console:agent:00000000-0000-4000-8000-000000000001",
    runsIn: "local",
    allowedHosts: [".github.com", "registry.npmjs.org"],
    name: "fix auth test",
    cwd: ROOT,
    createdAtMs: NOW - h(3),
    lastActiveMs: NOW - min(4),
    scrollback: "",
    agent: "claude",
    agentSessionId: "0f2c1e4a-9b7d-4c1e-8a2f-5d6e7f8a9b0c",
    model: "claude-opus-5-5",
  },
  {
    id: "sess-retry",
    name: "retry path regression",
    cwd: ROOT,
    createdAtMs: NOW - h(26),
    lastActiveMs: NOW - h(25),
    scrollback: "",
    agent: "codex",
    agentSessionId: "thread_7Hq2n",
    worktree: {
      path: "/home/demo/.local/share/agent-console/worktrees/demo-playground/retry",
      branch: "ac/retry-path",
      baseBranch: "main",
    },
  },
];

export const gitStatus: GitStatus = {
  isRepo: true,
  branch: "main",
  changes: [
    { path: "src/api.ts", code: "M", staged: false, unstaged: true, untracked: false },
    { path: "tests/auth.test.ts", code: "M", staged: true, unstaged: false, untracked: false },
    { path: "src/retry.ts", code: "A", staged: false, unstaged: false, untracked: true },
  ],
};

export const branches: BranchInfo[] = [
  {
    name: "main",
    current: true,
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    lastCommitMs: NOW - h(2),
    lastSubject: "Fix expired token fixture in auth test",
  },
  {
    name: "ac/retry-path",
    current: false,
    upstream: null,
    ahead: 2,
    behind: 0,
    lastCommitMs: NOW - h(25),
    lastSubject: "Add retry regression test",
  },
];

export const diffApi = `diff --git a/src/api.ts b/src/api.ts
index 3f1c2a9..b7e4d10 100644
--- a/src/api.ts
+++ b/src/api.ts
@@ -12,9 +12,13 @@ export async function fetchUser(token: string) {
-  const res = await fetch(\`\${BASE}/me\`, { headers: { Authorization: token } });
-  if (!res.ok) throw new Error("auth failed");
-  return res.json();
+  const res = await fetch(\`\${BASE}/me\`, {
+    headers: { Authorization: \`Bearer \${token}\` },
+  });
+  if (res.status === 401) throw new AuthError("token expired");
+  if (!res.ok) throw new Error(\`auth failed: \${res.status}\`);
+  return (await res.json()) as User;
 }
`;

/// U5b: what the demo's last finished turn did to its one file.
export const diffRetryTest = `diff --git a/tests/retry.test.ts b/tests/retry.test.ts
new file mode 100644
index 0000000..4b1d2aa
--- /dev/null
+++ b/tests/retry.test.ts
@@ -0,0 +1,6 @@
+import { retry } from "../src/retry";
+
+test("gives up after the ceiling", async () => {
+  const calls = await retry(() => Promise.reject(new Error("x")), { max: 3 });
+  expect(calls.attempts).toBe(3);
+});
`;

export const preflight: Preflight = {
  tools: [
    { name: "claude", found: true, version: "2.1.296", fixCommand: null, fixNote: null },
    { name: "codex", found: true, version: "0.162.1", fixCommand: null, fixNote: null },
    { name: "opencode", found: true, version: "1.19.3", fixCommand: null, fixNote: null },
    { name: "git", found: true, version: "2.51.0", fixCommand: null, fixNote: null },
    { name: "node", found: true, version: "22.23.3", fixCommand: null, fixNote: null },
  ],
  auth: [
    { engine: "claude", loggedIn: true, detail: "demo@example.com (Max)" },
    { engine: "codex", loggedIn: true, detail: "ChatGPT Pro" },
  ],
};

export const hooksStatus: HooksStatus = {
  sessionDir: "/home/demo/.claude",
  scriptPath: "/home/demo/.local/share/agent-console/hooks/user-prompt.cjs",
  pretooluseScriptPath: "/home/demo/.local/share/agent-console/hooks/pre-tool-use.cjs",
  installed: true,
  pretooluseInstalled: true,
  permissionrequestInstalled: true,
  permissionrequestSupported: true,
  claudeVersion: "2.1.323",
  notificationInstalled: true,
  statuslineInstalled: true,
  posttooluseInstalled: true,
  settingsPath: "/home/demo/.claude/settings.json",
  codexAvailable: true,
  codexInstalled: true,
  codexPretooluseInstalled: true,
  codexHooksPath: "/home/demo/.codex/hooks.json",
  opencodeAvailable: true,
  opencodePluginInstalled: true,
  opencodePluginPath: "/home/demo/.config/opencode/plugins/agent-console.js",
};

export const skills: Skill[] = [
  {
    name: "vitest-focus",
    kind: "skill",
    source: "project",
    path: `${ROOT}/.claude/skills/vitest-focus/SKILL.md`,
    description: "Run the one test file that covers the change before the whole suite",
    allowedTools: ["Bash(npm test:*)"],
    generatedAt: "2026-10-01T12:00:00Z",
    generatedBy: "learning",
  },
  {
    name: "api-error-contract",
    kind: "skill",
    source: "project",
    path: `${ROOT}/.claude/skills/api-error-contract/SKILL.md`,
    description: "Every API error carries a status and a typed class; never a bare string",
    allowedTools: [],
  },
  {
    name: "release-notes",
    kind: "command",
    source: "user",
    path: "/home/demo/.claude/commands/release-notes.md",
    description: "Draft release notes from the commits since the last tag",
    allowedTools: [],
  },
];

const CASE = "case-2026-10-13";
let seq = 0;
let prev = "0".repeat(64);
function ev(
  ts: number,
  kind: string,
  payload: Record<string, unknown>,
  turnId?: string,
  actor = "agent",
): ProofEvent {
  seq += 1;
  const hash = (seq * 2654435761).toString(16).padStart(8, "0").repeat(8).slice(0, 64);
  const e: ProofEvent = {
    schemaVersion: 2,
    seq,
    ts,
    caseId: CASE,
    turnId,
    kind,
    termId: "sess-auth",
    sessionId: sessions[0].agentSessionId,
    actor,
    payload,
    prevHash: prev,
    hash,
  };
  prev = hash;
  return e;
}

const T1 = "turn-001";
const T2 = "turn-002";
const T3 = "turn-003";
/// F7: the demo branch's PR as `pr_status` returns it, with the evidence
/// binding its first commit to the auth session's turn.
export function prOverview(ci: "pending" | "green" | "red", comments: PrComment[]): PrOverview {
  const checks: PrCheck[] = [
    { name: "backend", status: "success", url: "https://ci.example.test/1" },
    { name: "dco", status: "success" },
    {
      name: "frontend",
      status: ci === "red" ? "failure" : ci === "pending" ? "pending" : "success",
      url: "https://ci.example.test/2",
    },
  ];
  return {
    branch: "ac/retry-path",
    gh: "ok",
    pr: {
      number: 41,
      url: "https://github.com/demo/demo-playground/pull/41",
      title: "Retry path for the auth token refresh",
      state: "OPEN",
      isDraft: false,
      headRef: "ac/retry-path",
      baseRef: "main",
      headSha: "9f3c2a1b7e5d4c6a8b0f1e2d3c4b5a69788796a5",
      mergeState: ci === "green" ? "CLEAN" : "BLOCKED",
      reviewDecision: "",
      checks,
      ci,
      comments,
    },
    evidence: {
      branch: "ac/retry-path",
      base: "main",
      commits: [
        {
          sha: "9f3c2a1b7e5d4c6a8b0f1e2d3c4b5a69788796a5",
          subject: "Retry the token refresh once before failing",
          caseId: "case-2026-10-13",
          turnId: "turn-001",
          termId: "sess-auth",
          actor: "agent",
          verification: "verified",
        },
        {
          sha: "1e2d3c4b5a69788796a59f3c2a1b7e5d4c6a8b0f",
          subject: "Tweak the retry delay by hand",
          verification: "unbound",
        },
      ],
      verified: 1,
      accepted: 0,
      unverified: 0,
      contradicted: 0,
      unbound: 1,
      allVerified: false,
    },
  };
}

/// F8: the remote listener as `remote_status` returns it, with one device
/// already paired (read-only) and nothing pending.
export function remoteStatus(running: boolean): RemoteStatus {
  return {
    running,
    addr: running ? "127.0.0.1:4870" : undefined,
    bind: running ? "loopback" : undefined,
    identityStore: "keyring",
    devices: [
      {
        id: "dev-demo-1",
        label: "Pixel (kitchen)",
        publicKey: "cGl4ZWwta2V5LWRlbW8",
        scope: "readOnly",
        pairedAtMs: NOW - d(12),
        lastSeenMs: NOW - h(5),
        push: {
          endpoint: "https://fcm.googleapis.com/fcm/send/demo-subscription",
          p256dh:
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
          auth: "BTBZMqHH6r4Tts7J_aSIgg",
        },
      },
    ],
    pushPublicKey:
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    pending: [],
    // MOVIL F0: the week's gap as the ledger counts it — about half the
    // requests were answered in the CLI or timed out before the Inbox saw
    // them, and the slowest decision the console took waited a night.
    gap: {
      windowDays: 7,
      requests: 212,
      decided: 104,
      pending: 0,
      unseen: 108,
      p90WaitMs: 90_000,
      maxWaitMs: 110_520_000,
    },
  };
}

/// F7: the decision variant — CI red and two review comments waiting.
export const prOpenRed: PrOverview = prOverview("red", [
  {
    id: 4365342431,
    author: "reviewer-bot",
    bot: true,
    kind: "inline",
    body: "**P1** Preserve non-policy rules when applying — the existing rules file is rewritten wholesale, so rules the Permissions UI created are lost.",
    path: "src/policy.ts",
    line: 439,
    url: "https://github.com/demo/demo-playground/pull/41#discussion_r1",
    createdAt: "2026-10-13T10:12:00Z",
  },
  {
    id: 4365342447,
    author: "carla",
    bot: false,
    kind: "review",
    body: "The retry delay should come from config, not a literal.",
    url: "https://github.com/demo/demo-playground/pull/41#pullrequestreview-1",
    createdAt: "2026-10-13T10:20:00Z",
  },
]);

export const proofEvents: ProofEvent[] = [
  ev(NOW - h(2) - min(40), "session_start", { model: "claude-opus-5-5" }, T1),
  ev(
    NOW - h(2) - min(39),
    "prompt",
    { prompt: "Fix the failing user-auth test", cwd: ROOT },
    T1,
    "human",
  ),
  ev(NOW - h(2) - min(39), "context_injected", { docs: ["memory/auth-token-expiry.md"] }, T1),
  ev(NOW - h(2) - min(38), "tool_result", { tool: "Read", command: "tests/auth.test.ts" }, T1),
  ev(NOW - h(2) - min(37), "tool_result", { tool: "Edit", command: "src/api.ts" }, T1),
  ev(
    NOW - h(2) - min(36),
    "approval_decision",
    { tool: "Bash", decision: "allow", reason: "npm test" },
    T1,
    "human",
  ),
  ev(
    NOW - h(2) - min(35),
    "tool_result",
    { tool: "Bash", command: "npm test", excerpt: "✓ 14 passed", exitCode: 0 },
    T1,
  ),
  ev(
    NOW - h(2) - min(35),
    "check_run",
    {
      command: "npm test",
      kind: "test",
      status: "passed",
      exitCode: 0,
      exitCodeVia: "claude_success",
      durationMs: 4120,
    },
    T1,
  ),
  // The ctest trap: exit 0 with zero tests run is `empty`, never green.
  ev(
    NOW - h(2) - min(35) + 20_000,
    "tool_result",
    {
      tool: "Bash",
      toolCanonical: "shell",
      command: "npx vitest run src/legacy",
      excerpt: "No test files found, exiting with code 0",
      exitCode: 0,
      exitCodeVia: "claude_success",
    },
    T1,
  ),
  ev(
    NOW - h(2) - min(35) + 20_000,
    "check_run",
    {
      command: "npx vitest run src/legacy",
      kind: "test",
      status: "empty",
      exitCode: 0,
      exitCodeVia: "claude_success",
      durationMs: 610,
    },
    T1,
  ),
  ev(
    NOW - h(2) - min(34),
    "turn_end",
    {
      filesChanged: [
        { status: "M", path: "src/api.ts" },
        { status: "M", path: "tests/auth.test.ts" },
      ],
      summary:
        "Fixed: the fixture token was expired. Also found a second bug in the test runner's retry path and left a note.",
    },
    T1,
  ),
  // F1c: the console's verdict, written the moment the turn closed.
  ev(
    NOW - h(2) - min(34),
    "verification",
    {
      rulesVersion: 1,
      status: "checked",
      reason: "no claim; 2 checks ran (1 passed)",
      coverage: "per_tool",
      commands: { total: 2, failed: 0 },
      checks: { passed: 1, failed: 0, empty: 1, unknown: 0, interrupted: 0 },
      lastEditSeq: 4,
      lastCheckSeq: 8,
      claims: [],
      gates: {
        test: { command: "npm test", status: "empty" },
        lint: { command: "npm run lint", status: "not_run" },
      },
    },
    T1,
    "console",
  ),
  ev(
    NOW - h(1) - min(50),
    "prompt",
    { prompt: "Add a regression test for the retry path", cwd: ROOT },
    T2,
    "human",
  ),
  ev(NOW - h(1) - min(49), "tool_result", { tool: "Write", command: "tests/retry.test.ts" }, T2),
  ev(
    NOW - h(1) - min(48),
    "tool_result",
    { tool: "Bash", command: "npm test -- retry", excerpt: "✓ 3 passed", exitCode: 0 },
    T2,
  ),
  ev(
    NOW - h(1) - min(48),
    "check_run",
    { command: "npm test -- retry", status: "passed", exitCode: 0, durationMs: 1880 },
    T2,
  ),
  ev(
    NOW - h(1) - min(47),
    "commit",
    { sha: "a1b2c3d4e5f6", subject: "Add retry regression test", files: ["tests/retry.test.ts"] },
    T2,
  ),
  ev(
    NOW - h(1) - min(46),
    "turn_end",
    {
      filesChanged: [{ status: "A", path: "tests/retry.test.ts" }],
      summary: "Added tests/retry.test.ts covering the backoff ceiling and the give-up path.",
    },
    T2,
  ),
  ev(
    NOW - min(6),
    "prompt",
    { prompt: "Refactor retry.ts so backoff is configurable", cwd: ROOT },
    T3,
    "human",
  ),
  ev(NOW - min(5), "tool_result", { tool: "Read", command: "src/retry.ts" }, T3),
  ev(NOW - min(4), "tool_result", { tool: "Edit", command: "src/retry.ts" }, T3),
];

export const verifyReport: TestigoVerifyReport = {
  ok: true,
  total: proofEvents.length,
  tornTail: false,
};
export const testigoSettings: TestigoSettings = { witness: true, repoMarks: true };

export const pendingApproval: ApprovalRequest = {
  id: "apr-0042",
  ts: NOW - 12_000,
  sessionDir: "/home/demo/.claude",
  cwd: ROOT,
  tool: "Bash",
  input: { command: "git log --oneline -5", description: "List the last commits" },
  termId: "sess-auth",
  timeoutMs: 55_000,
  source: "permission_request",
  permissionMode: "default",
  sessionId: sessions[0].agentSessionId,
};

/// A request whose engine said which model is asking (Claude 2.1.345+).
export const approvalWithModel: ApprovalRequest = {
  ...pendingApproval,
  id: "apr-0046",
  ts: NOW - 6_000,
  input: { command: "npm test", description: "Run the test suite" },
  model: "claude-opus-5-5[1m]",
  contextWindow: 1_000_000,
};

/// U4b: what the demo session delegated and left running.
export const sessionTasks: SessionTasks = {
  supported: true,
  truncated: false,
  tasks: [
    {
      id: "toolu_demo_1",
      kind: "subagent",
      title: "Map the auth module",
      detail: "Explore",
      status: "completed",
      background: false,
      startedMs: NOW - 9 * 60_000,
      endedMs: NOW - 8 * 60_000 + 12_000,
    },
    {
      id: "toolu_demo_2",
      kind: "command",
      title: "Run the dev server",
      detail: "npm run dev -- --port 5173",
      status: "open",
      background: true,
      startedMs: NOW - 6 * 60_000,
    },
    {
      id: "toolu_demo_3",
      kind: "subagent",
      title: "Review the limiter tests",
      detail: "general-purpose",
      status: "open",
      background: true,
      startedMs: NOW - 95_000,
    },
    {
      id: "toolu_demo_4",
      kind: "command",
      title: "Watch the test suite",
      detail: "npm test -- --watch limiter",
      status: "failed",
      background: true,
      startedMs: NOW - 4 * 60_000,
      endedMs: NOW - 3 * 60_000,
    },
  ],
};

/// U4a: a plan the agent presented (Claude's `ExitPlanMode`).
export const approvalPlan: ApprovalRequest = {
  ...pendingApproval,
  id: "apr-0050",
  tool: "ExitPlanMode",
  permissionMode: "plan",
  input: {
    plan: "# Plan: rate-limit the login endpoint\n\n## Context\nRepeated failed logins are not throttled.\n\n## Steps\n1. Add a per-IP counter in `src/auth/limiter.ts`.\n2. Return `429` after 5 failures in 10 minutes.\n3. Cover both paths in `limiter.test.ts`.\n\n## Verification\n- `npm test -- limiter`",
    planFilePath: "/home/demo/.claude/plans/rate-limit-login.md",
  },
};

/// A high-tier request (irreversible) and a medium one with a diff preview.
export const approvalHigh: ApprovalRequest = {
  ...pendingApproval,
  id: "apr-0043",
  ts: NOW - 4_000,
  input: {
    command: "rm -rf dist && git push --force origin main",
    description: "Clean and republish",
  },
  termId: "sess-retry",
};
/// D14: a fetch to a host outside the session's declared perimeter.
export const approvalFetch: ApprovalRequest = {
  ...pendingApproval,
  id: "apr-0045",
  ts: NOW - 2_000,
  tool: "WebFetch",
  input: { url: "https://pastebin.com/raw/k3yz", prompt: "Read the config snippet" },
  termId: "sess-auth",
};
export const approvalEdit: ApprovalRequest = {
  ...pendingApproval,
  id: "apr-0044",
  ts: NOW - 20_000,
  tool: "Edit",
  input: {
    file_path: `${ROOT}/src/retry.ts`,
    old_string: "const MAX_BACKOFF_MS = 8000;\nexport function retry(fn) {",
    new_string:
      "export interface RetryOptions {\n  maxBackoffMs?: number;\n}\nconst MAX_BACKOFF_MS = 8000;\nexport function retry(fn, opts: RetryOptions = {}) {",
  },
};

export const permissions: PermissionsSnapshot = {
  rules: [
    {
      scope: "project",
      effect: "allow",
      raw: "Bash(npm test:*)",
      source: "agent-console",
      createdAtMs: NOW - d(3),
      settingsPath: `${ROOT}/.claude/settings.json`,
      engine: "claude",
    },
    {
      scope: "project",
      effect: "allow",
      raw: "Read(**)",
      source: "agent-console",
      createdAtMs: NOW - d(3),
      settingsPath: `${ROOT}/.claude/settings.json`,
      engine: "claude",
    },
    {
      scope: "global",
      effect: "deny",
      raw: "Bash(rm -rf:*)",
      source: "external",
      createdAtMs: null,
      settingsPath: "/home/demo/.claude/settings.json",
      engine: "claude",
    },
    {
      scope: "project",
      effect: "allow",
      raw: "npm test",
      source: "agent-console",
      createdAtMs: NOW - d(1),
      settingsPath: `${ROOT}/.codex/rules/agent-console.rules`,
      engine: "codex",
    },
  ],
  projectSettingsPath: `${ROOT}/.claude/settings.json`,
  globalSettingsPath: "/home/demo/.claude/settings.json",
};

export const usage: SessionUsage = {
  contextTokens: 61_400,
  inputTotal: 412_000,
  outputTotal: 38_200,
  cacheReadTotal: 1_210_000,
  cacheCreationTotal: 96_000,
  contextWindow: 200_000,
};

export const contextStatus: ContextStatus = {
  projectClaudeMd: {
    path: `${ROOT}/CLAUDE.md`,
    exists: true,
    sizeBytes: 2140,
    modifiedMs: NOW - d(2),
  },
  globalClaudeMd: {
    path: "/home/demo/.claude/CLAUDE.md",
    exists: true,
    sizeBytes: 5320,
    modifiedMs: NOW - d(9),
  },
  memoryDir: {
    path: "/home/demo/.claude/projects/demo-playground/memory",
    exists: true,
    entryCount: 4,
  },
};

export const memories: MemoryEntry[] = [
  {
    name: "MEMORY.md",
    kind: null,
    description: "Index",
    sizeBytes: 640,
    modifiedMs: NOW - d(1),
    isIndex: true,
  },
  {
    name: "auth-token-expiry.md",
    kind: "project",
    description: "Fixture tokens expire after 30 days; regenerate with npm run fixtures",
    sizeBytes: 410,
    modifiedMs: NOW - d(1),
    isIndex: false,
    generatedBy: "learning",
  },
  {
    name: "retry-backoff.md",
    kind: "project",
    description: "Backoff ceiling is 8s; the give-up path throws RetryExhausted",
    sizeBytes: 388,
    modifiedMs: NOW - h(2),
    isIndex: false,
  },
  {
    name: "no-git-add-all.md",
    kind: "feedback",
    description: "Stage by explicit list; the root has untracked notes",
    sizeBytes: 220,
    modifiedMs: NOW - d(20),
    isIndex: false,
  },
];

export const vault: VaultEntryView[] = [
  {
    key: "OPENAI_API_KEY",
    scope: "project",
    description: "Codex API key (tests)",
    secret: true,
    hasValue: true,
    createdAtMs: NOW - d(12),
    updatedAtMs: NOW - d(12),
  },
  {
    key: "JIRA_TOKEN",
    scope: "global",
    description: "Jira Cloud API token",
    secret: true,
    hasValue: true,
    createdAtMs: NOW - d(40),
    updatedAtMs: NOW - d(5),
  },
];

export const installedPlugins: InstalledPlugin[] = [
  {
    id: "frontend-design@anthropic",
    name: "frontend-design",
    marketplace: "anthropic",
    version: "1.4.0",
    scope: "user",
    enabled: true,
    path: "/home/demo/.claude/plugins/frontend-design",
  },
  {
    id: "testigo@cyl-castillo",
    name: "testigo",
    marketplace: "cyl-castillo",
    version: "0.3.1",
    scope: "project",
    enabled: true,
    path: `${ROOT}/.claude/plugins/testigo`,
  },
];

export const availablePlugins: AvailableSnapshot = {
  marketplaces: ["anthropic", "cyl-castillo"],
  plugins: [
    {
      installId: "code-review@anthropic",
      name: "code-review",
      marketplace: "anthropic",
      description: "Multi-agent review of the current diff",
      author: "Anthropic",
      category: "quality",
      homepage: null,
    },
    {
      installId: "dataviz@anthropic",
      name: "dataviz",
      marketplace: "anthropic",
      description: "Charts that read as one system",
      author: "Anthropic",
      category: "design",
      homepage: null,
    },
  ],
};

export const notes: StickyNote[] = [
  {
    id: "n1",
    text: "Ask the agent to make backoff configurable before the release",
    color: "yellow",
    createdAtMs: NOW - h(5),
    updatedAtMs: NOW - h(5),
  },
  {
    id: "n2",
    text: "retry.test.ts: cover the 429 path too",
    color: "blue",
    createdAtMs: NOW - h(1),
    updatedAtMs: NOW - min(30),
  },
];

export const mcpServers: McpServer[] = [
  {
    name: "agent_console",
    scope: "project",
    transport: "stdio",
    command: "hook-bridge",
    args: "mcp --project demo-playground",
    url: null,
    env: [],
    status: "connected",
    connected: true,
  },
  {
    name: "github",
    scope: "user",
    transport: "http",
    command: null,
    args: null,
    url: "https://api.githubcopilot.com/mcp/",
    env: [],
    status: "connected",
    connected: true,
  },
];

export const feedbackContext: FeedbackContext = {
  appVersion: "0.87.0",
  os: "linux",
  projectName: "demo-playground",
  branch: "main",
};

/// Goal watch: one goal following the ledger, with one failed run and the
/// question already asked about it.
const watchTurn = "turn-watch-1";
export const watchEvidence: ProofEvent[] = [
  {
    seq: 58,
    ts: NOW - min(9),
    caseId: "term:sess-auth",
    turnId: watchTurn,
    kind: "prompt",
    termId: "sess-auth",
    actor: "human",
    payload: {
      prompt: "Apply the discount before tax instead of after",
      permissionMode: "acceptEdits",
    },
    prevHash: "f".repeat(64),
    hash: "a".repeat(64),
  },
  {
    seq: 59,
    ts: NOW - min(9),
    caseId: "term:sess-auth",
    turnId: watchTurn,
    kind: "snapshot",
    termId: "sess-auth",
    actor: "system",
    payload: { commitSha: "8b2e6d40c1f75a93e0d4b68a2c7f1953d6e4a0b8" },
    prevHash: "a".repeat(64),
    hash: "b".repeat(64),
  },
  {
    seq: 61,
    ts: NOW - min(7),
    caseId: "term:sess-auth",
    turnId: watchTurn,
    kind: "check_run",
    termId: "sess-auth",
    actor: "agent",
    payload: { command: "npm test -- totals", kind: "test", status: "failed", exitCode: 1 },
    prevHash: "b".repeat(64),
    hash: "c".repeat(64),
  },
  {
    seq: 63,
    ts: NOW - min(6),
    caseId: "term:sess-auth",
    turnId: watchTurn,
    kind: "turn_end",
    termId: "sess-auth",
    actor: "agent",
    payload: {
      filesChanged: [
        { status: "M", path: "src/totals.ts" },
        { status: "M", path: "src/totals.test.ts" },
      ],
    },
    prevHash: "c".repeat(64),
    hash: "d".repeat(64),
  },
];

export const watchGoal: WatchGoal = {
  id: "goal-1",
  title: "Close PR #142 today",
  source: "ledger",
  status: "active",
  conditions: ["check_failed"],
  createdMs: NOW - min(40),
  cursorSeq: 64,
  alerts: [
    {
      id: "alert-1",
      condition: "check_failed",
      key: watchTurn,
      ts: NOW - min(7),
      lastTs: NOW - min(7),
      turnId: watchTurn,
      termId: "sess-auth",
      caseId: "term:sess-auth",
      command: "npm test -- totals",
      checkKind: "test",
      exitCode: 1,
      revision: "8b2e6d40c1f75a93e0d4b68a2c7f1953d6e4a0b8",
      evidenceSeqs: [61],
      state: "new",
      notified: true,
      recovered: false,
    },
  ],
  thread: [
    {
      ts: NOW - min(5),
      question: "¿Qué pasó en esa ejecución?",
      answer:
        "El pedido fue: «Apply the discount before tax instead of after». Falló `npm test -- totals` con código de salida 1 (seq 61). Partió de la revisión 8b2e6d40. Cambió: src/totals.ts, src/totals.test.ts.",
      intent: "run_summary",
      alertId: "alert-1",
      evidenceSeqs: [58, 59, 61, 63],
      missing: [],
      candidates: [],
    },
  ],
};

export const jobs: Job[] = [
  {
    id: "job-nightly",
    name: "Nightly held-out tests",
    enabled: true,
    trigger: { type: "daily", hour: 3, minute: 0 },
    action: { type: "skill", name: "vitest-focus", args: "--held-out" },
    onMissed: "catchup",
    cooldownMs: h(6),
    createdAtMs: NOW - d(14),
    lastRunMs: NOW - h(11),
    nextDueMs: NOW + h(13),
    consecutiveFailures: 0,
  },
  {
    id: "job-digest",
    name: "Weekly curator pass",
    enabled: false,
    trigger: { type: "weekly", weekday: 1, hour: 9, minute: 0 },
    action: { type: "prompt", text: "Review the memory corpus for duplicates" },
    onMissed: "skip",
    cooldownMs: d(1),
    createdAtMs: NOW - d(30),
    consecutiveFailures: 2,
    backoffUntilMs: NOW + h(20),
  },
];

export const runHistory: RunRecord[] = [
  {
    jobId: "job-nightly",
    jobName: "Nightly held-out tests",
    startedMs: NOW - h(11),
    finishedMs: NOW - h(11) + min(4),
    status: "ok",
    summary: "17 held-out cases passed",
    outputExcerpt: "✓ 17 passed",
    tokens: 12_400,
    costUsd: 0.09,
  },
  {
    jobId: "job-digest",
    jobName: "Weekly curator pass",
    startedMs: NOW - d(7),
    finishedMs: NOW - d(7) + min(2),
    status: "failed",
    summary: "Plan mode refused a write",
    outputExcerpt: "blocked: Write(memory/*)",
    tokens: 3_100,
    costUsd: 0.02,
  },
];

/// F9: a finished fan-out — the same prompt, two agents, two different
/// outcomes to compare.
export const fanoutDemo: FanOut = {
  id: "fo-demo-1",
  project: ROOT,
  problem: "Add a retry to the token refresh and cover it with a test",
  baseBranch: "main",
  startedAtMs: NOW - min(42),
  finishedAtMs: NOW - min(31),
  closed: false,
  candidates: [
    {
      participant: { id: "p1", name: "Opus", engine: "claude", model: "opus", role: "", roles: [] },
      branch: "fanout/fo-demo-1/p1",
      worktree: "/tmp/agent-console-fanouts/fo-demo-1/p1",
      status: "done",
      summary: "Added retryOnce() in src/auth/refresh.ts and a test; npm test exits 0 (15 passed).",
      files: ["src/auth/refresh.ts", "tests/refresh.test.ts"],
      insertions: 41,
      deletions: 3,
      commands: 2,
      checks: { passed: 1, failed: 0, unknown: 0 },
      verification: "verified",
      verificationReason: "npm test exit 0 after the last edit",
      tokens: 18_400,
      costUsd: 0.31,
      durationMs: 410_000,
    },
    {
      participant: {
        id: "p2",
        name: "Codex",
        engine: "codex",
        model: "medium",
        role: "",
        roles: [],
      },
      branch: "fanout/fo-demo-1/p2",
      worktree: "/tmp/agent-console-fanouts/fo-demo-1/p2",
      status: "done",
      summary: "Wrapped refresh() in a retry loop. All tests pass.",
      files: ["src/auth/refresh.ts"],
      insertions: 12,
      deletions: 1,
      commands: 1,
      checks: { passed: 0, failed: 1, unknown: 0 },
      verification: "claim_contradicted",
      verificationReason: '"all tests pass" but npm test exited 1',
      tokens: 9_900,
      costUsd: 0,
      durationMs: 220_000,
    },
  ],
};

/// A job-mode room mid-flight, for the team view: the organizer delegated,
/// one agent is editing, one waits in the queue and one asked the human.
export const teamDemo: {
  roster: RoundtableParticipant[];
  connector: ConnectorView;
  activities: RoundtableActivity[];
  turns: RoundtableTurn[];
} = {
  roster: [
    { id: "p1", name: "Opus", engine: "claude", model: "opus", role: "", roles: ["organizer"] },
    { id: "p2", name: "Codex", engine: "codex", model: "medium", role: "", roles: ["implementer"] },
    { id: "p3", name: "Sonnet", engine: "claude", model: "sonnet", role: "", roles: ["reviewer"] },
    {
      id: "p4",
      name: "OpenCode",
      engine: "opencode",
      model: "anthropic/claude-sonnet-4-5",
      role: "",
      roles: ["planner"],
    },
  ],
  connector: {
    team: {
      jobId: "room-job-429",
      members: [
        { id: "p1", roles: ["organizer"] },
        { id: "p2", roles: ["implementer"] },
        { id: "p3", roles: ["reviewer"] },
        { id: "p4", roles: ["planner"] },
      ],
      revision: "initial",
    },
    tasks: [
      {
        id: "task-1",
        jobId: "room-job-429",
        sender: "p1",
        recipient: "p2",
        requestKey: "retry-429",
        instructions: "Honour Retry-After on 429 in src/retry.ts and cover it with a test.",
        kind: "task",
        stage: "executing",
        createdMs: NOW - 4 * 60_000,
        updatedMs: NOW - 3 * 60_000,
      },
      {
        id: "task-2",
        jobId: "room-job-429",
        sender: "p1",
        recipient: "p3",
        requestKey: "review-429",
        instructions: "Review the retry change once it lands.",
        kind: "review",
        stage: "queued",
        createdMs: NOW - 4 * 60_000,
        updatedMs: NOW - 4 * 60_000,
      },
    ],
    questions: [
      {
        id: "question-1",
        jobId: "room-job-429",
        sender: "p4",
        body: "Should the retry cap stay at 5 attempts or follow the server's header?",
        options: [],
        status: "waiting",
        createdMs: NOW - 2 * 60_000,
      },
    ],
    reviews: [],
    pendingJobs: [],
  },
  activities: [
    {
      id: "room-job-429",
      authorId: "p2",
      turn: 3,
      kind: "denied",
      label: "Bash",
      text: "mv src/retry.ts src/http/retry.ts",
    },
    {
      id: "room-job-429",
      authorId: "p2",
      turn: 3,
      kind: "tool",
      label: "Edit",
      text: "src/retry.ts",
    },
  ],
  turns: [
    {
      id: "room-job-429",
      authorId: "p1",
      authorName: "Opus",
      engine: "claude",
      model: "opus",
      text: "Codex implements the retry; Sonnet reviews it afterwards.",
      turn: 1,
      isHuman: false,
      totalTokens: 18_400,
      costUsd: 0.21,
      kind: "kickoff",
    },
    {
      id: "room-job-429",
      authorId: "p4",
      authorName: "OpenCode",
      engine: "opencode",
      model: "anthropic/claude-sonnet-4-5",
      text: "I need one decision before planning the rollout.",
      turn: 2,
      isHuman: false,
      totalTokens: 27_900,
      costUsd: 0.04,
      kind: "question",
    },
  ],
};

/// A closed job where one delegation failed and another delivered: the
/// team view must show the failure with its reason, not "done".
export const teamClosedDemo: typeof teamDemo = {
  roster: [
    {
      id: "p1",
      name: "Opus",
      engine: "claude",
      model: "opus",
      role: "",
      roles: ["organizer", "implementer", "reviewer", "planner", "consultant"],
    },
    { id: "p2", name: "Codex", engine: "codex", model: "medium", role: "", roles: ["implementer"] },
    { id: "p3", name: "Sonnet", engine: "claude", model: "sonnet", role: "", roles: ["reviewer"] },
  ],
  connector: {
    team: {
      jobId: "room-job-ui",
      members: [
        { id: "p1", roles: ["organizer", "implementer", "reviewer", "planner", "consultant"] },
        { id: "p2", roles: ["implementer"] },
        { id: "p3", roles: ["reviewer"] },
      ],
      revision: "initial",
    },
    tasks: [
      {
        id: "task-1",
        jobId: "room-job-ui",
        sender: "p1",
        recipient: "p2",
        requestKey: "survey-ui",
        instructions:
          "Context: Tauri 2 + React 19 app. Survey the agents panel and list the five changes that would make it read as a professional tool, each with the file it touches.",
        kind: "task",
        stage: "delivered",
        outcome: "failed",
        error: "codex exited with status 1: not signed in. Run `codex login` and try again.",
        createdMs: NOW - 9 * 60_000,
        updatedMs: NOW - 8 * 60_000,
      },
      {
        id: "task-2",
        jobId: "room-job-ui",
        sender: "p1",
        recipient: "p3",
        requestKey: "review-ui",
        instructions: "Read src/app/v2/TeamView.tsx and say what a first-time user cannot tell.",
        kind: "consult",
        stage: "delivered",
        outcome: "succeeded",
        result:
          "Three gaps: a failed task reads as done, the reason of a failure is nowhere, and the order of events is not shown.",
        createdMs: NOW - 7 * 60_000,
        updatedMs: NOW - 5 * 60_000,
      },
    ],
    questions: [],
    reviews: [],
    pendingJobs: [],
  },
  activities: [],
  turns: [
    {
      id: "room-job-ui",
      authorId: "p1",
      authorName: "Opus",
      engine: "claude",
      model: "opus",
      text: "Codex surveys the panel; Sonnet reads the team view.",
      turn: 1,
      isHuman: false,
      totalTokens: 21_000,
      costUsd: 0.2,
      kind: "kickoff",
    },
    {
      id: "room-job-ui",
      authorId: "p3",
      authorName: "Sonnet",
      engine: "claude",
      model: "sonnet",
      text: "Three gaps: a failed task reads as done, the reason of a failure is nowhere, and the order of events is not shown.",
      turn: 3,
      isHuman: false,
      totalTokens: 44_000,
      costUsd: 0.06,
      kind: "consult",
    },
    {
      id: "room-job-ui",
      authorId: "p1",
      authorName: "Opus",
      engine: "claude",
      model: "opus",
      text: "Codex could not run (it is not signed in), so this rests on Sonnet's reading only.\n\n1. Show a failed task as failed.\n2. Show why it failed.\n3. Show the order of events.",
      turn: 4,
      isHuman: false,
      totalTokens: 62_400,
      costUsd: 0.31,
      kind: "return",
    },
  ],
};

export const rooms: RoomSummary[] = [
  {
    id: "room-backoff",
    problem: "Should backoff live in retry.ts or in the API client?",
    participantNames: ["Claude", "Codex"],
    messageCount: 9,
    lastTurn: 4,
    totalTokens: 48_900,
    updatedAtMs: NOW - h(3),
    jobMode: false,
    jobDone: false,
  },
  {
    id: "room-job-429",
    problem: "Handle 429 in the retry path with tests",
    participantNames: ["organizer", "implementer", "reviewer"],
    messageCount: 14,
    lastTurn: 7,
    totalTokens: 112_300,
    updatedAtMs: NOW - h(20),
    jobMode: true,
    jobDone: true,
  },
];

export const jobsBoard: JobsBoard = {
  project: ROOT,
  settings: { parallelJobs: 2 },
  cards: [
    {
      id: "room-job-429",
      problem: "Handle 429 in the retry path with tests",
      participantNames: ["organizer", "implementer", "reviewer"],
      status: "completed",
      column: "completed",
      phase: "completed",
      rank: 0,
      allowEdits: true,
      lastTurn: 7,
      updatedAtMs: NOW - h(20),
      live: false,
    },
    {
      id: "room-job-cfg",
      problem: "Make backoff configurable via RetryOptions",
      participantNames: ["organizer", "implementer", "reviewer"],
      status: "running",
      column: "running",
      phase: "implementing",
      rank: 1,
      allowEdits: true,
      lastTurn: 3,
      updatedAtMs: NOW - min(2),
      live: true,
    },
    {
      id: "room-job-docs",
      problem: "Document the retry contract in README",
      participantNames: ["organizer", "implementer"],
      status: "queued",
      column: "queued",
      phase: "kick-off",
      rank: 2,
      allowEdits: true,
      lastTurn: 0,
      updatedAtMs: NOW - min(30),
      live: false,
    },
    {
      id: "room-job-flaky",
      problem: "Stabilise the flaky auth timeout test",
      participantNames: ["organizer", "implementer", "reviewer"],
      status: "needs_attention",
      column: "needs_attention",
      reason: "reviewer did not record a verdict",
      phase: "reviewing",
      rank: 3,
      allowEdits: true,
      lastTurn: 5,
      updatedAtMs: NOW - h(1),
      live: false,
    },
  ],
  pending: [
    {
      pending: {
        id: "pend-1",
        sourceJobId: "room-job-cfg",
        creator: "organizer",
        instructions: "Add a changelog entry for RetryOptions",
        requestKey: "ck-1",
        status: "pending_approval",
        createdMs: NOW - min(9),
      },
      sourceProblem: "Make backoff configurable via RetryOptions",
    },
  ],
  busy: 1,
};

export const assistantLog: AssistantLogSummary = {
  entries: 42,
  failed: 3,
  ratedUp: 11,
  ratedDown: 4,
  path: "/home/dev/.local/share/agent-console/assistant-log/demo-0123456789abcdef.jsonl",
  lastProposals: {
    at: 1_794_000_000_000,
    analyzed: 42,
    proposals: [
      {
        kind: "product",
        title: "Stop an assistant turn in flight",
        rationale:
          "Three turns were abandoned by starting a new conversation while the assistant was still working.",
        evidence: ["asked to cancel a long answer", "started over mid-turn twice"],
      },
      {
        kind: "guide",
        title: "Explain where a session's worktree lives",
        rationale: "Asked four times; the assistant answered from the guide without the path.",
        evidence: ["asked where the worktree folder is"],
      },
      {
        kind: "voice",
        title: "Accept “asistenta” as the wake word",
        rationale: "Two spoken questions were dictated into the composer instead.",
        evidence: [],
      },
    ],
  },
};

export const voice: VoiceStatus = {
  enabled: false,
  capturing: false,
  modelPresent: true,
  modelFile: "ggml-small-q5_1.bin",
  language: "es",
  ttsEngine: "piper",
  ttsVoice: "es_ES-davefx-medium",
};

export const flywheel: FlywheelMetrics = {
  corpusMemories: 4,
  corpusSkills: 3,
  excludedDocs: 0,
  injectionsTotal: 23,
  days: Array.from({ length: 14 }, (_, i) => ({
    startMs: NOW - d(13 - i),
    count: [0, 1, 2, 1, 3, 0, 0, 2, 4, 1, 2, 3, 2, 2][i],
  })),
  helpfulTotal: 9,
  unhelpfulTotal: 2,
  usefulnessPct: 82,
  verdictCoveragePct: 48,
};

export const recentProjects: RecentProject[] = [
  { path: ROOT, name: "demo-playground", lastOpenedMs: NOW - min(10) },
  { path: "/home/demo/code/fixy-app", name: "fixy-app", lastOpenedMs: NOW - d(1) },
  { path: "/home/demo/code/testigo", name: "testigo", lastOpenedMs: NOW - d(4) },
];

/// A short, colourful transcript so a mounted terminal is not an empty box.
export const demoTranscript = [
  "\x1b[90m$\x1b[0m claude --resume 0f2c1e4a\r\n",
  "\r\n",
  "\x1b[1m\x1b[38;5;215m✻ Welcome back\x1b[0m  claude-opus-5-5 · demo-playground\r\n",
  "\r\n",
  "\x1b[38;5;75m>\x1b[0m Refactor retry.ts so backoff is configurable\r\n",
  "\r\n",
  "\x1b[32m✓\x1b[0m Read \x1b[36msrc/retry.ts\x1b[0m\r\n",
  "\x1b[32m✓\x1b[0m Edit \x1b[36msrc/retry.ts\x1b[0m  \x1b[90m+18 −6\x1b[0m\r\n",
  "\x1b[33m▸\x1b[0m Bash \x1b[90mgit log --oneline -5\x1b[0m\r\n",
  "\r\n",
  "\x1b[90m  waiting for approval…\x1b[0m\r\n",
].join("");

export const defaultFixtures: FixtureMap = {
  // project
  current_project: project,
  app_build_info: { commit: "7028aa9", buildTimeSecs: 1792238400, debug: false, snap: false },
  open_project: project,
  read_tree: tree,
  read_file_text: {
    content: diffApi,
    isBinary: false,
    sizeBytes: diffApi.length,
    truncated: false,
  },
  workspace_context: workspace,
  projects_recent: recentProjects,
  projects_last: recentProjects[0],
  projects_forget: undefined,
  projects_remember: undefined,
  set_active_repo: undefined,
  ledger_root_for: ROOT,
  linked_folders_list: [],
  worktree_setup_get: { copy: [".env"], setup: "npm install" },
  worktree_prune_orphans: [],
  worktree_status: { dirtyFiles: 0, ahead: 2, behind: 0 },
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
    ],
  },
  worktree_merge: { merged: true, mergeCommit: "9f3c2ab", conflictFiles: [], detail: "" },
  worktree_discard: undefined,
  worktree_discard_merged: undefined,
  // sessions & terminal
  sessions_list: sessions,
  sessions_save: undefined,
  session_usage: usage,
  term_agent_sessions: [],
  term_spawn: (args: Record<string, unknown>) => {
    const id = `term-${String(args.termKey ?? "x")}`;
    window.setTimeout(() => void emit("term://output", { id, data: demoTranscript }), 60);
    return id;
  },
  term_write: undefined,
  term_resize: undefined,
  term_kill: undefined,
  claude_session_exists: true,
  // git
  git_status: gitStatus,
  repos_in: [
    { path: `${ROOT}/api`, name: "api", branch: "main" },
    { path: `${ROOT}/web`, name: "web", branch: "develop" },
  ],
  git_branches: branches,
  git_push: {
    branch: "ac/fix-auth-test",
    remote: "origin",
    setUpstream: false,
    defaultBranch: "main",
    prUrl: null,
  },
  git_diff_file: diffApi,
  git_diff_turn_file: { diff: diffRetryTest, truncated: false },
  git_recent_messages: ["Fix expired token fixture in auth test", "Add retry regression test"],
  git_head_message: "Fix expired token fixture in auth test",
  git_file_log: [],
  git_pr_url: "https://github.com/demo/demo-playground/pull/41",
  // doctor, hooks, auth
  preflight_check: preflight,
  claude_auth_status: { loggedIn: true, method: "oauth", account: "demo@example.com" },
  hooks_status: hooksStatus,
  // trust
  approvals_pending: [],
  plan_respond: null,
  permissions_snapshot: permissions,
  vault_list: vault,
  // proof
  testigo_list: proofEvents,
  // `testigo_tail` is the same ledger read from an offset: the registry
  // derives it from whatever `testigo_list` holds (see `ledgerTailOf`).
  testigo_verify: verifyReport,
  testigo_get_settings: testigoSettings,
  testigo_public_key: { keyId: "ac-demo-2026", publicKey: "MCowBQYDK2VwAyEA…" },
  testigo_signing_key_status: { state: "ready", keyId: "ac-demo-2026" },
  testigo_signing_key_create: { state: "ready", keyId: "ac-demo-2026" },
  testigo_export_preview: {
    caseId: "case-2026-10-13",
    entries: proofEvents.map((e) => ({
      seq: e.seq,
      ts: e.ts,
      kind: e.kind,
      actor: e.actor,
      stub: false,
      autoRedacted: false,
    })),
  },
  testigo_export: {
    path: "/home/demo/.local/share/agent-console/proofpacks/case-2026-10-13.json",
    verifierPath: "/home/demo/.local/share/agent-console/proofpacks/verify.html",
    eventCount: proofEvents.length,
    stubCount: 0,
    redactionCount: 0,
    keyId: "ac-demo-2026",
    subjectDigest: "sha256:7e3a1c…",
    chainOk: true,
  },
  harness_lab_get: {
    config: {
      metric: "heldout_pass_rate",
      editable: ["CLAUDE.md", "AGENTS.md", ".claude/skills/", ".claude/agents/", ".claude/hooks/"],
      budget: { idleMinutes: 10, maxTokens: 400000 },
      focus: "",
    },
    heldout: {
      version: 2,
      tasks: [
        {
          id: "t1",
          prompt: "Add a retry test for the backoff ceiling",
          check: "npm test -- --run",
        },
        { id: "t2", prompt: "Fix the lint warnings in src/api.ts", check: "npx eslint src/api.ts" },
        { id: "t3", prompt: "Document the vault in README", check: "grep -q Vault README.md" },
      ],
    },
    experiments: [
      {
        id: "hx-1792000000-001",
        parentId: null,
        createdMs: NOW - 2 * 86_400_000,
        finishedMs: NOW - 2 * 86_400_000 + 600_000,
        metric: "heldout_pass_rate",
        hypothesis: "Name the test command in CLAUDE.md so the agent runs it before claiming done",
        branch: "harness/hx-1792000000-001",
        status: "kept",
        stopReason: null,
        heldoutVersion: 2,
        selectedTasks: ["t1", "t2", "t3"],
        baseline: { passed: 1, total: 3, tasks: [] },
        score: { passed: 2, total: 3, tasks: [] },
        filesChanged: ["CLAUDE.md"],
        outsideFiles: [],
        tokens: 41_200,
        costUsd: 0.31,
        prUrl: "https://github.com/demo/demo-playground/pull/41",
        commit: "a1b2c3d4",
      },
      {
        id: "hx-1792086400-002",
        parentId: "hx-1792000000-001",
        createdMs: NOW - 86_400_000,
        finishedMs: NOW - 86_400_000 + 420_000,
        metric: "heldout_pass_rate",
        hypothesis: "Add a lint skill",
        branch: "harness/hx-1792086400-002",
        status: "reverted",
        stopReason: "no improvement: 2/3 vs baseline 2/3",
        heldoutVersion: 2,
        selectedTasks: ["t2", "t3", "t1"],
        baseline: { passed: 2, total: 3, tasks: [] },
        score: { passed: 2, total: 3, tasks: [] },
        filesChanged: [".claude/skills/lint/SKILL.md"],
        outsideFiles: [],
        tokens: 38_000,
        costUsd: 0.28,
        prUrl: null,
        commit: "b2c3d4e5",
      },
    ],
    cleanRuns: 2,
    ignoredEditable: [".claude/hooks/"],
    kept: 1,
  },
  harness_lab_set_config: {
    metric: "heldout_pass_rate",
    editable: ["CLAUDE.md"],
    budget: { idleMinutes: 10, maxTokens: 400000 },
    focus: "",
  },
  harness_lab_set_heldout: { version: 3, tasks: [] },
  harness_lab_run: {
    id: "hx-1792172800-003",
    parentId: "hx-1792000000-001",
    createdMs: NOW,
    finishedMs: NOW + 300_000,
    metric: "heldout_pass_rate",
    hypothesis: "Ask for prettier before every commit",
    branch: "harness/hx-1792172800-003",
    status: "kept",
    stopReason: null,
    heldoutVersion: 2,
    selectedTasks: ["t3", "t1", "t2"],
    baseline: { passed: 2, total: 3, tasks: [] },
    score: { passed: 3, total: 3, tasks: [] },
    filesChanged: ["CLAUDE.md"],
    outsideFiles: [],
    tokens: 35_000,
    costUsd: 0.26,
    prUrl: "https://github.com/demo/demo-playground/pull/42",
    commit: "c3d4e5f6",
  },
  transcript_watch: null,
  session_tasks: sessionTasks,
  transcript_unwatch: null,
  sponsor_get: {
    objective: "",
    owner: "",
    weeklyBudgetUsd: 0,
    riskThreshold: "low",
    autoApprove: false,
  },
  sponsor_set: {
    objective: "Ship billing v2 without regressions",
    owner: "Carlos",
    weeklyBudgetUsd: 40,
    riskThreshold: "low",
    autoApprove: true,
  },
  identity_card: {
    card: {
      type: "https://agent-console.dev/agent-card/v0.1",
      agentId: "urn:agent-console:agent:00000000-0000-4000-8000-000000000001",
      name: "fix auth test",
      kind: "session",
      engine: "claude",
      model: "claude-opus-5-5",
      principal: { principalType: "human", principalId: "urn:agent-console:user:local" },
      runsIn: "local",
      cwd: ROOT,
      allowedHosts: [".github.com"],
      createdAtMs: NOW,
      issuer: "agent-console demo",
    },
    signature: "c2ln",
    keyId: "ac-demo-2026",
    publicKey: "MCowBQYDK2VwAyEA…",
  },
  identity_verify: true,
  review_turn: {
    verdict: "block",
    findings: [
      {
        severity: "block",
        rule: "test_edited",
        title: "1 test file changed together with 1 source file",
        detail: "The prompt did not ask for test changes.",
        file: "tests/auth.test.ts",
        deterministic: true,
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
    rationale: "The assertion in tests/auth.test.ts was loosened from toEqual to toBeTruthy.",
    seq: 777,
  },
  review_decide: {
    seq: 778,
    ts: NOW,
    caseId: "case-2026-10-13",
    kind: "review_decision",
    actor: "human",
    payload: { decision: "accept" },
    prevHash: "",
    hash: "",
  },
  verification_decide: {
    seq: 779,
    ts: NOW,
    caseId: "case-2026-10-13",
    kind: "verification_decision",
    actor: "human",
    payload: { decision: "accept", verificationSeq: 700 },
    prevHash: "",
    hash: "",
  },
  testigo_review_comments: {
    seq: 998,
    ts: NOW,
    caseId: "case-2026-10-13",
    kind: "review_comment",
    actor: "human",
    payload: { count: 1, comments: [], truncated: false, deliveredAs: "prompt" },
    prevHash: "",
    hash: "",
  },
  testigo_budget_event: {
    seq: 999,
    ts: NOW,
    caseId: "case-2026-10-13",
    kind: "budget_reached",
    actor: "console",
    payload: { spentUsd: 10, capUsd: 10, action: "interrupted" },
    prevHash: "",
    hash: "",
  },
  testigo_export_aat: {
    dir: "/home/demo/.local/share/agent-console/proofpacks/aat/case-2026-10-13",
    sessions: 1,
    records: proofEvents.length + 2,
    files: ["sess-1.jsonl", "index.json", "README.md", "aat-verify.mjs"],
    draft: "draft-sharif-agent-audit-trail-08",
  },
  testigo_compliance_pack: {
    path: "/home/demo/code/demo-playground/proofpacks/compliance/compliance-ledger.zip",
    bytes: 48_213,
    sha256: "9c1f0a7d3e5b2c4a6f8e0d1c2b3a4958e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2",
    draft: "draft-sharif-agent-audit-trail-08",
    sessions: 2,
    records: proofEvents.length + 4,
    aatOk: true,
    weeks: 3,
    policyHash: "c0ffee0123456789c0ffee0123456789c0ffee0123456789c0ffee0123456789",
    files: [
      "README.md",
      "aat/ledger/README.md",
      "aat/ledger/aat-verify.mjs",
      "aat/ledger/index.json",
      "aat/ledger/sess-auth.jsonl",
      "aat/ledger/verify-report.json",
      "manifest.json",
      "policy/policy.json",
      "policy/policy.sha256",
      "verification-weekly.csv",
      "verification-weekly.json",
    ],
    lastSeq: 981,
  },
  testigo_verify_aat: [
    [
      "/home/demo/.local/share/agent-console/proofpacks/aat/case-2026-10-13/sess-1.jsonl",
      { ok: true, records: proofEvents.length + 2, brokenAt: null, tailClosed: true, problems: [] },
    ],
  ],
  // coach
  skill_list: skills,
  skill_read: "# vitest-focus\n\nRun the one test file that covers the change first.",
  context_status: contextStatus,
  context_read_md: "# demo-playground\n\n- Run `npm test` before every commit.\n",
  memory_list: memories,
  memory_read: "Fixture tokens expire after 30 days.",
  memory_injection_enabled: true,
  memory_injection_recent: [
    {
      tsMs: NOW - min(39),
      projectRoot: ROOT,
      promptHead: "Fix the failing user-auth test",
      termId: "sess-auth",
      hits: [{ id: "auth-token-expiry", title: "auth-token-expiry", kind: "memory", score: 0.81 }],
    },
  ],
  memory_feedback_stats: [
    {
      docId: "auth-token-expiry",
      injectedCount: 6,
      helpful: 4,
      unhelpful: 0,
      lastInjectedMs: NOW - min(39),
      excluded: false,
      pinned: true,
    },
  ],
  flywheel_metrics: flywheel,
  work_profile_get: "",
  activity_list: [],
  semantic_search: [],
  palette_index_files: [
    "src/api.ts",
    "src/app.ts",
    "src/main.ts",
    "src/retry.ts",
    "tests/auth.test.ts",
    "tests/retry.test.ts",
    "CLAUDE.md",
    "README.md",
    "package.json",
  ],
  // add-ons
  plugins_list_installed: installedPlugins,
  plugins_list_available: availablePlugins,
  mcp_list: mcpServers,
  console_reply: undefined,
  learning_save_memory: "/home/demo/.claude/projects/demo-playground/memory/handoff.md",
  console_mcp_config: (args: Record<string, unknown>) => {
    const caller = typeof args.caller === "string" && args.caller ? args.caller : "agent";
    const bridge = "/home/demo/.local/share/agent-console/bin/hook-bridge";
    const a = ["console-mcp", "--project", ROOT, "--caller", caller];
    return {
      command: bridge,
      args: a,
      claudeAdd: `claude mcp add agent-console -- ${bridge} ${a.join(" ")}`,
      codexToml: `[mcp_servers.agent_console]\ncommand = "${bridge}"\nargs = [${a.map((x) => `"${x}"`).join(", ")}]`,
      tools: [
        "console_state",
        "list_actions",
        "invoke_action",
        "list_sessions",
        "new_session",
        "send_prompt",
        "session_events",
        "memory_search",
        "memory_propose",
        "ledger_verify",
      ],
    };
  },
  // work
  jira_status: { configured: false, siteUrl: "", email: "", activeId: null, sites: [] },
  jira_defaults: { email: "demo@example.com", siteUrl: null },
  gh_auth_token: null,
  jira_daily_digest: [],
  teams_status: {
    configured: false,
    clientId: "",
    tenant: "",
    account: "",
    hasDefaultClientId: false,
  },
  policy_status: {
    path: "/home/demo/code/demo-playground/.agent-console/policy.json",
    exists: true,
    policy: {
      version: 1,
      rules: [
        { effect: "allow", tool: "shell", pattern: "npm test" },
        { effect: "allow", tool: "shell", pattern: "git *" },
        { effect: "block", tool: "shell", pattern: "rm -rf *" },
        { effect: "ask", tool: "edit", pattern: "src/**" },
        { effect: "block", tool: "read", pattern: ".env" },
      ],
    },
    hash: "c0ffee0123456789c0ffee0123456789c0ffee0123456789c0ffee0123456789",
    compiled: {
      claude: {
        allow: ["Bash(npm test)", "Bash(git:*)"],
        ask: ["Edit(src/**)", "Write(src/**)", "MultiEdit(src/**)"],
        deny: ["Bash(rm -rf:*)", "Read(.env)"],
      },
      codexRules: [
        'prefix_rule(pattern=["npm", "test"], decision="allow", justification="agent-console policy: Bash(npm test)")',
        'prefix_rule(pattern=["git"], decision="allow", justification="agent-console policy: Bash(git:*)")',
        'prefix_rule(pattern=["rm", "-rf"], decision="forbidden", justification="agent-console policy: Bash(rm -rf:*)")',
      ],
      opencodePermission: {
        bash: { "npm test": "allow", "git *": "allow", "rm -rf *": "deny" },
        edit: { "src/**": "ask" },
        read: { ".env": "deny" },
      },
      skipped: [
        "codex: edit `src/**` — execpolicy has no per-path rule; use [permissions] in config.toml",
        "codex: read `.env` — execpolicy has no per-path rule",
      ],
    },
    errors: [],
  },
  policy_save: undefined,
  policy_apply: undefined,
  // F7: the branch's PR. By default CI is still running and nobody has
  // commented: a chip on the session row, no card. `prOpenRed` (below)
  // is the decision variant stories and specs layer on top.
  pr_status: prOverview("pending", []),
  pr_autofix: undefined,
  // F8: the remote-decisions listener. Off by default; the spec starts it and
  // drives a pending pairing through `remote://changed`.
  // SEGURIDAD-MOVIL F2: the engine's sandbox, off in the fixture so the
  // Permissions section shows the recommendation; enabling flips it.
  sandbox_status: { enabled: null, projectSettings: `${ROOT}/.claude/settings.json` },
  sandbox_enable: {
    enabled: true,
    source: "project",
    projectSettings: `${ROOT}/.claude/settings.json`,
  },
  // Firewall mode: not installed in the fixture.
  firewall_status: {
    state: "off",
    problems: [],
    dropinPath: "/etc/claude-code/managed-settings.d/50-agent-console.json",
    bridgePath: "/opt/agent-console/hook-bridge",
    expected: '{\n  "allowManagedHooksOnly": true\n}\n',
    expectedSha256: "0".repeat(64),
    engines: [
      { engine: "claude", covered: false, note: "Not enforced." },
      { engine: "codex", covered: false, note: "Not supported." },
      { engine: "opencode", covered: false, note: "Not supported." },
    ],
  },
  remote_status: remoteStatus(false),
  remote_server_start: (args: Record<string, unknown>) => ({
    ...remoteStatus(true),
    bind: (args.bind as string) ?? "loopback",
    addr: args.bind === "lan" ? "192.168.1.9:4870" : "127.0.0.1:4870",
  }),
  remote_server_stop: remoteStatus(false),
  remote_lan_address: "192.168.1.9",
  remote_pairing_start: {
    uri: "agentconsole://pair?d=eyJkZW1vIjp0cnVlfQ&a=127.0.0.1:4870",
    qrSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" shape-rendering="crispEdges"><rect width="10" height="10" fill="#fff"/><path d="M1 1h3v3H1zM6 1h3v3H6zM1 6h3v3H1zM6 6h1v1H6zM8 6h1v1H8zM7 7h1v1H7zM6 8h1v1H6zM8 8h1v1H8z"/></svg>',
    ttlSecs: 120,
    expiresAtMs: NOW + 120_000,
  },
  remote_approve: {
    id: "dev-demo-2",
    label: "Carlos iPhone",
    publicKey: "Zm9vYmFyYmF6cXV4",
    scope: "readApprovals",
    pairedAtMs: NOW,
  },
  remote_reject: undefined,
  remote_revoke: undefined,
  remote_set_scope: undefined,
  remote_pending: [],
  remote_devices: [],
  // U6b: no worktree has a pull request by default (the demo's one PR
  // reaches its session through the evidence of `pr_status`).
  pr_checkouts: {
    gh: "ok",
    checkouts: [
      { path: ROOT, branch: "main" },
      { path: sessions[1].worktree?.path ?? "", branch: "ac/retry-path" },
    ],
  },
  pr_draft: {
    branch: "ac/fix-auth-test",
    base: "main",
    title: "Fix auth test",
    body: "## Changes\n\n- Fix the expired fixture token (`a1b2c3d`)\n\n## Evidence\n\nRecorded by Agent Console in its Testigo ledger, per commit on this branch:\n\n| Commit | Witnessed turn | Verification |\n| --- | --- | --- |\n| `a1b2c3d` | yes | verified |\n\nVerified: 1 · accepted by a human: 0 · unverified: 0 · contradicted: 0 · not witnessed: 0\n",
    commits: 1,
  },
  pr_redact: (args: Record<string, unknown>) => ({
    title: args.title,
    body: args.body,
    changed: false,
  }),
  pr_create: "https://github.com/demo/demo-playground/pull/43",
  pr_merge: "✓ Pull request #41 will be automatically merged when all requirements are met",
  project_history_adoptable: {
    currentEvents: 12,
    candidates: [
      {
        key: "billing_api-3f9c1d2e4a5b6c7d.jsonl",
        name: "billing_api",
        formerPaths: ["/home/dev/old/billing-api"],
        ledgerEvents: 418,
        lastTs: NOW - d(9),
      },
      {
        key: "scratch-0a1b2c3d4e5f6a7b.jsonl",
        name: "scratch",
        formerPaths: [],
        ledgerEvents: 0,
        lastTs: null,
      },
    ],
  },
  project_history_adopt: { currentEvents: 418, candidates: [] },
  trust_status: {
    state: "trusted",
    decision: {
      decision: "trusted",
      digest: "abc",
      ts: NOW - d(3),
      counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
    },
    surface: {
      digest: "abc",
      executes: true,
      counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
      files: [
        {
          path: ".mcp.json",
          sha256: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
          bytes: 212,
          category: "mcp",
        },
        {
          path: "CLAUDE.md",
          sha256: "2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c",
          bytes: 1800,
          category: "instructions",
        },
        {
          path: ".claude/skills/vitest-focus/SKILL.md",
          sha256: "3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d",
          bytes: 640,
          category: "skills",
        },
      ],
    },
  },
  trust_decide: {
    state: "trusted",
    decision: {
      decision: "trusted",
      digest: "abc",
      ts: NOW,
      counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
    },
    surface: {
      digest: "abc",
      counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
      files: [],
    },
  },
  notes_list: notes,
  notes_save: undefined,
  scheduler_list: jobs,
  scheduler_history: runHistory,
  scheduler_is_paused: false,
  // console assistant (experimental)
  assistant_ask: (args: Record<string, unknown>) => {
    const turn = (args.turn ?? {}) as { message?: string; remember?: boolean };
    return {
      text: /ledger|proof/i.test(String(turn.message))
        ? "The ledger is under **Proof → Ledger**. I opened it for you."
        : "You can see what each turn did under **Proof → Turns**: tool calls, checks and the verification verdict.",
      sessionId: "assistant-demo-1",
      tokens: 412,
      costUsd: 0,
      toolsAttached: true,
      logId: turn.remember ? "log-demo-1" : null,
    };
  },
  assistant_log_summary: assistantLog,
  assistant_log_rate: null,
  assistant_log_clear: null,
  assistant_propose: assistantLog.lastProposals,
  // goal watch (experimental)
  watch_list: [watchGoal],
  watch_source: { witness: true, headSeq: 64 },
  watch_start: (args: Record<string, unknown>) => ({
    ...watchGoal,
    id: "goal-new",
    title: String(args.title),
    source: args.demo ? "demo" : "ledger",
    alerts: [],
    thread: [],
  }),
  watch_set_status: (args: Record<string, unknown>) => ({
    ...watchGoal,
    status: String(args.status),
  }),
  watch_delete: null,
  watch_set_alert_state: (args: Record<string, unknown>) => ({
    ...watchGoal,
    alerts: watchGoal.alerts.map((a) => ({ ...a, state: String(args.alertState) })),
  }),
  watch_evidence: watchEvidence,
  watch_ask: (args: Record<string, unknown>): WatchExchange => ({
    ...watchGoal.thread[0],
    ts: NOW,
    question: String(args.question),
  }),
  // rooms & jobs
  roundtable_list_rooms: rooms,
  // F10: OpenCode's live catalog, with one local open-weight model.
  opencode_models: [
    { id: "ollama/qwen3-coder:30b", name: "Qwen3 Coder 30B", provider: "ollama", variants: [] },
    {
      id: "openrouter/deepseek/deepseek-v3",
      name: "DeepSeek V3",
      provider: "openrouter",
      variants: [],
    },
    { id: "openai/gpt-4o", name: "GPT-4o", provider: "openai", variants: [] },
  ],
  testigo_handoff: {
    seq: 980,
    ts: NOW,
    caseId: "case-2026-10-13",
    kind: "model_switch",
    actor: "human",
    payload: { reason: "budget", to: "ollama/qwen3-coder:30b", toEngine: "opencode" },
    prevHash: "",
    hash: "",
  },
  // F9: one finished fan-out to compare, nothing running.
  fanout_list: [fanoutDemo],
  fanout_get: fanoutDemo,
  fanout_start: "fo-demo-2",
  fanout_apply: { merged: true, mergeCommit: "abc1234", conflictFiles: [], detail: "" },
  fanout_discard: undefined,
  roundtable_get_room: null,
  roundtable_connector_state: {
    team: null,
    tasks: [],
    questions: [],
    reviews: [],
    pendingJobs: [],
  },
  jobs_board: jobsBoard,
  // voice, feedback, misc
  voice_status: voice,
  voice_enable: { ...voice, enabled: true },
  voice_disable: null,
  voice_ptt_start: null,
  // What the take "heard": specs set it before closing the microphone.
  voice_ptt_stop: "",
  voice_earcon: null,
  voice_speak: true,
  voice_stop_speaking: null,
  feedback_dev_enabled: false,
  feedback_context: feedbackContext,
};

/// `testigo_tail` over a fixture ledger (specs replace `testigo_list`
/// mid-story): the offset counts events; the events past `cursor` when the
/// caller's last seq is the one sitting there, else the whole list.
export function ledgerTailOf(list: unknown, args: Record<string, unknown>) {
  const events = Array.isArray(list) ? (list as { seq: number }[]) : [];
  const cursor = typeof args.cursor === "number" ? args.cursor : 0;
  const lined =
    cursor > 0 &&
    cursor <= events.length &&
    (args.afterSeq === null ||
      args.afterSeq === undefined ||
      events[cursor - 1].seq === args.afterSeq);
  return {
    events: lined ? events.slice(cursor) : events,
    cursor: events.length,
    reset: !lined,
  };
}
