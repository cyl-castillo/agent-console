import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { ipc } from "../ipc/tauri";
import { useSessionStore } from "../stores/sessionStore";
import { useProofStore } from "../stores/proofStore";
import type { AdoptableHistories, HistoryCandidate } from "../types/domain";
import { Button, Dialog, EmptyState, Row, Spinner, showToast } from "../ui";

function when(ts: number | null): string {
  return ts ? new Date(ts).toLocaleDateString() : "no ledger";
}

function where(c: HistoryCandidate): string {
  return c.formerPaths.length > 0 ? c.formerPaths.join(" · ") : "original folder unknown";
}

/// Give this project a history that no folder is using: the ledger, activity
/// and the rest of a project that was moved or renamed where the console
/// could not tell by itself. The palette (and so an agent) can only OPEN
/// this; the adoption is the button below, pressed by a person.
export function AdoptHistoryDialog({ onClose }: { onClose: () => void }) {
  const root = useSessionStore((s) => s.project?.root ?? null);
  const [data, setData] = useState<AdoptableHistories | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!root) return;
    let live = true;
    ipc
      .projectHistoryAdoptable(root)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [root]);

  const chosen = data?.candidates.find((c) => c.key === picked) ?? null;

  const adopt = async () => {
    if (!root || !chosen) return;
    setBusy(true);
    try {
      const done = await ipc.projectHistoryAdopt(root, chosen.key);
      void useProofStore.getState().refresh(root);
      if (done.recordPending) {
        showToast(
          `This project now continues the history of ${chosen.name}. The ledger could not record the adoption yet (${done.recordPending}); it will be written before the next record.`,
          "info",
        );
      } else {
        showToast(`This project now continues the history of ${chosen.name}`, "success");
      }
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Adopt a history"
      description="Histories that no folder is using. Pick one to make it this project's ledger, activity and job history."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!chosen || busy} onClick={() => void adopt()}>
            {chosen ? `Adopt ${chosen.name}` : "Adopt"}
          </Button>
        </>
      }
    >
      {error && (
        <p role="alert" className="m-0 mb-2 text-body text-destructive">
          {error}
        </p>
      )}
      {!data && !error && <Spinner />}
      {data && data.candidates.length === 0 && (
        <EmptyState
          icon={<History />}
          title="Nothing to adopt"
          description="Every history on this machine belongs to a folder that still exists."
        />
      )}
      {data && data.candidates.length > 0 && (
        <ul className="m-0 list-none p-0" aria-label="Histories without a folder">
          {data.candidates.map((c) => (
            <li key={c.key}>
              <Row
                selected={c.key === picked}
                onClick={() => setPicked(c.key)}
                title={c.name}
                subtitle={where(c)}
                trailing={`${c.ledgerEvents} records · ${when(c.lastTs)}`}
              />
            </li>
          ))}
        </ul>
      )}
      {chosen && (
        <p className="m-0 mt-3 text-body text-muted-foreground">
          {data && data.currentEvents > 0
            ? `This folder already has ${data.currentEvents} ledger records of its own. They stay on disk and can be adopted back, but they stop being this project's history. `
            : ""}
          Nothing is moved or deleted. The adoption is recorded in the ledger as history_adopted.
        </p>
      )}
    </Dialog>
  );
}
