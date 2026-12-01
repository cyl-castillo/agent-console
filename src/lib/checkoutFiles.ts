import { ipc } from "../ipc/tauri";

/// The files of one checkout, for the composer's `@file`: the project's own
/// tree, a session's worktree or a linked folder. Indexed on demand and kept
/// for a short while — a worktree changes under the agent's hands, so an old
/// listing would offer files that are gone and miss the ones just written.
export const CHECKOUT_FILES_TTL_MS = 30_000;

interface Entry {
  at: number;
  files: Promise<string[]>;
}

const cache = new Map<string, Entry>();

/// `root` null = the project root (what the palette indexes).
export function checkoutFiles(root: string | null, now: number = Date.now()): Promise<string[]> {
  const key = root ?? "";
  const hit = cache.get(key);
  if (hit && now - hit.at < CHECKOUT_FILES_TTL_MS) return hit.files;
  const files = ipc.paletteIndexFiles(undefined, root ?? undefined).catch((e) => {
    // A failed listing is not remembered: the next `@` asks again.
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: now, files });
  return files;
}

export function forgetCheckoutFiles(): void {
  cache.clear();
}
