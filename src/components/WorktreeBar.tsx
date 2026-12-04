import { useCallback, useEffect, useState } from "react";

import { usePrStore } from "../stores/prStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { useToastStore } from "../stores/toastStore";
import { samePath } from "../lib/sessionCheckout";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ipc } from "../ipc/tauri";
import type { WorktreeStatusInfo } from "../types/domain";
import { worktreeStateLabel } from "../lib/worktreeState";
import { WorktreeDialogs } from "./WorktreeDialogs";

/// Lifecycle bar for worktree sessions, shown on top of the Sessions centre: where the
/// session branch stands vs its base, plus the two exits — merge back or
/// discard. Renders nothing for sessions that run in the project checkout.
export function WorktreeBar() {
  const sessions = useTerminalsStore((s) => s.sessions);
  const activeId = useTerminalsStore((s) => s.activeId);

  const session = sessions.find((s) => s.id === activeId);
  const wt = session?.worktree;

  const [st, setSt] = useState<WorktreeStatusInfo | null>(null);
  const [dialog, setDialog] = useState<"merge" | "discard" | null>(null);
  // U6b: the branch's pull request was merged and nothing was committed
  // here since — the session can be put away. Offered, never done alone.
  const merged = usePrStore((s) =>
    wt ? s.checkouts.find((c) => samePath(c.path, wt.path))?.merged : undefined,
  );
  const [archiving, setArchiving] = useState(false);

  const refresh = useCallback(() => {
    if (!wt) return;
    ipc
      .worktreeStatus(wt)
      .then(setSt)
      .catch(() => setSt(null));
  }, [wt]);

  useEffect(() => {
    setSt(null);
    if (!wt) return;
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [wt, refresh]);

  if (!session || !wt) return null;

  const stateLabel = st ? worktreeStateLabel(st) : "…";

  const archiveAndCleanUp = async () => {
    try {
      // The worktree first: if git refuses, the session stays as it is.
      await ipc.worktreeDiscard(wt, true);
      const store = useTerminalsStore.getState();
      store.markStopped(session.id);
      store.archive(session.id);
      useToastStore
        .getState()
        .show(`${session.name} archived — worktree and ${wt.branch} removed`, "success");
      void usePrStore.getState().refresh();
    } catch (e) {
      useToastStore.getState().show(`Couldn't clean up the worktree: ${e}`, "error");
    }
  };

  return (
    <>
      <div className="worktree-bar">
        <span className="wt-glyph" aria-hidden>
          ⎇
        </span>
        <span className="wt-branch" title={wt.path}>
          {wt.branch}
        </span>
        <span className="wt-base">→ {wt.baseBranch}</span>
        <span
          className="wt-state"
          title="Uncommitted files in the worktree · commits ahead of / behind the base branch"
        >
          {stateLabel}
        </span>
        {merged && (
          <span className="wt-state" data-testid="worktree-merged">
            PR #{merged.number} merged
          </span>
        )}
        <span className="spacer" />
        {merged && (
          <button className="btn btn-primary" onClick={() => setArchiving(true)}>
            Archive and clean up…
          </button>
        )}
        <button className="btn wt-merge-btn" onClick={() => setDialog("merge")}>
          Merge into {wt.baseBranch}
        </button>
        <button className="btn btn-ghost wt-discard-btn" onClick={() => setDialog("discard")}>
          Discard
        </button>
      </div>

      <ConfirmDialog
        open={archiving}
        danger={!!st && st.dirtyFiles > 0}
        title={`Archive ${session.name}?`}
        confirmLabel="Archive and clean up"
        message={
          `Pull request #${merged?.number ?? ""} was merged, and this worktree is on the merged commit.\n\n` +
          `The session moves to History, where its conversation stays readable. ` +
          `The worktree checkout and the local ${wt.branch} branch are deleted, so it cannot be resumed there.` +
          (st && st.dirtyFiles > 0
            ? `\n\n${st.dirtyFiles} uncommitted file${st.dirtyFiles === 1 ? "" : "s"} in the worktree will be lost.`
            : "")
        }
        onResolve={(yes) => {
          setArchiving(false);
          if (yes) void archiveAndCleanUp();
        }}
      />
      {dialog && (
        <WorktreeDialogs
          kind={dialog}
          wt={wt}
          st={st}
          sessionIds={[session.id]}
          onClose={() => setDialog(null)}
          onChanged={refresh}
        />
      )}
    </>
  );
}
