import { assert } from "../lib/assert.mjs";
import { SHELL_STATE_V0_102 } from "../lib/seed.mjs";
import {
  assertNoAlert,
  escapeRe,
  gotoSessions,
  openProject,
  rowNames,
  sessionRow,
} from "../lib/sessions.mjs";

export const id = "sessions-load";
export const title = "A saved history loads: every session of the project is listed, by name";
export const stage = "seeded";

const sorted = (list) => [...list].sort();

/// Starts on the picker of a second run of the application, with the history
/// lib/seed.mjs wrote (ctx.seed) and the layout v0.102.0 left. Leaves the
/// project open on Sessions, no session selected by this check.
export async function run(driver, ctx) {
  const { seed } = ctx;
  // The premise of this stage: the application started on the layout a
  // v0.102.0 would have saved, not on one this build wrote.
  const planted = JSON.parse(ctx.shellAtStart ?? "null");
  assert(
    planted && !("consoleFirst" in planted) && planted.listWidth === SHELL_STATE_V0_102.listWidth,
    `the v0.102.0 shell layout was not what the application started on: ${ctx.shellAtStart}`,
  );

  await openProject(driver, ctx);
  const { list } = await gotoSessions(driver);

  // Every session that is not archived is a row, under its own name. Waited
  // for: the list fills when the saved history has been read.
  const want = sorted(seed.listed);
  let shown = [];
  try {
    await driver.waitFor(
      async () => {
        shown = await rowNames(driver, list);
        return JSON.stringify(sorted(shown)) === JSON.stringify(want);
      },
      { timeoutMs: 15000, what: "the seeded sessions in the list" },
    );
  } catch {
    throw new Error(
      `the list shows [${shown.join(", ")}], the saved history has [${want.join(", ")}]`,
    );
  }
  await assertNoAlert(driver, "after the history loaded");

  // All of them are stopped: nothing runs after a restart, and nothing is
  // still loading. The group's header counts them.
  const stopped = await list.byRole("button", /Stopped\s*\d+/);
  const count = Number(/\d+/.exec(await stopped.text())?.[0]);
  assert(
    count === want.length,
    `the Stopped group counts ${count}, the history has ${want.length}`,
  );
  const states = await driver.exec(
    `return Array.from(arguments[0].querySelectorAll("[data-session-row]"))
       .map((r) => r.parentElement.getAttribute("data-state"));`,
    list,
  );
  assert(
    states.every((s) => s === "stopped"),
    `after a restart a session is not stopped: ${states.join(", ")}`,
  );

  // What each row says about its session survives the round trip.
  const says = async (name, pattern, what) => {
    // Read from the DOM: WebDriver's element text came back without the
    // name and engine lines for some rows.
    const row = await sessionRow(list, name);
    const text = (await driver.exec("return arguments[0].innerText;", row)).replace(/\s+/g, " ");
    assert(pattern.test(text), `"${name}" ${what}; its row says: ${text}`);
  };
  await says(
    "Seeded worktree",
    new RegExp(escapeRe(seed.worktree.branch)),
    "does not show its branch",
  );
  await says("Coordinator", /coordinator/, "is not marked as the coordinator");
  await says("Seeded codex", /Codex/, "does not name its engine");

  // Archived sessions, and the one last used 60 days ago, wait in History:
  // folded, counted, and listed when unfolded.
  const history = await list.byRole("button", /History\s*\d+/);
  assert((await history.attr("aria-expanded")) === "false", "History is unfolded after a restart");
  const archived = Number(/\d+/.exec(await history.text())?.[0]);
  assert(
    archived === seed.history.length,
    `History counts ${archived}, the saved history archives ${seed.history.length}`,
  );
  await history.click();
  const all = sorted([...seed.listed, ...seed.history]);
  await driver.waitFor(
    async () => JSON.stringify(sorted(await rowNames(driver, list))) === JSON.stringify(all),
    { what: `History to list ${seed.history.join(", ")}` },
  );
  // The other project's sessions share the file and stay out of this list.
  const names = await rowNames(driver, list);
  for (const foreign of seed.foreign) {
    assert(!names.includes(foreign), `"${foreign}" belongs to another project and is listed here`);
  }
  assert(
    names.length === seed.total,
    `${names.length} sessions are listed, ${seed.total} were saved for this project`,
  );
  await history.click();
  await driver.waitFor(async () => (await history.attr("aria-expanded")) === "false", {
    what: "History to fold again",
  });
}
