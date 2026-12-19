import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { assert } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import { MARK } from "../lib/seed.mjs";
import { Key } from "../lib/webdriver.mjs";
import {
  assertConversationShown,
  assertNoAlert,
  box,
  gotoSessions,
  openProject,
  reloadWithShellState,
  savedShell,
  selectStopped,
  sessionRow,
  terminalLines,
  typeLine,
  visibleText,
} from "../lib/sessions.mjs";

export const id = "session-resume-restores-terminal";
export const title =
  "Resuming a stopped session brings its terminal back at the saved height; the separator resizes it with the mouse and with the keyboard; stopping gives the centre back to the conversation";
export const stage = "seeded";

const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";
const BYE = "DESKTOP-SUITE-STUB-CLAUDE bye";
/// The layout the application starts on: the chat shown above the terminal
/// (so the drawer has a height of its own) and a drawer height that is not
/// the default (60), so "restored" cannot be told apart from "reset" by luck.
const PLANTED_PCT = 40;
const PLANTED = {
  destination: "sessions",
  lastTab: {},
  listOpen: true,
  drawerOpen: true,
  drawerPct: PLANTED_PCT,
  chatCollapsed: false,
  consoleFirst: true,
  listWidth: 288,
  inspectorWidth: 360,
  stoppedOpen: null,
  rightPanel: "threads",
};
/// `DRAWER_LIMITS` in shellStore.ts, and the `min-h-40` (160 px) of the drawer.
const [MIN_PCT, MAX_PCT] = [25, 90];
const MIN_PX = 160;
const DRAG = 120;
/// `KEY_STEP_PCT` in src/lib/drawerResize.ts: one arrow key on the separator.
const KEY_STEP = 5;

const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
/// The line is looked for inside the rows: on a resume the shell's echo of
/// the launch command can share a row with what the CLI prints first.
const shows = async (driver, terminal, words) =>
  (await terminalLines(driver, terminal)).some((line) => line.includes(words));

/// Expects what center-never-blank-live leaves: the folder trusted, the
/// session it started selected with its shell still running and no agent in
/// it. Ends that shell, starts the application's page again on PLANTED, and
/// works on "Seeded finished". Leaves it selected and stopped, no agent CLI
/// and no session shell of this run alive, the drawer height at its minimum.
export async function run(driver, ctx) {
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const stub = join(ctx.stubBin, "claude");
  const { seed } = ctx;
  {
    // The shell the checks before left running: `exit` ends it, which is how
    // a session stops.
    const terminal = await driver.css('section[aria-label="Terminal"]');
    if ((await terminalLines(driver, terminal)).length > 0) {
      await typeLine(driver, terminal, "exit");
      await driver.waitFor(
        async () => (await visibleText(driver, terminal)).join(" ").includes("exited"),
        { timeoutMs: 15000, what: "the session left by the checks before to stop on `exit`" },
      );
    }
  }
  // The console resumes a conversation (`claude --resume <id>`) only when
  // Claude has one on disk under that id; with none it reserves the id for a
  // new one (`--session-id`). A session that really ran has the file, so the
  // seeded one gets it: an empty transcript in the run's own home.
  const home = process.env.HOME ?? "";
  assert(home.startsWith(`${ctx.root}/`), `HOME (${home}) is not this run's: nothing is written`);
  const transcripts = join(home, ".claude", "projects", "-desktop-suite-project");
  await mkdir(transcripts, { recursive: true });
  await writeFile(join(transcripts, `${seed.finished.agentSessionId}.jsonl`), "");
  await reloadWithShellState(driver, ctx, PLANTED);
  await openProject(driver, ctx);
  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, seed.finished.name);
  await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
    what: "no agent CLI process of this run before the session is resumed",
  });

  // ---- Stopped: the conversation has the centre, the terminal is one strip.
  const centre = await driver.css('[data-testid="sessions-center"]');
  const terminal = await driver.css('section[aria-label="Terminal"]');
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });
  const stoppedText = (await visibleText(driver, terminal)).join(" ");
  assert(
    stoppedText.includes("exited"),
    `the stopped session's terminal strip does not say it exited: "${stoppedText}"`,
  );
  const H = (await box(driver, centre)).height;
  const stoppedDrawer = (await box(driver, terminal)).height;
  const stoppedTabpanel = H - stoppedDrawer;
  assert(H > 400, `the Sessions centre is only ${H} px tall`);
  assert(
    stoppedDrawer < 100,
    `stopped: the terminal drawer takes ${stoppedDrawer} px of ${H}, more than a strip and one line`,
  );
  assert(
    (await terminalLines(driver, terminal)).length === 0,
    "a terminal is drawn for a stopped session",
  );
  assert(
    (await terminal.queryRole("separator", "Resize the terminal")).length === 0,
    "the stopped strip offers to resize a terminal that is not there",
  );
  const before = await savedShell(driver);
  assert(
    before?.drawerPct === PLANTED_PCT && before.chatCollapsed === false,
    `the application did not start on the planted layout: ${JSON.stringify(before)}`,
  );
  await ctx.shot("stopped");

  // ---- Resume: the terminal is live, at the height that was saved.
  await (await main.byRole("button", "Resume session")).click();
  await driver.waitFor(() => shows(driver, terminal, READY), {
    timeoutMs: 20000,
    what: `"${READY}" in the terminal of the resumed session`,
  });
  // What the session printed before is still there, above what it prints
  // now: the replayed scrollback, then the "resumed" divider, then the CLI.
  // (Nothing may be written on top of the old lines.)
  {
    const rows = await terminalLines(driver, terminal);
    const at = (words) => rows.findIndex((line) => line.includes(words));
    const [old, divider, ready] = [at(MARK.scrollback), at("── resumed ──"), at(READY)];
    assert(
      old >= 0 && divider > old && ready > divider,
      `resumed: the terminal does not show the saved scrollback ("${MARK.scrollback}", row ${old}), then "── resumed ──" (row ${divider}), then "${READY}" (row ${ready}). Its rows: ${JSON.stringify(rows)}`,
    );
  }
  const running = await agentProcesses(ctx.root);
  assert(
    running.length === 1 && running[0].argv.slice(0, 2).includes(stub),
    `resuming started ${running.map((p) => p.command).join("; ") || "nothing"}, not one simulated claude`,
  );
  assert(
    running[0].argv.includes("--resume") && running[0].argv.includes(seed.finished.agentSessionId),
    `the CLI was not asked to resume the saved conversation: ${running[0].command}`,
  );
  // Its row moved out of the Stopped group: looked up again, not reused.
  const liveRow = await sessionRow(list, seed.finished.name);
  assert(
    (await liveRow.attr("aria-current")) === "true",
    "the resumed session is not the selected one",
  );
  const separator = await terminal.byRole("separator", "Resize the terminal");
  const expected = Math.max(MIN_PX, (H * PLANTED_PCT) / 100);
  const resumed = (await box(driver, terminal)).height;
  assert(
    near(resumed, expected, 2),
    `resumed: the terminal drawer is ${resumed} px tall; the saved ${PLANTED_PCT}% of ${H} px is ${expected}`,
  );
  // The conversation stays above it (the planted layout shows the chat).
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });
  assert(
    (await savedShell(driver)).drawerPct === PLANTED_PCT,
    "resuming changed the saved drawer height",
  );
  await ctx.shot("resumed");

  // ---- The separator, dragged with the mouse.
  const pctOf = (px) => Math.round((px / H) * 100);
  const heightOf = (pct) => Math.max(MIN_PX, (H * pct) / 100);
  // The drawer's top edge follows the pointer from where the strip was
  // pressed: a drag of N px changes the height by N px, and a press that does
  // not travel changes nothing (it used to cost half the strip's height).
  const strip = await driver.css('[data-testid="drawer-strip"]');
  await driver.dragBy(separator, 0, 0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const pressed = (await box(driver, terminal)).height;
  assert(
    near(pressed, resumed, 1) && (await savedShell(driver)).drawerPct === PLANTED_PCT,
    `pressing the separator without moving: the drawer went from ${resumed} to ${pressed} px (saved ${(await savedShell(driver)).drawerPct}%)`,
  );
  const drag = async (dy, what) => {
    const from = (await box(driver, terminal)).height;
    const fromPct = (await savedShell(driver)).drawerPct;
    await driver.dragBy(separator, 0, dy);
    const wantPct = Math.max(MIN_PCT, Math.min(MAX_PCT, pctOf(from - dy)));
    const saved = await driver.waitFor(
      async () => {
        const s = await savedShell(driver);
        return s.drawerPct !== fromPct ? s : null;
      },
      { timeoutMs: 4000, what: `${what}: the saved drawer height to change from ${fromPct}%` },
    );
    // The height the drag left in place is dropped for the saved one.
    const now = await driver.waitFor(
      async () => {
        const h = (await box(driver, terminal)).height;
        return near(h, heightOf(saved.drawerPct), 2) ? h : null;
      },
      {
        timeoutMs: 4000,
        what: `${what}: the drawer to be the ${heightOf(saved.drawerPct)} px of the ${saved.drawerPct}% it saved`,
      },
    );
    assert(
      near(saved.drawerPct, wantPct, 1),
      `${what}: ${from} px dragged by ${-dy} px should save ${wantPct}%, saved ${saved.drawerPct}%`,
    );
    return { from, now, pct: saved.drawerPct };
  };
  // ---- The separator, with the keyboard: it takes focus, says where it is,
  // and the arrows move its edge one step each way.
  const focusable = await driver.exec(
    "arguments[0].focus(); return document.activeElement === arguments[0];",
    separator,
  );
  assert(
    focusable,
    'the separator "Resize the terminal" cannot take focus: there is no keyboard way to resize the terminal',
  );
  assert(
    (await separator.attr("aria-valuenow")) === String(PLANTED_PCT),
    `the focused separator says ${await separator.attr("aria-valuenow")}, the drawer is at ${PLANTED_PCT}%`,
  );
  const key = async (name, wantPct) => {
    await driver.press(name);
    await driver.waitFor(async () => (await savedShell(driver)).drawerPct === wantPct, {
      timeoutMs: 4000,
      what: `the saved drawer height to be ${wantPct}% after the key on the separator (window focused: ${await driver.exec("return document.hasFocus();")})`,
    });
    await driver.waitFor(
      async () => near((await box(driver, terminal)).height, heightOf(wantPct), 2),
      { timeoutMs: 4000, what: `the drawer to be the ${heightOf(wantPct)} px of ${wantPct}%` },
    );
    assert(
      (await separator.attr("aria-valuenow")) === String(wantPct),
      `after the key the separator says ${await separator.attr("aria-valuenow")}, the drawer is at ${wantPct}%`,
    );
  };
  await key(Key.ArrowUp, PLANTED_PCT + KEY_STEP);
  await ctx.shot("keyboard-up");
  await key(Key.ArrowDown, PLANTED_PCT);
  assert(
    await driver.exec("return document.activeElement === arguments[0];", separator),
    "the separator lost focus after resizing with the keyboard",
  );
  const up = await drag(-DRAG, "dragged up");
  assert(
    up.now > up.from + DRAG / 2,
    `dragged ${DRAG} px up: the drawer went from ${up.from} to ${up.now} px`,
  );
  await ctx.shot("dragged-up");
  const down = await drag(DRAG, "dragged down");
  assert(
    down.now < down.from - DRAG / 2,
    `dragged ${DRAG} px down: the drawer went from ${down.from} to ${down.now} px`,
  );
  assert(
    near(down.now, resumed, H / 50 + 2),
    `up and down by the same ${DRAG} px: started at ${resumed} px, ended at ${down.now} px`,
  );
  // Far past the bottom: it stops at the minimum instead of closing.
  // (As far as the window goes: WebDriver refuses a move outside it.)
  const viewport = await driver.exec("return window.innerHeight;");
  const stripNow = await box(driver, strip);
  const toBottom = Math.floor(viewport - (stripNow.top + stripNow.height / 2)) - 2;
  const floor = await drag(toBottom, "dragged to the bottom");
  assert(
    floor.pct === MIN_PCT,
    `dragged past the bottom: saved ${floor.pct}%, the minimum is ${MIN_PCT}%`,
  );
  assert(
    floor.now >= MIN_PX - 1,
    `dragged past the bottom: the drawer is ${floor.now} px tall, under its ${MIN_PX} px minimum`,
  );
  // The terminal fits its rows to the new height 800 ms after the drag ends
  // (`scheduleFit` in Terminal.tsx), and only then scrolls its last lines
  // back into view: what the CLI printed is under the saved scrollback, not
  // on the first rows. The fit is skipped while the window has no focus, so
  // a failure says whether it had.
  const focused = await driver.exec("return document.hasFocus();");
  await driver.waitFor(() => shows(driver, terminal, READY), {
    timeoutMs: 5000,
    what: `the terminal at its minimum height to show what the CLI printed, once it has fitted its rows (window focused: ${focused})`,
  });
  await ctx.shot("dragged-to-minimum");

  // ---- Stop: the simulated claude ends on a line, then the shell on `exit`.
  await typeLine(driver, terminal, "");
  await driver.waitFor(() => shows(driver, terminal, BYE), {
    timeoutMs: 15000,
    what: `"${BYE}" in the terminal`,
  });
  await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
    what: "the simulated claude to exit",
  });
  await typeLine(driver, terminal, "exit");
  await driver.waitFor(
    async () => (await visibleText(driver, terminal)).join(" ").includes("exited"),
    { timeoutMs: 15000, what: 'the terminal strip to say the session "exited"' },
  );
  const after = (await box(driver, terminal)).height;
  assert(
    near(after, stoppedDrawer, 2),
    `stopped again: the terminal drawer is ${after} px tall, it was ${stoppedDrawer} px before the session ran`,
  );
  assert(
    near(H - after, stoppedTabpanel, 2),
    `stopped again: the conversation has ${H - after} px, it had ${stoppedTabpanel} px before`,
  );
  assert(
    (await terminalLines(driver, terminal)).length === 0,
    "the terminal of the stopped session is still drawn",
  );
  await assertConversationShown(driver, main, seed.finished.name, { latest: [MARK.answerTwo] });
  assert(
    (await savedShell(driver)).drawerPct === MIN_PCT,
    "stopping the session changed the saved drawer height",
  );
  await assertNoAlert(driver, "after the session stopped");
}
