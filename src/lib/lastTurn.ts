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
  /// The files the turn changed, as the ledger recorded them at its end.
  files: { status: string; path: string }[];
  /// The ledger cut the list of files (a very large turn).
  filesTruncated: boolean;
  /// A newer turn is running: what is shown is the one before it.
  newerRunning: boolean;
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
      files: t.files,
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
