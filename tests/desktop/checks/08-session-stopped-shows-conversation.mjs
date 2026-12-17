import { assert } from "../lib/assert.mjs";
import { MARK } from "../lib/seed.mjs";
import {
  assertConversationShown,
  assertNoAlert,
  gotoSessions,
  selectStopped,
  visibleText,
} from "../lib/sessions.mjs";

export const id = "session-stopped-shows-conversation";
export const title =
  "Clicking a stopped session shows its saved conversation (layout saved by v0.102.0)";
export const stage = "seeded";

/// Expects the project open with the seeded history, as sessions-load leaves
/// it: the shell layout is the one v0.102.0 saved, which v0.103.0 migrates.
/// Selects sessions; resumes none. Leaves "Seeded finished" selected.
export async function run(driver, ctx) {
  const { seed } = ctx;
  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, seed.finished.name);
  await assertNoAlert(driver, "after selecting the session");

  // The project's threads sit in the right column: one row per session that
  // is not archived, the selected one among them.
  const inspector = await driver.byRole("complementary", /^Inspector/);
  const threads = await inspector.byRole("tab", "Threads");
  assert((await threads.attr("aria-selected")) === "true", "the right column is not on Threads");
  const threadText = (await visibleText(driver, inspector)).join("\n");
  for (const name of seed.listed) {
    assert(threadText.includes(name), `the Threads panel does not list "${name}"`);
  }

  // The conversation, without a click: what was asked and what was answered.
  await assertConversationShown(driver, main, seed.finished.name, {
    latest: [MARK.answerTwo],
    earlier: [MARK.promptOne],
  });

  // A session nothing was asked in says so, instead of showing the last one's.
  await selectStopped(driver, list, seed.inWorktree.name);
  await assertConversationShown(driver, main, seed.inWorktree.name, { latest: ["No turns yet"] });
  const text = (await visibleText(driver, main)).join("\n");
  assert(!text.includes(MARK.promptOne), "the worktree session shows another session's turns");
  assert(text.includes(seed.worktree.branch), "the worktree session does not show its branch bar");

  await selectStopped(driver, list, seed.finished.name);
}
