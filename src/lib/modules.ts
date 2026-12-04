/// Workbench modularity: every strip GROUP is a module the user can switch
/// off. "Off" only hides — the strip button, its palette actions, the restored
/// tab — it never deletes data or stops the backend. The registry derives from
/// WORKBENCH_GROUPS so a new group cannot ship without deciding its module
/// story: the Record below fails to compile until the new key gets an entry.

import {
  WORKBENCH_GROUPS,
  groupForTab,
  type WorkbenchGroupKey,
  type WorkbenchTab,
} from "./workbenchTabs";

/// How close a module is to the daily loop. Core: a session cannot be
/// answered for without it. Standard: common, not required. Labs: narrower or
/// still finding its shape. Only shown as grouping in Modules — what is ON is
/// decided by the install profile below and by the user.
export type ModuleTier = "core" | "standard" | "labs";

export interface ModuleInfo {
  key: WorkbenchGroupKey;
  tier: ModuleTier;
  label: string;
  description: string;
  /// Locked modules cannot be switched off. Trust (permissions + vault) is
  /// the only one: what the agent may touch is safety, not a feature.
  locked: boolean;
  /// Experimental modules are born OFF: they appear only after the user
  /// switches them on in Modules. Everything else is born on.
  experimental: boolean;
}

const META: Record<
  WorkbenchGroupKey,
  { label: string; description: string; tier: ModuleTier; locked?: boolean; experimental?: boolean }
> = {
  tasks: { label: "Tasks", tier: "standard", description: "Jira queue and the unified agenda" },
  teams: {
    label: "Teams",
    tier: "labs",
    description: "Read the Microsoft Teams messages sent to you",
  },
  notes: { label: "Notes", tier: "labs", description: "Per-project sticky-note scratchpad" },
  proof: { label: "Proof", tier: "core", description: "Verifiable proof packets for your PRs" },
  context: { label: "Context", tier: "standard", description: "CLAUDE.md and project memories" },
  coach: { label: "Coach", tier: "labs", description: "Skills, advisor suggestions and learning" },
  room: { label: "Room", tier: "standard", description: "Multi-agent conversation room" },
  schedule: {
    label: "Schedule",
    tier: "standard",
    description: "Agent jobs on a clock (suggest-only)",
  },
  worktrees: {
    label: "Worktrees",
    tier: "standard",
    description: "Every worktree of the project: whose it is, its pull request, merge or discard",
  },
  watch: {
    label: "Watch",
    tier: "labs",
    description: "Experimental: follow a goal and get one alert when a run fails a check",
    experimental: true,
  },
  assistant: {
    label: "Assistant",
    tier: "labs",
    description: "Experimental: ask the console how it works or where to go, in your words",
    experimental: true,
  },
  trust: {
    label: "Trust",
    tier: "core",
    description: "Permissions and vault — what the agent can touch",
    locked: true,
  },
  addons: { label: "Add-ons", tier: "standard", description: "Plugins and MCP servers" },
};

export const MODULES: ModuleInfo[] = WORKBENCH_GROUPS.map((g) => ({
  key: g.key,
  tier: META[g.key].tier,
  label: META[g.key].label,
  description: META[g.key].description,
  locked: !!META[g.key].locked,
  experimental: !!META[g.key].experimental,
}));

/// What a new install starts with: the core plus Context and Add-ons (an
/// agent without its instructions file or its MCP servers is not the tool the
/// user came for). Everything else is one switch away in Settings → Modules.
export const NEW_INSTALL_ON: readonly WorkbenchGroupKey[] = ["proof", "trust", "context", "addons"];

export const TIER_LABELS: Record<ModuleTier, { title: string; note: string }> = {
  core: { title: "Core", note: "What every session is answered for with" },
  standard: { title: "Standard", note: "Common, not required" },
  labs: { title: "Labs", note: "Narrower, or still finding its shape" },
};

/// The module a tab belongs to; null for groupless tabs (transfer, feedback),
/// which are palette-only and always available.
export function moduleForTab(tab: WorkbenchTab): WorkbenchGroupKey | null {
  return groupForTab(tab)?.key ?? null;
}
