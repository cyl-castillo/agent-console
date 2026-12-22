import { isTabEnabled, useModulesStore } from "../../stores/modulesStore";
import { useShellStore } from "../../stores/shellStore";
import { useWorkbenchStore } from "../../stores/workbenchStore";
import { Row } from "../../ui/Row";
import { SectionHeader } from "../../ui/SectionHeader";
import { destinationDef, TAB_LABELS } from "./destinations";
import { SessionsList } from "./SessionsList";
import { RoomsList } from "../../components/RoomsList";
import { useRoundtableStore } from "../../stores/roundtableStore";

/// The second column: what the destination offers. Sessions reuse the
/// session list (grouped by attention, files underneath); the other
/// destinations list their panels as dense rows.
export function ListPane() {
  const destination = useShellStore((s) => s.destination);
  const tab = useWorkbenchStore((s) => s.tab);
  const setTab = useWorkbenchStore((s) => s.setTab);
  const openRoom = useRoundtableStore((s) => s.openRoom);
  // Re-render when a module is switched on or off in Modules.
  useModulesStore((s) => s.disabled);
  // Opening a saved room re-hydrates the Room panel read-only and shows it.
  const onOpenRoom = (id: string) => {
    void openRoom(id);
    setTab("roundtable");
  };
  if (destination === "sessions") return <SessionsList />;
  const def = destinationDef(destination);
  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto py-1" data-testid="list-pane">
      {def.sections.map((sec) => {
        const tabs = sec.tabs.filter(isTabEnabled);
        if (tabs.length === 0) return null;
        return (
          <section key={sec.label} className="mb-2 px-1.5">
            <SectionHeader title={sec.label} className="px-1.5" />
            {tabs.map((t) => (
              <Row
                key={t}
                title={TAB_LABELS[t]}
                selected={t === tab}
                onClick={() => setTab(t)}
                className="rounded-2 px-1.5"
                data-testid={`list-${t}`}
              />
            ))}
          </section>
        );
      })}
      {destination === "settings" && (
        <section className="mb-2 px-1.5">
          <SectionHeader title="Workspace" className="px-1.5" />
          <Row
            title="Modules…"
            subtitle="Switch parts of the console on or off"
            onClick={() => window.dispatchEvent(new CustomEvent("ac:open-modules"))}
            className="rounded-2 px-1.5"
            data-testid="list-modules"
          />
        </section>
      )}
      {destination === "work" && isTabEnabled("roundtable") && (
        <section className="mb-2 min-h-0" data-testid="saved-rooms">
          <SectionHeader title="Saved rooms" />
          <RoomsList onOpenRoom={onOpenRoom} />
        </section>
      )}
    </div>
  );
}
