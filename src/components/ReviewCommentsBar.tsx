import { useState } from "react";
import { cn } from "@/lib/cn";
import { Send, Trash2, X } from "lucide-react";
import { profileFor } from "../agents/profiles";
import { referenceOf, sortComments } from "../lib/reviewComments";
import { commentsFor, useReviewCommentsStore } from "../stores/reviewCommentsStore";
import { useToastStore } from "../stores/toastStore";
import type { TerminalSession } from "../stores/terminalsStore";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

/// The diff column scrolls as one: the review stays pinned above it, so what
/// has been gathered and the way to send it are never scrolled away.
const HINT =
  "sticky top-0 z-10 m-0 border-b border-border bg-background px-3 py-1.5 font-sans text-caption text-muted-foreground";

/// U5a: the review in progress — the line comments gathered on this
/// session's diff, with the two things to do with them: send them to its
/// agent as one prompt, or discard them. Says how to start when empty.
export function ReviewCommentsBar({
  session,
  projectRoot,
  fileOrder,
}: {
  session: TerminalSession | undefined;
  projectRoot: string | undefined;
  /// The changes list's order: the review is read file by file as listed.
  fileOrder: readonly string[];
}) {
  const comments = useReviewCommentsStore(commentsFor(session?.id));
  const remove = useReviewCommentsStore((s) => s.remove);
  const discard = useReviewCommentsStore((s) => s.discard);
  const send = useReviewCommentsStore((s) => s.send);
  const [busy, setBusy] = useState(false);
  // Folded by default: the diff under it is what is being read.
  const [listOpen, setListOpen] = useState(false);

  if (!session) {
    return <p className={HINT}>Open a session to comment on its changes.</p>;
  }
  const engine = profileFor(session.agent).label;
  if (comments.length === 0) {
    return (
      <p className={HINT} data-testid="review-hint">
        Click a line number to comment on it. Comments are sent to {engine} together, as one prompt.
      </p>
    );
  }

  const ordered = sortComments(comments, fileOrder);
  const onSend = () => {
    if (!projectRoot) return;
    setBusy(true);
    void send(session, projectRoot, fileOrder)
      .then((prompt) => {
        if (prompt) {
          useToastStore
            .getState()
            .show(
              `Review queued for ${session.name}: it goes out when ${engine} can take it`,
              "success",
            );
        }
      })
      .finally(() => setBusy(false));
  };

  return (
    <section
      aria-label="Review comments"
      className="sticky top-0 z-10 border-b border-border bg-surface-1 px-3 py-2 font-sans"
      data-testid="review-bar"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small font-medium text-foreground">
          {comments.length} review {comments.length === 1 ? "comment" : "comments"}
        </span>
        <span className="min-w-0 truncate text-caption text-muted-foreground">
          one prompt to {engine}, recorded in the ledger
        </span>
        <span className="ml-auto" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={listOpen}
          aria-controls="review-comments-list"
          onClick={() => setListOpen((v) => !v)}
        >
          {listOpen ? "Hide" : "Show"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={<Trash2 size={12} />}
          disabled={busy}
          onClick={() => discard(session.id)}
        >
          Discard all
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          icon={<Send size={12} />}
          disabled={busy || !projectRoot}
          onClick={onSend}
          data-testid="review-send"
        >
          Send to {engine}
        </Button>
      </div>
      <ol
        id="review-comments-list"
        hidden={!listOpen}
        className={cn(
          "m-0 mt-2 max-h-28 list-none flex-col gap-1 overflow-auto p-0",
          listOpen && "flex",
        )}
      >
        {ordered.map((c) => (
          <li
            key={c.id}
            className="flex items-start gap-2 rounded-2 border border-border bg-background px-2 py-1"
          >
            <span className="shrink-0 font-code text-caption text-muted-foreground">
              {referenceOf(c)}
            </span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-small text-foreground">
              {c.text}
            </span>
            <IconButton
              label={`Remove the comment on ${referenceOf(c)}`}
              icon={<X size={12} />}
              onClick={() => remove(session.id, c.id)}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}
