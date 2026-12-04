import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { GitBranch, Plus, RotateCw } from "lucide-react";

import { ipc } from "../ipc/tauri";
import { ciLabel, ciTone } from "../lib/prInbox";
import { samePath } from "../lib/sessionCheckout";
import { usePrStore } from "../stores/prStore";
import { useShellStore } from "../stores/shellStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import type { WorktreeOverview, WorktreeRow } from "../types/domain";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { EmptyState } from "../ui/EmptyState";
import { WorktreeDialogs } from "./WorktreeDialogs";

/// U6b: every worktree of the project in one place — whose it is, where it
/// stands, its pull request — with the same two exits the session's own bar
/// has. Only worktrees a session of this console made can be merged or
/// removed from here; the rest (a room's, a fan-out's, one made by hand) are
/// listed and left alone.
export function WorktreesPanel() {
  const sessions = useTerminalsStore((s) => s.sessions);
  const setActive = useTerminalsStore((s) => s.setActive);
  const goTo = useShellStore((s) => s.goTo);
  const openChooser = useShellStore((s) => s.openChooser);
  const checkouts = usePrStore((s) => s.checkouts);
  const [data, setData] = useState<WorktreeOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<{ kind: "merge" | "discard"; row: WorktreeRow } | null>(
    null,
  );

  const load = useCallback(() => {
    setLoading(true);
    ipc
      .worktreeOverview()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    // A commit or an edit in the checkout on stage moves these numbers.
    const un = listen("git://changed", load);
    return () => void un.then((f) => f());
  }, [load]);

  const rows = data?.worktrees ?? [];
  const base = data?.baseBranch ?? "";
  const sessionsOf = (row: WorktreeRow) =>
    sessions.filter((s) => s.worktree && samePath(s.worktree.path, row.path));

  return (
    <div
      className="flex h-full flex-col overflow-auto font-sans"
      data-testid="worktrees-panel"
      aria-busy={loading || undefined}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 flex-1 text-small text-muted-foreground">
          {base
            ? `Ahead and behind are counted against ${base}, the branch the project's checkout is on.`
            : "The project's checkout is on no branch, so nothing can be counted or merged."}
        </span>
        <Button
          variant="ghost"
          size="sm"
          icon={<RotateCw size={12} />}
          disabled={loading}
          onClick={load}
        >
          Refresh
        </Button>
        <Button size="sm" icon={<Plus size={12} />} onClick={openChooser}>
          New session…
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 px-3 py-2 text-small text-danger">
          Couldn't read the worktrees: {error}
        </p>
      )}
      {data && rows.length === 0 && (
        <EmptyState
          icon={<GitBranch />}
          title="No worktrees"
          description="A session started in its own worktree shows up here. Pick “worktree” when you start one."
          className="h-full"
        />
      )}
      <ul className="m-0 flex list-none flex-col gap-1.5 p-3" aria-label="Worktrees">
        {rows.map((row) => {
          const own = sessionsOf(row);
          const checkout = checkouts.find((c) => samePath(c.path, row.path));
          const pr = checkout?.pr;
          const merged = pr ? undefined : checkout?.merged;
          return (
            <li
              key={row.path}
              className="flex flex-col gap-1.5 rounded-2 border border-border bg-surface-1 px-2.5 py-2"
              data-testid={`worktree-${row.branch}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-code text-body text-foreground">{row.branch}</span>
                {own.length > 0 ? (
                  own.map((s) => (
                    <Chip key={s.id} tone="accent">
                      {s.name}
                    </Chip>
                  ))
                ) : (
                  <Chip>no session</Chip>
                )}
                {!row.error && (
                  <>
                    <Chip tone={row.dirtyFiles > 0 ? "warn" : "neutral"}>
                      {row.dirtyFiles} uncommitted
                    </Chip>
                    <Chip>{row.ahead} ahead</Chip>
                    {row.behind > 0 && <Chip>{row.behind} behind</Chip>}
                  </>
                )}
                {pr && (
                  <Chip tone={ciTone(pr.ci)} data-testid="worktree-pr">
                    #{pr.number} · {ciLabel(pr.ci)}
                  </Chip>
                )}
                {merged && (
                  <Chip tone="purple" data-testid="worktree-pr">
                    #{merged.number} · merged
                  </Chip>
                )}
              </div>
              <span
                className="truncate font-code text-caption text-muted-foreground"
                title={row.path}
              >
                {row.path}
              </span>
              {row.error && (
                <span className="text-small text-danger">Couldn't read it: {row.error}</span>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {own.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setActive(own[0].id);
                      goTo("sessions");
                    }}
                  >
                    Open session
                  </Button>
                )}
                {row.managed ? (
                  <>
                    <Button
                      size="sm"
                      disabled={!base}
                      onClick={() => setDialog({ kind: "merge", row })}
                    >
                      Merge…
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDialog({ kind: "discard", row })}
                    >
                      Discard…
                    </Button>
                  </>
                ) : (
                  <span className="text-small text-muted-foreground">
                    Not made by a session here: listed only. Remove it where it was created.
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {dialog && (
        <WorktreeDialogs
          kind={dialog.kind}
          wt={
            // A session knows the base its branch was cut from; a worktree
            // with no session is counted against the project's branch.
            sessionsOf(dialog.row)[0]?.worktree ?? {
              path: dialog.row.path,
              branch: dialog.row.branch,
              baseBranch: base,
            }
          }
          st={dialog.row.error ? null : dialog.row}
          sessionIds={sessionsOf(dialog.row).map((s) => s.id)}
          onClose={() => setDialog(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
