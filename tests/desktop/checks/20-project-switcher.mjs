import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { assert } from "../lib/assert.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertNoAlert,
  gotoSessions,
  openProject,
  rowNames,
  selectStopped,
  settle,
  shownSinceResume,
  visibleText,
} from "../lib/sessions.mjs";
import { Key } from "../lib/webdriver.mjs";

export const id = "project-switcher";
export const title =
  "The project name at the head of the sidebar opens the recent projects; switching with nothing live asks nothing, with a live session it asks and Stay here changes nothing, Stop and switch opens the other project with its own sessions, the palette opens the same list, and Close project returns to the start screen";
export const stage = "seeded";

const run$ = promisify(execFile);
const OTHER = "another-project";
const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";
const LABELS = `return Array.from(document.querySelectorAll(".palette-label")).map((n) => n.textContent.trim());`;

/// A second project for the list: a real git repository at the path the
/// seeder already saved two sessions for ("Foreign session one/two"), added
/// to this run's recents.json, which the application reads when the list
/// opens.
async function seedOtherProject(ctx) {
  const dir = join(ctx.root, "project", OTHER);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "README.md"), "# Another project\n");
  const git = (...args) => run$("git", ["-C", dir, ...args]);
  await git("init", "--quiet", "--initial-branch=main");
  await git("add", "README.md");
  await git(
    "-c",
    "user.name=Desktop Suite",
    "-c",
    "user.email=desktop-suite@localhost",
    "commit",
    "--quiet",
    "-m",
    "Initial commit",
  );
  const path = join(process.env.XDG_CONFIG_HOME, "agent-console", "recents.json");
  const recents = JSON.parse(await readFile(path, "utf8"));
  if (!recents.entries.some((e) => e.path === dir)) {
    recents.entries.push({ path: dir, name: OTHER, lastOpenedMs: Date.now() - 3 * 3_600_000 });
    await writeFile(path, JSON.stringify(recents, null, 2));
  }
  return dir;
}

/// Runs in the page from now until read: on every frame, what a person
/// would see of the shell (the destinations rail, the project named at the
/// head of the sidebar, or neither). Kept as the run of distinct states, each
/// with how long it lasted. Observation only: nothing here is judged.
const WATCH = `
  const w = (window.__desktopSuiteSwitch = { states: [], stop: false });
  const look = () => {
    const nav = Boolean(document.querySelector('nav[aria-label="Destinations"]'));
    const head = document.querySelector('[data-testid="project-switcher"]');
    const name = head ? (/^Project (.*)\\. Switch project$/.exec(head.getAttribute("aria-label")) || [])[1] : null;
    const what = nav ? "shell: " + (name || "no project named") : "no shell: " + document.body.innerText.replace(/\\s+/g, " ").trim().slice(0, 60);
    const last = w.states[w.states.length - 1];
    const now = performance.now();
    if (last && last.what === what) last.until = now;
    else w.states.push({ what, from: now, until: now });
    if (!w.stop) requestAnimationFrame(look);
  };
  look();
`;
const watched = async (driver) => {
  const states = await driver.exec(
    `const w = window.__desktopSuiteSwitch;
     if (!w) return null;
     w.stop = true;
     return w.states.map((s) => s.what + " (" + Math.round(s.until - s.from) + " ms)");`,
  );
  return states === null
    ? "the page was loaded again during the switch (the watcher is gone)"
    : states.join(" → ");
};

const trigger = (driver) => driver.css('[data-testid="project-switcher"]');
const openName = async (driver) =>
  /^Project (.*)\. Switch project$/.exec(await (await trigger(driver)).attr("aria-label"))?.[1];

/// Opens the list from the head of the sidebar and returns it.
async function openList(driver) {
  await (await trigger(driver)).click();
  return driver.css('[data-testid="project-switcher-list"]');
}

/// The rows of the open list: name, path, and what the end of the row says.
function listRows(driver) {
  return driver.exec(
    `return Array.from(document.querySelectorAll('[data-testid="project-switcher-row"]'))
       .filter((r) => r.getClientRects().length > 0)
       .map((r) => ({
         text: r.innerText.replace(/\\s+/g, " ").trim(),
         current: r.getAttribute("aria-current") === "true",
       }));`,
  );
}

async function rowFor(driver, name) {
  for (const row of await driver.cssAll('[data-testid="project-switcher-row"]')) {
    const text = await driver.exec("return arguments[0].innerText;", row);
    if (text.trim().startsWith(name)) return row;
  }
  throw new Error(`the list has no row for "${name}"`);
}

const listClosed = (driver) =>
  driver.waitFor(
    async () => (await driver.cssAll('[data-testid="project-switcher-list"]')).length === 0,
    { what: "the project list to close" },
  );

/// Expects the suite's project open, trusted, with the seeded history and
/// nothing live. Ends the same way, on Sessions.
export async function run(driver, ctx) {
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const { seed } = ctx;
  const otherDir = await seedOtherProject(ctx);
  let { list, main } = await gotoSessions(driver);
  assert(
    (await agentProcesses(ctx.root)).length === 0,
    "an agent CLI of this run is still alive before the check starts",
  );
  assert(
    (await openName(driver)) === ctx.projectName,
    `the head of the sidebar names "${await openName(driver)}", not the open project`,
  );

  // --- 1. The list opens under the project name.
  const head = await trigger(driver);
  let popup = await openList(driver);
  const rows = await driver.waitFor(
    async () => {
      const r = await listRows(driver);
      return r.length >= 2 ? r : null;
    },
    { what: "two recent projects in the list" },
  );
  const mine = rows.find((r) => r.text.startsWith(ctx.projectName));
  const theirs = rows.find((r) => r.text.startsWith(OTHER));
  assert(
    mine && theirs,
    `the list does not hold both projects: ${rows.map((r) => r.text).join(" | ")}`,
  );
  assert(mine.current && /open$/.test(mine.text), `the open project is not marked: ${mine.text}`);
  assert(
    theirs.text.includes(otherDir),
    `the other project's row does not show its path: ${theirs.text}`,
  );
  assert(
    /ago$|yesterday$|just now$/.test(theirs.text),
    `the row does not say when it was opened: ${theirs.text}`,
  );
  const where = await driver.exec(
    `const [t, p] = Array.from(arguments).map((e) => e.getBoundingClientRect());
     return { under: p.top >= t.bottom - 4, inView: p.bottom <= window.innerHeight && p.right <= window.innerWidth && p.left >= 0 };`,
    head,
    popup,
  );
  assert(where.under, "the list does not open under the project name");
  assert(where.inView, "the list does not fit in the window");
  assert(
    (await driver.cssAll('[data-testid="project-switcher-live"]')).length === 0,
    "the list warns about live sessions when none is live",
  );
  await settle();
  await ctx.shot("list-open");

  // The filter has the focus; it narrows by name, and says when nothing matches.
  const filter = await driver.css('[data-testid="project-switcher-filter"]');
  await driver.waitFor(
    () => driver.exec("return document.activeElement === arguments[0]", filter),
    {
      what: "the filter to take the focus",
    },
  );
  await filter.type("another");
  await driver.waitFor(async () => (await listRows(driver)).length === 1, {
    what: 'the list to narrow to one project for "another"',
  });
  await filter.type(Key.Backspace.repeat("another".length) + "zzqqxxjjkk");
  await driver.waitFor(
    async () => (await visibleText(driver, popup)).join(" ").includes("No recent project matches"),
    { what: "the list to say nothing matches" },
  );
  await filter.type(Key.Backspace.repeat("zzqqxxjjkk".length));
  await driver.waitFor(async () => (await listRows(driver)).length === rows.length, {
    what: "the whole list to come back",
  });
  // ↓ walks the rows from the filter.
  await driver.press(Key.ArrowDown);
  const firstStop = await driver.exec(
    "return document.activeElement.hasAttribute('data-switch-row') ? document.activeElement.innerText.trim() : null;",
  );
  assert(firstStop, "↓ in the filter does not move to a row");
  await driver.press(Key.ArrowDown);
  const secondStop = await driver.exec(
    "return document.activeElement.hasAttribute('data-switch-row') ? document.activeElement.innerText.trim() : null;",
  );
  assert(secondStop && secondStop !== firstStop, "↓ does not walk from one row to the next");
  // Escape closes and the focus goes back to the project name.
  await driver.press(Key.Escape);
  await listClosed(driver);
  await driver.waitFor(() => driver.exec("return document.activeElement === arguments[0]", head), {
    what: "the focus to return to the project name after Escape",
  });
  assert((await openName(driver)) === ctx.projectName, "Escape changed the project");

  // --- 2. With a live session, leaving is a question.
  await selectStopped(driver, list, seed.finished.name);
  await (await main.byRole("button", "Resume session")).click();
  const terminal = await driver.css('section[aria-label="Terminal"]');
  // Resumed before by an earlier check: its scrollback already holds the
  // CLI's first line. Wait for the one printed now, and for the process.
  await driver.waitFor(
    async () =>
      (await shownSinceResume(driver, terminal, READY)) &&
      (await agentProcesses(ctx.root)).length === 1,
    { timeoutMs: 20000, what: `"${READY}" printed by the session resumed now, and its process` },
  );
  await driver.waitFor(
    async () => /\b1 live\b/.test(await driver.exec("return arguments[0].innerText;", head)),
    { what: 'the head of the sidebar to say "1 live"' },
  );
  popup = await openList(driver);
  const warning = await driver.css('[data-testid="project-switcher-live"]');
  // Read from the page once the list has finished opening: the driver's
  // own "text" of an element that is still fading in comes back empty.
  const cost = () =>
    driver.exec('return arguments[0].textContent.replace(/\\s+/g, " ").trim();', warning);
  await driver
    .waitFor(async () => (await cost()).includes("1 live session stops"), {
      timeoutMs: 3000,
      what: "the warning to say that 1 live session stops",
    })
    .catch(async () => {
      throw new Error(`the list does not say what leaving costs: ${await cost()}`);
    });
  await settle();
  await ctx.shot("list-with-live");
  await (await rowFor(driver, OTHER)).click();
  const stay = await driver.byRole("button", "Stay here");
  const question = (await visibleText(driver, await driver.css("body"))).join(" ");
  assert(
    question.includes("Leave this project?") && question.includes("1 live session"),
    "the question does not say that a live session will stop",
  );
  await settle();
  await ctx.shot("question");
  await stay.click();
  await driver.gone("button", "Stay here");
  assert((await openName(driver)) === ctx.projectName, '"Stay here" changed the project');
  assert(
    (await agentProcesses(ctx.root)).length === 1 &&
      (await shownSinceResume(driver, terminal, READY)),
    '"Stay here" did not leave the live session as it was',
  );

  // "Stop and switch": the other project, with its own sessions.
  await openList(driver);
  await (await rowFor(driver, OTHER)).click();
  await driver.exec(WATCH);
  await (await driver.byRole("button", "Stop and switch")).click();
  await driver.waitFor(async () => (await openName(driver)) === OTHER, {
    timeoutMs: 30000,
    what: `the head of the sidebar to name ${OTHER}`,
  });
  ctx.note(`on screen during "Stop and switch", frame by frame: ${await watched(driver)}`);
  ({ list, main } = await gotoSessions(driver));
  const foreign = await driver.waitFor(
    async () => {
      const names = await rowNames(driver, list);
      return seed.foreign.every((n) => names.includes(n)) ? names : null;
    },
    { timeoutMs: 15000, what: `the sessions of ${OTHER} in the list` },
  );
  const leaked = foreign.filter((n) => seed.listed.includes(n));
  assert(
    leaked.length === 0,
    `${OTHER} lists sessions of the project left behind: ${leaked.join(", ")}`,
  );
  await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
    timeoutMs: 15000,
    what: "the live session's agent CLI to be stopped by the switch",
  });
  await assertNoAlert(driver, `after switching to ${OTHER}`);
  await ctx.shot("other-project");

  // --- 3. With nothing live, switching asks nothing.
  popup = await openList(driver);
  assert(
    (await driver.cssAll('[data-testid="project-switcher-live"]')).length === 0,
    `${OTHER} has nothing live and the list warns about live sessions`,
  );
  const back = await rowFor(driver, ctx.projectName);
  await driver.exec(WATCH);
  await back.click();
  let asked = false;
  await driver.waitFor(
    async () => {
      if ((await driver.queryRole("button", "Stay here")).length > 0) asked = true;
      return asked || (await openName(driver).catch(() => null)) === ctx.projectName;
    },
    { timeoutMs: 30000, what: "the first project to open again" },
  );
  assert(!asked, "switching with nothing live asked whether to leave");
  ctx.note(
    `on screen during the switch with nothing live, frame by frame: ${await watched(driver)}`,
  );
  ({ list, main } = await gotoSessions(driver));
  await driver.waitFor(async () => (await rowNames(driver, list)).includes(seed.finished.name), {
    timeoutMs: 15000,
    what: "the first project's sessions in the list",
  });
  // The session the switch stopped is there, stopped, and can be resumed.
  await selectStopped(driver, list, seed.finished.name);
  const state = await driver.exec(
    `return Array.from(arguments[0].querySelectorAll("[data-session-row][aria-current=true]"))
       .map((r) => r.parentElement.getAttribute("data-state"));`,
    list,
  );
  assert(
    state.length === 1 && state[0] === "stopped",
    `the session left behind is ${state.join(",")}, not stopped`,
  );
  await main.byRole("button", "Resume session");
  await assertNoAlert(driver, "after coming back");

  // --- 4. The palette opens the same list, from Sessions and from the Inbox.
  const viaPalette = async (from) => {
    await driver.exec("document.activeElement && document.activeElement.blur()");
    await driver.press(Key.Control, "p");
    const field = await driver.byRole("textbox", /^Search files & actions/);
    await field.type(">switch project");
    await driver.waitFor(async () => (await driver.exec(LABELS))[0]?.startsWith("Switch Project"), {
      what: '"Switch Project…" as the first action',
    });
    await field.type(Key.Enter);
    try {
      await driver.css('[data-testid="project-switcher-list"]', { timeoutMs: 5000 });
    } catch {
      throw new Error(`${from}: "Switch Project…" in the palette did not open the project list`);
    }
    await driver.press(Key.Escape);
    await listClosed(driver);
  };
  await viaPalette("Sessions");
  const rail = await driver.byRole("navigation", "Destinations");
  await (await rail.byRole("button", /^Inbox( \(\d+\))?$/)).click();
  await viaPalette("Inbox");
  await gotoSessions(driver);

  // --- 5. Close project: back to the start screen, and in again.
  await openList(driver);
  await (await driver.css('[data-testid="project-switcher-close"]')).click();
  await driver.gone("navigation", "Destinations", { timeoutMs: 15000 });
  await driver.byRole("button", new RegExp(`^${ctx.projectName}`), { timeoutMs: 15000 });
  await ctx.shot("closed");
  await openProject(driver, ctx);
  ({ list } = await gotoSessions(driver));
  await driver.waitFor(async () => (await rowNames(driver, list)).includes(seed.finished.name), {
    timeoutMs: 15000,
    what: "the sessions after opening the project again",
  });
  ctx.note(
    '"Open folder…" opens the native folder dialog, which WebDriver cannot reach: not checked. Whether the start screen flashes during a switch is not judged here: the two notes above say what the page held on each frame.',
  );
  await assertNoAlert(driver, "after the project switcher check");
}
