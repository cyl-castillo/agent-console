# Agent Console

[![Testigo: intent-to-proof](https://img.shields.io/badge/Testigo-intent--to--proof-2ea44f?logo=github)](https://github.com/cyl-castillo/testigo)

**Direct coding agents in your repository, with a verifiable record of what they did.**

Agent Console is a desktop app that runs the real agent CLIs (Claude Code,
Codex or OpenCode, per session) next to a shell and a git diff. A human
approves each risky step, any turn can be rewound, and in a session every
prompt, approval, tool result and diff lands in a hash-chained ledger. The
verdict on a turn comes from what the console witnessed, never from what the
agent said it did.

- **Evidence, not claims.** A turn is *verified* only when a check passed with
  exit 0 after the last edit, *claim contradicted* when "tests pass" sits over
  a failed or empty run, *unverified* when nothing ran. The ledger exports as
  signed proof packets anyone verifies in a browser, or as an IETF Agent Audit
  Trail a third party verifies offline. Agent Console is the reference
  implementation of [**Testigo**](https://github.com/cyl-castillo/testigo), an
  open intent-to-proof protocol. What the record does not cover yet is stated
  under [Safety model](#safety-model).
- **A human decides.** Per-tool approval before anything risky runs, with the
  decision on the record; a snapshot before each turn and one-click restore
  that never moves HEAD or your branches.
- **Local-first.** No accounts, no cloud sync, no telemetry. The agent talks
  to its provider exactly as its CLI does on its own.

Not an IDE and not a chat client: you direct the agent and verify its work
here, and edit code in your own editor.

Home: [agent-console.dev](https://agent-console.dev) · for agents and LLMs:
[llms.txt](https://agent-console.dev/llms.txt). Not to be confused with
[buhuipao/agent-console](https://github.com/buhuipao/agent-console), a Rust TUI
that finds and resumes Codex and Claude Code sessions — different project,
same slug.

![A full agent turn in Agent Console: the conversation shows the prompt, the tool calls and the agent's reply streaming in as markdown while the terminal underneath runs the CLI, and the Inspector holds the turn's detail](docs/shots/hero-session.png)

What happens to one turn:

```
 you ── prompt ─────────▶  agent CLI  (Claude Code · Codex · OpenCode)
          snapshot of the      │
          working tree         │ wants to run a tool
                               ▼
                          approval  ◀── you allow or deny
                               │
                               ▼
                          tool result (exit code) · checks · diff
                               │
                               ▼
          hash-chained ledger: prompt, approval, result, end of turn
                               │
              ┌────────────────┴─────────────────┐
              ▼                                  ▼
   verdict computed by the console     proof packet / audit trail
   verified · unverified ·             anyone can verify, offline
   claim contradicted
```

## Vision

Agent Console is **not trying to replace VS Code**. It is designed as an **AI-native development console** focused on supervising coding agents through terminal, diffs, and controlled workflows.

The center of the app is the chat, the terminal, and the git diff — not a code editor. You don't read code here; you direct the agent and verify its work.

Principles:

- **Evidence over claims** — what happened is what was witnessed.
- **Terminal-first, agent-first, diff-first.**
- **Lightweight** — Tauri + Rust, not Electron.
- **Cross-platform** by design (Linux/macOS/Windows), Linux-first in practice.
- **Human control mandatory** before risky actions.
- **Local-first, fast, developer-centric.** No accounts, no cloud sync, no marketplace.

## The core

The center of the screen is deliberately small, and it hasn't grown since v0.1:

- Open any local repository; a built-in PTY terminal that auto-runs your agent
  (Claude Code, Codex or OpenCode, per session) and also runs `npm test`, `vim`,
  anything. OpenCode's model list is read live from the CLI (`provider/model`
  ids for every provider you configured). OpenCode has no hooks, so the
  console installs a small witness plugin into its config: each tool result
  with its exit code, the prompt and the end of the turn reach the ledger
  the same way Claude's and Codex's do, and sessions resume by id.  Rooms
  and jobs drive OpenCode over the Agent Client Protocol (`opencode acp`),
  so every command it runs there is shown with its exit code (in the room
  or the fan-out table, not in the ledger: see below).
- Git diff viewer with per-file revert; per-turn working-tree snapshots with
  one-click restore.
- **Per-tool approval modal** with keyboard flow, live countdown, and durable
  audit trail — the human decides before anything risky runs.
- Multiple sessions per project (isolated worktrees optional), resumable across
  restarts, with the agent conversation rebound automatically.

## The workbench (the control plane)

Everything else is optional. It lives under five destinations (Inbox,
Sessions, Work, Proof, Settings) as twelve modules you can switch off one by
one; only Trust stays on, and the experimental ones start off. All local, all
suggest-only, none of them able to block the core:

- **Tasks** — your Jira queue as one-click seeded agent sessions, plus an
  agenda of due dates and scheduled runs.
- **Proof** — every turn closes with a verdict the console computes from
  what it witnessed, never from what the agent said: *verified* only when a
  check passed with exit 0 after the last edit, *claim contradicted* when
  "tests pass" sits over a failed or empty run, *unverified* when nothing
  ran; the PR gate and the standalone verifier recompute it from the packet.
  Every session witnessed into a hash-chained evidence ledger
  ([Testigo](https://github.com/cyl-castillo/testigo)); export signed proof
  packets anyone verifies in a browser, or the same ledger as an
  [IETF Agent Audit Trail](https://datatracker.ietf.org/doc/draft-sharif-agent-audit-trail/)
  (JSONL, SHA-256 over RFC 8785) that a third party verifies offline with
  the dependency-free `aat-verify.mjs` written alongside.
- **Coach** — the agent's playbook: skills generated from your project
  (Advisor), curated from your actual usage (Learning).
- **Room** — you plus N agents (mixed engines) on one problem; working rooms
  edit on an isolated branch you review and merge (see below). Fan out
  instead: each agent alone on the same prompt in its own worktree, then a
  comparison (diff, checks with exit codes, the console's verdict on its
  words) and you apply one. A review is never by the agent that produced
  the work — another engine or model family, whoever picks the reviewer.
- **Schedule** — agentic jobs on a clock, physically restricted to plan mode.
- **Watch** *(experimental, off by default)* — state a goal for the project and
  get one alert when a run fails a check, with the ledger lines behind it. It
  reads the ledger and never writes it. See [docs/WATCH.md](docs/WATCH.md).
- **Assistant** *(experimental, off by default)* — ask the console how it
  works or tell it where to go, in your words. One turn of your own agent,
  confined to reading the console and navigating it; every call it makes is
  in the ledger under its own identity. With voice on, say "asistente, …" or
  hold its talk button and it answers aloud. An opt-in, local learning log
  lets it propose where the console falls short. See [docs/ASSISTANT.md](docs/ASSISTANT.md).
- **Trust** — permissions + secrets vault: what the agent can touch, and
  the approval policy as one versioned file in the repo compiled into what
  Claude, Codex and OpenCode each enforce (its hash rides on every approval
  in the ledger); and
  the folder itself: what it would inject into the agents (hooks, setup
  commands, plugins, MCP servers, rules, skills, instructions), hashed and
  decided on before any agent is launched there, asked again when it
  changes.
- **Compliance pack** — one reproducible zip from Proof: the ledger as an
  IETF Agent Audit Trail (verified, verifier alongside), the approval policy
  in force with its hash, the console's verification verdicts by week and a
  manifest with every file's SHA-256. Same ledger, policy, console version
  and path: same bytes.
- **Budget fallback** — when a Claude or Codex session hits its cost cap or
  the plan's quota, continue on an open-weight model through OpenCode: a
  new session seeded with the hand-over (task, files touched, last words,
  the console's verdict), typed for you to read first, and a `model_switch`
  with its reason in the ledger.
- **Pull request** — the branch's PR as the ledger sees it (through your
  own `gh`, no bot): CI state on the session's row, review comments typed
  into the agent as a prompt you send, and merge-when-green that needs no
  word only when every turn behind the branch is verified — otherwise it
  needs yours, with a reason, in the ledger.
- **Remote decisions** — pair a device by QR (Noise, keys pinned, your
  click on the desktop) and answer the decisions waiting here from it, with
  their evidence. Dangerous actions are never approved from a device; every
  pairing, scope and answer is in the ledger. Loopback by default, the LAN
  only when you say so.
- **Add-ons** — plugins + MCP servers.
- **Notes** and **Context** (CLAUDE.md & memories); export/import lives in
  the command palette.
- **Voice**: push-to-talk (Ctrl+Space) runs spoken commands — "mandá", "sí"
  / "no" to whatever the agent is asking on screen, "abrí changes", "sesión
  fixy", any palette action — or dictates into the composer; the console
  talks back (Piper, local) with end-of-turn summaries and spoken approvals.
  Say "qué puedo decir" for the list.

## Rooms & cowork

A **room** is a shared conversation about one problem between you and N agents
(Claude, Codex and/or OpenCode). You choose what the agents may do: **converse**
(read-only), **act in the folder** (edit files and use your MCP servers — comment a
Jira ticket, move it, update a document; changes land directly, no branch, shell
stays off; room turns are not recorded in the ledger; works without a git repo) or **edit code on a
branch** — the **working room**, where agents edit in an isolated git worktree on a
`room/<id>` branch, committing one checkpoint per turn; your own files stay
untouched until you review and merge. A folder that is a workspace of several
repos picks which repo the branch comes from.

**Cowork with human colleagues** happens over the git remote you already use — no
realtime sync, no extra infra. From a live working room:

- **Share / open MR** — pushes the `room/<id>` branch to the remote (with the full
  conversation committed alongside as `.room/<id>.md`, so reviewers see the diff
  *and* the reasoning) and hands back a ready-to-open MR/PR link (GitHub/GitLab,
  SSH or HTTPS).
- **Sync colleague work** — fetches that branch and merges a colleague's commits
  back into the live worktree so the next turn builds on top. It refuses on a dirty
  worktree and aborts cleanly on conflict (reporting the files), so the
  auto-committing turn loop never runs on a half-merged tree.

The loop: room produces work → **Share** (out for review, with context) → colleague
reviews/extends on the platform → **Sync** (back in) → next turn continues. If a
colleague pushed first, Share tells you to Sync, then Share again.

A room **reopened in a later session** re-attaches its live worktree from the
surviving `room/<id>` branch, so both **Share** and **Sync** work again — the full
cowork loop survives across sessions. If the worktree can't be remounted (e.g. the
branch was deleted), the room comes back read-only but **Share** still works by
branch name; you'll see a one-line notice.

## Screenshots

| | |
|:--:|:--:|
| ![The Inbox: four pending approvals as decision cards graded by risk — a read-only test run, an irreversible force-push that asks you to type "approve", an Edit with its inline diff — each with Deny / Always / Approve once and a live countdown](docs/shots/approval-modal.png) | ![Changes tab: split git diff of the agent's edit with the file list, commit box and file inspector](docs/shots/changes-diff.png) |
| **Approve before it lands** — every command and edit stops at a decision card graded by risk, diff inline, keyboard-first; the irreversible ones make you type it. | **Review every diff** — split view per file, revert anytime, commit when *you* decide. |
| ![Testigo verifier page in a browser reporting a valid Ed25519/DSSE signature and an intact hash chain for an exported proof packet](docs/shots/proof-verify.png) | ![The ledger map: one lane per session, one bar per turn, a tick per witnessed event; the selected turn's nine events — session start, prompt, tool results, an approval, a passing check, the turn's end — in the Inspector with the chain verified](docs/shots/ledger-map.png) |
| **Proof packets verify in any browser** — signature, hash chain, and honest notes about what redaction does and doesn't prove. | **The ledger, as a map** — every session a lane, every turn a bar; click one to see exactly what was witnessed, hash by hash. |
| ![The Inbox with the newer decisions: a pull request with red CI and two review comments offering Auto-fix and a merge that needs the human's word, a read-only approval, an unverified claim — "all tests pass" with no witnessed check — with a reviewer picker and Ask for evidence, and a session refused on the plan's quota offering to continue in OpenCode on a local Qwen model](docs/shots/inbox-verdicts.png) | ![Settings › Permissions: the workspace trusted with its digest, the approval policy as one JSON file compiled for Claude, Codex and OpenCode with two rules the engines cannot express listed, and the remote devices section listening on loopback with a phone waiting for approval and a paired read-only device](docs/shots/trust-policy.png) |
| **Every claim gets a verdict** — the console checks what the agent said against what it ran; a red PR, an unverified "tests pass" and an exhausted quota are decisions, not surprises. | **Trust, as code** — the folder is trusted by digest, the approval policy is one versioned file compiled into what each engine enforces, and a paired phone ([agent-console.dev/app](https://agent-console.dev/app/)) answers the low-risk decisions with their evidence and gets knocked when they wait. |
| ![Room in fan-out mode: two agents ran alone on the same prompt in twin worktrees; the comparison table shows each one's diff size, checks with exit codes, the console's verdict — verified versus claim contradicted — and its last words, with apply and discard](docs/shots/fanout-compare.png) | ![Proof › Ledger after writing a compliance pack: the archive path, sessions, records, weeks, the IETF draft, audit trail verified, the policy hash and the archive's SHA-256](docs/shots/compliance-pack.png) |
| **Fan out, then choose** — N agents, one prompt, twin worktrees; you compare evidence, not prose, and apply one. | **One zip for the auditor** — the audit trail (verified), the policy in force, verification by week and a manifest; same ledger, same bytes. |

## Installing

- **Linux**: AppImage / `.deb` / `.rpm` from
  [Releases](https://github.com/cyl-castillo/agent-console/releases/latest), or
  on Arch: `yay -S agent-console-bin`.
- **Windows**: `winget install CylCastillo.AgentConsole`, or the `-setup.exe`
  from Releases. Releases are Authenticode-signed (publisher *GoEncode LLC*)
  once the signing account is live — see the code signing policy below. A
  freshly signed publisher still earns SmartScreen reputation over its first
  downloads, so "More info → Run anyway" may appear for a while; check the
  signature in the file's Properties → Digital Signatures.
- **macOS**: download the `.dmg`, drag the app to Applications, then **one
  extra step** — the app isn't notarized by Apple yet, so Gatekeeper blocks it
  with a misleading *"Agent Console is damaged and can't be opened"* message.
  It isn't damaged. Either run:

  ```bash
  xattr -cr "/Applications/Agent Console.app"
  ```

  and open it normally, or try to open it once and then allow it under
  **System Settings → Privacy & Security → "Open Anyway"**. This is needed
  only on first launch; updates keep working normally afterwards.

## Requirements

- **At least one agent CLI**, installed and logged in: Claude Code
  (`npm install -g @anthropic-ai/claude-code`, then `claude` once), Codex or
  OpenCode. The setup doctor in Getting Started checks what is present.
- **Node.js ≥ 20**, only for an agent CLI installed through npm (Codex, or
  Claude Code's npm package) and for building from source. The console's own
  hooks run through a native helper bundled with the app.
- **git** ≥ 2.30.
- Rust toolchain (only for building from source).
- Linux: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libsoup-3.0-dev`, `librsvg2-dev`, `libayatana-appindicator3-dev`, `libjavascriptcoregtk-4.1-dev`, `libssl-dev`.

## Development

```bash
# Install JS deps
npm install

# Run in dev (Vite + Tauri side-by-side)
npm run tauri dev

# Type-check frontend
npx tsc --noEmit

# Cargo check backend
cd src-tauri && cargo check
```

The dev process spawns the Rust app, opens a Tauri window, and hot-reloads the React side via Vite. First build downloads ~250 crates and takes 2–4 minutes; subsequent runs are seconds.

## Building a release

```bash
npm run tauri build
```

Output on Linux (`<version>` is the one in `package.json`):

```
src-tauri/target/release/bundle/
├── deb/Agent Console_<version>_amd64.deb       # install with: sudo apt install ./*.deb
├── appimage/agent-console_<version>_amd64.AppImage
└── rpm/Agent Console-<version>-1.x86_64.rpm
```

The `.deb` recommends `nodejs` (agent CLIs installed through npm need it; the console's hooks do not). On other distros, AppImage works as a self-contained binary.

macOS and Windows builds use the same command; bundle output varies (`.dmg` / `.msi` and `-setup.exe`).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+1` | Switch to Terminal tab |
| `Ctrl+2` | Switch to Changes tab |
| `Ctrl+3` | Switch to Preview tab |
| `Ctrl+B` | Toggle the list pane |
| `Ctrl+J` | Toggle side panel |
| `Ctrl+P` | Open command palette |
| `Ctrl+/` | Show keyboard shortcuts |
| `Ctrl+T` | New session (passes through to the shell when focused inside the terminal) |
| `Ctrl+Tab` | Next live session |
| `Ctrl+Shift+Tab` | Previous live session |
| `Ctrl+]` | Next live session (passes through to the shell when focused inside the terminal) |
| `Ctrl+[` | Previous live session (passes through as `Esc` when focused inside the terminal — e.g. vim) |
| `Ctrl+W` | Close active session (passes through as delete-word when focused inside the terminal) |
| `Ctrl+K` | Focus the chat input |
| `Ctrl+L` | Clear the terminal (only when not focused inside terminal — the shell still gets `Ctrl+L` natively there) |
| `Ctrl+R` | Refresh git changes |
| `Ctrl+Enter` | Approve the pending agent action once (in the approval dialog; a dangerous command or a high-tier request needs a deliberate action in the dialog instead) |
| `Ctrl+D` | Deny the pending agent action (in the approval dialog) |
| `Esc`    | Close a modal; on an approval, dismiss it without deciding and hand the question back to the agent's own prompt in the terminal |
| `Enter`  | Send chat message |
| `Shift+Enter` | New line in chat input |

## Safety model

Two layers, both on by default:

1. **Per-tool approval (front line).**
   Before the agent runs a state-changing tool (`Edit`/`Write`/`Bash`/etc.), the console shows the tool name and its exact input and waits for your answer: **Deny**, **Approve once**, or **Always…**, which turns that answer into a standing rule. There is no blanket "approve all": what an engine may do without asking is written in the approval policy file (Settings → Trust → Permissions). This applies to Claude Code and Codex, which ask the console through their hooks; OpenCode has no hooks, so it follows the policy file through its own permission settings and the console cannot ask before its tools run.

2. **Per-turn snapshot (safety net).**
   Right before each user message is dispatched, the app builds a git commit capturing the full working tree (including untracked files) under `refs/agent-console/<turn-id>`. If a turn goes sideways, click `↶ restore` next to your message — it `read-tree --reset -u`s the working tree back to that state. HEAD is never moved; your branches are untouched.

For non-git repos, only layer 1 applies — there is no snapshot to make.

**What the record does not cover yet.** The console, its hooks and the ledger
run as your user, the same user the agent runs as. The hash chain makes a
later edit detectable and the exported packets are signed, but the ledger by
itself does not stop an agent that sets out to forge its own record on that
account. Today the thing that keeps an agent away from those files is Claude
Code's sandbox (Settings → Trust → Permissions), which is optional. Treat the
ledger as a witness, not as a firewall; closing that gap is in progress.

The ledger witnesses sessions. A room, a fan-out candidate, a scheduled job
and a review run an agent outside one, and their tool calls are not written to
the ledger one by one: a fan-out records its result and your decision, a
scheduled job its run, a review its verdict, and a room records nothing. An
edit or an MCP call an agent makes in a room leaves no ledger line. The
built-in assistant is different: each console action it takes is recorded.

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│ React + TypeScript + Zustand  (src/)                           │
│  shell: Inbox · Sessions · Work · Proof · Settings             │
│            ▲ invoke() + events, typed in src/ipc/tauri.ts      │
└────────────┼───────────────────────────────────────────────────┘
┌────────────┼───────────────────────────────────────────────────┐
│ Rust, Tauri 2  (src-tauri/): thin commands/, one service per   │
│            ▼                 concern in services/              │
│  terminal_runner (PTY)   runs each session's agent CLI         │
│  hooks_service           installs the hooks, answers approvals │
│  snapshot_service        per-turn refs and restore             │
│  testigo_service         the hash-chained ledger               │
│  verification_rules      verdicts, from ledger events only     │
│  engine_runner           headless turns for rooms and jobs     │
│  vault_service           secrets, in the OS keychain           │
│  transport               paired devices (Noise), loopback      │
└────────────────────────────────────────────────────────────────┘
        ▲ events.jsonl and approvals/<id>.req.json / .res.json
        │ in the session's directory
   hook-bridge  (bundled native sidecar, a no-op outside the console)
        ▲ hooks: prompt, permission request, tool result, stop
   agent CLI  (Claude Code, Codex; OpenCode through a witness plugin)
```

## Roadmap

Shipped from earlier roadmaps: per-tool decision history (the Proof ledger),
multi-terminal sessions, worktree management, multi-agent rooms, MCP
configuration UI, Jira integration, auto-update, workbench consolidation
(16 tabs → 9 groups).

Near term:

- File viewer pane when clicking a file in the tree
- Watchdog on agent CPU/cost runaway
- Testigo protocol v0.2 items (see [TESTIGO.md](./TESTIGO.md))

Not on the list:

- Code editing UI (use your editor)
- VS Code-style extension marketplace
- Cloud sync of conversations

## Status

**Early preview**, releasing continuously (see
[releases](https://github.com/cyl-castillo/agent-console/releases)) with
auto-update on all three platforms (on Linux, the AppImage self-updates;
deb/rpm get a download prompt). Single user, local only, no telemetry.
Available on [winget](https://github.com/microsoft/winget-pkgs/tree/master/manifests/c/CylCastillo/AgentConsole)
and the [AUR](https://aur.archlinux.org/packages/agent-console-bin); not on
Snap/Flatpak/Homebrew/MS Store yet. APIs and event names may still change
between minor releases.

## Support

If Agent Console is useful to you and you'd like to help shape where it goes, you can sponsor the project. Sponsorships fund focused time on the roadmap above — more tools, better safety, broader platforms.

- [Buy Me a Coffee](https://www.buymeacoffee.com/cylcastillo)

Non-financial support also counts: a ⭐ on the repo, a thoughtful issue, a workflow shared in [Discussions](https://github.com/cyl-castillo/agent-console/discussions).

## Code signing policy

Windows binaries are signed with
[Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/)
(formerly Trusted Signing): a publicly trusted certificate issued to the
identity-validated publisher *GoEncode LLC*, held in Microsoft's HSM, never on
a developer machine. The release workflow signs the app, the `hook-bridge`
sidecar, the NSIS installer and uninstaller and the MSI during `tauri build`;
set-up and verification are in [docs/WINDOWS_SIGNING.md](docs/WINDOWS_SIGNING.md).
Releases published before the account went live are unsigned. macOS builds
are not notarized yet.

Binaries are built exclusively from the source code in this repository by the
public [release workflow](.github/workflows/release.yml) on GitHub Actions,
from a pushed version tag; signing runs only inside that workflow, with
credentials that exist only there.

Team roles:

- **Authors**: repository
  [contributors](https://github.com/cyl-castillo/agent-console/graphs/contributors)
- **Reviewers / approvers**: [@cyl-castillo](https://github.com/cyl-castillo)
  (project maintainer)
- **Contributing**: see [CONTRIBUTING.md](CONTRIBUTING.md) — commits need a
  DCO sign-off (`git commit -s`); contributions are accepted under MIT while
  the project ships as AGPL-3.0-only (keeps relicensing honest and possible)

### Privacy policy

Agent Console collects no telemetry and transmits no usage data. The app only
reaches the network to (a) check GitHub Releases for updates, and (b) talk to
services the user explicitly configures — their own Jira site, their AI agent
CLIs, their git remotes. Nothing is transferred to other networked systems
unless requested by the person operating the program.

## License

GNU Affero General Public License v3.0 — see [LICENSE](./LICENSE).

Versions up to and including v0.75.0 were released under the MIT license and
remain available under those terms.

### Using Agent Console at work

Short version: **using the app imposes no obligations on you or your
company.** If a compliance scanner flagged "AGPL" and sent you here, this
section is for you.

- **Your code stays yours.** The AGPL covers Agent Console itself, not what
  you make with it. Code your team writes while using the app — including
  code the agents write under your direction — belongs to you, under
  whatever license you choose. There is no copyleft on your repositories.
- **Nothing to disclose.** Running the app inside a company, on client
  projects, commercially, org-wide: none of that requires releasing any
  source code or telling anyone anything. Your obligations from *using*
  Agent Console under AGPL are identical to what they were under MIT: none.
- **When the AGPL does apply:** only if you distribute a *modified build of
  Agent Console itself*, or offer a modified version to others over a
  network. Using unmodified releases — even at scale — triggers nothing.
- **If policy needs time:** every release up to and including
  [v0.75.0](https://github.com/cyl-castillo/agent-console/releases/tag/v0.75.0)
  is MIT, irrevocably. Pin there while your legal team reads the above.
- **If policy says no anyway:** open an issue or write to the maintainer.
  The project's copyright is held so that individual license grants are
  possible (contributions come in under MIT — see
  [CONTRIBUTING.md](CONTRIBUTING.md)) — a blanket AGPL ban at your company
  is a solvable conversation, not a dead end.

For what the app sends over the network (nothing, basically), see the
[privacy policy](#privacy-policy) above.

"Agent Console" and its logo identify this project. Please don't use the name
or logo for modified versions in a way that suggests they are the official
distribution.
