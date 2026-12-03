import { useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { anchorOf, referenceOf, type LineRef } from "../lib/reviewComments";
import { commentsFor, useReviewCommentsStore } from "../stores/reviewCommentsStore";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Field";
import { Popover } from "../ui/Popover";

/// Where a diff's line comments go: the file the diff is of and the session
/// whose agent will get them. Absent ⇒ the diff is read-only, as before.
export interface CommentTarget {
  sessionId: string;
  path: string;
}

/// U5a: the gutter of one diff line, as a button that opens a comment box.
/// Shows the line's number (what it replaces), marked when the line already
/// has comments. Renders the bare number when the diff takes no comments.
export function LineComment({
  target,
  line,
  label,
}: {
  target?: CommentTarget;
  line: Pick<LineRef, "oldNo" | "newNo" | "text">;
  /// What the gutter shows for this line (its number on that side).
  label: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const add = useReviewCommentsStore((s) => s.add);
  const comments = useReviewCommentsStore(commentsFor(target?.sessionId));
  const anchor = anchorOf(line);
  if (!target || !anchor || label === null) return <>{label ?? ""}</>;

  const at = { path: target.path, ...anchor };
  const here = comments.filter(
    (c) => c.path === at.path && c.line === at.line && c.side === at.side,
  ).length;
  const ref = referenceOf(at);
  const save = () => {
    if (add(target.sessionId, { ...at, quote: line.text }, text)) {
      setText("");
      setOpen(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="right"
      title={`Comment on ${ref}`}
      className="w-80"
      trigger={
        <button
          type="button"
          className={
            "unbutton inline-flex w-full items-center justify-end gap-1 rounded-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring " +
            (here > 0 ? "font-semibold text-primary" : "")
          }
          aria-label={here > 0 ? `Comment on ${ref} (${here} already)` : `Comment on ${ref}`}
          data-testid={`line-comment-${anchor.side}-${anchor.line}`}
        >
          {here > 0 && <MessageSquarePlus size={10} aria-hidden />}
          {label}
        </button>
      }
    >
      <div className="flex flex-col gap-2">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              save();
            }
          }}
          rows={3}
          autoFocus
          aria-label={`Comment on ${ref}`}
          placeholder="What should the agent change here?"
        />
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-caption text-muted-foreground">
            Kept until you send the review.
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" disabled={!text.trim()} onClick={save}>
            Add comment
          </Button>
        </div>
      </div>
    </Popover>
  );
}
