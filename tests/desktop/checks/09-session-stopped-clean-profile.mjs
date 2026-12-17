import { assert } from "../lib/assert.mjs";
import { MARK } from "../lib/seed.mjs";
import {
  assertConversationShown,
  gotoSessions,
  openProject,
  reloadWithShellState,
  selectStopped,
} from "../lib/sessions.mjs";

export const id = "session-stopped-clean-profile";
export const title = "Clicking a stopped session shows its saved conversation (no saved layout)";
export const stage = "seeded";

/// The same question as session-stopped-shows-conversation for a person who
/// has a history and no saved layout (a new profile, or cleared storage):
/// the layout is removed and the page loaded again. Leaves the project open
/// on Sessions with "Seeded finished" selected.
export async function run(driver, ctx) {
  const left = await reloadWithShellState(driver, ctx, null);
  assert(left === null, `the saved layout is still there after removing it: ${left}`);
  await openProject(driver, ctx);
  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, ctx.seed.finished.name);
  await assertConversationShown(driver, main, ctx.seed.finished.name, {
    latest: [MARK.answerTwo],
    earlier: [MARK.promptOne],
  });
}
