import { Key } from "../lib/webdriver.mjs";
import { assert, assertCentreNotBlank } from "../lib/assert.mjs";

export const id = "rail-destinations";
export const title = "Every rail destination opens, by click and by keyboard, with its own content";

const WORK_PANELS = [
  "Jobs",
  "Room",
  "Schedule",
  "Watch",
  "Worktrees",
  "Jira queue",
  "Agenda",
  "Teams",
  "Notes",
  "Assistant",
];
const PROOF_PANELS = ["Turns", "Ledger"];
const SETTINGS_PANELS = [
  "Permissions",
  "Vault",
  "Skills",
  "Advisor",
  "Learning",
  "Context",
  "Plugins",
  "MCP servers",
  "Export / import",
  "Feedback",
];

const railButton = (rail, label) => rail.byRole("button", new RegExp(`^${label}( \\(\\d+\\))?$`));

/// Activates a destination and waits for the rail to mark it current.
async function open(driver, rail, label, how) {
  const button = await railButton(rail, label);
  if (how === "keyboard") {
    await button.focus();
    await driver.press(Key.Enter);
  } else {
    await button.click();
  }
  await driver.waitFor(async () => (await button.attr("aria-current")) === "page", {
    what: `${label} to become the current destination (${how})`,
  });
}

/// Work, Proof and Settings show one panel: a labelled region whose header
/// repeats the label. Returns the panel's name.
async function panel(driver, where, allowed) {
  const main = await assertCentreNotBlank(driver, where);
  const regions = await main.queryRole("region", null);
  assert(regions.length > 0, `${where}: no labelled panel in the centre column`);
  const name = await regions[0].attr("aria-label");
  assert(allowed.includes(name), `${where}: unexpected panel "${name}"`);
  const text = await regions[0].text();
  assert(text.trim().startsWith(name), `${where}: panel "${name}" has no header`);
  assert(text.trim().length > name.length, `${where}: panel "${name}" is empty under its header`);
  return name;
}

/// Sessions: the list pane with its filter, and the centre showing either the
/// conversation views or, while the chat is folded away, the terminal with
/// the button that brings the chat back.
async function sessionsContent(driver, main) {
  await driver.byRole("textbox", "Filter sessions");
  await driver.waitFor(
    async () =>
      (await main.queryRole("tablist", "Session views")).length > 0 ||
      (await main.queryRole("button", /^Show chat/)).length > 0,
    { what: "the session views or the terminal with its Show chat button" },
  );
}

export async function run(driver) {
  const rail = await driver.byRole("navigation", "Destinations");

  await open(driver, rail, "Sessions", "click");
  const main = await assertCentreNotBlank(driver, "Sessions");
  await sessionsContent(driver, main);

  await open(driver, rail, "Proof", "click");
  await panel(driver, "Proof", PROOF_PANELS);

  await open(driver, rail, "Settings", "click");
  await panel(driver, "Settings", SETTINGS_PANELS);

  await open(driver, rail, "Inbox", "click");
  await driver.byRole("heading", "Inbox");
  await assertCentreNotBlank(driver, "Inbox");

  // The same buttons from the keyboard.
  await open(driver, rail, "Proof", "keyboard");
  await panel(driver, "Proof (keyboard)", PROOF_PANELS);
  await open(driver, rail, "Sessions", "keyboard");
  await sessionsContent(driver, main);

  // Work is offered only while one of its modules is on. Switch Notes on in
  // Settings → Modules and the destination must appear and open.
  assert(
    (await rail.queryRole("button", /^Work( \(\d+\))?$/)).length === 0,
    "Work is in the rail on a new install, before any of its modules is on",
  );
  await open(driver, rail, "Settings", "click");
  await (await driver.byRole("button", /^Modules…/)).click();
  const modules = await driver.byRole("dialog", "Modules");
  const notes = await modules.byRole("switch", "Notes module");
  assert((await notes.attr("aria-checked")) === "false", "the Notes module is on in a new install");
  await notes.click();
  await driver.waitFor(async () => (await notes.attr("aria-checked")) === "true", {
    what: "the Notes module to switch on",
  });
  await (await modules.byRole("button", "Close")).click();
  await driver.gone("dialog", "Modules");

  await open(driver, rail, "Work", "click");
  const shown = await panel(driver, "Work", WORK_PANELS);
  assert(shown === "Notes", `Work opened "${shown}", not the one module that is on (Notes)`);
}
