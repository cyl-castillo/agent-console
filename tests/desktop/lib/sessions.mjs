// What the session checks share: getting to the Sessions destination on the
// seeded project, reading the list, and reading what the centre really shows.

import { assert } from "./assert.mjs";
import { Key } from "./webdriver.mjs";
import { SHELL_KEY } from "./seed.mjs";

export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/// Runs in the page. The text under `arguments[0]` that a person can see:
/// each run of text whose box has a size and is what is painted at its own
/// centre. `innerText` is not enough here: it still returns the text of a
/// panel folded to zero height, which is exactly the state these checks are
/// about.
const VISIBLE_TEXT = `
  const root = arguments[0];
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.replace(/\\s+/g, " ").trim();
    if (!text) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest("[aria-hidden=true],[inert]")) continue;
    if (getComputedStyle(parent).visibility === "hidden") continue;
    range.selectNodeContents(node);
    const box = Array.from(range.getClientRects()).find((r) => r.width > 1 && r.height > 1);
    if (!box) continue;
    const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    // Clipped away (a parent folded to nothing) or covered: something else
    // is painted where this text would be.
    if (!at || !parent.contains(at)) continue;
    out.push(text);
  }
  return out;
`;

/// The runs of text visible under `element`, in document order.
export function visibleText(driver, element) {
  return driver.exec(VISIBLE_TEXT, element);
}

/// Opens the suite's project from the picker and waits for the shell.
export async function openProject(driver, ctx) {
  const recent = await driver.byRole("button", new RegExp(`^${escapeRe(ctx.projectName)}`), {
    timeoutMs: 30000,
  });
  await recent.click();
  return driver.byRole("navigation", "Destinations", { timeoutMs: 30000 });
}

/// Brings the Sessions destination up and returns its list pane and centre.
export async function gotoSessions(driver) {
  const rail = await driver.byRole("navigation", "Destinations");
  const button = await rail.byRole("button", /^Sessions( \(\d+\))?$/);
  await button.click();
  await driver.waitFor(async () => (await button.attr("aria-current")) === "page", {
    what: "Sessions to become the current destination",
  });
  // The list pane has no role or name of its own.
  const list = await driver.css('[data-testid="sessions-list"]');
  const main = await driver.byRole("main", null);
  return { rail, list, main };
}

/// The names of the session rows in the list pane, top to bottom. A row is a
/// button; its name element is read by test id because the button's
/// accessible name also carries the engine, the branch and the age.
export function rowNames(driver, list) {
  return driver.exec(
    `return Array.from(arguments[0].querySelectorAll('[data-session-row] [data-testid="session-name"]'))
       .map((n) => n.textContent.trim());`,
    list,
  );
}

/// The row of the session called `name`: exactly one, or the check fails.
export async function sessionRow(list, name) {
  const rows = await list.queryRole("button", new RegExp(escapeRe(name)));
  const exact = [];
  for (const row of rows) {
    const shown = await row.driver.exec(
      `const n = arguments[0].querySelector('[data-testid="session-name"]');
       return n ? n.textContent.trim() : null;`,
      row,
    );
    if (shown === name) exact.push(row);
  }
  assert(exact.length === 1, `${exact.length} rows are called "${name}" in the session list`);
  return exact[0];
}

/// An error toast is an alert. None may be up.
export async function assertNoAlert(driver, where) {
  const alerts = await driver.queryRole("alert", null);
  const texts = [];
  for (const a of alerts) texts.push((await a.text()).trim());
  const said = texts.filter(Boolean);
  assert(said.length === 0, `${where}: the application shows an error: ${said.join(" | ")}`);
}

/// Clicks a stopped session and returns what the centre shows for it. The
/// session is selected, never resumed: nothing is started.
export async function selectStopped(driver, list, name) {
  const row = await sessionRow(list, name);
  await row.click();
  await driver.waitFor(async () => (await row.attr("aria-current")) === "true", {
    what: `"${name}" to become the selected session`,
  });
  return row;
}

/// The saved conversation of a stopped session has to be on screen without
/// anyone asking for it: the Conversation tab selected and the turns shown.
/// `latest` are words of the last turn, readable at once (the conversation
/// opens at its end); `earlier` are words of older turns, readable after
/// scrolling the conversation back to its start.
export async function assertConversationShown(driver, main, name, { latest, earlier = [] }) {
  let tab;
  try {
    tab = await main.byRole("tab", "Conversation", { timeoutMs: 5000 });
  } catch {
    const seen = (await visibleText(driver, main)).join(" · ").slice(0, 400);
    throw new Error(
      `"${name}" is selected and the centre shows no Conversation tab. All it shows: ${seen || "(nothing)"}`,
    );
  }
  assert(
    (await tab.attr("aria-selected")) === "true",
    `"${name}": the Conversation tab is there but not the one selected`,
  );
  const readable = (marks, when) =>
    driver.waitFor(
      async () => {
        const text = (await visibleText(driver, main)).join("\n");
        return marks.every((m) => text.includes(m));
      },
      { what: `${marks.join(", ")} readable in the conversation of "${name}" ${when}` },
    );
  await readable(latest, "as it opens");
  if (earlier.length === 0) return;
  // A conversation tall enough shows every turn at once: nothing to scroll.
  const text = (await visibleText(driver, main)).join("\n");
  if (earlier.every((m) => text.includes(m))) return;
  // The turns are a virtual list in a scrolling box with no role or name.
  const scrolled = await driver.exec(
    `let el = arguments[0].querySelector('[data-testid="turn"]');
     while (el && el !== arguments[0] && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
     if (!el || el === arguments[0]) return false;
     el.scrollTop = 0;
     return true;`,
    main,
  );
  assert(scrolled, `"${name}": the conversation has nothing to scroll back through`);
  await readable(earlier, "after scrolling back to its start");
}

/// The terminal drawer (a region named Terminal) and whether it is open.
export async function drawer(driver) {
  const region = await driver.css('section[aria-label="Terminal"]');
  return { region, open: (await region.attr("data-open")) !== null };
}

/// Ctrl+` toggles the terminal drawer; waits for it to reach `open`.
export async function setDrawer(driver, open) {
  let now = await drawer(driver);
  if (now.open === open) return now.region;
  await driver.exec("document.activeElement && document.activeElement.blur()");
  await driver.press(Key.Control, "`");
  await driver.waitFor(async () => (await drawer(driver)).open === open, {
    what: `the terminal drawer to ${open ? "open" : "close"} on Ctrl+\``,
  });
  now = await drawer(driver);
  return now.region;
}

/// The lines of the terminal on screen under `region`. xterm draws its rows
/// under layers of its own, so "what is painted at this point" (visibleText)
/// does not see them: the rows are read from the one terminal that has a
/// size, and only while the region itself has one.
export function terminalLines(driver, region) {
  return driver.exec(
    `const box = arguments[0].getBoundingClientRect();
     if (box.width < 50 || box.height < 50) return [];
     const rows = Array.from(arguments[0].querySelectorAll(".xterm-rows")).find((r) => {
       const b = r.getBoundingClientRect();
       return b.width > 50 && b.height > 20 && b.top < box.bottom && b.bottom > box.top;
     });
     if (!rows) return [];
     // Only the rows inside the region: the rest is clipped away.
     return Array.from(rows.children)
       .filter((r) => {
         const b = r.getBoundingClientRect();
         return b.height > 0 && b.top >= box.top - 1 && b.bottom <= box.bottom + 1;
       })
       .map((r) => r.textContent.replace(/\u00a0/g, " ").trimEnd());`,
    region,
  );
}

/// The centre of Sessions shows something a person can read.
export async function assertCentreShowsSomething(driver, main, where) {
  const box = await driver.exec(
    "const r = arguments[0].getBoundingClientRect(); return { w: r.width, h: r.height };",
    main,
  );
  assert(box.w > 200 && box.h > 200, `${where}: the centre column is ${box.w}x${box.h} px`);
  const text = await visibleText(driver, main);
  assert(
    text.join("").length > 0,
    `${where}: the centre column is blank (${Math.round(box.w)}x${Math.round(box.h)} px of background, no text on screen)`,
  );
  return text;
}

/// Replaces the shell's saved layout (null removes it: a clean profile) and
/// reloads the page, so the application starts from it. The project has to be
/// opened again afterwards. What the page raised before the reload is kept
/// for the report, and the collector is put back on the new page.
export async function reloadWithShellState(driver, ctx, state) {
  ctx.carriedErrors.push(...(await ctx.watchErrors(driver)));
  await driver.exec(
    `if (arguments[1] === null) localStorage.removeItem(arguments[0]);
     else localStorage.setItem(arguments[0], arguments[1]);
     window.__desktopSuiteReloading = true;
     location.reload();`,
    SHELL_KEY,
    state === null ? null : JSON.stringify(state),
  );
  await driver.waitFor(
    () =>
      driver.exec("return !window.__desktopSuiteReloading && document.readyState === 'complete';"),
    { timeoutMs: 20000, what: "the page to load again" },
  );
  ctx.carriedErrors.push(...(await ctx.watchErrors(driver)));
  return driver.exec("return localStorage.getItem(arguments[0]);", SHELL_KEY);
}

/// Types one line into the terminal on screen under `region` and sends it:
/// real key events on the field xterm reads its input from.
export async function typeLine(driver, region, text) {
  const input = await region.driver.exec(
    `return Array.from(arguments[0].querySelectorAll(".xterm-helper-textarea")).find((t) => {
       const x = t.closest(".xterm");
       return x && x.getBoundingClientRect().height > 20;
     }) || null;`,
    region,
  );
  assert(input, "no terminal on screen to type into");
  await input.focus();
  if (text) await input.type(text);
  await driver.press(Key.Enter);
}

/// The box of an element, in CSS pixels.
export function box(driver, element) {
  return driver.exec(
    `const r = arguments[0].getBoundingClientRect();
     return { top: r.top, bottom: r.bottom, width: r.width, height: r.height };`,
    element,
  );
}

/// What the shell's layout holds right now, as saved (localStorage).
export async function savedShell(driver) {
  const raw = await driver.exec("return localStorage.getItem(arguments[0]);", SHELL_KEY);
  return raw ? JSON.parse(raw) : null;
}

/// Whether a person can read `words` under `element`: the words are in its
/// text, and both ends of where they are drawn are painted by `element`
/// (not cut away by a box that clips its overflow, not covered). Returns
/// `{ present, readable }`.
export function legible(driver, element, words) {
  return driver.exec(
    `const [root, words] = arguments;
     const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
     for (let node = walker.nextNode(); node; node = walker.nextNode()) {
       const at = node.nodeValue.indexOf(words);
       if (at < 0) continue;
       const range = document.createRange();
       range.setStart(node, at);
       range.setEnd(node, at + words.length);
       const r = range.getBoundingClientRect();
       if (r.width < 1 || r.height < 1) return { present: true, readable: false };
       const y = r.top + r.height / 2;
       const painted = (x) => {
         const hit = document.elementFromPoint(x, y);
         return Boolean(hit) && node.parentElement.contains(hit);
       };
       return { present: true, readable: painted(r.left + 1) && painted(r.right - 1) };
     }
     return { present: false, readable: false };`,
    element,
    words,
  );
}

/// Runs in the page. What paints the box of `arguments[0]`: the widths of
/// its border, whether the border and the fill have any opacity, and where
/// it is. A colour is "clear" when its alpha is 0.
const PAINT = `
  const clear = (c) => c === "transparent" || /,\\s*0\\)$/.test(c) || /\\/\\s*0\\)$/.test(c);
  const one = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const widths = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth]
      .map((w) => parseFloat(w) || 0);
    const colours = [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor];
    return {
      name: (el.getAttribute("aria-label") || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 60),
      border: widths.some((w, i) => w > 0 && !clear(colours[i])),
      fill: !clear(s.backgroundColor),
      background: s.backgroundColor,
      colour: s.color,
      opacity: Number(s.opacity),
      current: el.getAttribute("aria-current") === "true" || el.getAttribute("aria-selected") === "true",
      left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
    };
  };
`;

/// How one element is painted (see PAINT).
export function paint(driver, element) {
  return driver.exec(`${PAINT} return one(arguments[0]);`, element);
}

/// How every visible element matching `selector` under `root` is painted.
export function paintAll(driver, root, selector) {
  return driver.exec(
    `${PAINT}
     return Array.from(arguments[0].querySelectorAll(arguments[1]))
       .filter((el) => el.getClientRects().length > 0 && !el.closest("[aria-hidden=true],[inert]"))
       .map(one);`,
    root,
    selector,
  );
}

/// Parks the mouse where nothing answers to it: the top left corner of the
/// page's body, plus one pixel.
export async function parkPointer(driver) {
  await driver.call("POST", "/actions", {
    actions: [
      {
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: 1, y: 1 }],
      },
    ],
  });
}

/// Switches the theme with its button and returns the theme it left, so the
/// caller can come back.
export async function toggleTheme(driver) {
  const before = await driver.exec("return document.documentElement.dataset.theme");
  const other = before === "dark" ? "light" : "dark";
  await (await driver.byRole("button", `Switch to ${other} theme`)).click();
  await driver.waitFor(
    async () => (await driver.exec("return document.documentElement.dataset.theme")) === other,
    { what: `the theme to become ${other}` },
  );
  return before;
}

/// Whether the terminal under `region` shows `words` in what was printed
/// since the session was last resumed: on a line under the last
/// "── resumed ──" divider. A session resumed before has the same words in
/// its replayed scrollback, above the divider, and those do not count.
export async function shownSinceResume(driver, region, words) {
  const rows = await terminalLines(driver, region);
  const divider = rows.findLastIndex((line) => line.includes("── resumed ──"));
  return rows.slice(divider + 1).some((line) => line.includes(words));
}

/// Waits out the application's own transitions (a popover fading in, the
/// theme's colours changing) before a screenshot, so the picture is of the
/// state and not of a frame on the way to it. Nothing is judged on it.
export const settle = (ms = 450) => new Promise((resolve) => setTimeout(resolve, ms));
