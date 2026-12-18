import { Fragment } from "react";
import { useProofStore } from "../../../stores/proofStore";
import { useShellStore } from "../../../stores/shellStore";
import { unreadableNewerFormatSeq } from "../../../lib/chainStatus";
import { Chip } from "../../../ui/Chip";
import { EmptyState } from "../../../ui/EmptyState";
import { ShieldCheck } from "lucide-react";

const fmt = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/// The selected turn's events, as the ledger holds them: sequence, time,
/// kind, actor, the hash link, and each payload key with its value (long
/// values shortened, the pairs wrapping so none is cut off). Enough to see what
/// was recorded without leaving the map; the Ledger view below has the export.
export function TurnInspector() {
  const turnId = useShellStore((s) => s.selectedTurnId);
  const events = useProofStore((s) => s.events);
  const report = useProofStore((s) => s.report);
  const newerAt = unreadableNewerFormatSeq(report);
  const mine = turnId ? events.filter((e) => e.turnId === turnId) : [];
  if (!turnId || mine.length === 0) {
    return (
      <EmptyState
        icon={<ShieldCheck />}
        title="No turn selected"
        description="Click a bar in the ledger map to see exactly what was witnessed for that turn."
      />
    );
  }
  const first = mine[0];
  const last = mine[mine.length - 1];
  return (
    // It scrolls by itself (the shell around it clips), and takes focus so
    // the arrow keys scroll it: a long turn's last events stay in reach.
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 font-sans text-body focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      data-testid="turn-inspector"
      role="region"
      aria-label={`Events of turn ${turnId}`}
      tabIndex={0}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip mono>{turnId}</Chip>
        <Chip tone={report?.ok ? "ok" : report ? "danger" : "neutral"}>
          {report
            ? report.ok
              ? "chain verified"
              : newerAt != null
                ? `newer format at seq ${newerAt} — update to verify`
                : `chain broken at ${report.brokenAtSeq ?? "?"}`
            : "unverified"}
        </Chip>
        <span className="font-code text-caption text-faint-foreground tabular-nums">
          seq {first.seq}–{last.seq} · {mine.length} events
        </span>
      </div>
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {mine.map((e) => {
          const keys = Object.keys(e.payload ?? {});
          return (
            <li key={e.seq} className="rounded-2 border border-border bg-surface-1 px-2 py-1.5">
              <div className="flex items-center gap-2 text-caption text-muted-foreground">
                <span className="font-code tabular-nums">#{e.seq}</span>
                <span className="font-code tabular-nums">{fmt(e.ts)}</span>
                <Chip
                  tone={
                    e.kind === "approval_decision" || e.kind === "plan_decision"
                      ? "warn"
                      : e.kind === "turn_end"
                        ? "ok"
                        : "neutral"
                  }
                  mono
                >
                  {e.kind}
                </Chip>
                <span>{e.actor}</span>
                <span className="ml-auto font-code">{e.hash.slice(0, 8)}…</span>
              </div>
              {keys.length > 0 && (
                // One pair per item, wrapping: a row cut at the column's edge
                // hid whatever came after the first long value (the model of
                // an approval request, behind its approvalId).
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-code text-caption text-foreground">
                  {keys.map((k) => {
                    const v = (e.payload as Record<string, unknown>)[k];
                    const text =
                      typeof v === "string"
                        ? v
                        : Array.isArray(v)
                          ? `[${v.length}]`
                          : typeof v === "object" && v
                            ? "{…}"
                            : String(v);
                    // The space is not painted between flex items; it keeps
                    // the pairs apart for whoever reads or copies the text.
                    return (
                      <Fragment key={k}>
                        <span className="min-w-0 wrap-anywhere">
                          {`${k}: ${text.length > 60 ? `${text.slice(0, 60)}…` : text}`}
                        </span>{" "}
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
