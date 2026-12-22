import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/// An agent proposed a note for the project's memory, through the console's
/// MCP `memory_propose` tool. Each one is a decision for the Inbox: nothing is
/// written until the human accepts it, because what a memory says is handed to
/// every later session. Kept per project, locally.
export interface MemoryProposal {
  id: string;
  ts: number;
  caller: string;
  project: string;
  title: string;
  body: string;
  why?: string | null;
  session?: string | null;
  /// File name and full file text, both composed and sanitized by the backend.
  name: string;
  fileContent: string;
  resolved: boolean;
}

export type IncomingProposal = Omit<MemoryProposal, "id" | "resolved">;

const KEY = "agent-console:memory-proposals";
/// Unresolved proposals kept per project. An agent that keeps proposing does
/// not get to fill the Inbox: past this, new ones are dropped.
export const MAX_PENDING = 20;

interface MemoryProposalsState {
  items: MemoryProposal[];
  add: (p: IncomingProposal) => void;
  resolve: (id: string) => void;
}

function load(): MemoryProposal[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as MemoryProposal[]) : [];
  } catch {
    return [];
  }
}

function persist(items: MemoryProposal[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items.slice(-200)));
  } catch {
    /* ignore */
  }
}

export const useMemoryProposalsStore = create<MemoryProposalsState>((set, get) => ({
  items: load(),
  add: (p) => {
    const pending = get().items.filter((x) => !x.resolved && x.project === p.project);
    // The same note proposed again while the first still waits is one decision.
    if (pending.some((x) => x.name === p.name && x.body === p.body)) return;
    if (pending.length >= MAX_PENDING) return;
    const id = `memory-proposal-${p.ts}-${get().items.length}`;
    const items = [...get().items, { ...p, id, resolved: false }];
    set({ items });
    persist(items);
  },
  resolve: (id) => {
    const items = get().items.map((x) => (x.id === id ? { ...x, resolved: true } : x));
    set({ items });
    persist(items);
  },
}));

export async function attachMemoryProposalListener(): Promise<UnlistenFn> {
  return listen<IncomingProposal>("console://memory-proposed", (e) => {
    useMemoryProposalsStore.getState().add(e.payload);
  });
}
