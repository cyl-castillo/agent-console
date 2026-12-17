import { assert } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertConversationShown,
  assertNoAlert,
  gotoSessions,
  selectStopped,
} from "../lib/sessions.mjs";
import { MARK } from "../lib/seed.mjs";
import { Key } from "../lib/webdriver.mjs";

export const id = "composer-one-line";
export const title =
  "The composer is one line beside its actions, grows with the prompt, and offers the microphone without turning voice on";
export const stage = "seeded";

/// Where an element is on screen and whether a click at its centre reaches it.
const BOX = `
  const r = arguments[0].getBoundingClientRect();
  const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height,
    reachable: !!at && arguments[0].contains(at),
    viewport: window.innerWidth,
  };
`;

/// Expects the seeded project open, any session selected, live or stopped.
/// Selects a stopped session and writes in its composer; sends nothing, starts
/// nothing, never presses the microphone (voice would download its model and
/// open a real microphone). Leaves the prompt empty.
export async function run(driver, ctx) {
  const { seed } = ctx;
  const { list, main } = await gotoSessions(driver);
  // With a live session in the list (the ones before this leave one) the
  // Stopped group is folded: open it, as a person looking for the session would.
  // By test id: the header's name starts with its glyph and ends with a count.
  const stopped = await driver.css('[data-testid="sessions-stopped-toggle"]');
  if ((await stopped.attr("aria-expanded")) !== "true") {
    await stopped.click();
    await driver.waitFor(async () => (await stopped.attr("aria-expanded")) === "true", {
      what: "the Stopped group to unfold",
    });
  }
  await selectStopped(driver, list, seed.finished.name);
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });
  const before = (await agentProcesses(ctx.root)).length;

  const prompt = await main.byRole("textbox", "Prompt for the agent");
  const send = await main.byRole("button", /^Send/);
  const queue = await main.byRole("button", "Queue for later");
  // Voice is off on a new install: the microphone says so and waits.
  const mic = await main.byRole("button", "Turn on voice");
  const box = (el) => driver.exec(BOX, el);

  // Empty: one line tall, the actions on that same line, all on screen.
  const empty = await box(prompt);
  assert(
    empty.height <= 44,
    `the empty prompt is ${Math.round(empty.height)} px tall, not one line`,
  );
  for (const [name, el] of [
    ["Send", send],
    ["Queue", queue],
    ["the microphone", mic],
  ]) {
    const b = await box(el);
    assert(b.left >= empty.right - 1, `${name} is not to the right of the prompt`);
    assert(
      b.top < empty.bottom && b.bottom > empty.top,
      `${name} is not on the prompt's line (prompt ${Math.round(empty.top)}..${Math.round(empty.bottom)}, it ${Math.round(b.top)}..${Math.round(b.bottom)})`,
    );
    assert(b.right <= b.viewport, `${name} runs off the window`);
    // Send and Queue are disabled while the prompt is empty: nothing to hit.
    if (el === mic) assert(b.reachable, `${name} is covered by something else`);
  }

  // Three lines (Shift+Enter adds a line; Enter alone would send): taller.
  await prompt.click();
  await prompt.type("first line");
  await driver.press(Key.Shift, Key.Enter);
  await prompt.type("second line");
  await driver.press(Key.Shift, Key.Enter);
  await prompt.type("third line");
  await driver.waitFor(async () => (await box(prompt)).height >= empty.height + 30, {
    what: "the prompt to grow with three lines of text",
  });
  await ctx.shot("three-lines");
  const grown = await box(prompt);
  const sendGrown = await box(send);
  assert(sendGrown.reachable, "Send is covered once the prompt has text");
  assert(
    Math.abs(sendGrown.bottom - grown.bottom) <= 8,
    "Send does not stay at the bottom of the grown prompt",
  );

  // Forty lines stop at the cap instead of pushing the conversation out.
  for (let i = 0; i < 37; i++) {
    await driver.press(Key.Shift, Key.Enter);
  }
  await driver.waitFor(async () => (await box(prompt)).height > grown.height, {
    what: "the prompt to keep growing",
  });
  const capped = await box(prompt);
  assert(capped.height <= 200, `the prompt grew to ${Math.round(capped.height)} px, past its cap`);
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });

  // Emptied: one line again.
  await driver.press(Key.Control, "a");
  await driver.press(Key.Backspace);
  await driver.waitFor(async () => Math.abs((await box(prompt)).height - empty.height) <= 1, {
    what: "the emptied prompt to go back to one line",
  });

  // Writing sent nothing and started nothing; voice was never switched on.
  assert(
    (await agentProcesses(ctx.root)).length === before,
    "writing in the composer started an agent process",
  );
  await main.byRole("button", "Turn on voice");
  await assertNoAlert(driver, "after writing in the composer");
}
