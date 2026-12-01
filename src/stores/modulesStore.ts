import { create } from "zustand";

import { INSTALL_PROFILE, type InstallProfile } from "../lib/installProfile";
import { MODULES, NEW_INSTALL_ON, moduleForTab } from "../lib/modules";
import { WORKBENCH_GROUPS, type WorkbenchGroupKey, type WorkbenchTab } from "../lib/workbenchTabs";

const STORAGE_KEY = "agent-console.modules.v1";
/// Modules that are born off persist as an ENABLED set: the ones the user
/// switched on.
const OPT_IN_KEY = "agent-console.modules.optin.v1";

/// Born off: experimental modules on every install, and on a new install
/// (the core profile) everything outside NEW_INSTALL_ON. An existing install
/// keeps what it had: nothing is switched off behind the user's back.
const bornOff = (k: WorkbenchGroupKey, profile: InstallProfile) =>
  MODULES.some(
    (m) =>
      m.key === k &&
      !m.locked &&
      (m.experimental || (profile === "core" && !NEW_INSTALL_ON.includes(k))),
  );

function loadOptIn(profile: InstallProfile): WorkbenchGroupKey[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OPT_IN_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (k): k is WorkbenchGroupKey =>
        typeof k === "string" && bornOff(k as WorkbenchGroupKey, profile),
    );
  } catch {
    return [];
  }
}

/// What is hidden right now: what the user switched off, plus every born-off
/// module they have not switched on.
function effective(
  off: WorkbenchGroupKey[],
  optIn: WorkbenchGroupKey[],
  profile: InstallProfile,
): WorkbenchGroupKey[] {
  const stay = off.filter((k) => !bornOff(k, profile));
  const dormant = MODULES.filter((m) => bornOff(m.key, profile) && !optIn.includes(m.key)).map(
    (m) => m.key,
  );
  return [...stay, ...dormant];
}

/// The hidden set of an install that has touched nothing (stories and tests).
export const defaultDisabled = (profile: InstallProfile) => effective([], [], profile);

/// The DISABLED set is what persists (not the enabled one) so a module added
/// in a future version is born enabled for existing users.
function load(): WorkbenchGroupKey[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Drop unknown keys (renamed/removed groups) and locked ones (a stale
    // entry must never switch off Trust).
    return parsed.filter(
      (k): k is WorkbenchGroupKey =>
        typeof k === "string" && MODULES.some((m) => m.key === k && !m.locked),
    );
  } catch {
    return [];
  }
}

function persist(key: string, value: WorkbenchGroupKey[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

interface ModulesState {
  /// The defaults this install was born with (see lib/installProfile.ts).
  profile: InstallProfile;
  disabled: WorkbenchGroupKey[];
  setEnabled: (key: WorkbenchGroupKey, enabled: boolean) => void;
  isEnabled: (key: WorkbenchGroupKey) => boolean;
}

export const useModulesStore = create<ModulesState>((set, get) => ({
  profile: INSTALL_PROFILE,
  disabled: effective(load(), loadOptIn(INSTALL_PROFILE), INSTALL_PROFILE),
  setEnabled: (key, enabled) => {
    const mod = MODULES.find((m) => m.key === key);
    if (!mod || mod.locked) return;
    const { profile } = get();
    const disabled = get().disabled.filter((k) => k !== key);
    if (!enabled) disabled.push(key);
    if (bornOff(key, profile)) {
      const optIn = loadOptIn(profile).filter((k) => k !== key);
      if (enabled) optIn.push(key);
      persist(OPT_IN_KEY, optIn);
    } else {
      persist(
        STORAGE_KEY,
        disabled.filter((k) => !bornOff(k, profile)),
      );
    }
    set({ disabled });
  },
  isEnabled: (key) => !get().disabled.includes(key),
}));

/// Whether a tab is reachable right now. Groupless tabs (transfer, feedback)
/// belong to no module and are always on.
export function isTabEnabled(tab: WorkbenchTab): boolean {
  const key = moduleForTab(tab);
  return !key || !useModulesStore.getState().disabled.includes(key);
}

/// Fallback target when the active tab's module gets switched off: the first
/// tab of the first enabled group, in strip order. Always resolves — Trust is
/// locked-on, so at least one group is enabled.
export function firstEnabledTab(): WorkbenchTab {
  const disabled = useModulesStore.getState().disabled;
  const group = WORKBENCH_GROUPS.find((g) => !disabled.includes(g.key));
  return group ? group.tabs[0] : "permissions";
}
