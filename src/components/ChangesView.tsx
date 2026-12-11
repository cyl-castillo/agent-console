import { useEffect, useMemo, useRef, useState } from "react";

import { useChangesStore } from "../stores/changesStore";
import { DiffViewer } from "./DiffViewer";
import { CreatePrDialog } from "./CreatePrDialog";
import { LastTurnScope } from "./LastTurnScope";
import { usePrStore } from "../stores/prStore";
import { ReviewCommentsBar } from "./ReviewCommentsBar";
import { lastTurnOf, turnFileFor } from "../lib/lastTurn";
import { ipc } from "../ipc/tauri";
import { useSessionTimeline } from "../app/v2/conversation/useSessionTimeline";
import { SideBySideDiffViewer } from "./SideBySideDiffViewer";
import { ChangeTree } from "./ChangeTree";
import { BranchSwitcher } from "./BranchSwitcher";
import { useSessionStore } from "../stores/sessionStore";
import { useTerminalsStore } from "../stores/terminalsStore";
import { confirmDialog } from "../stores/confirmStore";

const SUBJECT_LIMIT = 72;

export function ChangesView() {
  const {
    status,
    selected,
    diff,
    error,
    commitMessage,
    committing,
    recentMessages,
    refresh,
    setSelected,
    setCommitMessage,
    stage,
    unstage,
    stageMany,
    unstageMany,
    revert,
    revertAll,
    commit,
    loadCommitHistory,
    loadHeadMessage,
    push,
    openPr,
    pushing,
    attachProof,
    setAttachProof,
    branches,
  } = useChangesStore();

  const [diffMode, setDiffMode] = useState<"unified" | "split">("split");
  // U6a: the pull request can be created from here.
  const [createPrOpen, setCreatePrOpen] = useState(false);
  // The PR store answers for the branch it last asked about: after a
  // checkout that may be another one, so its PR is not this branch's.
  const overviewBranch = usePrStore((s) => s.overview?.branch ?? null);
  const overviewHasPr = usePrStore((s) => !!s.overview?.pr);
  const branchName = status?.branch ?? null;
  const hasPr = overviewHasPr && overviewBranch === branchName;
  useEffect(() => {
    // Another branch on stage than the one the PR store asked about: ask
    // about this one now, not at the next slow poll.
    if (branchName && overviewBranch && overviewBranch !== branchName) {
      void usePrStore.getState().refresh();
    }
  }, [branchName, overviewBranch]);
  // U5a: line comments go to the agent of the session on stage.
  const activeSession = useTerminalsStore((s) => s.sessions.find((t) => t.id === s.activeId));
  const projectRoot = useSessionStore((s) => s.project?.root);
  // U5b: the diff's scope — everything not committed, or only what the
  // session's last finished turn changed (between its two snapshots).
  const [scope, setScope] = useState<"all" | "turn">("all");
  const { turns } = useSessionTimeline();
  const lastTurn = useMemo(() => lastTurnOf(turns), [turns]);
  const [turnPick, setTurnPick] = useState<string | null>(null);
  const turnFile =
    scope === "turn" && lastTurn ? turnFileFor(lastTurn, turnPick ?? selected) : null;
  // The answer is kept with what it answers: a diff is shown (and takes
  // comments) only for the file and the snapshots it was asked for, never
  // the previous file's while the next one loads.
  const turnKey =
    turnFile && lastTurn ? `${turnFile}\n${lastTurn.preSha}\n${lastTurn.postSha}` : null;
  const [turnDiff, setTurnDiff] = useState<{
    key: string;
    diff: string;
    truncated: boolean;
    error: string | null;
  } | null>(null);
  const preSha = lastTurn?.preSha;
  const postSha = lastTurn?.postSha;
  useEffect(() => {
    if (!turnKey || !turnFile || !preSha || !postSha) return;
    // A slower answer for a file no longer shown must not replace this one.
    let current = true;
    ipc
      .gitDiffTurnFile(turnFile, preSha, postSha)
      .then((r) => current && setTurnDiff({ key: turnKey, ...r, error: null }))
      .catch(
        (e) =>
          current &&
          setTurnDiff({
            key: turnKey,
            diff: "",
            truncated: false,
            error: String(e).slice(0, 200),
          }),
      );
    return () => {
      current = false;
    };
  }, [turnKey, turnFile, preSha, postSha]);
  const turnAnswer = turnDiff && turnDiff.key === turnKey ? turnDiff : null;
  const turnLoading = scope === "turn" && !!turnKey && !turnAnswer;
  const shownFile = scope === "turn" ? turnFile : selected;
  const shownDiff = scope === "turn" ? (turnAnswer?.diff ?? "") : diff;
  const commentTarget =
    activeSession && shownFile && !turnLoading
      ? { sessionId: activeSession.id, path: shownFile }
      : undefined;
  const fileOrder = useMemo(() => (status?.changes ?? []).map((c) => c.path), [status]);
  const [amend, setAmend] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const commitRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onFocus = () => commitRef.current?.focus();
    window.addEventListener("ac:focus-commit", onFocus);
    return () => window.removeEventListener("ac:focus-commit", onFocus);
  }, []);

  useEffect(() => {
    if (!status) refresh();
    loadCommitHistory();
  }, [status, refresh, loadCommitHistory]);

  // When the user toggles Amend on and the box is empty, prefill with HEAD msg.
  useEffect(() => {
    if (!amend) return;
    if (commitMessage.trim().length > 0) return;
    loadHeadMessage().then((m) => {
      if (m && useChangesStore.getState().commitMessage.trim().length === 0) {
        setCommitMessage(m);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amend]);

  const { staged, unstaged, stagedCount } = useMemo(() => {
    const all = status?.changes ?? [];
    return {
      staged: all.filter((c) => c.staged),
      unstaged: all.filter((c) => !c.staged),
      stagedCount: all.filter((c) => c.staged).length,
    };
  }, [status]);

  if (error) {
    return (
      <div className="changes">
        <div className="placeholder" style={{ color: "var(--danger)", padding: 16 }}>
          {error}
          <div style={{ marginTop: 12 }}>
            <button onClick={refresh}>Retry</button>
          </div>
        </div>
      </div>
    );
  }
  if (!status) {
    return <div className="placeholder">Loading…</div>;
  }
  if (!status.isRepo) {
    return (
      <div className="placeholder" style={{ padding: 24 }}>
        <div style={{ fontSize: 14, marginBottom: 8 }}>Not a git repository</div>
        <div style={{ fontSize: 12 }}>
          Initialize one with <code>git init</code> from the terminal to track changes here.
        </div>
      </div>
    );
  }

  const allChanges = status.changes;

  // Reverting is irreversible, but in two different ways: a tracked file is
  // reset to its last commit (uncommitted edits lost), while an UNTRACKED file
  // is deleted from disk outright (git can't bring it back). Make the confirm
  // honest about which one is about to happen.
  const confirmRevert = async (path: string) => {
    const change = allChanges.find((c) => c.path === path);
    const untracked = !!change?.untracked;
    const message = untracked
      ? `Delete the new file "${path}"?\n\n` +
        `It isn't tracked by git, so this permanently removes it from disk and can't be undone.`
      : `Discard uncommitted changes in "${path}"?\n\n` +
        `The file returns to its last committed state. This can't be undone.`;
    if (
      await confirmDialog({
        title: untracked ? "Delete file" : "Discard changes",
        message,
        confirmLabel: untracked ? "Delete" : "Discard",
        danger: true,
      })
    )
      revert(path);
  };

  const confirmRevertAll = async () => {
    // The set the dialog counts is the set that gets discarded, whatever the
    // tree looks like by the time the human confirms.
    const confirmed = allChanges.map((c) => c.path);
    const untracked = allChanges.filter((c) => c.untracked).length;
    const tracked = allChanges.length - untracked;
    const lines = [`Discard all ${allChanges.length} change(s)?`, ""];
    if (tracked) lines.push(`• Revert ${tracked} edited file(s) to their last commit`);
    if (untracked) lines.push(`• Permanently DELETE ${untracked} new file(s) from disk`);
    lines.push("", "This can't be undone.");
    if (
      await confirmDialog({
        title: "Discard all changes",
        message: lines.join("\n"),
        confirmLabel: "Discard all",
        danger: true,
      })
    )
      revertAll(confirmed);
  };

  const canCommit = (amend || stagedCount > 0) && commitMessage.trim().length > 0 && !committing;
  const current = branches.find((b) => b.name === status.branch);
  const ahead = current?.ahead ?? 0;
  const hasUpstream = !!current?.upstream;
  const pushTitle = pushing
    ? "Pushing…"
    : !hasUpstream
      ? `Push ${status.branch ?? "this branch"} and set its upstream`
      : ahead > 0
        ? `Push ${ahead} commit${ahead === 1 ? "" : "s"} to ${current?.upstream}`
        : `Nothing to push — ${current?.upstream} is up to date`;
  const subjectLine = commitMessage.split("\n", 1)[0] ?? "";
  const subjectOver = subjectLine.length > SUBJECT_LIMIT;

  const onCommit = async () => {
    const sha = await commit({ amend });
    if (sha) setAmend(false);
  };

  return (
    <div className="changes">
      <div className="changes-list">
        <div className="changes-list-header">
          <div className="changes-list-header-left">
            <BranchSwitcher currentBranch={status.branch} />
            <span className="changes-count">
              · {allChanges.length} change{allChanges.length === 1 ? "" : "s"}
            </span>
          </div>
          <span style={{ display: "flex", gap: 4 }}>
            <button onClick={refresh} title="Refresh status">
              ↻
            </button>
            {allChanges.length > 0 && (
              <button onClick={confirmRevertAll} title="Discard all changes">
                Discard all
              </button>
            )}
          </span>
        </div>

        {allChanges.length === 0 ? (
          <div className="placeholder" style={{ padding: 16 }}>
            <div style={{ fontSize: 13 }}>Working tree clean ✓</div>
            <div style={{ fontSize: 11, marginTop: 4 }}>Nothing to commit.</div>
          </div>
        ) : (
          <>
            {staged.length > 0 && (
              <div className="change-group">
                <div className="change-group-header">
                  <span>Staged ({staged.length})</span>
                  <button
                    className="change-group-action"
                    onClick={() => unstageMany(staged.map((c) => c.path))}
                    title="Unstage all"
                  >
                    −
                  </button>
                </div>
                <ChangeTree
                  changes={staged}
                  selected={selected}
                  onSelect={setSelected}
                  fileAction={{ label: "−", title: "Unstage", run: unstage }}
                  folderAction={{ title: "Unstage folder", run: unstageMany }}
                  onRevert={confirmRevert}
                />
              </div>
            )}
            {unstaged.length > 0 && (
              <div className="change-group">
                <div className="change-group-header">
                  <span>Changes ({unstaged.length})</span>
                  <button
                    className="change-group-action"
                    onClick={() => stageMany(unstaged.map((c) => c.path))}
                    title="Stage all"
                  >
                    +
                  </button>
                </div>
                <ChangeTree
                  changes={unstaged}
                  selected={selected}
                  onSelect={setSelected}
                  fileAction={{ label: "+", title: "Stage", run: stage }}
                  folderAction={{ title: "Stage folder", run: stageMany }}
                  onRevert={confirmRevert}
                />
              </div>
            )}
          </>
        )}

        <div className="commit-box">
          <div className="commit-controls">
            <label
              className="commit-toggle"
              title="Replace the latest commit with these staged changes + this message"
            >
              <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} />
              <span>Amend</span>
            </label>
            <span className="spacer" />
            <button
              className="commit-history-btn"
              onClick={() => setShowHistory((v) => !v)}
              disabled={recentMessages.length === 0}
              title="Pick from recent commit messages"
            >
              History ▾
            </button>
          </div>

          {showHistory && recentMessages.length > 0 && (
            <ul className="commit-history">
              {recentMessages.map((m, i) => (
                <li
                  key={i}
                  className="commit-history-item"
                  title={m}
                  onClick={() => {
                    setCommitMessage(m);
                    setShowHistory(false);
                  }}
                >
                  {firstLine(m)}
                </li>
              ))}
            </ul>
          )}

          <textarea
            ref={commitRef}
            className="commit-message"
            placeholder={
              amend
                ? "Edit the latest commit message…"
                : stagedCount === 0
                  ? "Stage at least one file to commit…"
                  : "Commit message (summary on first line)"
            }
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            rows={3}
            disabled={committing}
          />

          {/* The row wraps: four actions do not fit the list column on one line. */}
          <div className="commit-meta flex-wrap gap-y-1.5">
            <span className={`commit-counter ${subjectOver ? "over" : ""}`}>
              {subjectLine.length}/{SUBJECT_LIMIT}
            </span>
            <span className="spacer" />
            <button
              className="btn commit-push"
              onClick={() => void push()}
              disabled={pushing || (hasUpstream && ahead === 0)}
              title={pushTitle}
            >
              {pushing ? "Pushing…" : `Push${ahead > 0 ? ` ↑${ahead}` : ""}`}
            </button>
            <label
              className="attach-proof"
              title="Attach this branch's proof packet (.testigo/proofs/) and push before opening the PR, so CI and reviewers can verify the evidence. Auto-redaction applies; the packet is reviewable in the PR diff."
            >
              <input
                type="checkbox"
                checked={attachProof}
                onChange={(e) => setAttachProof(e.target.checked)}
              />
              Attach proof
            </label>
            <button
              className="btn commit-pr"
              onClick={() => void openPr()}
              disabled={!hasUpstream}
              title={
                hasUpstream
                  ? "Open the pull request page for this branch in your browser"
                  : "Push the branch first"
              }
            >
              Open PR
            </button>
            <button
              className="btn commit-pr"
              onClick={() => setCreatePrOpen(true)}
              disabled={hasPr}
              title={
                hasPr
                  ? "This branch already has a pull request"
                  : "Review a proposed title and description, then create the pull request from here"
              }
              data-testid="create-pr-open"
            >
              Create PR…
            </button>
            <button
              className="btn btn-solid commit-button"
              onClick={onCommit}
              disabled={!canCommit}
              title={
                !canCommit
                  ? amend
                    ? "Need a message"
                    : "Need a message and at least 1 staged file"
                  : amend
                    ? `Amend HEAD (${stagedCount} additional staged file${stagedCount === 1 ? "" : "s"})`
                    : `Commit ${stagedCount} file${stagedCount === 1 ? "" : "s"}`
              }
            >
              {committing
                ? "Committing…"
                : amend
                  ? "Amend"
                  : `Commit ${stagedCount > 0 ? `(${stagedCount})` : ""}`}
            </button>
          </div>
        </div>
      </div>

      <div className="changes-diff">
        <ReviewCommentsBar
          session={activeSession}
          projectRoot={projectRoot}
          fileOrder={fileOrder}
        />
        <div className="diff-toolbar">
          <div className="diff-mode-toggle" role="group" aria-label="Diff scope">
            <button
              className={scope === "all" ? "active" : ""}
              aria-pressed={scope === "all"}
              onClick={() => setScope("all")}
              title="Everything not committed yet"
            >
              all changes
            </button>
            <button
              className={scope === "turn" ? "active" : ""}
              aria-pressed={scope === "turn"}
              onClick={() => setScope("turn")}
              title="Only what the session's last finished turn changed"
              data-testid="scope-last-turn"
            >
              last turn
            </button>
          </div>
          <span className="spacer" />
          <div className="diff-mode-toggle">
            <button
              className={diffMode === "split" ? "active" : ""}
              onClick={() => setDiffMode("split")}
              title="Side-by-side"
            >
              split
            </button>
            <button
              className={diffMode === "unified" ? "active" : ""}
              onClick={() => setDiffMode("unified")}
              title="Unified diff"
            >
              unified
            </button>
          </div>
        </div>
        {scope === "turn" && (
          <LastTurnScope
            turn={lastTurn}
            file={turnFile}
            onPick={setTurnPick}
            error={turnAnswer?.error ?? null}
            truncated={turnAnswer?.truncated ?? false}
          />
        )}
        {scope === "turn" && !turnFile ? null : turnLoading ? (
          <div className="placeholder" role="status">
            Loading this turn's diff…
          </div>
        ) : shownFile ? (
          diffMode === "split" ? (
            <SideBySideDiffViewer diff={shownDiff} comments={commentTarget} />
          ) : (
            <DiffViewer diff={shownDiff} comments={commentTarget} />
          )
        ) : (
          <div className="placeholder">Select a file.</div>
        )}
      </div>
      <CreatePrDialog open={createPrOpen} onOpenChange={setCreatePrOpen} />
    </div>
  );
}

function firstLine(s: string): string {
  const i = s.indexOf("\n");
  const line = i >= 0 ? s.slice(0, i) : s;
  return line.length > 80 ? line.slice(0, 80) + "…" : line;
}
