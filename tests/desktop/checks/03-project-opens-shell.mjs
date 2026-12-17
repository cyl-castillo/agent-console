import { assert, assertCentreNotBlank } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";

export const id = "project-opens-shell";
export const title = "Opening a project shows the shell, and no agent starts before trust";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/// The project is a throwaway repository listed under "Recent" (the runner
/// seeds it): the native folder dialog cannot be driven from here.
export async function run(driver, ctx) {
  const recent = await driver.byRole("button", new RegExp(`^${escapeRe(ctx.projectName)}`));
  await recent.click();

  const rail = await driver.byRole("navigation", "Destinations", { timeoutMs: 30000 });
  // Work is absent on a new install (all its modules start off); the rail
  // check switches one on.
  for (const label of ["Inbox", "Sessions", "Proof", "Settings"]) {
    await rail.byRole("button", new RegExp(`^${label}( \\(\\d+\\))?$`));
  }
  // The top bar names the project that was opened.
  await driver.byRole("button", ctx.projectName);
  await assertCentreNotBlank(driver, "after opening the project");

  // A folder nobody trusted: the decision waits in the Inbox, with both
  // answers on offer. The suite never answers it.
  await (await rail.byRole("button", /^Inbox( \(\d+\))?$/)).click();
  await driver.byRole("heading", "Trust", { timeoutMs: 15000 });
  await driver.byRole("button", "Trust this folder");
  await driver.byRole("button", "Don't trust");
  // Looked for in the process table, not only on screen: give an auto-launch
  // the time it would need, then no agent CLI of this run may exist.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const agents = await agentProcesses(ctx.root);
  assert(
    agents.length === 0,
    `an agent started in a folder nobody trusted: ${agents.map((a) => a.command).join("; ")}`,
  );
  await driver.byRole("button", "Trust this folder");
}
