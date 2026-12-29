# Desktop suite

Runs the real application (the compiled binary, Rust backend and WebKitGTK
webview together) and drives its window over WebDriver. It exists because the
other gates cannot see the desktop: `npm test` runs stores in node, and the
visual tests render stories in a browser with fixtures in place of Rust.

It complements a human GUI check; it does not replace one (see "What it does
not test").

```
npm run tauri build -- --debug --no-bundle   # once, and after every change
npm run test:desktop                         # about 25 seconds
```

`tests/desktop/run.sh [binary] [output-dir]` takes another binary (default
`src-tauri/target/debug/agent-console`) and another output directory (default
`tests/desktop/out/`, ignored by git). It exits non-zero when a check fails,
when no check ran, or when the application could not be started.

## What it tests

The checks run in file-name order, in two stages. A stage is one run of the
application; the second starts it again on the same directories, so it reads
what the first run and the seeder left on disk. Inside a stage each check
leaves the application where the next one starts.

**Stage `fresh`: a new install.**

| Check                 | What has to be true                                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `window-opens`        | The window loads the frontend and shows the project picker, alone or already behind Getting Started (on a first run the guide opens over it by itself).                                                                       |
| `setup-doctor`        | Getting Started opens by itself on a first run; its doctor shows, for claude, node, git, codex and opencode, the same found/not found and the same version as `<tool> --version` run outside the application.                 |
| `project-opens-shell` | Opening a project shows the shell (rail, top bar, centre). The folder was never trusted: the Trust decision is in the Inbox and no agent CLI process of this run exists.                                                      |
| `rail-destinations`   | Inbox, Sessions, Proof and Settings each open by click, two of them again by keyboard, each with its own content. Work is absent on a new install, appears when a module is switched on in Modules, and opens on that module. |
| `command-palette`     | Ctrl+P opens the palette with focus in its field; typing narrows the list to the action asked for; a query nothing answers to says so; Escape closes it without running anything.                                             |
| `theme-toggle`        | The theme button changes the theme, the saved choice and the colours the page is painted with, and changes them back.                                                                                                         |

**Stage `seeded`: the application starts again on a saved history.** While it
is closed, `lib/seed.mjs` writes sessions into `sessions.json` and two turns
into the project's ledger, in the formats the application writes (the file
says where each was read from): a finished session with a conversation, one
in a worktree, a coordinator, a Codex one, an archived one, two in the shape
written before `agentSessionId` existed (one old enough to be archived on
load), and two that belong to another project. The session the first stage
created itself is kept. The shell's layout is the webview's localStorage,
which no seeder can write: the first stage plants the layout v0.102.0 saved
just before it closes, so the second starts on it.

| Check                                | What has to be true                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions-load`                      | Every saved session of the project is listed under its name, stopped, with its branch, role and engine; the counts match; archived ones are in History; the other project's are not listed; no error is shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `session-stopped-shows-conversation` | Started on the layout v0.102.0 saved: clicking a stopped session shows the Conversation tab with its saved turns, without another click, and the Threads panel lists the project's sessions. A session with no turns says so.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `session-stopped-clean-profile`      | The same with no saved layout at all (it is removed and the page loaded again).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `center-never-blank`                 | With a stopped session selected, hiding the terminal drawer with Ctrl+\` leaves something readable in the centre.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `session-new-stub`                   | After trusting the folder through its Inbox card, a new Claude session opens a terminal that shows what the CLI printed, and the process behind it is the simulated `claude` (read from `/proc`). Show chat and Hide chat work over a live terminal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `center-never-blank-live`            | The same as `center-never-blank` with that live session; then the simulated `claude` ends on one line of input.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `session-resume-restores-terminal`   | Started again on a planted layout (chat shown, drawer at 40 %): a stopped session shows its conversation and a one-line "exited" strip; "Resume session" starts the simulated `claude` with `--resume` and the terminal comes back at the saved height, with the saved scrollback still readable above the "resumed" divider and what the CLI prints; pressing the separator without moving changes nothing; it takes focus and the arrow keys move it a step each way; dragging it with the mouse changes the height by what the pointer travelled and the saved value, down to the minimum; ending the shell gives the centre back to the conversation.                                                                                                                           |
| `approval-records-model`             | The `PermissionRequest` command the application installed in the run's `~/.claude/settings.json` is run as Claude runs it, with the session's own environment and a payload on stdin: the request shows in the Inbox, "Approve once" answers the hook with an allow, and the ledger on disk holds the request (with the model and context window the payload reported, or neither when it reported none) and the decision, in a chain that verifies here and in Proof. In Proof's Inspector the request's row shows the model and the context window whole, not cut at the column's edge. In Proof's Turns view the approval whose request reported a model says which one asked ("asked by … with a 1M context window, as the engine reported"), and the other approval says none. |
| `sidebar-rows`                       | No session row and no list row (Threads, Inbox, Work, Proof, Settings) is painted as a card, in either theme: no border, and a fill only on the selected row and the one under the pointer. A plain session takes two lines; one with a branch keeps a third for what it is at, with name, branch and status readable. Hovering a row shows its "…" without moving the name; F2 renames; Stopped folds and unfolds.                                                                                                                                                                                                                                                                                                                                                                 |
| `conversation-reading-column`        | On a 1900 px window the turns and the composer are one centred column of 52rem with the same edges, in both themes, and the terminal keeps the centre's full width. A turn's Copy and "…" are hidden, appear with the pointer over the turn and with focus on "…", and stay while the menu is open. No tab is painted as a card and the selected tab differs from the rest.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `conversation-inline-approval`       | A permission request for the live session (raised as in `approval-records-model`) shows as a card in the conversation, above the composer and in its column, with Deny and Approve once in view, uncovered and reachable by keyboard; Deny on the card answers the hook with a deny.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `project-switcher`                   | The project name at the head of the sidebar opens the recent projects under it; the filter narrows, ↓ walks the rows, Escape returns the focus. With a live session the list says what leaving costs and a switch asks first: "Stay here" changes nothing, "Stop and switch" opens the other project with its own sessions and ends the agent process, and back in the first project the session is stopped and resumable. With nothing live a switch asks nothing. "Switch Project…" in the palette opens the same list from Sessions and from the Inbox; "Close project" returns to the start screen.                                                                                                                                                                             |

`session-resume-restores-terminal` and `approval-records-model` send no prompt and start no agent either, but they go
further than a session that prints one line:

- `session-resume-restores-terminal` writes an empty transcript for the seeded
  session under the run's `~/.claude/projects/`, because the console only
  passes `--resume` for a conversation Claude has on disk.
- `approval-records-model` stands in for Claude at one point: it runs the hook
  commands itself (`UserPromptSubmit` to open a turn, then `PermissionRequest`
  twice). The commands are read from the settings the application wrote, the
  environment from `/proc/<pid>/environ` of the simulated `claude` the
  application started, and the payloads have the shape of the fixtures in
  `src-tauri/fixtures/hooks/` plus `model` and
  `context_window.context_window_size` as the tests of the hook bridge write
  them. No payload captured from a real Claude 2.1.345 exists in the
  repository, so the shape of those two fields is the one the code expects,
  not one seen in the wild.

For the application to install that hook at all, the simulated `claude`
answers `--version` with 2.1.345; `codex` and `opencode` stay at 0.0.0.

A check can also leave a note in the report (`ctx.note(text)`): something it
measured and does not judge, such as whether a value Proof holds can be read
at the width the column has.

A check also fails when the page raised an uncaught error, a rejected promise
or a `console.error` while it ran; they are listed in the report. What the
page raised while it was still loading, before the collector is installed,
is not seen.

Each run writes `report.md`, `report.json` (id, title, stage, passed, error,
screenshots, time, errors the page raised, the checkout's commit, and the
version and commit the binary logged on start-up), one screenshot per check
(more where a check records a state it moves on from) and a
`driver-<stage>.log` per stage.

A run that cannot start a stage still ends with a report. The application
gets 60 s to show a window; after that the run fails with `stage "<name>" did
not start`, says whether a process of the application was alive at that
moment, and exits 1. Between stages the harness waits for the application of
the stage before to end (a second one started while the first is still
closing hands over to it through the single-instance plugin and never shows a
window). An application still running 10 s after its stage ended is ended by
force, and the report says so under "What the harness had to do": that line
never changes the verdict, and it is worth reading, because an application
that does not close when asked is a defect of its own. If the whole run gives
no result in 5 minutes, what ran until then is saved before it gives up,
with the stage or check it was in.

## What it does not test

- **Tray icon, notifications, native dialogs** (the folder picker, file
  dialogs, the updater prompt). WebDriver only reaches the webview. The suite
  opens its project from the Recent list for that reason.
- **Native Wayland.** The window runs on X11 inside Xvfb. Behaviour that
  differs under a Wayland compositor (focus, clipboard, fractional scaling,
  drag and drop) still needs a person.
- **Real agent sessions.** `run.sh` puts simulated `claude`, `codex` and
  `opencode` first in the run's PATH (scripts that answer `--version`, and on
  a terminal print one line and wait for one), so no real agent runs, nobody
  signs in and no quota is spent: the doctor reports the simulated versions,
  and the sessions the checks start run the simulated `claude`. No prompt
  is sent. Turns and the ledger as an agent writes them are covered by the
  Rust and store tests; the conversation shown here is rendered from seeded
  ledger lines, and the one approval path exercised is driven by hook
  payloads the suite writes, not by an agent.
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
- `export const stage = "seeded"` runs the check in the second stage; without
  it the check runs on the new install.
- `ctx` carries `root` (the temporary directory), `projectDir`,
  `projectName`, `hostTools`, `stubBin` (where the simulated CLIs are),
  `seed` (what the seeder wrote, in the seeded stage), `shot(label)` for
  an extra screenshot and `note(text)` for a line in the report.
- Before anything that starts a session, check that `claude` resolves to the
  simulated one (`session-new-stub` shows how). Never sign in or send a prompt.
- `DESKTOP_TEST_KEEP=1` keeps the temporary directory after the run, to look
  at what the application wrote; `DESKTOP_TEST_SCREEN=1920x1080` changes the
  virtual screen.
