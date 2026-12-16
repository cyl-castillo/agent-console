import { useState } from "react";
import { MessagesSquare } from "lucide-react";
import { profileFor } from "../../agents/profiles";
import { peekText, jobThreads, threadRows, type ThreadRow } from "../../lib/projectThreads";
import { sessionLine } from "../../lib/sessionLine";
import { useAgentStatusStore } from "../../stores/agentStatusStore";
import { useRoundtableStore } from "../../stores/roundtableStore";
import { useTerminalsStore } from "../../stores/terminalsStore";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";
import { Row } from "../../ui/Row";
import { StatusGlyph, agentStateLabel } from "../../ui/StatusGlyph";
import { useInbox } from "./useInbox";

function relative(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/// The project's threads next to the session you are in: every session and
/// team job with its state and its one line. A click unfolds what the
/// thread last said, without leaving the centre; "Open" goes there. Read
/// only: nothing is started, resumed, approved or sent from this panel.
export function ThreadsPanel() {
  const { byState, lastActive, lastTurn, approvals, jobs, activeId, now } = useInbox();
  const waiting = useAgentStatusStore((s) => s.waiting);
  const setActive = useTerminalsStore((s) => s.setActive);
  const attachRoom = useRoundtableStore((s) => s.attachRoom);
  const setRoomView = useRoundtableStore((s) => s.setView);
  const [open, setOpen] = useState<string | null>(null);

  const teamJobs = jobThreads(jobs);
  const rows = threadRows(
    [...byState.entries()].flatMap(([state, list]) =>
      list.map((s) => {
        const line = sessionLine({
          state,
          approvalTools: approvals.filter((r) => r.termId === s.id).map((r) => r.tool),
          waitingKind: waiting?.termId === s.id ? waiting.kind : undefined,
          turn: lastTurn.get(s.id),
        });
        const where = s.worktree
          ? `${profileFor(s.agent).label} · ${s.worktree.branch}`
          : profileFor(s.agent).label;
        return {
          id: s.id,
          title: s.name,
          state,
          line: line?.text ?? where,
          updatedAtMs: lastActive.get(s.id) ?? s.createdAtMs,
        };
      }),
    ),
    teamJobs,
  );

  const openThread = async (t: ThreadRow) => {
    if (t.kind === "session") {
      setActive(t.id);
      return;
    }
    const job = teamJobs.find((j) => j.id === t.id);
    if (!job) return;
    await attachRoom(job.id, job.status);
    setRoomView("team");
    window.dispatchEvent(new CustomEvent("ac:open-workbench-tab", { detail: "roundtable" }));
  };

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<MessagesSquare />}
        title="No threads yet"
        description="Each session and team job of this project shows here with its state, so you can follow them without leaving the one you are in."
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto" data-testid="threads-panel">
      <ul className="m-0 list-none p-0">
        {rows.map((t) => {
          const key = `${t.kind}:${t.id}`;
          const current = t.kind === "session" && t.id === activeId;
          const expanded = open === key;
          const turn = t.kind === "session" ? lastTurn.get(t.id) : undefined;
          const said = turn?.summary ? peekText(turn.summary) : null;
          const asked = turn?.prompt ? peekText(turn.prompt.split("\n")[0]) : null;
          return (
            <li key={key} className="border-b border-border" data-testid={`thread-${t.id}`}>
              <Row
                leading={<StatusGlyph state={t.state} />}
                title={t.title}
                subtitle={t.line}
                trailing={relative(t.updatedAtMs, now)}
                selected={current}
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : key)}
              />
              {expanded && (
                <div
                  className="flex flex-col gap-2 px-3 pb-3 pl-9 font-sans text-small text-muted-foreground"
                  data-testid="thread-peek"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip>{t.kind === "session" ? "Session" : "Team job"}</Chip>
                    <Chip>{agentStateLabel(t.state)}</Chip>
                    {current && <Chip>In the centre</Chip>}
                  </div>
                  {asked && (
                    <p className="m-0 break-words">
                      <span className="text-faint-foreground">You asked: </span>
                      {asked.text}
                    </p>
                  )}
                  {said ? (
                    <p className="m-0 whitespace-pre-wrap break-words text-foreground">
                      {said.text}
                    </p>
                  ) : (
                    t.kind === "session" && (
                      <p className="m-0">
                        {turn
                          ? "Its last turn left no closing message."
                          : "Nothing asked in this session yet."}
                      </p>
                    )
                  )}
                  {!current && (
                    <div>
                      <Button
                        size="sm"
                        onClick={() => void openThread(t)}
                        data-testid="thread-open"
                      >
                        {t.kind === "session" ? "Open session" : "Open team"}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
