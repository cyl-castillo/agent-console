import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronsUpDown, FolderOpen, X } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  closeCurrentProject,
  matchProjects,
  openedAgo,
  switchProject,
  switchToPickedFolder,
} from "../../lib/switchProject";
import { useChangesStore } from "../../stores/changesStore";
import { useProjectsStore } from "../../stores/projectsStore";
import { useShellStore } from "../../stores/shellStore";
import { useTerminalsStore } from "../../stores/terminalsStore";
import type { Project } from "../../types/domain";
import { Input } from "../../ui/Field";
import { Popover } from "../../ui/Popover";
import { Row } from "../../ui/Row";

/// The open project at the head of the list pane, and the way to another
/// one: recent projects with a filter, a folder picker, and Close. Leaving a
/// project stops its live sessions, so the list says how many there are and
/// `switchProject` asks before it does.
export function ProjectSwitcher({ project }: { project: Project }) {
  const open = useShellStore((s) => s.projectSwitcherOpen);
  const setOpen = useShellStore((s) => s.setProjectSwitcherOpen);
  const recent = useProjectsStore((s) => s.recent);
  const loadRecent = useProjectsStore((s) => s.load);
  const branch = useChangesStore((s) => s.status?.branch ?? null);
  const live = useTerminalsStore((s) => s.sessions.filter((x) => x.status === "live").length);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setNow(Date.now());
    void loadRecent();
  }, [open, loadRecent]);

  const shown = useMemo(() => matchProjects(recent, query), [recent, query]);
  const others = shown.filter((r) => r.path !== project.root);

  const go = (path: string) => {
    setOpen(false);
    void switchProject(path);
  };
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-switch-row]") ?? [])];
  // ↓/↑ walk the rows from the filter and between them; Enter in the filter
  // goes to the first project that is not the open one.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = rows();
    if (all.length === 0) return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (at + 1) % all.length : (at <= 0 ? all.length : at) - 1;
    all[next]?.focus();
  };
  const state = live > 0 ? `${live} live` : null;

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="start"
      title="Switch project"
      className="w-[min(26rem,calc(100vw-5rem))] p-2"
      trigger={
        <button
          type="button"
          aria-label={`Project ${project.name}. Switch project`}
          title={project.root}
          data-testid="project-switcher"
          className={cn(
            "unbutton flex h-11 w-full shrink-0 items-center gap-2 border-b border-border px-3 text-left font-sans",
            "hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-semibold text-foreground">
              {project.name}
            </span>
            {(branch || state) && (
              <span className="block truncate text-caption text-muted-foreground">
                {[branch, state].filter(Boolean).join(" · ")}
              </span>
            )}
          </span>
          <ChevronsUpDown size={14} aria-hidden className="shrink-0 text-muted-foreground" />
        </button>
      }
    >
      <div onKeyDown={onKeyDown} data-testid="project-switcher-list">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && others[0]) go(others[0].path);
          }}
          placeholder="Name or path"
          aria-label="Filter projects"
          className="mb-1 w-full"
          data-testid="project-switcher-filter"
        />
        <div ref={list} className="max-h-[50vh] overflow-auto">
          {shown.map((r) => {
            const current = r.path === project.root;
            return (
              <Row
                key={r.path}
                data-switch-row
                data-testid="project-switcher-row"
                // The open project is said with a check and the word, not with
                // the selection fill: muted text on it falls under AA here.
                className="rounded-2 bg-transparent"
                selected={current}
                leading={current ? <Check size={14} aria-hidden /> : <span aria-hidden />}
                title={r.name}
                subtitle={<span title={r.path}>{r.path}</span>}
                trailing={current ? "open" : openedAgo(r.lastOpenedMs, now)}
                onClick={() => (current ? setOpen(false) : go(r.path))}
              />
            );
          })}
          {shown.length === 0 && (
            <p className="m-0 px-3 py-2 text-small text-muted-foreground" role="status">
              No recent project matches. Open its folder below.
            </p>
          )}
          {live > 0 && (
            <p
              className="mx-1 my-1 rounded-2 border border-border bg-surface-2 px-2 py-1.5 text-small text-muted-foreground"
              data-testid="project-switcher-live"
            >
              {live === 1 ? "1 live session stops" : `${live} live sessions stop`} when you leave
              this project. You are asked first.
            </p>
          )}
          <div className="my-1 border-t border-border" />
          <Row
            data-switch-row
            className="rounded-2"
            leading={<FolderOpen size={14} aria-hidden />}
            title="Open folder…"
            data-testid="project-switcher-open"
            onClick={() => {
              setOpen(false);
              void switchToPickedFolder();
            }}
          />
          <Row
            data-switch-row
            className="rounded-2"
            leading={<X size={14} aria-hidden />}
            title="Close project"
            data-testid="project-switcher-close"
            onClick={() => {
              setOpen(false);
              void closeCurrentProject();
            }}
          />
        </div>
      </div>
    </Popover>
  );
}
