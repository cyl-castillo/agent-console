import { useState } from "react";
import { ipc } from "../../ipc/tauri";
import { useContextStore } from "../../stores/contextStore";
import { useMemoryProposalsStore, type MemoryProposal } from "../../stores/memoryProposalsStore";
import { useTerminalsStore } from "../../stores/terminalsStore";
import { useToastStore } from "../../stores/toastStore";
import { Chip } from "../../ui/Chip";
import { DecisionCard } from "../../ui/DecisionCard";

/// An agent proposed a note for the project's memory. The preview is the note
/// exactly as it would be saved; the human saves it or dismisses it. Nothing
/// reaches the memory any other way: there is no timer and no default.
export function MemoryProposalDecision({ p }: { p: MemoryProposal }) {
  const resolve = useMemoryProposalsStore((s) => s.resolve);
  const refreshContext = useContextStore((s) => s.refresh);
  const showToast = useToastStore((s) => s.show);
  const sessions = useTerminalsStore((s) => s.sessions);
  const [busy, setBusy] = useState(false);
  const session = p.session ? sessions.find((s) => s.id === p.session) : undefined;

  const save = async () => {
    setBusy(true);
    try {
      await ipc.learningSaveMemory(p.name, p.fileContent, p.caller);
      resolve(p.id);
      showToast(`Saved to memory: ${p.title}`, "success");
      void refreshContext();
    } catch (e) {
      showToast(`Could not save the note: ${String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-3 py-1.5">
      <DecisionCard
        data-testid={`memory-proposal-${p.id}`}
        tier="low"
        tierLabel="Memory note"
        tierReason="later sessions of this project would be told this"
        busy={busy}
        intent={
          <span className="flex flex-wrap items-center gap-2">
            <Chip tone="purple" mono>
              agent:{p.caller}
            </Chip>
            {p.title}
          </span>
        }
        context={[
          session?.name,
          p.why ? `From: ${p.why}` : null,
          "nothing is saved until you accept",
        ]
          .filter(Boolean)
          .join(" · ")}
        preview={
          <div className="whitespace-pre-wrap px-2 py-1.5 font-sans text-small text-foreground">
            {p.body}
          </div>
        }
        actions={[
          {
            label: "Dismiss",
            variant: "secondary" as const,
            onClick: () => resolve(p.id),
            disabled: busy,
          },
          {
            label: "Save to memory",
            variant: "primary" as const,
            onClick: () => void save(),
            disabled: busy,
          },
        ]}
      />
    </div>
  );
}
