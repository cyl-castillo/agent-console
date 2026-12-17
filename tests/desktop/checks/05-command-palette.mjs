import { Key } from "../lib/webdriver.mjs";
import { assert } from "../lib/assert.mjs";

export const id = "command-palette";
export const title = "The command palette opens with Ctrl+P, filters, and closes with Escape";

/// The palette's rows have no role or name today (a gap worth closing in the
/// app), so they are read by class; the field is found by its placeholder.
const LABELS = `return Array.from(document.querySelectorAll(".palette-label")).map((n) => n.textContent.trim());`;
const EMPTY = `return Array.from(document.querySelectorAll(".palette-empty")).map((n) => n.textContent.trim());`;

const anyPaletteField =
  /^(Search files & actions|Type an action|Search open sessions|Search branches)/;

export async function run(driver) {
  assert(
    (await driver.queryRole("textbox", anyPaletteField)).length === 0,
    "the palette is open before its shortcut was pressed",
  );
  const themeBefore = await driver.exec("return document.documentElement.dataset.theme");

  // From the page itself, not from a field: the shortcut is global.
  await driver.exec("document.activeElement && document.activeElement.blur()");
  await driver.press(Key.Control, "p");
  const field = await driver.byRole("textbox", /^Search files & actions/);
  await driver.waitFor(() => driver.exec("return document.activeElement === arguments[0]", field), {
    what: "the palette field to take focus",
  });

  await field.type(">");
  const all = await driver.waitFor(
    async () => {
      const labels = await driver.exec(LABELS);
      return labels.length >= 5 ? labels : null;
    },
    { what: "the action list" },
  );
  assert(all.includes("Toggle Theme"), `"Toggle Theme" is not among the ${all.length} actions`);

  await field.type("toggle theme");
  const filtered = await driver.waitFor(
    async () => {
      const labels = await driver.exec(LABELS);
      return labels.length < all.length ? labels : null;
    },
    { what: "the list to narrow" },
  );
  assert(filtered.length > 0, 'typing "toggle theme" left no result');
  assert(filtered[0] === "Toggle Theme", `first result is "${filtered[0]}", not "Toggle Theme"`);

  await field.type(Key.Backspace.repeat("toggle theme".length) + "zzqqxxjjkk");
  await driver.waitFor(async () => (await driver.exec(EMPTY)).includes("No matches"), {
    what: '"No matches" for a query nothing answers to',
  });
  assert((await driver.exec(LABELS)).length === 0, 'rows are listed next to "No matches"');

  await field.type(Key.Escape);
  await driver.gone("textbox", anyPaletteField);
  // Nothing was run: filtering and Escape must not execute the selected row.
  const themeAfter = await driver.exec("return document.documentElement.dataset.theme");
  assert(themeAfter === themeBefore, "closing the palette with Escape toggled the theme");
}
