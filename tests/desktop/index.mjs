// Desktop suite runner. Started by run.sh inside the isolated environment:
// starts tauri-driver on free ports, opens one WebDriver session on the
// application, runs every check in checks/ in file-name order, takes a
// screenshot after each, and writes report.json and report.md.

import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { Driver } from "./lib/webdriver.mjs";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK_TIMEOUT_MS = 60_000;
const SUITE_TIMEOUT_MS = 5 * 60_000;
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
    checks.push({ file, id: mod.id, title: mod.title, run: mod.run });
  }
  return checks;
}

const withTimeout = (promise, ms, what) =>
  Promise.race([
    promise,
    new Promise((_, no) => {
      const t = setTimeout(() => no(new Error(`${what} did not finish in ${ms} ms`)), ms);
      t.unref();
    }),
  ]);

/// Uncaught errors and rejected promises in the page, collected between
/// checks. Reported next to the check they happened in; not a failure by
/// themselves (the checks decide), so the report never hides one either.
const COLLECT_ERRORS = `
  if (!window.__desktopSuiteErrors) {
    window.__desktopSuiteErrors = [];
    window.addEventListener("error", (e) =>
      window.__desktopSuiteErrors.push(String(e.message)));
    window.addEventListener("unhandledrejection", (e) =>
      window.__desktopSuiteErrors.push("unhandled rejection: " + String(e.reason)));
  }
  return window.__desktopSuiteErrors.splice(0);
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
    "| Check | Title | Result | Time | Screenshot | Message |",
    "| --- | --- | --- | --- | --- | --- |",
    ...report.checks.map(
      (c) =>
        `| \`${c.id}\` | ${esc(c.title)} | ${c.passed ? "passed" : "**FAILED**"} | ${(c.durationMs / 1000).toFixed(1)} s | ${c.screenshot ? `[png](${c.screenshot})` : "none"} | ${esc(c.error)} |`,
    ),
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
  if (report.fatal) lines.push("## Suite error", "", "```", report.fatal, "```", "");
  return lines.join("\n");
}

async function main() {
  const startedAt = new Date();
  const root = isolationRoot();
  await mkdir(outDir, { recursive: true });
  for (const file of await readdir(outDir)) {
    if (/\.(png|log)$/.test(file) || file === "report.json" || file === "report.md") {
      await rm(join(outDir, file));
    }
  }

  const report = {
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    application,
    commit: await repoCommit(),
    app: { version: null, commit: null },
    passed: 0,
    failed: 0,
    checks: [],
    fatal: null,
  };

  let driverProcess = null;
  let driver = null;
  try {
    const checks = await loadChecks();
    const projectDir = await seedProject(root);
    const ctx = { root, projectDir, projectName: PROJECT_NAME, hostTools: await hostTools() };

    const [port, nativePort] = [await freePort(), await freePort()];
    const log = createWriteStream(join(outDir, "driver.log"));
    driverProcess = spawn(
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
    driverProcess.stdout.pipe(log);
    driverProcess.stderr.pipe(log);

    driver = await Driver.start({ base: `http://127.0.0.1:${port}`, application });
    await driver.exec(COLLECT_ERRORS);

    for (const [i, check] of checks.entries()) {
      const began = Date.now();
      const entry = {
        id: check.id,
        title: check.title,
        passed: false,
        error: null,
        durationMs: 0,
        screenshot: null,
        pageErrors: [],
      };
      try {
        await withTimeout(check.run(driver, ctx), CHECK_TIMEOUT_MS, `check ${check.id}`);
        entry.passed = true;
      } catch (err) {
        entry.error = err?.message ?? String(err);
      }
      entry.durationMs = Date.now() - began;
      try {
        const shot = join(outDir, `${String(i + 1).padStart(2, "0")}-${check.id}.png`);
        await driver.screenshot(shot);
        entry.screenshot = relative(outDir, shot);
        entry.pageErrors = await driver.exec(COLLECT_ERRORS);
      } catch (err) {
        if (entry.passed) {
          entry.passed = false;
          entry.error = `no screenshot: ${err.message}`;
        }
      }
      report.checks.push(entry);
      console.log(
        `${entry.passed ? "ok  " : "FAIL"} ${check.id} (${entry.durationMs} ms)${entry.error ? ` — ${entry.error}` : ""}`,
      );
    }
  } catch (err) {
    report.fatal = err?.stack ?? String(err);
    console.error(`desktop suite: ${err?.message ?? err}`);
  } finally {
    if (driver) await driver.close().catch(() => {});
    if (driverProcess) driverProcess.kill("SIGTERM");
  }

  report.app = await appIdentity();
  report.passed = report.checks.filter((c) => c.passed).length;
  report.failed = report.checks.length - report.passed;
  report.durationMs = Date.now() - startedAt.getTime();
  await writeFile(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(outDir, "report.md"), markdown(report));
  console.log(
    `${report.passed} passed, ${report.failed} failed in ${(report.durationMs / 1000).toFixed(1)} s — ${join(outDir, "report.md")}`,
  );
  return succeeded(report) ? 0 : 1;
}

const watchdog = setTimeout(() => {
  console.error(`desktop suite: no result after ${SUITE_TIMEOUT_MS} ms, giving up`);
  process.exit(1);
}, SUITE_TIMEOUT_MS);
watchdog.unref();

process.exit(await main());
