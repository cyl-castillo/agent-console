import { useEffect, useState } from "react";
import { FileInspector } from "../../components/FileInspector";
import { TurnDetail } from "./conversation/TurnDetail";
import { useShellStore, type RightPanel } from "../../stores/shellStore";
import { useUIStore } from "../../stores/uiStore";
import { Tabs } from "../../ui/Tabs";
import { TurnInspector } from "./proof/TurnInspector";
import { ThreadsPanel } from "./ThreadsPanel";

/// The right column, always rotulated: what it shows never changes without a
/// visible title (UX_REVIEW P2.2). Sessions get the project's threads, or
/// the selected turn in full (F6: the detail, not the thread again), or the
/// file inspector while Changes is up; other destinations show nothing here
/// (the shell collapses the column).
export function inspectorFor(
  destination: string,
  centerTab: string,
  selectedTurn: string | null = null,
  panel: RightPanel = "detail",
): { title: string } | null {
  if (destination === "proof") return selectedTurn ? { title: "Turn" } : null;
  if (destination !== "sessions") return null;
  // Changes is about a file: its inspector comes up with it.
  if (centerTab === "changes") return { title: panel === "threads" ? "Threads" : "File" };
  return { title: panel === "threads" ? "Threads" : "Turn" };
}

export function Inspector() {
  const destination = useShellStore((s) => s.destination);
  const centerTab = useUIStore((s) => s.tab);
  const selectedTurn = useShellStore((s) => s.selectedTurnId);
  const rightPanel = useShellStore((s) => s.rightPanel);
  const setRightPanel = useShellStore((s) => s.setRightPanel);
  // While Changes is up the file comes first, whatever was chosen before;
  // a pick made there lasts until Changes is left and is not remembered.
  const [onChanges, setOnChanges] = useState<RightPanel>("detail");
  const changes = centerTab === "changes";
  // The column stays mounted across tabs: forget the pick on the way out,
  // so every visit to Changes starts on the file.
  useEffect(() => {
    if (!changes) setOnChanges("detail");
  }, [changes]);
  const panel = changes ? onChanges : rightPanel;
  const meta = inspectorFor(destination, centerTab, selectedTurn, panel);
  if (!meta) return null;
  const detail = changes ? "File" : "Turn";
  return (
    <aside
      aria-label={`Inspector: ${meta.title}`}
      data-testid="inspector"
      className="flex h-full min-h-0 flex-col border-l border-border bg-surface-1"
    >
      {destination === "sessions" ? (
        <Tabs<RightPanel>
          value={panel}
          onValueChange={changes ? setOnChanges : setRightPanel}
          label="Side panel"
          className="h-full"
          items={[
            { value: "threads", label: "Threads" },
            { value: "detail", label: detail },
          ]}
        >
          {{
            threads: <ThreadsPanel />,
            detail: (
              <div className="workbench-layout h-full min-h-0">
                <div className="workbench-content">
                  {changes ? <FileInspector /> : <TurnDetail />}
                </div>
              </div>
            ),
          }}
        </Tabs>
      ) : (
        <>
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 font-sans">
            <span className="text-caption font-semibold uppercase tracking-wide text-faint-foreground">
              Inspector
            </span>
            <span className="text-small font-medium text-foreground">{meta.title}</span>
          </div>
          <div className="workbench-layout min-h-0 flex-1">
            <div className="workbench-content">
              <TurnInspector />
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
