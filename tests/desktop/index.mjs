// Desktop suite runner. Started by run.sh inside the isolated environment:
// runs every check in checks/ in file-name order, takes a screenshot after
// each, and writes report.json and report.md.
//
// The checks run in stages. Each stage is one run of the application (its own
// tauri-driver and WebDriver session) on the same isolated directories, so a
// later stage starts the application on what an earlier one left on disk,
// plus whatever the stage seeds while the application is closed.

import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { applicationProcesses } from "./lib/processes.mjs";
import { SHELL_KEY, SHELL_STATE_V0_102, seedSessions } from "./lib/seed.mjs";
import { Driver } from "./lib/webdriver.mjs";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK_TIMEOUT_MS = 60_000;
const SUITE_TIMEOUT_MS = 5 * 60_000;
/// How long the application gets to show a window once its stage starts. It
/// takes a few seconds; a start that takes this long is not going to finish.
const SESSION_TIMEOUT_MS = 60_000;
/// How long the application gets to end once its stage's session is closed.
const APP_EXIT_TIMEOUT_MS = 10_000;
const PROJECT_NAME = "desktop-suite-project";
/// The CLIs the setup doctor reports on, as the application names them.
const DOCTOR_TOOLS = ["claude", "node", "git", "codex", "opencode"];

const [, , appArg, outArg] = process.argv;
if (!appArg || !outArg) {
  console.error("usage: node index.mjs <application> <output-dir>  (use run.sh)");
  process.exit(2);
}
const application = resolve(appArg);
const outDir = resolve(outArg);

/// Second line of defence after run.sh: never drive the application against
/// the real home or data directory.
function isolationRoot() {
  const root = process.env.DESKTOP_TEST_ROOT;
  if (!root) throw new Error("DESKTOP_TEST_ROOT is not set: start the suite with run.sh");
  for (const name of ["HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
    const value = process.env[name] ?? "";
    if (!value.startsWith(`${root}/`)) throw new Error(`${name} is not under ${root}`);
  }
  if (process.env.WAYLAND_DISPLAY) throw new Error("WAYLAND_DISPLAY is set");
  return root;
}

function freePort() {
  return new Promise((ok, no) => {
    const server = createServer();
    server.once("error", no);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
}

/// A throwaway git repository for the application to open. It is listed in
/// the isolated recents.json so a check opens it from the picker: the native
/// folder dialog is out of WebDriver's reach.
async function seedProject(root) {
  const projectDir = join(root, "project", PROJECT_NAME);
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, "README.md"), "# Desktop suite project\n");
  const git = (...args) => run("git", ["-C", projectDir, ...args]);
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
  const configDir = join(process.env.XDG_CONFIG_HOME, "agent-console");
  await mkdir(configDir, { recursive: true });
  const recents = {
    entries: [{ path: projectDir, name: PROJECT_NAME, lastOpenedMs: Date.now() }],
  };
  await writeFile(join(configDir, "recents.json"), JSON.stringify(recents, null, 2));
  return projectDir;
}

/// What `--version` says for each CLI on this machine, so the doctor check
/// compares the application's answer with an independent one.
async function hostTools() {
  const out = {};
  for (const name of DOCTOR_TOOLS) {
    try {
      const { stdout } = await run(name, ["--version"], { timeout: 20_000 });
      out[name] = { found: true, version: stdout.trim().split("\n")[0] };
    } catch {
      out[name] = { found: false, version: null };
    }
  }
  return out;
}

async function repoCommit() {
  try {
    const repo = process.env.DESKTOP_TEST_REPO ?? resolve(HERE, "../..");
    const { stdout } = await run("git", ["-C", repo, "rev-parse", "HEAD"]);
    return stdout.trim();
  } catch {
    return null;
  }
}

/// The version and commit the binary itself logs on start-up: the report
/// names what was tested, not what the checkout says it should be.
async function appIdentity() {
  try {
    const dir = join(process.env.XDG_DATA_HOME, "agent-console", "logs");
    for (const file of await readdir(dir)) {
      const text = await readFile(join(dir, file), "utf8");
      // eslint-disable-next-line no-control-regex
      const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
      const m = /agent-console starting version="([^"]+)" commit="([^"]+)"/.exec(plain);
      if (m) return { version: m[1], commit: m[2] };
    }
  } catch {
    /* no log: reported as unknown */
  }
  return { version: null, commit: null };
}

async function loadChecks() {
  const dir = join(HERE, "checks");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".mjs")).sort();
  const checks = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(join(dir, file)).href);
    for (const field of ["id", "title", "run"]) {
      if (!mod[field]) throw new Error(`checks/${file} does not export ${field}`);
    }
    const stage = mod.stage ?? "fresh";
    if (!STAGES[stage]) throw new Error(`checks/${file} names an unknown stage "${stage}"`);
    checks.push({ file, id: mod.id, title: mod.title, run: mod.run, stage });
  }
  return checks;
}

/// The stages, in the order they run. A check picks one with
/// `export const stage`; without it the check runs in "fresh".
///
/// - `fresh`: a new install. Nothing is on disk but the Recent list.
/// - `seeded`: the application starts again on a history: the sessions
///   lib/seed.mjs writes while it is closed, and the shell layout v0.102.0
///   would have left, which the stage before plants in the webview's storage
///   just before it closes (localStorage is not a file a seeder can write).
const STAGES = {
  fresh: {},
  seeded: {
    plantBefore: (driver) =>
      driver.exec(
        "localStorage.setItem(arguments[0], arguments[1]); return true;",
        SHELL_KEY,
        JSON.stringify(SHELL_STATE_V0_102),
      ),
    prepare: async (ctx) => {
      ctx.seed = await seedSessions({ root: ctx.root, projectDir: ctx.projectDir });
    },
    /// What the shell's saved layout holds when the application has loaded
    /// and nothing was clicked yet: the check that judges the migration
    /// needs to know it started from the planted state.
    onStart: async (driver, ctx) => {
      ctx.shellAtStart = await driver.exec("return localStorage.getItem(arguments[0]);", SHELL_KEY);
    },
  },
};

const withTimeout = (promise, ms, what) =>
  Promise.race([
    promise,
    new Promise((_, no) => {
      const t = setTimeout(() => no(new Error(`${what} did not finish in ${ms} ms`)), ms);
      t.unref();
    }),
  ]);

/// Uncaught errors, rejected promises and console.error calls in the page,
/// collected between checks and reported next to the check they happened
/// in. A check that raised any of them failed, whatever else it found.
///
/// Installed when a stage's session opens: what the page raised while it was
/// still loading, before the first script could run, is not seen.
const COLLECT_ERRORS = `
  if (!window.__desktopSuiteErrors) {
    const seen = (window.__desktopSuiteErrors = []);
    const say = (v) => {
      if (v instanceof Error) return v.stack || v.message;
      if (typeof v === "string") return v;
      try { return JSON.stringify(v); } catch { return String(v); }
    };
    window.addEventListener("error", (e) => seen.push("uncaught: " + String(e.message)));
    window.addEventListener("unhandledrejection", (e) =>
      seen.push("unhandled rejection: " + say(e.reason)));
    const original = console.error;
    console.error = function (...args) {
      seen.push("console.error: " + args.map(say).join(" "));
      return original.apply(this, args);
    };
  }
  return window.__desktopSuiteErrors.splice(0).map((s) => s.slice(0, 600));
`;

/// One verdict for the exit code and the saved report: a run with a suite
/// error, a failed check or no checks at all did not succeed.
function succeeded(report) {
  return !report.fatal && report.failed === 0 && report.checks.length > 0;
}

function markdown(report) {
  const esc = (s) =>
    String(s ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ");
  const lines = [
    "# Desktop suite report",
    "",
    `- Result: **${succeeded(report) ? "passed" : "FAILED"}** (${report.passed} passed, ${report.failed} failed)`,
    `- Application: version ${report.app.version ?? "unknown"}, commit ${report.app.commit ?? "unknown"}`,
    `- Checkout: ${report.commit ?? "unknown"}`,
    `- Binary: \`${report.application}\``,
    `- Started: ${report.startedAt} · took ${(report.durationMs / 1000).toFixed(1)} s`,
    "",
    "| Check | Stage | Title | Result | Time | Screenshots | Message |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...report.checks.map((c) => {
      const shots = [c.screenshot, ...c.moreScreenshots].filter(Boolean);
      const links = shots.map((f, i) => `[${i === 0 ? "png" : f.slice(0, -4)}](${f})`).join(" ");
      return `| \`${c.id}\` | ${c.stage} | ${esc(c.title)} | ${c.passed ? "passed" : "**FAILED**"} | ${(c.durationMs / 1000).toFixed(1)} s | ${links || "none"} | ${esc(c.error)} |`;
    }),
    "",
  ];
  const noisy = report.checks.filter((c) => c.pageErrors.length > 0);
  if (noisy.length > 0) {
    lines.push("## Errors the page raised", "");
    for (const c of noisy) {
      for (const e of c.pageErrors) lines.push(`- \`${c.id}\`: ${esc(e)}`);
    }
    lines.push("");
  }
  const noted = report.checks.filter((c) => c.notes.length > 0);
  if (noted.length > 0) {
    lines.push("## What the checks measured and did not judge", "");
    for (const c of noted) {
      for (const n of c.notes) lines.push(`- \`${c.id}\`: ${esc(n)}`);
    }
    lines.push("");
  }
  if (report.harness.length > 0) {
    lines.push("## What the harness had to do", "");
    for (const h of report.harness) lines.push(`- ${esc(h)}`);
    lines.push("");
  }
  if (report.fatal) lines.push("## Suite error", "", "```", report.fatal, "```", "");
  return lines.join("\n");
}

/// The report so far. Kept outside main() so the watchdog can save what ran
/// when the suite stops answering.
let report = null;

async function saveReport(startedAt) {
  report.app = await appIdentity();
  report.passed = report.checks.filter((c) => c.passed).length;
  report.failed = report.checks.length - report.passed;
  report.durationMs = Date.now() - startedAt.getTime();
  await writeFile(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(outDir, "report.md"), markdown(report));
}

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

/// Waits for this run's application processes to end and returns the ones
/// still there when `timeoutMs` has passed. When the processes cannot be
/// listed there is nothing to wait on: the report says so, once.
async function applicationGone(root, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let left;
    try {
      left = await applicationProcesses(root, application);
    } catch (err) {
      const line = `could not look for the application's processes between stages (${err.message}); the harness did not wait for it to end`;
      if (!report.harness.includes(line)) report.harness.push(line);
      return [];
    }
    if (left.length === 0 || Date.now() > deadline) return left;
    await pause(100);
  }
}

/// Where the run is, for the watchdog to name when it gives up.
let doing = "starting";

async function main() {
  const startedAt = new Date();
  const root = isolationRoot();
  await mkdir(outDir, { recursive: true });
  for (const file of await readdir(outDir)) {
    if (/\.(png|log)$/.test(file) || file === "report.json" || file === "report.md") {
      await rm(join(outDir, file));
    }
  }

  report = {
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    application,
    commit: await repoCommit(),
    app: { version: null, commit: null },
    passed: 0,
    failed: 0,
    checks: [],
    /// What the harness did beyond running the checks (an application it had
    /// to end by force, for one): never part of the verdict, always shown.
    harness: [],
    fatal: null,
  };

  let stageRun = null;
  /// One run of the application: a tauri-driver on free ports and a session.
  const startStage = async (stage) => {
    const [port, nativePort] = [await freePort(), await freePort()];
    const log = createWriteStream(join(outDir, `driver-${stage}.log`));
    const child = spawn(
      process.env.DESKTOP_TEST_TAURI_DRIVER ?? "tauri-driver",
      [
        "--port",
        String(port),
        "--native-port",
        String(nativePort),
        "--native-driver",
        process.env.DESKTOP_TEST_NATIVE_DRIVER ?? "WebKitWebDriver",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    stageRun = { child, driver: null, stage };
    try {
      stageRun.driver = await Driver.start({
        base: `http://127.0.0.1:${port}`,
        application,
        sessionTimeoutMs: SESSION_TIMEOUT_MS,
      });
    } catch (err) {
      // Said now, while they are still there: endStage is about to end them.
      const alive = await applicationProcesses(root, application).catch(() => null);
      const seen =
        alive === null
          ? "could not tell whether an application process of this run was alive"
          : alive.length > 0
            ? `application process(es) of this run alive at that moment: ${alive.join(", ")}`
            : "no application process of this run was alive at that moment";
      throw new Error(`stage "${stage}" did not start: ${err.message}; ${seen}`, { cause: err });
    }
    await stageRun.driver.exec(COLLECT_ERRORS);
    return stageRun.driver;
  };
  /// Ends the session (tauri-driver closes the application with it) and
  /// waits for the driver and then the application itself to be gone, so the
  /// next stage finds no window, no lock, no half-written file and no name
  /// still taken on the bus by this one: the single-instance plugin of a
  /// second application hands over to a first that is still closing, and
  /// that second one never shows a window.
  const endStage = async () => {
    const run = stageRun;
    stageRun = null;
    if (!run) return;
    // Bounded: a frozen application may leave the request unanswered, and
    // what follows is what ends it.
    if (run.driver) {
      await withTimeout(run.driver.close(), 10_000, "the session to close").catch(() => {});
    }
    const exited = new Promise((resolve) => run.child.once("exit", resolve));
    run.child.kill("SIGTERM");
    await withTimeout(exited, 10_000, "tauri-driver to exit").catch(() =>
      run.child.kill("SIGKILL"),
    );
    const left = await applicationGone(root, APP_EXIT_TIMEOUT_MS);
    if (left.length === 0) return;
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* it ended in between */
      }
    }
    const still = await applicationGone(root, 2_000);
    report.harness.push(
      `after stage "${run.stage}" the application was still running ${APP_EXIT_TIMEOUT_MS} ms after the stage ended (pid ${left.join(", ")}); the harness ended it by force` +
        (still.length > 0 ? `, and pid ${still.join(", ")} did not go away` : ""),
    );
  };

  try {
    const checks = await loadChecks();
    const projectDir = await seedProject(root);
    const ctx = {
      root,
      projectDir,
      projectName: PROJECT_NAME,
      hostTools: await hostTools(),
      /// Where run.sh put the simulated agent CLIs (first in PATH).
      stubBin: process.env.DESKTOP_TEST_STUB_BIN ?? null,
      /// For a check that reloads the page: `watchErrors` returns what the
      /// page raised so far and installs the collector when it is missing;
      /// what the check puts in `carriedErrors` is reported with the rest.
      watchErrors: (driver) => driver.exec(COLLECT_ERRORS),
      carriedErrors: [],
    };
    const stages = Object.keys(STAGES).filter((name) => checks.some((c) => c.stage === name));

    let index = 0;
    for (const [s, stage] of stages.entries()) {
      const next = STAGES[stages[s + 1]];
      doing = `preparing stage "${stage}"`;
      await STAGES[stage].prepare?.(ctx);
      doing = `starting stage "${stage}"`;
      const driver = await startStage(stage);
      await STAGES[stage].onStart?.(driver, ctx);
      for (const check of checks.filter((c) => c.stage === stage)) {
        index += 1;
        doing = `in check ${check.id} (stage "${stage}")`;
        const began = Date.now();
        const entry = {
          id: check.id,
          title: check.title,
          stage,
          passed: false,
          error: null,
          durationMs: 0,
          screenshot: null,
          moreScreenshots: [],
          pageErrors: [],
          notes: [],
        };
        ctx.carriedErrors = [];
        const prefix = `${String(index).padStart(2, "0")}-${check.id}`;
        /// Something the check measured and does not judge: `ctx.note(text)`
        /// puts it in the report next to the check, pass or fail.
        ctx.note = (text) => {
          entry.notes.push(String(text));
        };
        /// Evidence of a state the check moves on from: `ctx.shot("label")`.
        ctx.shot = async (label) => {
          const file = `${prefix}-${label}.png`;
          await driver.screenshot(join(outDir, file));
          entry.moreScreenshots.push(file);
        };
        try {
          await withTimeout(check.run(driver, ctx), CHECK_TIMEOUT_MS, `check ${check.id}`);
          entry.passed = true;
        } catch (err) {
          entry.error = err?.message ?? String(err);
        }
        entry.durationMs = Date.now() - began;
        try {
          const shot = join(outDir, `${prefix}.png`);
          await driver.screenshot(shot);
          entry.screenshot = relative(outDir, shot);
          entry.pageErrors = [...ctx.carriedErrors, ...(await driver.exec(COLLECT_ERRORS))];
        } catch (err) {
          if (entry.passed) {
            entry.passed = false;
            entry.error = `no screenshot: ${err.message}`;
          }
        }
        if (entry.passed && entry.pageErrors.length > 0) {
          entry.passed = false;
          entry.error = `the page raised ${entry.pageErrors.length} error(s): ${entry.pageErrors[0]}`;
        }
        report.checks.push(entry);
        console.log(
          `${entry.passed ? "ok  " : "FAIL"} ${check.id} (${entry.durationMs} ms)${entry.error ? ` — ${entry.error}` : ""}`,
        );
      }
      doing = `ending stage "${stage}"`;
      if (next?.plantBefore) await next.plantBefore(driver);
      await endStage();
    }
  } catch (err) {
    report.fatal = err?.stack ?? String(err);
    console.error(`desktop suite: ${err?.message ?? err}`);
  } finally {
    await endStage().catch(() => {});
  }

  await saveReport(startedAt);
  console.log(
    `${report.passed} passed, ${report.failed} failed in ${(report.durationMs / 1000).toFixed(1)} s — ${join(outDir, "report.md")}`,
  );
  return succeeded(report) ? 0 : 1;
}

const suiteStartedAt = new Date();
const watchdog = setTimeout(() => {
  const message = `no result after ${SUITE_TIMEOUT_MS} ms, giving up (${doing})`;
  console.error(`desktop suite: ${message}`);
  if (!report) process.exit(1);
  // What ran is still worth reading: save it, and leave either way.
  report.fatal ??= message;
  const leave = setTimeout(() => process.exit(1), 5_000);
  leave.unref();
  saveReport(suiteStartedAt)
    .catch(() => {})
    .finally(() => process.exit(1));
}, SUITE_TIMEOUT_MS);
watchdog.unref();

process.exit(await main());
