import { assert } from "../lib/assert.mjs";
import {
  assertCentreShowsSomething,
  drawer,
  gotoSessions,
  selectStopped,
  setDrawer,
} from "../lib/sessions.mjs";

export const id = "center-never-blank";
export const title =
  "Hiding the terminal drawer with Ctrl+` never leaves the centre of Sessions blank";
export const stage = "seeded";

/// Expects the project open with a stopped session to select, on the default
/// layout (console first: the chat folded). Hides the terminal drawer the
/// way a person does and puts it back.
export async function run(driver, ctx) {
  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, ctx.seed.finished.name);
  assert((await drawer(driver)).open, "the terminal drawer is closed before the check starts");
  await assertCentreShowsSomething(driver, main, "stopped session, drawer open");

  await setDrawer(driver, false);
  await ctx.shot("drawer-hidden");
  try {
    await assertCentreShowsSomething(driver, main, "stopped session, drawer hidden with Ctrl+`");
  } finally {
    await setDrawer(driver, true);
  }
}
