import { useCallback, useEffect, useState } from "react";

import { useTerminalsStore } from "../stores/terminalsStore";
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
        <span className="spacer" />
        <button className="btn wt-merge-btn" onClick={() => setDialog("merge")}>
          Merge into {wt.baseBranch}
        </button>
        <button className="btn btn-ghost wt-discard-btn" onClick={() => setDialog("discard")}>
          Discard
        </button>
      </div>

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
