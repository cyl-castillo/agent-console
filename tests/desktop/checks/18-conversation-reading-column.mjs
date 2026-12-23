import { assert } from "../lib/assert.mjs";
import { MARK } from "../lib/seed.mjs";
import {
  assertConversationShown,
  assertNoAlert,
  gotoSessions,
  paint,
  paintAll,
  parkPointer,
  selectStopped,
  settle,
  toggleTheme,
} from "../lib/sessions.mjs";
import { Key } from "../lib/webdriver.mjs";

export const id = "conversation-reading-column";
export const title =
  "On a wide window the conversation and the composer are one centred column, a turn's actions show on hover, on keyboard focus and while their menu is open, and the tab strips have no boxes, in both themes";
export const stage = "seeded";

/// 52rem at the 16 px root the application sets.
const COLUMN_REM = 52;
const WIDE = { width: 1900, height: 1000 };

const round = (n) => Math.round(n * 10) / 10;

/// Where the turns, the composer and the centre are, in CSS pixels.
const GEOMETRY = `
  const main = arguments[0];
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  };
  const turns = Array.from(main.querySelectorAll('[data-testid="turn"]'))
    .filter((t) => t.getClientRects().length > 0);
  const field = Array.from(main.querySelectorAll("textarea,[contenteditable=true],input[type=text]"))
    .find((f) => f.getClientRects().length > 0);
  let composer = field || null;
  while (composer && composer !== main && !/max-w-\\[52rem\\]/.test(composer.className || "")) {
    composer = composer.parentElement;
  }
  const terminal = document.querySelector('section[aria-label="Terminal"]');
  return {
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    main: box(main),
    turns: turns.map(box),
    composer: composer && composer !== main ? box(composer) : null,
    hasField: Boolean(field),
    terminal: terminal && terminal.getClientRects().length ? box(terminal) : null,
  };
`;

/// No tab is drawn as a card, and the selected one is told apart from the
/// others by something a person sees: its colour, or a mark under it.
async function assertTabsFlat(driver, theme) {
  const body = await driver.css("body");
  const tabs = await paintAll(driver, body, '[role="tab"]');
  assert(tabs.length > 0, `${theme}: no tab on screen`);
  const boxed = tabs.filter((t) => t.border || t.fill);
  assert(
    boxed.length === 0,
    `${theme}: ${boxed.length} of ${tabs.length} tabs are painted as cards: ${boxed.map((t) => `${t.name} (${t.background})`).join(" | ")}`,
  );
  const marks = await driver.exec(
    `return Array.from(document.querySelectorAll('[role="tablist"]'))
       .filter((l) => l.getClientRects().length > 0)
       .map((l) => {
         const tabs = Array.from(l.querySelectorAll('[role="tab"]'));
         const on = tabs.find((t) => t.getAttribute("aria-selected") === "true");
         const off = tabs.find((t) => t.getAttribute("aria-selected") !== "true");
         const look = (t) => {
           if (!t) return null;
           const s = getComputedStyle(t);
           const after = getComputedStyle(t, "::after");
           const inner = Array.from(t.querySelectorAll("*")).map((c) => getComputedStyle(c).backgroundColor);
           return [s.color, s.fontWeight, s.boxShadow, after.backgroundColor, after.content, inner.join(";")].join("|");
         };
         return {
           list: l.getAttribute("aria-label") || "",
           tabs: tabs.length,
           selected: on ? on.textContent.trim() : null,
           differs: on && off ? look(on) !== look(off) : null,
         };
       });`,
  );
  for (const m of marks) {
    assert(m.selected !== null, `${theme}: the tab strip "${m.list}" has no selected tab`);
    assert(
      m.differs !== false,
      `${theme}: in the tab strip "${m.list}" the selected tab "${m.selected}" looks the same as the others`,
    );
  }
  return { tabs: tabs.length, strips: marks.length };
}

/// Expects the project open with the seeded history and no session live.
/// Enlarges the window and leaves it large; leaves "Seeded finished" selected.
export async function run(driver, ctx) {
  const { seed } = ctx;
  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, seed.finished.name);
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });
  await parkPointer(driver);

  // --- A wide window: the thread does not run the whole width of the centre.
  const got = await driver.resizeWindow(WIDE.width, WIDE.height);
  ctx.note(`window asked for ${WIDE.width}x${WIDE.height}, got ${got.width}x${got.height}`);
  const g = await driver.waitFor(
    async () => {
      const now = await driver.exec(GEOMETRY, main);
      return now.turns.length > 0 ? now : null;
    },
    { what: "a turn of the conversation on screen" },
  );
  const column = COLUMN_REM * g.rem;
  ctx.note(
    `centre ${round(g.main.width)} px wide, column limit ${round(column)} px, turns ${g.turns.map((t) => round(t.width)).join("/")} px, composer ${g.composer ? round(g.composer.width) : "not found"} px`,
  );
  assert(
    g.main.width > column + 80,
    `the centre is ${round(g.main.width)} px wide: not wider than the ${round(column)} px column, so this window cannot show whether the thread is a column (window ${got.width}x${got.height})`,
  );
  for (const t of g.turns) {
    assert(
      t.width <= column + 1,
      `a turn is ${round(t.width)} px wide on a ${round(g.main.width)} px centre: wider than the ${round(column)} px reading column`,
    );
    const [gapLeft, gapRight] = [t.left - g.main.left, g.main.right - t.right];
    assert(
      Math.abs(gapLeft - gapRight) <= 16,
      `a turn is not centred: ${round(gapLeft)} px to its left, ${round(gapRight)} px to its right`,
    );
  }
  assert(g.hasField, "the centre shows no field to write in");
  assert(g.composer, "the composer is not inside a 52rem column");
  assert(
    Math.abs(g.composer.left - g.turns[0].left) <= 2 &&
      Math.abs(g.composer.right - g.turns[0].right) <= 2,
    `the composer (${round(g.composer.left)}–${round(g.composer.right)}) and the thread (${round(g.turns[0].left)}–${round(g.turns[0].right)}) are not one column`,
  );
  if (g.terminal) {
    assert(
      g.terminal.width >= g.main.width - 2,
      `the terminal (${round(g.terminal.width)} px) does not keep the full width of the centre (${round(g.main.width)} px)`,
    );
  } else {
    ctx.note(
      "the terminal drawer is not on screen for this stopped session: its width was not judged",
    );
  }
  await ctx.shot("wide");

  // --- A turn's actions: at hand, not on show.
  // The last turn that has ended. approval-records-model leaves one open
  // ("Working…") on this session, and a turn in progress has no header yet.
  const turn = await driver.exec(
    `return Array.from(arguments[0].querySelectorAll('[data-testid="turn"]'))
       .filter((t) => t.getClientRects().length > 0 && t.querySelector('[data-testid="turn-menu"]'))
       .at(-1) ?? null;`,
    main,
  );
  assert(turn, "no finished turn with its actions is on screen");
  const more = await turn.byRole("button", "More actions for this turn");
  const actions = await driver.exec("return arguments[0].closest('span.ml-auto');", more);
  assert(actions, 'the "…" of a turn is not in the actions group the check knows');
  const opacity = async () => (await paint(driver, actions)).opacity;
  await driver.exec("document.activeElement && document.activeElement.blur()");
  await parkPointer(driver);
  await driver.waitFor(async () => (await opacity()) === 0, {
    what: "Copy and … to be hidden with the pointer away and no focus in them",
  });
  await driver.hover(turn);
  await driver.waitFor(async () => (await opacity()) === 1, {
    what: "Copy and … to appear with the pointer over the turn",
  });
  assert(
    (await turn.queryRole("button", "Copy summary")).length === 1,
    "Copy is not among the actions shown on hover",
  );
  await ctx.shot("turn-hover");
  await parkPointer(driver);
  await driver.waitFor(async () => (await opacity()) === 0, {
    what: "the actions to go away with the pointer",
  });
  // Keyboard: Tab into the turn's "…" from the element before it.
  await more.focus();
  await driver.waitFor(async () => (await opacity()) === 1, {
    what: "the actions to appear with keyboard focus on …",
  });
  // Open the menu and take the pointer away: it stays.
  await driver.press(Key.Enter);
  const menu = await driver.byRole("menu", null);
  await parkPointer(driver);
  assert((await opacity()) === 1, "the actions went away while their menu was open");
  await ctx.shot("turn-menu-open");
  await driver.press(Key.Escape);
  await driver.gone("menu", null);
  void menu;
  await driver.exec("document.activeElement && document.activeElement.blur()");

  // --- Tab strips, centre and right column: no boxes, the active one marked.
  const theme = await driver.exec("return document.documentElement.dataset.theme");
  const first = await assertTabsFlat(driver, theme);
  ctx.note(`${theme} theme: ${first.tabs} tabs in ${first.strips} strips, none boxed`);

  // --- The other theme.
  const back = await toggleTheme(driver);
  const otherTheme = await driver.exec("return document.documentElement.dataset.theme");
  try {
    const second = await assertTabsFlat(driver, otherTheme);
    ctx.note(`${otherTheme} theme: ${second.tabs} tabs in ${second.strips} strips, none boxed`);
    const again = await driver.exec(GEOMETRY, main);
    assert(
      again.turns.every((t) => t.width <= column + 1),
      `${otherTheme}: a turn is wider than the reading column`,
    );
    await settle();
    await ctx.shot(`wide-${otherTheme}`);
  } finally {
    if ((await driver.exec("return document.documentElement.dataset.theme")) !== back) {
      await toggleTheme(driver);
    }
  }
  await assertNoAlert(driver, "after the conversation check");
}
