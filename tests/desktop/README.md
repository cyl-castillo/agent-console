# Desktop suite

Runs the real application (the compiled binary, Rust backend and WebKitGTK
webview together) and drives its window over WebDriver. It exists because the
other gates cannot see the desktop: `npm test` runs stores in node, and the
visual tests render stories in a browser with fixtures in place of Rust.

It complements a human GUI check; it does not replace one (see "What it does
not test").

```
npm run tauri build -- --debug --no-bundle   # once, and after every change
npm run test:desktop                         # about 10 seconds
```

`tests/desktop/run.sh [binary] [output-dir]` takes another binary (default
`src-tauri/target/debug/agent-console`) and another output directory (default
`tests/desktop/out/`, ignored by git). It exits non-zero when a check fails,
when no check ran, or when the application could not be started.

## What it tests

One WebDriver session, the checks in file-name order, each leaving the
application where the next one starts:

| Check                 | What has to be true                                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `window-opens`        | The window loads the frontend and shows the project picker.                                                                                                                                                                   |
| `setup-doctor`        | Getting Started opens by itself on a first run; its doctor shows, for claude, node, git, codex and opencode, the same found/not found and the same version as `<tool> --version` run outside the application.                 |
| `project-opens-shell` | Opening a project shows the shell (rail, top bar, centre). The folder was never trusted: the Trust decision is in the Inbox and no agent CLI process of this run exists.                                                      |
| `rail-destinations`   | Inbox, Sessions, Proof and Settings each open by click, two of them again by keyboard, each with its own content. Work is absent on a new install, appears when a module is switched on in Modules, and opens on that module. |
| `command-palette`     | Ctrl+P opens the palette with focus in its field; typing narrows the list to the action asked for; a query nothing answers to says so; Escape closes it without running anything.                                             |
| `theme-toggle`        | The theme button changes the theme, the saved choice and the colours the page is painted with, and changes them back.                                                                                                         |

Each run writes `report.md`, `report.json` (id, title, passed, error,
screenshot, time, errors the page raised, the checkout's commit, and the
version and commit the binary logged on start-up), one screenshot per check
and `driver.log`.

## What it does not test

- **Tray icon, notifications, native dialogs** (the folder picker, file
  dialogs, the updater prompt). WebDriver only reaches the webview. The suite
  opens its project from the Recent list for that reason.
- **Native Wayland.** The window runs on X11 inside Xvfb. Behaviour that
  differs under a Wayland compositor (focus, clipboard, fractional scaling,
  drag and drop) still needs a person.
- **Real agent sessions.** Nothing here trusts a folder, signs in or sends a
  prompt, so no agent runs and no quota is spent. Turns, approvals and the
  ledger are covered by the Rust and store tests.
- **Windows and macOS.** `tauri-driver` has no macOS backend, and this
  wrapper is Linux-only.
- **How it looks.** Screenshots are kept as evidence, not compared; that is
  what `npm run test:visual` is for.

## Requirements (Linux)

```
cargo install tauri-driver --locked
sudo apt install webkitgtk-webdriver xvfb
```

Older Ubuntu and Debian releases call the driver package `webkit2gtk-driver`. Also
needed: `node`, `git` and `dbus-run-session` (package `dbus-daemon`). No npm
dependency is added: the client in `lib/webdriver.mjs` is `fetch`.

## Isolation

`run.sh` starts the application with `HOME`, `XDG_DATA_HOME`,
`XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_RUNTIME_DIR` under a new
temporary directory, on its own D-Bus session and its own X display, and
removes all of it when the run ends, pass or fail.

- **Why `HOME` and not only `XDG_*`.** On start-up the application installs
  its hooks in `~/.claude/settings.json` and `~/.codex/hooks.json`, which hang
  from `HOME`. The markers that say "already installed" live in the cache
  directory, so a run with a fresh cache and the real home would rewrite the
  person's own agent hooks to point at the test build's sidecar. A side
  effect: the agent CLIs look signed out inside the run.
- **Why its own D-Bus session.** The single-instance plugin finds a running
  Agent Console over the session bus; on the real bus the test window would
  hand over to it and exit. On its own bus the suite runs next to the
  person's console without either noticing.
- **Why `WAYLAND_DISPLAY` is removed.** With it set, GTK opens the window on
  the real desktop instead of the virtual display.
- `run.sh` and `index.mjs` both refuse to start the application when one of
  those directories is not under the temporary root. Ports are picked free at
  run time, so two runs can overlap.

## Adding a check

Create `checks/NN-some-id.mjs`; the number places it in the order.

```js
import { assert } from "../lib/assert.mjs";

export const id = "some-id";
export const title = "What has to be true, in one line";

export async function run(driver, ctx) {
  const dialog = await driver.byRole("dialog", "Modules");
  const toggle = await dialog.byRole("switch", "Notes module");
  assert((await toggle.attr("aria-checked")) === "true", "Notes is off");
}
```

- Find things the way a person would: `driver.byRole(role, name)` waits for a
  visible element with that role and accessible name (`name` is a string, a
  `RegExp`, or `null` for any). `driver.css()` is for the places the
  application exposes neither, and each use is a note that it should.
- Assert an effect, not a presence: read the state before, act, wait for the
  state that proves it (`driver.waitFor`). A check that cannot fail is worse
  than no check.
- Never sleep for a fixed time to wait for the UI; wait for the condition.
- Leave the application in a state the next check can start from, and say in
  a comment what state the check expects.
- `ctx` carries `root` (the temporary directory), `projectDir`,
  `projectName` and `hostTools`.
- Do not trust the folder, sign in or send a prompt: that starts a real agent.
