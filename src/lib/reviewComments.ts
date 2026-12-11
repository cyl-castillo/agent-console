/// U5a: line comments on the diff, sent to the agent in one prompt.
/// Pure — the store keeps them, the view renders, the ledger records.

export type ReviewSide = "new" | "old";

export interface ReviewComment {
  id: string;
  /// Repo-relative path of the file the diff is of.
  path: string;
  /// 1-based line in the new file; in the old one for a removed line.
  line: number;
  side: ReviewSide;
  /// The line as the diff showed it when the comment was written: the file
  /// may have moved on by the time the agent reads this.
  quote: string;
  text: string;
}

export const COMMENT_TEXT_MAX = 2000;
export const COMMENT_QUOTE_MAX = 200;
/// A review, not a document (the ledger keeps this many too).
export const COMMENTS_MAX = 50;

/// Where a diff line sits: its number on each side, when it has one.
export interface LineRef {
  oldNo: number | null;
  newNo: number | null;
  kind: "add" | "del" | "ctx";
  text: string;
}

/// What a comment on this line points at: the new file's line when the line
/// exists there, the old file's when it was removed.
export function anchorOf(ref: Pick<LineRef, "oldNo" | "newNo">): {
  line: number;
  side: ReviewSide;
} | null {
  if (ref.newNo !== null) return { line: ref.newNo, side: "new" };
  if (ref.oldNo !== null) return { line: ref.oldNo, side: "old" };
  return null;
}

/// One entry per line of a unified diff: where it sits, or null for the
/// lines that are not file content (headers, hunk marks).
export function unifiedLineRefs(diff: string): (LineRef | null)[] {
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  return diff.split("\n").map((line) => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      oldNo = parseInt(m[1], 10);
      newNo = parseInt(m[2], 10);
      inHunk = true;
      return null;
    }
    if (line.startsWith("diff --git")) inHunk = false;
    // "\ No newline at end of file" and anything before the first hunk.
    if (!inHunk || line.startsWith("\\")) return null;
    if (line.startsWith("+")) {
      return { oldNo: null, newNo: newNo++, kind: "add", text: line.slice(1) };
    }
    if (line.startsWith("-")) {
      return { oldNo: oldNo++, newNo: null, kind: "del", text: line.slice(1) };
    }
    return {
      oldNo: oldNo++,
      newNo: newNo++,
      kind: "ctx",
      text: line.startsWith(" ") ? line.slice(1) : line,
    };
  });
}

/// The order a review is read in: file by file as the changes list shows
/// them (files it does not list go last, by name), then down each file.
export function sortComments(
  comments: readonly ReviewComment[],
  fileOrder: readonly string[] = [],
): ReviewComment[] {
  const rank = (p: string) => {
    const i = fileOrder.indexOf(p);
    return i === -1 ? fileOrder.length : i;
  };
  return [...comments].sort(
    (a, b) =>
      rank(a.path) - rank(b.path) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      // A removed line and the line that took its number: the old one first.
      (a.side === b.side ? 0 : a.side === "old" ? -1 : 1),
  );
}

/// `src/a.ts:12`, or `src/a.ts:12 (removed line)` for the old file's line.
export function referenceOf(c: Pick<ReviewComment, "path" | "line" | "side">): string {
  return `${c.path}:${c.line}${c.side === "old" ? " (removed line)" : ""}`;
}

const indent = (text: string) =>
  text
    .split("\n")
    .map((l) => `   ${l}`)
    .join("\n");

/// The prompt the agent gets: every comment with its reference, the line it
/// was written on and the comment, in reading order. Empty for no comments.
export function buildReviewPrompt(
  comments: readonly ReviewComment[],
  fileOrder: readonly string[] = [],
): string {
  const ordered = sortComments(comments, fileOrder);
  if (ordered.length === 0) return "";
  const head =
    ordered.length === 1
      ? "Review comment on the current changes:"
      : `Review comments on the current changes (${ordered.length}):`;
  const body = ordered.map((c, i) => {
    const quote = c.quote.trim();
    return [
      `${i + 1}. ${referenceOf(c)}`,
      ...(quote ? [`   > ${quote}`] : []),
      indent(c.text.trim()),
    ].join("\n");
  });
  return `${head}\n\n${body.join("\n\n")}`;
}

/// A comment's text and quote as they are kept: trimmed and bounded. Null
/// when there is nothing to say.
export function cleanComment(text: string, quote: string): { text: string; quote: string } | null {
  const t = text.trim().slice(0, COMMENT_TEXT_MAX);
  if (!t) return null;
  return { text: t, quote: quote.trim().slice(0, COMMENT_QUOTE_MAX) };
}
