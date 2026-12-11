import type { ApprovalRequest } from "../types/domain";
import { assessCommand, toRelative } from "../permissions/rules";
import { hostsOutside } from "./perimeter";

/// Friction proportional to reversibility and external reach (UI-2026-10.md
/// §Principios 3): low = read-only or trivially undone, medium = edits inside
/// the project / builds / tests, high = irreversible or leaves the machine.
/// A high-tier decision requires a typed confirmation; a low one needs none.
export type DecisionTier = "low" | "medium" | "high";

export interface TierInfo {
  tier: DecisionTier;
  label: string;
  reason: string;
}

// One simple command whose head is here. Code runners (`node -e`,
// `python -c`) are not: they are shells with another syntax. Neither are
// test, lint and build runners (see `RUNNER`), nor `printenv`. Mirrors
// `remote_decisions.rs` (READ_ONLY / FIND_ACTS / GIT_BRANCH_*).
const READ_ONLY_HEAD =
  /^\s*(ls|pwd|cat|head|tail|wc|echo|which|type|date|whoami|stat|file|du|df|tree|rg|grep|egrep|fgrep|find(?![^|]*\s-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)\b)|git\s+(status|log|diff|show|remote\s+-v|rev-parse|describe|blame|stash\s+list)|npm\s+(ls|outdated|view)|cargo\s+(fmt\s+--check|tree|metadata))(?:\s|$)/;
// Tests, linters and builds execute what the repository says (a script in
// `package.json`, a `Makefile` target, `conftest.py`, `build.rs`, an ESLint
// config), and the agent can edit all of those: never read-only. Mirrors
// `RUNNER` in `remote_decisions.rs`.
const RUNNER =
  /^\s*(npm\s+(test|t|run(-script)?)|pnpm\s+(test|run|exec)|yarn\s+(test|run)|npx|bunx?|cargo\s+(check|test|clippy|build|run|bench)|make|pytest|tox|go\s+(test|vet|build|run|generate))(?:\s|$)/;
// `git branch` only when it lists: no flag that deletes, moves, copies or
// sets upstream, and no bare name (which creates). Mirrors `GIT_BRANCH_*`.
const GIT_BRANCH_HEAD = /^\s*git\s+branch(?:\s|$)/;
const GIT_BRANCH_WRITES =
  /\s(?:-[a-zA-Z]*[dDfFmMcCu][a-zA-Z]*|--(?:delete|force|move|copy|set-upstream-to(?:=\S*)?|unset-upstream|edit-description|track|no-track))(?:\s|$)/;
const GIT_BRANCH_LISTS =
  /\s(?:--list|--contains|--no-contains|--merged|--no-merged|--points-at|--show-current|-[a-zA-Z]*l[a-zA-Z]*)(?:\s|=|$)/;
const GIT_BRANCH_POSITIONAL = /^\s*git\s+branch(?:\s+-\S+)*\s+[^-\s]/;
// Anything that chains, redirects, substitutes or backgrounds is not "one
// read-only command", whatever its head says.
const COMPOUND = /[;&>`\n]|\$\(|<<|<\(|\|\|/;
const XARGS = /\bxargs\b/;
// Options that turn a reader into a runner or a writer (`rg --pre <cmd>`,
// `git diff --output=<file>`, `--ext-diff`, `tree -o`). `env` and `less`
// left the allowlist for the same reason. Mirrors `READER_ESCAPES` in Rust.
const READER_ESCAPES =
  /^\s*rg\b.*\s--(pre|pre-glob|hostname-bin)\b|^\s*git\b.*\s--(output|ext-diff|textconv)\b|^\s*git\b.*\s-O\S|^\s*tree\b.*\s-[a-zA-Z]*o\b|^\s*file\b.*\s-[a-zA-Z]*C/;

function readOnlyHead(seg: string): boolean {
  if (READER_ESCAPES.test(seg)) return false;
  if (GIT_BRANCH_HEAD.test(seg)) {
    return (
      !GIT_BRANCH_WRITES.test(seg) &&
      (!GIT_BRANCH_POSITIONAL.test(seg) || GIT_BRANCH_LISTS.test(seg))
    );
  }
  return READ_ONLY_HEAD.test(seg);
}

/// Read-only = no compound syntax, no xargs, and every pipe segment's head in
/// the allowlist (`git log | head` is fine; `ls | xargs rm` is not).
export function isReadOnlyCommand(cmd: string): boolean {
  if (COMPOUND.test(cmd) || XARGS.test(cmd)) return false;
  const segments = cmd.split("|");
  return segments.length > 0 && segments.every((seg) => readOnlyHead(seg.trim()));
}

/// Paths where a write runs code later (hooks, shells, keys) or holds
/// secrets — high whatever the tool. Mirrors `SENSITIVE_PATH` in Rust.
const SENSITIVE_PATH =
  /(^|\/)(\.ssh|\.claude|\.codex|\.config\/opencode|\.git\/hooks|\.git\/config|\.gnupg|\.aws|\.kube|\.docker|\.npmrc|\.netrc|\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|\.env(\.[^/]+)?)(\/|$)|^\/etc\/|\.(pem|key|p12|pfx)$/i;
/// Paths that hold credentials: reading one hands a secret to the model, so a
/// read of these is high whatever the tool. Narrower than `SENSITIVE_PATH` on
/// purpose (`.claude/` or `/etc/` are dangerous to write, not to list).
/// Mirrors `SECRET_PATH` / `ENV_TEMPLATE` / `secret_arg` in Rust.
const SECRET_PATH =
  /(^|\/)(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.npmrc|\.netrc|\.git-credentials|\.env(\.[^/]+)?)(\/|$)|(^|\/)\.(claude|codex)\/[^/]*(credentials|auth)[^/]*$|\.(pem|key|p12|pfx)$/i;
const ENV_TEMPLATE = /\.env\.(example|sample|template|dist)$/i;

/// Windows separators are folded to `/` first: `C:\Users\u\.ssh\id_rsa` is
/// the same secret as its POSIX spelling.
function isSecretPath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return SECRET_PATH.test(p) && !ENV_TEMPLATE.test(p);
}

/// A file pattern that selects credential paths: tested as written and with
/// the glob metacharacters dropped, so `**/.env*` is read as `/.env`.
/// Mirrors `secret_glob` in Rust.
function isSecretGlob(glob: string): boolean {
  return isSecretPath(glob) || isSecretPath(glob.replace(/[*?[\]{}]/g, ""));
}

/// The first argument of a shell command that names a credential path. A
/// word the shell would rewrite before the program sees it (`~/.s?h/id_*`,
/// `.e""nv`, `~/.{ssh,x}/id_rsa`, `~/.s\sh/id_rsa`) is read as the shell would
/// read it. Mirrors `secret_arg` in Rust.
function secretArg(cmd: string): string | null {
  for (const raw of cmd.split(/[\s=|;&<>()`,:]+/)) {
    const word = raw.replace(/^["']+|["']+$/g, "");
    if (word && isSecretPath(word)) return word;
  }
  return expandsToSecret(cmd);
}

/// Names the shell can reach with a pattern. Kept beside `SECRET_PATH`: a
/// name added there is added here. Mirrors `SECRET_NAMES` in Rust.
const SECRET_NAMES = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  ".env",
];
const SECRET_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"];
const AGENT_DIRS = [".claude", ".codex"];
/// More alternatives than this in one word and nobody is reading a file.
const MAX_BRACE_WORDS = 64;

/// Stands for a `*`, `?`, `[`, `]`, `{`, `}` or `,` the shell takes literally
/// because it was quoted or escaped: `rg '.*[0-9]' src` passes a regex, not a
/// pattern, and must not be read as one.
const QUOTED_META = "\u0001";
const literal = (c: string) => ("*?[]{},".includes(c) ? QUOTED_META : c);

/// The words of a command as the shell hands them over: split on unquoted
/// whitespace and on the unquoted characters that glue a path to something
/// else, quotes removed, quoted metacharacters neutralised. A backslash is an
/// escape in a POSIX shell and a separator on Windows; `escapes` picks the
/// reading. Mirrors `shell_words` in Rust.
function shellWords(cmd: string, escapes: boolean): string[] {
  const words: string[] = [];
  let word = "";
  let quote: string | null = null;
  const chars = [...cmd];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (quote !== null && c === quote) quote = null;
    else if (quote === null && (c === '"' || c === "'")) quote = c;
    else if (c === "\\" && quote !== "'") {
      if (!escapes) word += "/";
      else if (i + 1 < chars.length) word += literal(chars[++i]);
    } else if (quote !== null) word += literal(c);
    else if (/[\s=|;&<>()`]/.test(c)) {
      if (word) words.push(word);
      word = "";
    } else word += c;
  }
  if (word) words.push(word);
  return words;
}

/// The first word of a command that names a credential path once the shell
/// is done with it: quotes and backslash escapes removed, braces expanded,
/// and each path component with a live `*`, `?` or `[…]` matched against the
/// secret names. The classifier sees the command, not the file system, so a
/// pattern that can select a secret is treated as selecting it. Mirrors
/// `expands_to_secret` in Rust.
function expandsToSecret(cmd: string): string | null {
  if (!/[*?[{\\"']/.test(cmd)) return null;
  for (const escapes of [true, false]) {
    for (const word of shellWords(cmd, escapes)) {
      const words = braceWords(word);
      if (!words || words.some((w) => isSecretPath(w) || globSelectsSecret(w))) {
        return word.split(QUOTED_META).join("?");
      }
    }
  }
  return null;
}

/// `a{b,c}d` → `abd`, `acd`, nested and repeated; null past
/// `MAX_BRACE_WORDS`. A brace with no comma is literal, as in the shell.
function braceWords(word: string): string[] | null {
  const done: string[] = [];
  const todo = [word];
  for (let w = todo.pop(); w !== undefined; w = todo.pop()) {
    if (done.length + todo.length >= MAX_BRACE_WORDS) return null;
    const brace = firstBrace(w);
    if (!brace) {
      done.push(w);
      continue;
    }
    for (const part of brace.parts) {
      todo.push(w.slice(0, brace.open) + part + w.slice(brace.close + 1));
    }
  }
  return done;
}

function firstBrace(w: string): { open: number; close: number; parts: string[] } | null {
  for (let open = 0; open < w.length; open++) {
    if (w[open] !== "{") continue;
    let depth = 0;
    let start = open + 1;
    const parts: string[] = [];
    for (let i = open; i < w.length; i++) {
      const c = w[i];
      if (c === "{") depth++;
      else if (c === "," && depth === 1) {
        parts.push(w.slice(start, i));
        start = i + 1;
      } else if (c === "}") {
        depth--;
        if (depth === 0) {
          if (parts.length === 0) break;
          parts.push(w.slice(start, i));
          return { open, close: i, parts };
        }
      }
    }
  }
  return null;
}

/// A literal character, `ONE` (`?` or a `[…]` class, read as "any one
/// character") or `STAR`.
const ONE = 1;
const STAR = 2;
type GlobToken = string | typeof ONE | typeof STAR;

function globTokens(component: string): GlobToken[] {
  const chars = [...component];
  const out: GlobToken[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "*") {
      if (out[out.length - 1] !== STAR) out.push(STAR);
    } else if (c === "?") {
      out.push(ONE);
    } else if (c === "[") {
      // The class closes at the first `]` after at least one member.
      const close = chars.indexOf("]", i + 2);
      if (close === -1) out.push("[");
      else {
        out.push(ONE);
        i = close;
      }
    } else {
      out.push(...c.toLowerCase());
    }
  }
  return out;
}

const tokenTakes = (t: GlobToken, c: string): boolean => t === ONE || t === c;

/// Whether the pattern can match exactly `name`.
function globMatches(tokens: GlobToken[], name: string[]): boolean {
  if (tokens.length === 0) return name.length === 0;
  const [t, ...rest] = tokens;
  if (t === STAR) {
    for (let k = 0; k <= name.length; k++) if (globMatches(rest, name.slice(k))) return true;
    return false;
  }
  return name.length > 0 && tokenTakes(t, name[0]) && globMatches(rest, name.slice(1));
}

/// Whether the pattern can match some name that starts with `prefix`.
function globCanStartWith(tokens: GlobToken[], prefix: string[]): boolean {
  const star = tokens.indexOf(STAR);
  const head = star === -1 ? tokens : tokens.slice(0, star);
  const k = Math.min(head.length, prefix.length);
  if (head.length < prefix.length && star === -1) return false;
  for (let i = 0; i < k; i++) if (!tokenTakes(head[i], prefix[i])) return false;
  return true;
}

/// Whether the pattern can match some name that ends with `suffix`, with at
/// least one of its own characters inside the suffix: a bare trailing `*`
/// selects everything and says nothing about keys.
function globCanEndWith(tokens: GlobToken[], suffix: string[]): boolean {
  const star = tokens.lastIndexOf(STAR);
  const tail = tokens.slice(star + 1);
  const k = Math.min(tail.length, suffix.length);
  if (k === 0 || (tail.length < suffix.length && star === -1)) return false;
  for (let i = 1; i <= k; i++) {
    if (!tokenTakes(tail[tail.length - i], suffix[suffix.length - i])) return false;
  }
  return true;
}

/// A path whose components carry `*`, `?` or `[…]` and can select one of the
/// secret names. Like bash and zsh by default, a wildcard does not match a
/// leading dot, so `ls *` is not a read of `.env`; `.e*` and `.s?h` are.
/// Mirrors `glob_selects_secret` in Rust.
function globSelectsSecret(path: string): boolean {
  const components = path.replace(/\\/g, "/").split("/");
  const isPattern = (c: string) => /[*?[]/.test(c);
  const last = components.length - 1;
  for (let i = 0; i < components.length; i++) {
    const component = components[i];
    const tokens = globTokens(component);
    if (tokens[0] !== ".") continue;
    if (
      isPattern(component) &&
      (SECRET_NAMES.some((name) => globMatches(tokens, [...name])) ||
        globCanStartWith(tokens, [...".env."]))
    ) {
      return true;
    }
    // `.claude/*` and `.c?dex/auth.json`: the agents' own credentials.
    if (
      i + 1 === last &&
      AGENT_DIRS.some((dir) => globMatches(tokens, [...dir])) &&
      (isPattern(component) || isPattern(components[last]))
    ) {
      const file = components[last].toLowerCase();
      if (isPattern(components[last]) || file.includes("credentials") || file.includes("auth")) {
        return true;
      }
    }
  }
  if (!isPattern(components[last])) return false;
  const tokens = globTokens(components[last]);
  return SECRET_EXTENSIONS.some((ext) => globCanEndWith(tokens, [...ext]));
}

const MCP_DESTRUCTIVE = /(delete|remove|destroy|drop|purge|send|publish|deploy|merge|push|force)/i;

/// The engines name the shell differently (Claude `Bash`, Codex `shell`,
/// OpenCode `bash`); one shape before classifying. Mirrors `normalize_tool`.
export function normalizeTool(tool: string): string {
  switch (tool) {
    case "Bash":
    case "bash":
    case "shell":
    case "local_shell":
    case "LocalShell":
    case "commandExecution":
    case "exec_command":
      return "Bash";
    case "edit":
      return "Edit";
    case "write":
      return "Write";
    case "multiedit":
      return "MultiEdit";
    case "read":
      return "Read";
    default:
      return tool;
  }
}

/// The command string of a shell request, whatever its shape.
export function commandOf(input: Record<string, unknown>): string {
  const c = input.command ?? input.cmd;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string").join(" ");
  return "";
}

const HIGH_REASON = /remote|delete|discards|destroys|removes|elevated|truncates|rewrites/i;

export interface Perimeter {
  /// The session's declared allowed hosts; undefined/empty = none declared.
  allowedHosts?: string[];
}

export function tierFor(req: ApprovalRequest, perimeter?: Perimeter): TierInfo {
  // D14: reaching outside the session's declared perimeter is always high
  // tier, whatever the tool — the one gate the console actually controls.
  const outside = hostsOutside(req, perimeter?.allowedHosts);
  if (outside.length > 0) {
    return {
      tier: "high",
      label: "Outside the session perimeter",
      reason: `${outside.join(", ")} is not an allowed host of this session`,
    };
  }
  const inp = req.input ?? {};
  const tool = normalizeTool(req.tool);
  if (tool === "Bash") {
    const cmd = commandOf(inp);
    const a = assessCommand(cmd);
    if (a?.level === "dangerous") return { tier: "high", label: "Irreversible", reason: a.reason };
    const secret = secretArg(cmd);
    if (secret) return { tier: "high", label: "Reads or touches secrets", reason: secret };
    if (a) {
      return HIGH_REASON.test(a.reason)
        ? { tier: "high", label: "Irreversible or external", reason: a.reason }
        : { tier: "medium", label: "Changes the machine", reason: a.reason };
    }
    if (isReadOnlyCommand(cmd))
      return { tier: "low", label: "Read-only", reason: "inspects without changing anything" };
    if (RUNNER.test(cmd))
      return {
        tier: "medium",
        label: "Runs project code",
        reason: "tests, linters and builds execute what the repository says",
      };
    return { tier: "medium", label: "Runs a command", reason: "not in the read-only allowlist" };
  }
  if (tool === "Edit" || tool === "Write" || tool === "MultiEdit" || tool === "NotebookEdit") {
    const path =
      typeof inp.file_path === "string"
        ? inp.file_path
        : typeof inp.path === "string"
          ? inp.path
          : typeof inp.notebook_path === "string"
            ? inp.notebook_path
            : "";
    const rel = path ? toRelative(path, req.cwd) : null;
    const cwd = req.cwd.endsWith("/") ? req.cwd.slice(0, -1) : req.cwd;
    if (SENSITIVE_PATH.test(path) || SENSITIVE_PATH.test(rel ?? ""))
      return {
        tier: "high",
        label: "Touches secrets, hooks or a shell profile",
        reason: rel ?? path,
      };
    const outside = path.startsWith("/") && path !== cwd && !path.startsWith(`${cwd}/`);
    if (outside) return { tier: "high", label: "Writes outside the project", reason: path };
    if (/(^|\/)\.git\//.test(rel ?? path))
      return { tier: "high", label: "Touches secrets or git internals", reason: rel ?? path };
    if (/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(rel ?? path))
      return {
        tier: "medium",
        label: "Edits a test",
        reason: "test files are the evidence; review the diff",
      };
    return { tier: "medium", label: "Edits a file", reason: rel ?? path };
  }
  if (tool === "Read" || tool === "Grep" || tool === "Glob") {
    const path =
      typeof inp.file_path === "string"
        ? inp.file_path
        : typeof inp.path === "string"
          ? inp.path
          : "";
    if (isSecretPath(path)) return { tier: "high", label: "Reads secrets", reason: path };
    // A file pattern names what will be read just as a path does. Grep's
    // `pattern` is a content regex, not a path, and is left alone.
    const fileGlob = tool === "Glob" ? inp.pattern : tool === "Grep" ? inp.glob : undefined;
    if (typeof fileGlob === "string" && isSecretGlob(fileGlob))
      return { tier: "high", label: "Reads secrets", reason: fileGlob };
  }
  if (["Read", "Glob", "Grep", "LS", "TodoWrite", "Task", "TaskOutput"].includes(tool)) {
    return { tier: "low", label: "Read-only", reason: tool };
  }
  // Same tier as `remote_decisions.rs`: leaving the machine is never "read-only".
  if (tool === "WebFetch" || tool === "WebSearch")
    return { tier: "medium", label: "Reaches a host", reason: "outside the machine" };
  if (tool.startsWith("mcp__"))
    return MCP_DESTRUCTIVE.test(tool)
      ? { tier: "high", label: "Tool server: destructive or external", reason: tool }
      : { tier: "medium", label: "Calls a tool server", reason: tool };
  return { tier: "medium", label: "Uses a tool", reason: tool };
}

/// What the user must type to approve a high-tier decision: the word, not a
/// click, is the friction (habit cannot do it for them).
export const CONFIRM_WORD = "approve";
