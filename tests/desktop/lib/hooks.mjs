// The path an approval takes without an agent: the hook command the
// application installed for Claude, run the way Claude runs it (through a
// shell, the payload on stdin) with the environment the application gave the
// session, and the ledger the application wrote because of it.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { assert } from "./assert.mjs";

/// The command the application installed in this run's
/// `~/.claude/settings.json` for a hook event. Exactly one, and it has to be
/// the sidecar the application copied into this run's cache.
export async function installedHook(ctx, event, mode) {
  const home = process.env.HOME ?? "";
  assert(home.startsWith(`${ctx.root}/`), `HOME (${home}) is not this run's`);
  const path = join(home, ".claude", "settings.json");
  const settings = JSON.parse(await readFile(path, "utf8"));
  const commands = (settings.hooks?.[event] ?? []).flatMap((entry) =>
    (entry.hooks ?? []).map((h) => h.command),
  );
  assert(
    commands.length === 1,
    `${path} holds ${commands.length} ${event} hook commands, expected the application's one: ${JSON.stringify(commands)}`,
  );
  const bridge = join(process.env.XDG_CACHE_HOME, "agent-console", "bin", "hook-bridge");
  assert(
    commands[0] === `"${bridge}" ${mode}`,
    `the ${event} hook is ${commands[0]}, not this run's sidecar in mode ${mode}`,
  );
  return commands[0];
}

/// The environment of a process of this run, as the kernel holds it.
export async function environOf(pid) {
  const raw = await readFile(`/proc/${pid}/environ`, "utf8");
  return Object.fromEntries(
    raw
      .split("\0")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
  );
}

/// Runs a hook command as the CLI does: a shell, the JSON payload on stdin.
/// Returns at once; `done` resolves with the exit code and what it printed
/// (the hook of an approval only ends when the approval is answered).
export function fireHook(command, env, cwd, payload) {
  const child = spawn(command, { shell: true, env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
  child.stdin.end(JSON.stringify(payload));
  return { child, done };
}

/// The project's ledger as it is on disk: one parsed event per line, plus
/// the raw lines.
export async function readLedger(path) {
  const lines = (await readFile(path, "utf8")).split("\n").filter((l) => l.trim());
  return lines.map((line) => ({ line, event: JSON.parse(line) }));
}

/// Checks the hash chain independently of the application (TESTIGO.md): each
/// line's `hash` is the SHA-256 of the line with `hash` emptied, each
/// `prevHash` is the hash of the line before, the first is "genesis", and
/// `seq` counts from 0. Returns null, or what is wrong and where.
export function chainProblem(ledger) {
  let prev = "genesis";
  for (const [i, { line, event }] of ledger.entries()) {
    if (event.seq !== i) return `line ${i} has seq ${event.seq}`;
    if (event.prevHash !== prev) return `seq ${i}: prevHash does not point at seq ${i - 1}`;
    // Byte for byte: the hash is over the line as written, so the only edit
    // is emptying the value of its last member.
    const tail = `"hash":"${event.hash}"}`;
    if (!line.endsWith(tail)) return `seq ${i}: the line does not end with its hash`;
    const emptied = `${line.slice(0, -tail.length)}"hash":""}`;
    const digest = createHash("sha256").update(emptied).digest("hex");
    if (digest !== event.hash) return `seq ${i}: the hash is not the SHA-256 of the line`;
    prev = event.hash;
  }
  return null;
}
