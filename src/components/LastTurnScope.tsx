import { promptExcerpt, type LastTurn } from "../lib/lastTurn";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";

/// U5b: what the diff is showing while its scope is "last turn" — which
/// turn, the files it changed (pick one), and what the view cannot show.
export function LastTurnScope({
  turn,
  file,
  onPick,
  error,
  truncated,
}: {
  /// Null: the session has no finished turn with both snapshots.
  turn: LastTurn | null;
  file: string | null;
  onPick: (path: string) => void;
  error: string | null;
  truncated: boolean;
}) {
  if (!turn) {
    return (
      <p
        className="m-0 border-b border-border px-3 py-2 font-sans text-small text-muted-foreground"
        data-testid="last-turn-none"
      >
        No finished turn to show yet. The diff of a turn is taken between the snapshots the console
        makes at its prompt and at its end; this session has no turn with both.
      </p>
    );
  }
  return (
    <section
      aria-label="Last turn"
      className="border-b border-border px-3 py-2 font-sans"
      data-testid="last-turn-scope"
    >
      <p className="m-0 text-small text-foreground">
        <span className="text-muted-foreground">Changed by the last finished turn: </span>
        {promptExcerpt(turn.prompt) || "(no prompt text)"}
      </p>
      {turn.newerRunning && (
        <p className="m-0 mt-1 text-caption text-warn">
          A newer turn is running. Its changes show here once it ends.
        </p>
      )}
      {turn.files.length === 0 ? (
        <p className="m-0 mt-1 text-caption text-muted-foreground">This turn changed no file.</p>
      ) : (
        <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-1 p-0">
          {turn.files.map((f) => (
            <li key={f.path}>
              <Button
                type="button"
                variant={f.path === file ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={f.path === file}
                onClick={() => onPick(f.path)}
              >
                <Chip mono>{f.status}</Chip> {f.path}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {turn.filesTruncated && (
        <p className="m-0 mt-1 text-caption text-faint-foreground">
          The turn changed more files than the ledger lists.
        </p>
      )}
      {truncated && (
        <p className="m-0 mt-1 text-caption text-faint-foreground">
          This diff is cut here for display; the whole of it is in git.
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 mt-1 text-small text-danger">
          Couldn't show this turn's diff: {error}
        </p>
      )}
    </section>
  );
}
