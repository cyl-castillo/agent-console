import { join } from "node:path";

import { assert } from "../lib/assert.mjs";
import { environOf, fireHook, installedHook } from "../lib/hooks.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertNoAlert,
  gotoSessions,
  legible,
  paint,
  paintAll,
  parkPointer,
  rowNames,
  selectStopped,
  sessionRow,
  settle,
  shownSinceResume,
  toggleTheme,
  typeLine,
  visibleText,
} from "../lib/sessions.mjs";
import { Key } from "../lib/webdriver.mjs";

export const id = "sidebar-rows";
export const title =
  "The sidebar's rows are rows, not cards: no box around a session or a list row in either theme, the row menu shows on hover without moving the name, F2 renames, Stopped folds";
export const stage = "seeded";

/// The list rows built on the Row primitive, by the classes it sets itself.
/// The project name at the head of the sidebar carries the same classes and
/// is not a row: it is the header of the column, with a rule under it.
const ROW = 'button.w-full.text-left.items-center:not([data-testid="project-switcher"])';
const RENAMED = "Seeded codex renamed";

const round = (n) => Math.round(n * 10) / 10;

/// Opens the Stopped group when it is folded (it folds while a session is
/// live) and returns its header.
async function unfoldStopped(driver, list) {
  const header = await list.byRole("button", /Stopped\s*\d+/);
  if ((await header.attr("aria-expanded")) !== "true") {
    await header.click();
    await driver.waitFor(async () => (await header.attr("aria-expanded")) === "true", {
      what: "Stopped to unfold",
    });
  }
  return header;
}

/// No session row is drawn as a card: neither the row's button nor the strip
/// around it has a border, and only the selected one and the one under the
/// pointer have a fill.
async function assertSessionRowsFlat(driver, list, theme) {
  const buttons = await paintAll(driver, list, "[data-session-row]");
  assert(buttons.length > 0, `${theme}: no session row on screen`);
  const boxed = buttons.filter((b) => b.border || b.fill);
  assert(
    boxed.length === 0,
    `${theme}: ${boxed.length} session rows are painted as cards (border or fill on the button): ${boxed.map((b) => b.name).join(" | ")}`,
  );
  // The strip around each row: only the selected session's is filled.
  const strips = await driver.exec(
    `const clear = (c) => c === "transparent" || /,\\s*0\\)$/.test(c) || /\\/\\s*0\\)$/.test(c);
     return Array.from(arguments[0].querySelectorAll("[data-session-row]"))
       .filter((b) => b.getClientRects().length > 0)
       .map((b) => {
         const s = getComputedStyle(b.parentElement);
         return {
           name: b.querySelector('[data-testid="session-name"]')?.textContent.trim() ?? "",
           selected: b.getAttribute("aria-current") === "true",
           border: (parseFloat(s.borderTopWidth) || 0) > 0 && !clear(s.borderTopColor),
           fill: !clear(s.backgroundColor),
         };
       });`,
    list,
  );
  const wrong = strips.filter((s) => s.border || (s.fill && !s.selected));
  assert(
    wrong.length === 0,
    `${theme}: ${wrong.length} session rows that are not selected have a border or a fill: ${wrong.map((w) => w.name).join(" | ")}`,
  );
  const unmarked = strips.filter((s) => s.selected && !s.fill);
  assert(
    unmarked.length === 0,
    `${theme}: the selected session "${unmarked[0]?.name}" has no fill to tell it apart`,
  );
  return buttons.length;
}

/// The Row-built rows on screen right now (every list of the shell uses the
/// primitive): none has a border, and none but the selected has a fill.
async function assertListRowsFlat(driver, where) {
  const body = await driver.css("body");
  const rows = await paintAll(driver, body, ROW);
  const boxed = rows.filter((r) => r.border || (r.fill && !r.current));
  assert(
    boxed.length === 0,
    `${where}: ${boxed.length} of ${rows.length} list rows are painted as cards: ${boxed
      .slice(0, 6)
      .map((r) => `${r.name} (${r.background})`)
      .join(" | ")}`,
  );
  return rows;
}

/// Expects the project open with the seeded history. Renames one session and
/// names it back; leaves Sessions up with "Seeded finished" selected.
export async function run(driver, ctx) {
  const { seed } = ctx;
  const { rail, list } = await gotoSessions(driver);
  await parkPointer(driver);
  const stopped = await unfoldStopped(driver, list);
  await selectStopped(driver, list, seed.finished.name);
  await parkPointer(driver);
  const theme = await driver.exec("return document.documentElement.dataset.theme");

  // --- Rows are rows, not cards.
  const count = await assertSessionRowsFlat(driver, list, theme);
  ctx.note(`${count} session rows on screen in the ${theme} theme, none with a border or a fill`);

  // --- Two lines for a plain session; the name and the age share the first.
  const lines = async (name, within = list) =>
    driver.exec(
      `const row = arguments[0];
       const top = (sel) => {
         const el = row.querySelector(sel);
         return el && el.getClientRects().length ? el.getBoundingClientRect().top : null;
       };
       return {
         name: top('[data-testid="session-name"]'),
         where: top('[data-testid="session-where"]'),
         line: top('[data-testid="session-line"]'),
         height: row.getBoundingClientRect().height,
       };`,
      await sessionRow(within, name),
    );
  const plain = await lines("Seeded codex");
  assert(
    plain.where !== null && plain.where > plain.name + 4,
    `"Seeded codex": the engine is not on a second line under the name (${JSON.stringify(plain)})`,
  );
  if (plain.line !== null) {
    assert(
      Math.abs(plain.line - plain.where) < 4,
      `"Seeded codex": what the session is at is not on the engine's line (${JSON.stringify(plain)})`,
    );
  }
  const branchy = await lines("Seeded worktree");
  if (branchy.line !== null) {
    assert(
      branchy.line > branchy.where + 4,
      `"Seeded worktree": with a branch, the status does not take a third line (${JSON.stringify(branchy)})`,
    );
  }
  ctx.note(
    `row heights: plain ${round(plain.height)} px (status line ${plain.line === null ? "absent" : "on the engine's line"}), with a branch ${round(branchy.height)} px (status line ${branchy.line === null ? "absent" : "on a third line"})`,
  );
  // Nothing of the worktree row is cut: its name and its branch can be read.
  const wtRow = await sessionRow(list, "Seeded worktree");
  const nameShown = await legible(driver, wtRow, "Seeded worktree");
  assert(nameShown.readable, '"Seeded worktree": the name is cut off or covered');
  const branchShown = await legible(driver, wtRow, seed.worktree.branch);
  assert(
    branchShown.present && branchShown.readable,
    `"Seeded worktree": the branch ${seed.worktree.branch} is ${branchShown.present ? "cut off or covered" : "not in the row"}`,
  );

  // --- Hover: the "…" appears, and the name does not move.
  const target = await sessionRow(list, "Seeded codex");
  const nameBox = () =>
    driver.exec(
      `const r = arguments[0].querySelector('[data-testid="session-name"]').getBoundingClientRect();
       return { left: r.left, top: r.top, width: r.width };`,
      target,
    );
  const actions = await driver.exec(
    `return arguments[0].parentElement.querySelector('[data-testid="session-actions"]');`,
    target,
  );
  const before = await nameBox();
  assert(
    (await paint(driver, actions)).opacity === 0,
    'the "…" of a row that is neither selected nor under the pointer is on show',
  );
  await driver.hover(target);
  await driver.waitFor(async () => (await paint(driver, actions)).opacity === 1, {
    what: 'the "…" of the row under the pointer to appear',
  });
  const strip = await driver.exec("return arguments[0].parentElement;", target);
  assert(
    (await paint(driver, strip)).fill,
    "the row under the pointer is not marked (no hover fill)",
  );
  const during = await nameBox();
  assert(
    Math.abs(during.left - before.left) < 0.5 &&
      Math.abs(during.top - before.top) < 0.5 &&
      Math.abs(during.width - before.width) < 0.5,
    `hovering moved or resized the name: ${JSON.stringify(before)} -> ${JSON.stringify(during)}`,
  );
  await ctx.shot("hover");
  await parkPointer(driver);
  await driver.waitFor(async () => (await paint(driver, actions)).opacity === 0, {
    what: 'the "…" to go away with the pointer',
  });

  // --- F2 renames; Enter commits; the list shows the new name.
  await target.focus();
  await driver.press("\uE032"); // F2
  const field = await list.byRole("textbox", "Rename Seeded codex");
  await field.type(RENAMED + Key.Enter);
  await driver.waitFor(async () => (await rowNames(driver, list)).includes(RENAMED), {
    what: `the row to be called "${RENAMED}"`,
  });
  assert(
    !(await rowNames(driver, list)).includes("Seeded codex"),
    "the old name is still listed after the rename",
  );
  await ctx.shot("renamed");
  // Named back, so the checks after this one find the history they expect.
  const renamed = await sessionRow(list, RENAMED);
  await renamed.focus();
  await driver.press("\uE032");
  await (await list.byRole("textbox", `Rename ${RENAMED}`)).type("Seeded codex" + Key.Enter);
  await driver.waitFor(async () => (await rowNames(driver, list)).includes("Seeded codex"), {
    what: "the row to get its name back",
  });

  // --- Stopped folds and unfolds.
  const shown = (await rowNames(driver, list)).length;
  await stopped.click();
  await driver.waitFor(async () => (await stopped.attr("aria-expanded")) === "false", {
    what: "Stopped to fold",
  });
  const folded = (await rowNames(driver, list)).length;
  assert(folded < shown, `folding Stopped left ${folded} of ${shown} rows on screen`);
  await ctx.shot("stopped-folded");
  await stopped.click();
  await driver.waitFor(async () => (await rowNames(driver, list)).length === shown, {
    what: "the stopped sessions to come back when Stopped unfolds",
  });
  // Headers are sentence case, not capitals.
  const headerCase = await driver.exec(
    "return getComputedStyle(arguments[0]).textTransform;",
    stopped,
  );
  assert(headerCase !== "uppercase", "the Stopped header is set in capitals");

  // --- The other lists: Settings, Work, Proof, Inbox, and the Threads panel
  // beside Sessions. No row has a box; the selected one and the one under
  // the pointer are still told apart.
  // The Threads panel is a tab of the right column, and "Turn" is the one up.
  const showThreads = async (theme) => {
    const tab = await driver.byRole("tab", "Threads");
    await tab.click();
    await driver.waitFor(async () => (await tab.attr("aria-selected")) === "true", {
      what: "the Threads tab to be the one selected",
    });
    await parkPointer(driver);
    const panel = await driver.exec(
      `const id = arguments[0].getAttribute("aria-controls");
       return (id && document.getElementById(id)) || arguments[0].closest("aside,section,div[class*=border-l]");`,
      tab,
    );
    assert(panel, "the Threads tab has no panel the check can find");
    const inPanel = await paintAll(driver, panel, ROW);
    assert(inPanel.length > 0, `Threads (${theme}): the panel lists no row`);
    const boxed = inPanel.filter((r) => r.border || (r.fill && !r.current));
    assert(
      boxed.length === 0,
      `Threads (${theme}): ${boxed.length} of ${inPanel.length} rows are painted as cards: ${boxed.map((r) => `${r.name} (${r.background})`).join(" | ")}`,
    );
    ctx.note(
      `Threads (${theme}): ${inPanel.length} rows in the panel, none boxed, ${inPanel.filter((r) => r.current).length} marked as selected`,
    );
    await ctx.shot(`threads-${theme}`);
  };
  await showThreads(theme);
  const threads = await assertListRowsFlat(driver, `Sessions (${theme})`);
  ctx.note(`Sessions (${theme}): ${threads.length} list rows outside the session list, none boxed`);
  const sweepDestinations = async (theme) => {
    for (const destination of ["Inbox", "Work", "Proof", "Settings"]) {
      await (await rail.byRole("button", new RegExp(`^${destination}( \\(\\d+\\))?$`))).click();
      await driver.waitFor(
        async () =>
          (await (
            await rail.byRole("button", new RegExp(`^${destination}( \\(\\d+\\))?$`))
          ).attr("aria-current")) === "page",
        { what: `${destination} to become the current destination` },
      );
      await parkPointer(driver);
      const rows = await assertListRowsFlat(driver, `${destination} (${theme})`);
      ctx.note(
        `${destination} (${theme}): ${rows.length} list rows, none boxed, ${rows.filter((r) => r.current).length} marked as selected`,
      );
      if (rows.length > 0) {
        // Hover one that is not selected: it gets a fill, and loses it.
        const body = await driver.css("body");
        const candidates = await driver.exec(
          `return Array.from(arguments[0].querySelectorAll(arguments[1])).filter((el) =>
             el.getClientRects().length > 0 && el.getAttribute("aria-current") !== "true" &&
             !el.closest("[aria-hidden=true],[inert]"));`,
          body,
          ROW,
        );
        if (candidates.length > 0) {
          await driver.hover(candidates[0]);
          await driver.waitFor(async () => (await paint(driver, candidates[0])).fill, {
            what: `${destination}: the row under the pointer to be marked`,
          });
          await parkPointer(driver);
        }
        const marked = rows.filter((r) => r.current);
        for (const m of marked) {
          assert(
            m.fill,
            `${destination}: the selected row "${m.name}" has no fill to tell it apart`,
          );
        }
      }
      await ctx.shot(`${destination.toLowerCase()}-${theme}`);
      await assertNoAlert(driver, `on ${destination}`);
    }
  };
  await sweepDestinations(theme);

  // --- The other theme: the same sweep, on Sessions and on the other lists.
  // The list pane was taken down while the other destinations were up: the
  // one on screen now is a new element.
  const again = (await gotoSessions(driver)).list;
  await parkPointer(driver);
  const back = await toggleTheme(driver);
  const otherTheme = await driver.exec("return document.documentElement.dataset.theme");
  try {
    const n = await assertSessionRowsFlat(driver, again, otherTheme);
    const rows = await assertListRowsFlat(driver, `Sessions (${otherTheme})`);
    ctx.note(
      `${otherTheme} theme: ${n} session rows and ${rows.length} list rows on Sessions, none boxed`,
    );
    await settle();
    await ctx.shot(`sessions-${otherTheme}`);
    await showThreads(otherTheme);
    // The other lists again, in this theme; then back to Sessions.
    await sweepDestinations(otherTheme);
    await gotoSessions(driver);
  } finally {
    if ((await driver.exec("return document.documentElement.dataset.theme")) !== back) {
      await toggleTheme(driver);
    }
  }
  const { list: last, main } = await gotoSessions(driver);
  // The right column back on the tab the other checks found it on.
  await (await driver.byRole("tab", "Turn")).click();

  // --- A live session on a worktree branch: what it is at takes a third
  // line, and nothing of the row is cut. The stopped rows above say nothing
  // of this (a stopped session has no status line), so the seeded worktree
  // session is resumed (the simulated claude) and a turn is opened for it
  // with the hook the application installed.
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const onPrompt = await installedHook(ctx, "UserPromptSubmit", "userprompt");
  await unfoldStopped(driver, last);
  await selectStopped(driver, last, "Seeded worktree");
  await (await main.byRole("button", "Resume session")).click();
  const terminal = await driver.css('section[aria-label="Terminal"]');
  await driver.waitFor(
    async () =>
      (await shownSinceResume(driver, terminal, "DESKTOP-SUITE-STUB-CLAUDE ready")) &&
      (await agentProcesses(ctx.root)).length === 1,
    { timeoutMs: 20000, what: "the simulated claude of the resumed worktree session" },
  );
  try {
    const [proc] = await agentProcesses(ctx.root);
    const env = await environOf(proc.pid);
    const prompted = await fireHook(onPrompt, env, seed.worktree.path, {
      session_id: seed.inWorktree.agentSessionId,
      transcript_path: join(env.HOME, ".claude", "projects", "seeded-wt", "none.jsonl"),
      cwd: seed.worktree.path,
      permission_mode: "default",
      hook_event_name: "UserPromptSubmit",
      prompt: "DESKTOP-SUITE-SIDEBAR a turn for the worktree session",
    }).done;
    assert(
      prompted.code === 0,
      `the UserPromptSubmit hook exited ${prompted.code}: ${prompted.stderr}`,
    );
    await parkPointer(driver);
    const live = await driver.waitFor(
      async () => {
        const l = await lines("Seeded worktree", last);
        return l.line !== null ? l : null;
      },
      { timeoutMs: 10000, what: 'a status line on the live "Seeded worktree" row' },
    );
    assert(
      live.line > live.where + 4,
      `"Seeded worktree", live: with a branch, the status does not take a third line (${JSON.stringify(live)})`,
    );
    const liveRow = await sessionRow(last, "Seeded worktree");
    const said = await driver.exec(
      `return arguments[0].querySelector('[data-testid="session-line"]').textContent.trim();`,
      liveRow,
    );
    for (const words of ["Seeded worktree", seed.worktree.branch, said]) {
      const shown = await legible(driver, liveRow, words);
      assert(
        shown.present && shown.readable,
        `"Seeded worktree", live: "${words}" is ${shown.present ? "cut off or covered" : "not in the row"}`,
      );
    }
    ctx.note(
      `live session on ${seed.worktree.branch}: the row is ${round(live.height)} px tall and says "${said}" on a third line, ${round(live.line - live.where)} px under the engine and branch`,
    );
    await ctx.shot("worktree-live");
  } finally {
    // Leave it stopped: the simulated claude ends on one line, then the shell.
    await typeLine(driver, terminal, "");
    await driver.waitFor(
      () => shownSinceResume(driver, terminal, "DESKTOP-SUITE-STUB-CLAUDE bye"),
      { timeoutMs: 15000, what: "the simulated claude to end" },
    );
    await typeLine(driver, terminal, "exit");
    await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
      timeoutMs: 15000,
      what: "no agent CLI process of this run left",
    });
    await driver.waitFor(
      async () => (await visibleText(driver, terminal)).join(" ").includes("exited"),
      { timeoutMs: 15000, what: 'the terminal strip to say the session "exited"' },
    );
  }
  await unfoldStopped(driver, last);
  await selectStopped(driver, last, seed.finished.name);
  await assertNoAlert(driver, "after the sidebar check");
}
