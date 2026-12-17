# Agent Console — instructions for coding agents (AGENTS.md)

Agent Console is a Tauri 2 desktop app (Rust backend in `src-tauri/`, React 19 +
TypeScript + Zustand frontend in `src/`) that runs coding agents (Claude Code,
Codex, OpenCode) and keeps a hash-chained ledger of what they did (Testigo).
The audience is teams that must answer "what did the agent do, and who approved
it". Every change is judged against that: correct, auditable, least privilege.

This file mirrors `CLAUDE.md` for Codex and OpenCode. Change both together.

## Verify before you say done

Run what CI runs (`.github/workflows/ci.yml`), in this order, and report the
first failing line rather than a summary:

| Changed | Run |
| --- | --- |
| anything in `src/` | `npm run format:check && npm run lint && npm run build && npm test` |
| CSS or tokens | `npm run lint:css && npm run tokens && npm run check:contrast` |
| anything in `src-tauri/` | `cd src-tauri && cargo fmt --check && cargo clippy --workspace --lib --bins -- -D warnings && cargo test --workspace` |
| a `#[tauri::command]` | `scripts/check-ipc-sync.sh` |
| a file added or renamed | `scripts/check-case-collisions.sh` |
| a panel, story or shell layout | `npm run build-storybook && npm run test:visual` |

Do not pipe a gate through `grep`/`tail` and chain with `&&`: the exit code
becomes the filter's and a failure passes silently.

GUI behaviour cannot be proven by these gates (WebKitGTK passes them and still
breaks on a real desktop). Say plainly "needs a human GUI check" and list what
to click; never claim a GUI change is verified.

## Contracts that span files

A change to one side without the others is a bug even when everything compiles.

- **Tauri command**: handler in `src-tauri/src/commands/<area>.rs` → registered
  in `generate_handler!` in `src-tauri/src/lib.rs` → typed wrapper in
  `src/ipc/tauri.ts` → shared shape in `src/types/domain.ts` → a fixture in
  `src/dev/fixtures/defaults.ts` (stories and visual tests run without Rust).
  Commands are `#[tauri::command(async)]` or `async fn`; a sync command needs a
  line in `scripts/ipc-sync-allowlist.txt` with the reason.
- **Action id**: `src/actions/ids.ts` + the palette registry in
  `src/stores/paletteStore.ts` + a row in `docs/ACTIONS.md`. Ids are a public
  contract (palette, voice, `window.__agentConsole`, the console MCP server):
  add, never rename or remove.
- **Ledger event kind**: emitted through `TestigoService` only → mapped in
  `src-tauri/src/services/aat_export.rs` (and the mapping table in the export
  README it writes) → shown in the Proof timeline. The ledger is append-only
  and hash-chained; never rewrite, reorder or delete records, and never write
  it from the frontend.
- **Engine parity**: a feature that talks to an agent states what it does for
  Claude, Codex and OpenCode (`src/agents/profiles.ts`,
  `src-tauri/src/services/engine_runner.rs`). "Not supported on X" is an
  acceptable answer only when written down in the PR and visible in the UI.

## Rules that are not negotiable

- **Secrets** live in the OS keychain (`vault_service`, `keyring`). Never in
  JSON under the data dir, never in logs, ledger payloads, error strings,
  fixtures or tests. Anything that leaves the machine goes through `redact`.
- **Anything derived from a model or a path that becomes a filename, argv or
  shell string is hostile**: sanitize with `fs_names`, confine with
  `path_guard`, pass long or free text over stdin, spawn through
  `services::proc` with an argument vector — never `sh -c` with interpolation.
- **Persisted state is crash-safe**: write to a temp file, rename, keep a
  `.bak`, tolerate a corrupt file by falling back (pattern:
  `sessions_service.rs`, skill `persisted-project-store`). Tests isolate the
  data dir with `XDG_DATA_HOME` in a single test fn.
- **Nothing listens beyond `127.0.0.1`** without a token and an explicit user
  action. New network egress is a product decision, not an implementation
  detail: call it out.
- **The human decides**: no auto-approve path that the user did not configure,
  no countdown that approves by itself, no retry of something an agent
  declined. A decision the console takes on someone's behalf is recorded in
  the ledger with its policy.
- **No agent starts in a folder the human has not trusted as it is now.** The
  terminal's auto-launch asks `trustStore`; a launch with no terminal (rooms,
  fan-out, reviewer, scheduler, advisor, learning, assistant, harness lab)
  carries a `LaunchPermit` from `trust_service::launch_permit`, asked on the
  project root, and does not compile without one; every engine adapter
  checks it again (`still_holds`) before it starts a process. Never add
  another way to make a permit outside tests.
- **No model output rendered as raw HTML.** Agent prose goes through the
  allowlist in `src/lib/markdownPolicy.ts`; anything else is sanitized
  (DOMPurify) before it reaches the DOM.
- **UI** uses the primitives in `src/ui` and the generated tokens
  (`tokens/` → `npm run tokens`); no new raw hex colours (they live only in
  `src/styles/tokens.css` and the legacy `global.css`), no new global CSS
  classes, no `backdrop-filter`. Text must reach WCAG AA in both themes.
  Every interactive element is reachable by keyboard and has a name.

## Git

- Every commit is signed off (`git commit -s`); CI rejects the PR otherwise.
- Stage files by name. Never `git add -A` or `git add .`: the root holds
  untracked personal notes (`*-2026-*.md`, `reports/`, `research_notes/`).
- One change per PR; a second bug found on the way is a second PR.
- Never tag or release on your own. Never merge on your own either: open the
  PR and report. The one exception is the low-risk auto-merge below.
- **Low-risk auto-merge** (policy set by the owner on 2026-12-17). A scheduled
  maintenance agent may merge a PR it opened itself when every line holds:
  - the diff touches only documentation (`*.md`, `docs/` prose), tests, or
    internal code with no change in behaviour a user, an agent or an
    integrator can observe;
  - it touches none of: `src/app/`, `src/ui/`, `src/styles/`, `tokens/`,
    anything about secrets, trust, permits, approvals, listeners, pairing or
    the ledger (`vault_service`, `trust_service`, `path_guard`, `redact`,
    `TestigoService`, `aat_export`, `TESTIGO.md`), a `#[tauri::command]`, an
    action id, a dependency or lockfile, `.github/`, `scripts/`, `.claude/`,
    or this file and `AGENTS.md`;
  - every CI check on the PR's head commit is green, and no review comment
    is open;
  - the PR body says "Auto-merge: low risk" and why each line above holds.
  When in doubt it is not low risk: leave the PR for the owner. A merge made
  this way is reported the same day. At most three agent PRs are open at a
  time.
- **Interface auto-merge with a green desktop run** (policy set by the owner
  on 2026-12-17). A scheduled maintenance agent may also merge a PR it opened
  itself that changes the interface (`src/app/`, `src/ui/`, `src/styles/`,
  `tokens/`, stores and lib code behind them) when every line holds:
  - `tests/desktop/` is on main and the PR adds or updates a desktop check
    that exercises what the PR changes;
  - the desktop agent ran the whole desktop suite on the PR's head commit on
    a real build and every check passed, and its comment on the PR names
    that exact commit; a later push needs a new run;
  - every CI check on the head commit is green, including `visual`, and no
    review comment is open;
  - it touches none of the excluded areas of the low-risk rule other than
    the interface paths above: nothing about secrets, trust, permits,
    approvals, listeners, pairing or the ledger, no `#[tauri::command]`, no
    action id, no dependency or lockfile, no `.github/`, `scripts/`,
    `.claude/`, nor this file and `AGENTS.md`;
  - the PR body says "Auto-merge: interface, desktop green" and lists what
    the suite does not cover for this change (tray, notifications, native
    dialogs, native Wayland, real agent sessions) as "needs a human GUI
    check".
  When in doubt, leave the PR for the owner. A merge made this way is
  reported the same day.
- **No release without a green desktop run**: before proposing a tag, the
  desktop suite must have passed on the exact commit to be tagged.
- Pin a third-party GitHub Action you add or move by commit SHA
  (`uses: owner/repo@<sha> # vN`). Today only the winget releaser is; the
  actions still on a tag in `ci.yml` and `release.yml` predate this rule.

## Where things are

- `src/app/v2/` shell (rail, inbox, sessions, work, proof, settings) —
  the only UI. `src/ui/` primitives. `src/stores/` one Zustand store per area.
- `src-tauri/src/services/` one service per concern; `commands/` are thin.
- `src-tauri/hook-bridge/` the sidecar binary (agent hooks and the console
  MCP server); `npm run sidecar` builds it.
- `docs/` is the public site (agent-console.dev), including the mobile
  companion in `docs/app/`. `TESTIGO.md` is the ledger spec.
- `.claude/agents/` reviewers and `.claude/skills/enterprise-review/` the
  review procedure. Use them before proposing a release.
