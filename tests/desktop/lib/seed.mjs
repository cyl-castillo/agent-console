// Seeds the isolated data directory with saved sessions, in the formats the
// application itself writes, while the application is not running.
//
// Formats, read from the source at v0.103.0 (main 4fb65912):
//
// - `$XDG_DATA_HOME/agent-console/sessions.json`
//   (`sessions_service.rs`, `persistence::save_json_store`):
//   `{ "schemaVersion": 1, "by_project": { "<project root>": [PersistedSession] } }`.
//   `by_project` is snake_case (the wrapper struct has no rename); the session
//   fields are camelCase. Optional fields are left out when unset.
// - `$XDG_DATA_HOME/agent-console/testigo/<key>` (`testigo_service.rs`): the
//   ledger the conversation is rendered from. One JSON object per line, each
//   with `prevHash` and `hash` (SHA-256 of the line with `hash` emptied; the
//   first `prevHash` is "genesis"). `<key>` is `<folder>-<16 hex>.jsonl`, the
//   hex being Rust's DefaultHasher (SipHash-1-3, zero keys) of the root, unless
//   `projects-index.json` already names another key for the folder.
// - The shell's layout is not a file of the application: it is the webview's
//   localStorage (`agent-console:shell-v2`). See `SHELL_STATE_V0_102` below.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/// Words the checks look for on screen. Unlikely to appear by accident.
export const MARK = {
  promptOne: "SEED-PROMPT-ALPHA list the files of this project",
  answerOne: "SEED-ANSWER-ALPHA there is one file, README.md",
  promptTwo: "SEED-PROMPT-BRAVO and what does it say",
  answerTwo: "SEED-ANSWER-BRAVO it says Desktop suite project",
  scrollback: "SEED-SCROLLBACK-FINISHED",
};

export const SHELL_KEY = "agent-console:shell-v2";

/// What v0.102.0 left in localStorage under SHELL_KEY (`shellStore.ts` at
/// that tag: `save()` wrote the persisted fields as they were). It has no
/// `consoleFirst` marker and no `rightPanel`: both arrived in v0.103.0, whose
/// loader folds the chat once for a state without the marker. `chatCollapsed`
/// is false here, the v0.102.0 default, so the migration has something to do.
export const SHELL_STATE_V0_102 = {
  destination: "sessions",
  lastTab: {},
  listOpen: true,
  drawerOpen: true,
  drawerPct: 60,
  chatCollapsed: false,
  listWidth: 288,
  inspectorWidth: 360,
  stoppedOpen: null,
};

// ------------------------------------------------------------- ledger file key

const MASK = (1n << 64n) - 1n;
const rotl = (x, b) => ((x << b) | (x >> (64n - b))) & MASK;

/// Rust's `DefaultHasher::new()` over `str::hash`: SipHash-1-3 with zero keys
/// over the bytes followed by 0xff.
export function rustStrHash(text) {
  const msg = Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([0xff])]);
  let v0 = 0x736f6d6570736575n;
  let v1 = 0x646f72616e646f6dn;
  let v2 = 0x6c7967656e657261n;
  let v3 = 0x7465646279746573n;
  const round = () => {
    v0 = (v0 + v1) & MASK;
    v1 = rotl(v1, 13n) ^ v0;
    v0 = rotl(v0, 32n);
    v2 = (v2 + v3) & MASK;
    v3 = rotl(v3, 16n) ^ v2;
    v0 = (v0 + v3) & MASK;
    v3 = rotl(v3, 21n) ^ v0;
    v2 = (v2 + v1) & MASK;
    v1 = rotl(v1, 17n) ^ v2;
    v2 = rotl(v2, 32n);
  };
  const whole = msg.length - (msg.length % 8);
  for (let i = 0; i < whole; i += 8) {
    const m = msg.readBigUInt64LE(i);
    v3 ^= m;
    round();
    v0 ^= m;
  }
  let last = BigInt(msg.length & 0xff) << 56n;
  for (let i = whole; i < msg.length; i++) last |= BigInt(msg[i]) << BigInt(8 * (i - whole));
  v3 ^= last;
  round();
  v0 ^= last;
  v2 ^= 0xffn;
  round();
  round();
  round();
  return v0 ^ v1 ^ v2 ^ v3;
}

/// `persistence::project_file_key`.
export function projectFileKey(root) {
  const last =
    root
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .pop() ?? "root";
  const clean = Array.from(last)
    .map((c) => (/[A-Za-z0-9]/.test(c) ? c : "_"))
    .slice(0, 24)
    .join("");
  return `${clean}-${rustStrHash(root).toString(16).padStart(16, "0")}.jsonl`;
}

/// The two file names `persistence.rs` pins in its golden test. A seeder that
/// names the ledger wrongly would leave the conversation empty and the check
/// would blame the application, so the hash is proven before it is used.
function proveFileKey() {
  const golden = [
    ["/home/father/Documents/workspaces/demo-playground", "demo_playground-e96ab40fafb7bf7d.jsonl"],
    ["/home/father/Documents/workspaces/fixy-backend", "fixy_backend-bef2972e2b6bb9da.jsonl"],
  ];
  for (const [root, expected] of golden) {
    const got = projectFileKey(root);
    if (got !== expected) throw new Error(`seed: file key for ${root} is ${got}, not ${expected}`);
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/// The key the application stores this project's ledger under: its own
/// index when it has seen the folder, the path-derived name otherwise.
async function ledgerKey(dataDir, root) {
  const index = await readJson(join(dataDir, "projects-index.json"));
  const entry = index?.projects?.find((p) => p.paths?.includes(root));
  return entry?.key ?? projectFileKey(root);
}

// --------------------------------------------------------------------- ledger

/// serde_json writes object keys sorted (no `preserve_order`); the hash is
/// over the bytes of the line, so the seeded lines are written the same way.
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted(value[k])]),
    );
  }
  return value;
}

/// One ledger line as `TestigoService::record` writes it: the members in the
/// struct's order, `hash` last, computed over the line with `hash` empty.
function ledgerLine({ seq, ts, termId, turnId, kind, sessionId, actor, payload, prevHash }) {
  const event = {
    schemaVersion: 2,
    seq,
    ts,
    caseId: `term:${termId}`,
    turnId,
    kind,
    termId,
    sessionId,
    actor,
    payload: sorted(payload),
    prevHash,
    hash: "",
  };
  event.hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  return { line: JSON.stringify(event), hash: event.hash };
}

/// Appends closed turns (prompt, then the agent's closing message) for one
/// session, continuing whatever chain the file already holds.
async function appendTurns(dataDir, root, session, turns) {
  const dir = join(dataDir, "testigo");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, await ledgerKey(dataDir, root));
  let existing = "";
  try {
    existing = await readFile(path, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const lines = existing.split("\n").filter((l) => l.trim());
  let seq = 0;
  let prevHash = "genesis";
  if (lines.length > 0) {
    const tail = JSON.parse(lines[lines.length - 1]);
    seq = tail.seq + 1;
    prevHash = tail.hash;
  }
  const out = [];
  const add = (fields) => {
    const { line, hash } = ledgerLine({
      seq,
      termId: session.id,
      sessionId: session.agentSessionId,
      prevHash,
      ...fields,
    });
    out.push(line);
    seq += 1;
    prevHash = hash;
  };
  for (const turn of turns) {
    const turnId = randomUUID();
    add({
      ts: turn.ts,
      turnId,
      kind: "prompt",
      actor: "human",
      payload: { prompt: turn.prompt, skill: null, cwd: session.cwd },
    });
    add({
      ts: turn.ts + 4000,
      turnId,
      kind: "turn_end",
      actor: "agent",
      payload: { summary: turn.answer, filesChanged: [] },
    });
    // The console's verdict on the turn, as `TestigoService` writes it when
    // a check exited 0 after the last edit and the closing words claim it.
    if (turn.verified) {
      add({
        ts: turn.ts + 4001,
        turnId,
        kind: "verification",
        actor: "console",
        payload: {
          status: "verified",
          reason: "a check passed after the last edit",
          coverage: "per_tool",
          checks: { passed: 1, failed: 0, empty: 0, unknown: 0, interrupted: 0 },
          gates: {},
          claims: [],
        },
      });
    }
  }
  await writeFile(path, [...lines, ...out].map((l) => `${l}\n`).join(""), { mode: 0o600 });
  return path;
}

// ------------------------------------------------------------------- sessions

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let counter = 0;
/// The id shape `terminalsStore.genId` gives: `t-<ms>-<6 base36>`.
const sessionId = (ms) => `t-${ms}-seed${String((counter += 1)).padStart(2, "0")}`;
const agentId = () => `urn:agent-console:agent:${randomUUID()}`;

/// A stopped session as v0.102.0 and v0.103.0 save it (`_persistNow`).
function plain(now, name, ageMs, extra = {}) {
  return {
    id: sessionId(now - ageMs),
    name,
    cwd: extra.cwd,
    createdAtMs: now - ageMs,
    scrollback: `$ claude\r\n${name}\r\n`,
    agent: "claude",
    agentSessionId: randomUUID(),
    agentId: agentId(),
    runsIn: "local",
    lastActiveMs: now - ageMs + 10 * 60_000,
    ...extra,
  };
}

/// The base set: every kind of saved session the list has to show.
/// `expected` says where each one must be listed.
export function baseSessions(root, worktree, now = Date.now()) {
  const finished = plain(now, "Seeded finished", 2 * HOUR, {
    cwd: root,
    model: "sonnet",
    nameSuggested: true,
    scrollback: `$ claude\r\n${MARK.scrollback}\r\n`,
  });
  const inWorktree = plain(now, "Seeded worktree", 5 * HOUR, {
    cwd: worktree.path,
    worktree,
    runsIn: "worktree",
  });
  // New in v0.103.0 (#425): `role`.
  const coordinator = plain(now, "Coordinator", 3 * HOUR, { cwd: root, role: "coordinator" });
  const codex = plain(now, "Seeded codex", 26 * HOUR, { cwd: root, agent: "codex" });
  const archived = plain(now, "Seeded archived", 2 * DAY, { cwd: root, archived: true });
  // As written before `agentSessionId` replaced `claudeSessionId` and before
  // `agent`, `agentId`, `runsIn` and `lastActiveMs` existed: the reader still
  // takes the old name (serde alias). Hand-written from the struct's history.
  const legacyRecent = {
    id: sessionId(now - 3 * DAY),
    name: "Seeded legacy recent",
    cwd: root,
    createdAtMs: now - 3 * DAY,
    scrollback: "$ claude\r\nlegacy\r\n",
    claudeSessionId: randomUUID(),
  };
  // The same old shape, last used 60 days ago: the store archives a stopped
  // session untouched for 7 days when it loads, so this one belongs in History.
  const legacyOld = {
    id: sessionId(now - 60 * DAY),
    name: "Seeded legacy old",
    cwd: root,
    createdAtMs: now - 60 * DAY,
    scrollback: "",
    claudeSessionId: randomUUID(),
  };
  return {
    sessions: [finished, inWorktree, coordinator, codex, archived, legacyRecent, legacyOld],
    finished,
    inWorktree,
    coordinator,
    expected: {
      listed: [finished, coordinator, inWorktree, codex, legacyRecent].map((s) => s.name),
      history: [archived, legacyOld].map((s) => s.name),
    },
  };
}

/// A real linked worktree on the branch the console would have made.
async function seedWorktree(root, projectDir) {
  const path = join(root, "worktrees", "seeded-wt");
  const branch = "agent/seeded-wt";
  await mkdir(dirname(path), { recursive: true });
  await run("git", ["-C", projectDir, "worktree", "add", "--quiet", "-b", branch, path, "main"]);
  return { path, branch, baseBranch: "main" };
}

/// Writes the base set into the isolated data directory. The application
/// must not be running. Sessions the application saved itself in an earlier
/// stage are kept, in front, and returned as `kept`.
///
/// `extend(base)` may add to the seed before it is written: it returns
/// `{ sessions, otherProjects }` to append.
export async function seedSessions({ root, projectDir, extend }) {
  proveFileKey();
  const dataDir = join(process.env.XDG_DATA_HOME, "agent-console");
  await mkdir(dataDir, { recursive: true });
  const worktree = await seedWorktree(root, projectDir);
  const base = baseSessions(projectDir, worktree);
  const extra = extend ? await extend(base) : {};

  const path = join(dataDir, "sessions.json");
  const file = (await readJson(path)) ?? { schemaVersion: 1, by_project: {} };
  if (file.schemaVersion !== 1 || typeof file.by_project !== "object") {
    throw new Error(
      `seed: sessions.json is not the format this seeder writes: ${JSON.stringify(file).slice(0, 200)}`,
    );
  }
  const kept = file.by_project[projectDir] ?? [];
  const sessions = [...kept, ...base.sessions, ...(extra.sessions ?? [])];
  file.by_project[projectDir] = sessions;
  // Another project's history lives in the same file and must stay out of
  // this project's list.
  const elsewhere = join(root, "project", "another-project");
  file.by_project[elsewhere] = [
    plain(Date.now(), "Foreign session one", HOUR, { cwd: elsewhere }),
    plain(Date.now(), "Foreign session two", 2 * HOUR, { cwd: elsewhere }),
  ];
  Object.assign(file.by_project, extra.otherProjects ?? {});
  await writeFile(path, JSON.stringify(file));

  const now = Date.now();
  const ledger = await appendTurns(dataDir, projectDir, base.finished, [
    { ts: now - 2 * HOUR, prompt: MARK.promptOne, answer: MARK.answerOne },
    {
      ts: now - 2 * HOUR + 60_000,
      prompt: MARK.promptTwo,
      answer: MARK.answerTwo,
      verified: true,
    },
  ]);

  const isArchived = (s) =>
    s.archived === true || now - (s.lastActiveMs ?? s.createdAtMs) > 7 * DAY;
  const added = [...kept, ...(extra.sessions ?? [])];
  return {
    sessionsFile: path,
    ledgerFile: ledger,
    ledgerKey: basename(ledger),
    worktree,
    finished: base.finished,
    inWorktree: base.inWorktree,
    coordinator: base.coordinator,
    kept: kept.map((s) => s.name),
    foreign: file.by_project[elsewhere].map((s) => s.name),
    listed: [...base.expected.listed, ...added.filter((s) => !isArchived(s)).map((s) => s.name)],
    history: [...base.expected.history, ...added.filter(isArchived).map((s) => s.name)],
    total: sessions.length,
  };
}
