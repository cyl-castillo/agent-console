import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// One port per checkout. Several worktrees of this repo run the suite on one
// machine at the same time; on a shared port the second run was served the
// first checkout's Storybook, and lost its server when the first run ended
// (`net::ERR_CONNECTION_REFUSED` across the board). The port is derived from
// the checkout's path, so it is the same in the runner and in every worker
// (each loads this file), and a run only ever talks to the server it started
// (see `reuseExistingServer` below).
// VISUAL_PORT pins it: for a clash between two paths, or to reuse a server
// you started yourself (with VISUAL_REUSE_SERVER=1). CI keeps 6006.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
function checkoutPort(path: string): number {
  // 6100–6999: clear of Storybook's own 6006 (`npm run storybook`).
  return 6100 + (createHash("sha256").update(path).digest().readUInt16BE(0) % 900);
}
function pinnedPort(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535)
    throw new Error(`VISUAL_PORT must be a port between 1024 and 65535, got "${raw}"`);
  return n;
}
const port = process.env.VISUAL_PORT
  ? pinnedPort(process.env.VISUAL_PORT)
  : process.env.CI
    ? 6006
    : checkoutPort(root);
// VISUAL_BROWSER=webkit runs the same sweep on Playwright's Linux WebKit —
// the closest engine to the app's WebKitGTK webview (UI review 2026-10-15).
// Pixel baselines stay Chromium-only; WebKit runs the behavioural specs and
// the layout gate, and writes its own screenshots under out/.
const webkit = process.env.VISUAL_BROWSER === "webkit";

export default defineConfig({
  testDir: ".",
  globalSetup: "./global-setup.ts",
  outputDir: webkit ? "out/results-webkit" : "out/results",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  // One retry on CI only. It was added for the F3 cards spec, whose card
  // vanished under runner load; the cause was the spec feeding the terminal
  // before the agent launch reset the session's signals, fixed in the spec.
  // The retry stays as a net and keeps a trace (see `use.trace`), so a flake
  // leaves evidence in the uploaded results.
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    // Argos uploads the screenshots for cross-run comparison when ARGOS_TOKEN
    // is set (CI); without it the reporter is a no-op.
    ["@argos-ci/playwright/reporter", { uploadToArgos: Boolean(process.env.ARGOS_TOKEN) }],
  ],
  use: {
    trace: "on-first-retry",
    baseURL: `http://127.0.0.1:${port}`,
    ...(webkit ? devices["Desktop Safari"] : devices["Desktop Chrome"]),
    // Argos' recommended flags: no subpixel AA or hinting differences between
    // machines, so screenshots compare across runners.
    launchOptions: webkit ? {} : { args: ["--disable-lcd-text", "--font-render-hinting=none"] },
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    locale: "en-US",
    timezoneId: "UTC",
  },
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixels: 0 },
  },
  webServer: {
    command: `node tests/visual/serve.mjs storybook-static ${port}`,
    url: `http://127.0.0.1:${port}/index.json`,
    // Never a server this run did not start, unless asked: a port already in
    // use stops the run with Playwright's own error instead of testing
    // whatever answers there.
    reuseExistingServer: process.env.VISUAL_REUSE_SERVER === "1",
    cwd: "../..",
  },
});
