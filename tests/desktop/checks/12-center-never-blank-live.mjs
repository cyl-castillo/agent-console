import { assert } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertCentreShowsSomething,
  assertNoAlert,
  gotoSessions,
  setDrawer,
  terminalLines,
} from "../lib/sessions.mjs";
import { Key } from "../lib/webdriver.mjs";

export const id = "center-never-blank-live";
export const title =
  "With a live session, hiding the terminal drawer with Ctrl+` does not leave the centre blank";
export const stage = "seeded";

const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";
const BYE = "DESKTOP-SUITE-STUB-CLAUDE bye";

/// Expects what session-new-stub leaves: its session selected and live, the
/// simulated claude waiting, the chat folded (console first). Ends the
/// simulated claude; the session's shell stays.
export async function run(driver, ctx) {
  const { main } = await gotoSessions(driver);
  const terminal = await driver.css('section[aria-label="Terminal"]');
  const running = await agentProcesses(ctx.root);
  assert(
    running.length === 1 && (await terminalLines(driver, terminal)).includes(READY),
    "no live session to check: session-new-stub did not leave its simulated claude running",
  );
  assert(
    (await main.queryRole("tab", "Conversation")).length === 0,
    "the chat is not folded: this check is about the terminal alone in the centre",
  );

  await setDrawer(driver, false);
  await ctx.shot("drawer-hidden");
  try {
    await assertCentreShowsSomething(driver, main, "live session, drawer hidden with Ctrl+`");
  } finally {
    await setDrawer(driver, true);
    // One line on its input and the simulated claude ends by itself.
    await (await driver.css('section[aria-label="Terminal"] .xterm-helper-textarea')).focus();
    await driver.press(Key.Enter);
    await driver.waitFor(async () => (await terminalLines(driver, terminal)).includes(BYE), {
      timeoutMs: 15000,
      what: `"${BYE}" in the terminal`,
    });
    await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
      what: "the simulated claude to exit",
    });
  }
  await assertNoAlert(driver, "after the session ran");
}
