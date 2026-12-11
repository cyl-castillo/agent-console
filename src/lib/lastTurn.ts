import type { TimelineTurn } from "../stores/proofStore";

/// U5b: the scope "last turn" of the Changes diff.
///
/// The last turn here is the session's most recent turn that closed with
/// both of its snapshots in the ledger (`preSha` at the prompt, `postSha` at
/// the end): the pair a diff can be taken between. A turn still running has
/// no end to diff to, so it is not the one shown — it is only said to exist.

export interface LastTurn {
  turnId: string | null;
  prompt: string;
  preSha: string;
  postSha: string;
  endTs: number;
  /// The files the turn changed, from the ledger's record at its end, each
  /// as a usable path (see `ledgerFilePath`).
  files: { status: string; path: string }[];
  /// The ledger cut the list of files (a very large turn).
  filesTruncated: boolean;
  /// A newer turn is running: what is shown is the one before it.
  newerRunning: boolean;
}

/// The file an entry of the ledger's `filesChanged` names, as a path git and
/// the human can use.
///
/// The ledger keeps what `git diff --name-status` printed. For a rename or
/// a copy that is `old<TAB>new`: the file that exists after the turn is the
/// new one. And a name with bytes outside ASCII, a quote or a control
/// character is printed C-quoted (`"caf\303\251.txt"`): it is decoded back.
export function ledgerFilePath(entry: { status: string; path: string }): string {
  const raw =
    /^[RC]/.test(entry.status) && entry.path.includes("\t")
      ? entry.path.slice(entry.path.lastIndexOf("\t") + 1)
      : entry.path;
  return unquoteGitPath(raw.trim());
}

const SIMPLE_ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92,
};

/// Undo git's C-style quoting of a path. A name that is not quoted, or whose
/// quoting does not parse, is returned as it came.
export function unquoteGitPath(name: string): string {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const body = name.slice(1, -1);
  const bytes: number[] = [];
  const enc = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      bytes.push(...enc.encode(ch));
      continue;
    }
    const next = body[i + 1];
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(i + 1));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else if (next !== undefined && next in SIMPLE_ESCAPES) {
      bytes.push(SIMPLE_ESCAPES[next]);
      i += 1;
    } else {
      return name;
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return name;
  }
}

export function lastTurnOf(turns: readonly TimelineTurn[]): LastTurn | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.endTs === null || !t.preSha || !t.postSha) continue;
    return {
      turnId: t.turnId,
      prompt: t.prompt,
      preSha: t.preSha,
      postSha: t.postSha,
      endTs: t.endTs,
      files: t.files.map((f) => ({ status: f.status, path: ledgerFilePath(f) })),
      filesTruncated: t.filesTruncated,
      newerRunning: turns.slice(i + 1).some((n) => n.endTs === null),
    };
  }
  return null;
}

/// Which of the turn's files the diff shows: the one selected in the changes
/// list when the turn touched it, else the turn's first file.
export function turnFileFor(turn: LastTurn, selected: string | null): string | null {
  if (selected && turn.files.some((f) => f.path === selected)) return selected;
  return turn.files[0]?.path ?? null;
}

/// One line for the prompt that started the turn.
export function promptExcerpt(prompt: string, max = 80): string {
  const line = prompt.trim().split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
