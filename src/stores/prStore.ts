import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ipc } from "../ipc/tauri";
import type { CheckoutPr, PrOverview } from "../types/domain";
import { useSessionStore } from "./sessionStore";

/// F7: the checked-out branch's pull request as the ledger sees it — CI,
/// comments and the evidence behind every commit. Loaded when a project
/// opens, re-read when the Rust side announces a merge (`console://pr`),
/// when the ledger gains a commit, and on a slow clock while CI runs.
interface PrState {
  projectRoot: string | null;
  overview: PrOverview | null;
  /// U6b: every checkout of the project (root and worktrees) with the open
  /// pull request of its branch — what lets each session show its own.
  checkouts: CheckoutPr[];
  loading: boolean;
  error: string | null;
  loadedAt: number | null;
  /// `${number}:${headSha}` the human set aside ("Later") this session.
  dismissed: string[];
  load: (projectRoot: string) => Promise<void>;
  refresh: () => Promise<void>;
  dismiss: (key: string) => void;
}

/// CI still running: ask again soon. Otherwise a slow heartbeat so a review
/// that lands while you work shows up without a click.
export const PR_POLL_PENDING_MS = 60_000;
export const PR_POLL_IDLE_MS = 5 * 60_000;

/// A reload asked for while one was in flight (see `load`).
let again: string | null = null;

export const usePrStore = create<PrState>((set, get) => ({
  projectRoot: null,
  overview: null,
  checkouts: [],
  loading: false,
  error: null,
  loadedAt: null,
  dismissed: [],
  load: async (projectRoot) => {
    if (get().loading) {
      // Asked again while reading (the session on stage changed): what is
      // being read may already be about the checkout left behind, so read
      // once more when it lands instead of dropping the request.
      again = projectRoot;
      return;
    }
    // Another project: its checkouts are not this one's.
    if (get().projectRoot !== projectRoot) set({ checkouts: [], overview: null });
    set({ projectRoot, loading: true, error: null });
    try {
      // Both at once; the per-checkout list is an extra, and its failure
      // (an old gh, no network) keeps the last known list rather than
      // blanking every session's chip.
      const [overview, perCheckout] = await Promise.all([
        ipc.prStatus(),
        ipc.prCheckouts().catch(() => null),
      ]);
      if (get().projectRoot !== projectRoot) return;
      set({
        overview,
        checkouts: perCheckout?.gh === "ok" ? perCheckout.checkouts : get().checkouts,
        loading: false,
        loadedAt: Date.now(),
      });
    } catch (e) {
      if (get().projectRoot !== projectRoot) return;
      set({ loading: false, error: String(e), loadedAt: Date.now() });
    }
    if (again !== null) {
      const next = again;
      again = null;
      if (get().projectRoot === next) await get().load(next);
    }
  },
  refresh: async () => {
    const root = get().projectRoot;
    if (root) await get().load(root);
  },
  dismiss: (key) => set((s) => ({ dismissed: [...s.dismissed, key] })),
}));

export function prKey(ov: PrOverview | null): string | null {
  return ov?.pr ? `${ov.pr.number}:${ov.pr.headSha}` : null;
}

/// Follow the open project, the Rust side's announcements and the clock.
export async function attachPrListeners(): Promise<UnlistenFn> {
  const unsubProject = useSessionStore.subscribe((s, prev) => {
    const root = s.project?.root ?? null;
    if (root && root !== (prev.project?.root ?? null)) void usePrStore.getState().load(root);
    if (!root) usePrStore.setState({ projectRoot: null, overview: null, checkouts: [] });
  });
  const root = useSessionStore.getState().project?.root;
  if (root) void usePrStore.getState().load(root);
  const onPr = await listen<{ project: string }>("console://pr", () => {
    void usePrStore.getState().refresh();
  });
  // A commit (GUI or agent) changes the evidence; a push changes the PR.
  const onLedger = await listen<{ kind?: string }>("ledger://appended", (e) => {
    if (e.payload?.kind === "commit") void usePrStore.getState().refresh();
  });
  const tick = window.setInterval(() => {
    const { overview, loadedAt, projectRoot } = usePrStore.getState();
    if (!projectRoot || loadedAt === null) return;
    const running =
      overview?.pr?.ci === "pending" ||
      usePrStore.getState().checkouts.some((c) => c.pr?.ci === "pending");
    const period = running ? PR_POLL_PENDING_MS : PR_POLL_IDLE_MS;
    if (Date.now() - loadedAt >= period) void usePrStore.getState().refresh();
  }, 15_000);
  return () => {
    unsubProject();
    onPr();
    onLedger();
    window.clearInterval(tick);
  };
}
