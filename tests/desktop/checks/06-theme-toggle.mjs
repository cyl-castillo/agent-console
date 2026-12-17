import { assert } from "../lib/assert.mjs";

export const id = "theme-toggle";
export const title = "The theme button switches light and dark, and back";

const STATE = `
  return {
    theme: document.documentElement.dataset.theme,
    stored: localStorage.getItem("agent-console:theme"),
    background: getComputedStyle(document.body).backgroundColor,
    foreground: getComputedStyle(document.body).color,
  };
`;
const other = (theme) => (theme === "dark" ? "light" : "dark");
const buttonName = (theme) => `Switch to ${other(theme)} theme`;

/// Not only the attribute: the colours the page is painted with must change,
/// or the toggle flipped a flag that no stylesheet follows.
export async function run(driver) {
  const before = await driver.exec(STATE);
  assert(["dark", "light"].includes(before.theme), `unknown theme "${before.theme}"`);

  await (await driver.byRole("button", buttonName(before.theme))).click();
  const after = await driver.waitFor(
    async () => {
      const s = await driver.exec(STATE);
      return s.theme === other(before.theme) ? s : null;
    },
    { what: `the theme to become ${other(before.theme)}` },
  );
  assert(after.stored === after.theme, `the choice was not saved (stored: ${after.stored})`);
  assert(
    after.background !== before.background,
    `the background stayed ${after.background} in the ${after.theme} theme`,
  );
  assert(
    after.foreground !== before.foreground,
    `the text colour stayed ${after.foreground} in the ${after.theme} theme`,
  );

  // The button now offers the way back; take it.
  await (await driver.byRole("button", buttonName(after.theme))).click();
  const restored = await driver.waitFor(
    async () => {
      const s = await driver.exec(STATE);
      return s.theme === before.theme ? s : null;
    },
    { what: `the theme to return to ${before.theme}` },
  );
  assert(
    restored.background === before.background,
    `back in ${before.theme}, the background is ${restored.background}, not ${before.background}`,
  );
}
