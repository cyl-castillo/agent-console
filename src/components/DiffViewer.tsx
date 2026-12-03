/// Renders a unified diff with simple +/-/@@ line coloring.
/// Plain text source-of-truth — no syntax highlighting in v0.

import { unifiedLineRefs } from "../lib/reviewComments";
import { LineComment, type CommentTarget } from "./LineComment";

interface Props {
  diff: string;
  empty?: string;
  /// U5a: take line comments for this file and session (read-only without).
  comments?: CommentTarget;
}

export function DiffViewer({ diff, empty = "No changes.", comments }: Props) {
  if (!diff.trim()) {
    return <div className="placeholder">{empty}</div>;
  }
  const lines = diff.split("\n");
  // Line numbers only when the diff takes comments: elsewhere (the preview)
  // it stays the plain diff it was.
  const refs = comments ? unifiedLineRefs(diff) : null;
  return (
    <pre className="diff">
      {lines.map((line, i) => {
        const ref = refs?.[i];
        return (
          <div key={i} className={lineClass(line)}>
            {refs && (
              <span className="mr-2 inline-block w-10 select-none text-right align-top text-faint-foreground">
                {ref && <LineComment target={comments} line={ref} label={ref.newNo ?? ref.oldNo} />}
              </span>
            )}
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "diff-header";
  if (line.startsWith("@@")) return "diff-hunk";
  if (line.startsWith("diff --git") || line.startsWith("index ")) return "diff-meta";
  if (line.startsWith("+")) return "diff-add";
  if (line.startsWith("-")) return "diff-del";
  return "diff-ctx";
}
