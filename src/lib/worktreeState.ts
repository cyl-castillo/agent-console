import type { WorktreeStatusInfo } from "../types/domain";

/// Where a worktree stands, in one line: what is not committed, and how far
/// its branch is from its base.
export function worktreeStateLabel(st: WorktreeStatusInfo): string {
  return `${st.dirtyFiles} uncommitted · ${st.ahead} ahead${st.behind > 0 ? ` · ${st.behind} behind` : ""}`;
}
