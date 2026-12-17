import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { assert } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertNoAlert,
  gotoSessions,
  rowNames,
  sessionRow,
  terminalLines,
} from "../lib/sessions.mjs";

export const id = "session-new-stub";
export const title =
  "A new session in a trusted folder opens a terminal that runs the agent CLI (a simulated claude)";
export const stage = "seeded";

const run$ = promisify(execFile);
const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";

/// What the session's shell will find when the console types `claude` into
/// it: asked of an interactive bash with this run's environment, which is
/// what the terminal starts.
async function claudeOnPath() {
  const { stdout } = await run$("bash", ["-ic", "command -v claude"], { timeout: 10_000 });
  return stdout.trim().split("\n").pop();
}

/// The agent CLI processes of this run that are not the simulated claude.
const notTheStub = (found, stub) => found.filter((p) => !p.argv.slice(0, 2).includes(stub));

/// Expects the project open with the seeded history and the folder not yet
/// trusted. Trusts it the way a person does (the Inbox card) and starts one
/// session. Leaves it selected, its simulated agent waiting for a line.
export async function run(driver, ctx) {
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const stub = join(ctx.stubBin, "claude");
  const found = await claudeOnPath();
  assert(
    found === stub,
    `a session would run ${found}, not the simulated claude at ${stub}: nothing was started`,
  );
  // The application probes the CLIs on its own (`codex login status`);
  // those end at once. Nothing may be left running before the session.
  await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
    what: "no agent CLI process of this run before the session starts",
  });

  // Trust the folder: the decision is a card in the Inbox.
  const rail = await driver.byRole("navigation", "Destinations");
  await (await rail.byRole("button", /^Inbox( \(\d+\))?$/)).click();
  await (await driver.byRole("button", "Trust this folder", { timeoutMs: 15000 })).click();
  await driver.gone("button", "Trust this folder", { timeoutMs: 15000 });
  await assertNoAlert(driver, "after trusting the folder");
  // Trusting starts nothing by itself: the saved sessions stay stopped.
  const afterTrust = (await agentProcesses(ctx.root)).filter((p) =>
    p.argv.some((a) => a === "--session-id" || a === "--resume" || a === "resume"),
  );
  assert(
    afterTrust.length === 0,
    `trusting the folder started ${afterTrust.map((p) => p.command).join("; ")}`,
  );

  // New session: Claude, the account's default model.
  const { list, main } = await gotoSessions(driver);
  const namesBefore = await rowNames(driver, list);
  await (await list.byRole("button", "New session")).click();
  const chooser = await list.byRole("listbox", "Choose an agent and model");
  const claude = await chooser.byRole("tab", /Claude$/);
  await claude.click();
  await driver.waitFor(async () => (await claude.attr("aria-selected")) === "true", {
    what: "Claude to be the agent chosen",
  });
  await (await chooser.byRole("button", "Account default")).click();
  await driver.gone("listbox", "Choose an agent and model");

  // A row under a name that was not there, selected. (The Stopped group
  // folds while something is live, so the rows are not simply one more.)
  const created = await driver.waitFor(
    async () => (await rowNames(driver, list)).find((n) => !namesBefore.includes(n)),
    { what: "the new session in the list" },
  );
  const row = await sessionRow(list, created);
  assert((await row.attr("aria-current")) === "true", `"${created}" was created but not selected`);

  // Its terminal is on screen and shows what the simulated claude printed.
  const terminal = await driver.css('section[aria-label="Terminal"]');
  await driver.waitFor(async () => (await terminalLines(driver, terminal)).includes(READY), {
    timeoutMs: 20000,
    what: `"${READY}" in the terminal of the new session`,
  });
  // And the process behind it is that script, not an agent.
  const running = await agentProcesses(ctx.root);
  const strangers = notTheStub(running, stub);
  assert(
    strangers.length === 0,
    `a real agent CLI was started: ${strangers.map((p) => p.command).join("; ")}`,
  );
  assert(
    running.length === 1,
    `${running.length} simulated claude processes are running for one new session`,
  );
  assert(
    running[0].argv.includes("--session-id"),
    `the CLI was not started as a new session: ${running[0].command}`,
  );

  // Console first, with a terminal that has something to show: the chat is
  // folded, one click brings it above the terminal and one click folds it.
  assert(
    (await main.queryRole("tab", "Conversation")).length === 0,
    "the chat is unfolded over a live terminal on the default layout",
  );
  await (await terminal.byRole("button", /^Show chat/)).click();
  await main.byRole("tab", "Conversation");
  await driver.waitFor(async () => (await terminalLines(driver, terminal)).includes(READY), {
    what: "the live terminal to stay on screen under the chat",
  });
  await (await terminal.byRole("button", /^Hide chat/)).click();
  await driver.gone("tab", "Conversation", { within: main });

  await assertNoAlert(driver, "after the session started");
}
