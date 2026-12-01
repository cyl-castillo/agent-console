/// Which defaults this install was born with. "core" is a new install: only
/// what a session needs is on (Proof, Trust, Context, Add-ons) and every other
/// module waits in Settings → Modules. "full" is an install that existed
/// before the core profile: nothing it had is switched off.
///
/// Decided once, the first time the app runs, and remembered: an install is
/// "existing" when it has left any trace in localStorage. Imported first in
/// main.tsx so no store has written a key of its own yet.
export type InstallProfile = "core" | "full";

const KEY = "agent-console.modules.profile.v1";
const PREFIX = "agent-console";

export function readInstallProfile(): InstallProfile {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "core" || saved === "full") return saved;
    let used = false;
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith(PREFIX)) {
        used = true;
        break;
      }
    }
    const profile: InstallProfile = used ? "full" : "core";
    localStorage.setItem(KEY, profile);
    return profile;
  } catch {
    // No storage to remember a choice in: change nothing.
    return "full";
  }
}

export const INSTALL_PROFILE: InstallProfile = readInstallProfile();
