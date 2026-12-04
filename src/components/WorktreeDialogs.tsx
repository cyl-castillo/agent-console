import { useState } from "react";

import { useTerminalsStore } from "../stores/terminalsStore";
import { useChangesStore } from "../stores/changesStore";
import { useToastStore } from "../stores/toastStore";
import { ipc } from "../ipc/tauri";
import { Modal } from "./Modal";
import { worktreeStateLabel } from "../lib/worktreeState";
import type { MergeOutcome, WorktreeRef, WorktreeStatusInfo } from "../types/domain";

interface Props {
  kind: "merge" | "discard";
  wt: WorktreeRef;
  /// Where the worktree stands, when known: the dialogs say what would be lost.
  st: WorktreeStatusInfo | null;
  /// The sessions that live in this worktree: they close when it is torn down.
  sessionIds: string[];
  onClose: () => void;
  /// The worktree changed (merged, or gone): the opener reads it again.
  onChanged: () => void;
}

/// The two exits of a worktree — merge back or discard — as dialogs. Each is
/// one explicit click on a button that says what it does; nothing here runs
/// on its own. Shared by the session's worktree bar and the worktrees view.
export function WorktreeDialogs({ kind, wt, st, sessionIds, onClose, onChanged }: Props) {
  const closeSession = useTerminalsStore((s) => s.close);
  const refreshChanges = useChangesStore((s) => s.refresh);
  const show = useToastStore((s) => s.show);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<MergeOutcome | null>(null);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const closes = sessionIds.length > 0;

  const closeDialog = () => {
    if (busy) return;
    onClose();
  };

  const closeSessions = async () => {
    for (const id of sessionIds) await closeSession(id);
  };

  const doMerge = async (deleteAfter: boolean) => {
    setBusy(true);
    setErr(null);
    setConflicts(null);
    try {
      const outcome = await ipc.worktreeMerge(wt, deleteAfter);
      if (!outcome.merged) {
        setConflicts(outcome);
        return;
      }
      show(`Merged ${wt.branch} into ${wt.baseBranch}`, "success");
      if (deleteAfter) await closeSessions();
      onChanged();
      refreshChanges();
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const doDiscard = async () => {
    setBusy(true);
    setErr(null);
    try {
      await ipc.worktreeDiscard(wt, deleteBranch);
      show(
        deleteBranch
          ? `Discarded ${wt.branch} (worktree and branch deleted)`
          : `Worktree removed — branch ${wt.branch} kept`,
        "info",
      );
      await closeSessions();
      onChanged();
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = st ? worktreeStateLabel(st) : "…";

  return (
    <>
      {kind === "merge" && (
        <Modal onClose={closeDialog} className="wt-modal" ariaLabel="Merge session worktree">
          <h3>
            Merge {wt.branch} into {wt.baseBranch}
          </h3>
          <p className="wt-modal-line">
            Uncommitted work in the worktree is committed first, then merged into{" "}
            <strong>{wt.baseBranch}</strong> in your main checkout (which must be on {wt.baseBranch}
            ). A conflicted merge is aborted — your checkout is left untouched.
          </p>
          {st && <p className="wt-modal-line wt-modal-meta">{stateLabel}</p>}
          {conflicts && (
            <div className="wt-modal-conflicts">
              <p>Merge conflicts — nothing was changed. Conflicting files:</p>
              <ul>
                {conflicts.conflictFiles.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              <p className="wt-modal-meta">
                Resolve by updating {wt.baseBranch} or the session branch, then retry.
              </p>
            </div>
          )}
          {err && <p className="wt-modal-error">{err}</p>}
          <div className="wt-modal-actions">
            <button className="btn" disabled={busy} onClick={() => doMerge(false)}>
              {closes ? <>Merge &amp; keep session</> : <>Merge &amp; keep worktree</>}
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => doMerge(true)}>
              Merge &amp; clean up
            </button>
            <span className="spacer" />
            <button className="btn btn-ghost" disabled={busy} onClick={closeDialog}>
              Cancel
            </button>
          </div>
          <p className="wt-modal-meta">
            “Clean up” deletes the worktree checkout and the {wt.branch} branch after a successful
            merge{closes ? ", and closes this session" : ""}.
          </p>
        </Modal>
      )}

      {kind === "discard" && (
        <Modal onClose={closeDialog} className="wt-modal" ariaLabel="Discard session worktree">
          <h3>Discard {wt.branch}?</h3>
          <p className="wt-modal-line">
            Deletes the worktree checkout
            {st && st.dirtyFiles > 0 ? (
              <>
                {" "}
                —{" "}
                <strong>
                  {st.dirtyFiles} uncommitted file{st.dirtyFiles === 1 ? "" : "s"} will be lost
                </strong>
              </>
            ) : null}
            .{closes ? " The session terminal closes." : ""}
          </p>
          <label className="wt-modal-check">
            <input
              type="checkbox"
              checked={deleteBranch}
              onChange={(e) => setDeleteBranch(e.target.checked)}
            />
            <span>
              Also delete the <code>{wt.branch}</code> branch
              {st && st.ahead > 0 ? (
                <>
                  {" "}
                  —{" "}
                  <strong>
                    its {st.ahead} commit{st.ahead === 1 ? "" : "s"} are lost too
                  </strong>
                </>
              ) : null}
            </span>
          </label>
          {err && <p className="wt-modal-error">{err}</p>}
          <div className="wt-modal-actions">
            <button className="btn wt-danger" disabled={busy} onClick={doDiscard}>
              {deleteBranch ? "Discard worktree + branch" : "Discard worktree, keep branch"}
            </button>
            <span className="spacer" />
            <button className="btn btn-ghost" disabled={busy} onClick={closeDialog}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
