import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_PENDING,
  useMemoryProposalsStore,
  type IncomingProposal,
} from "./memoryProposalsStore";

const proposal = (over: Partial<IncomingProposal> = {}): IncomingProposal => ({
  ts: 1,
  caller: "claude-desktop",
  project: "/p/a",
  title: "Package manager",
  body: "Use pnpm, not npm.",
  name: "package-manager.md",
  fileContent: '---\ndescription: "Package manager"\n---\n\nUse pnpm, not npm.\n',
  ...over,
});

/// A proposal waits for the human; an agent cannot crowd the Inbox with it.
describe("memoryProposalsStore", () => {
  beforeEach(() => {
    useMemoryProposalsStore.setState({ items: [] });
  });

  it("keeps a proposal pending until it is resolved", () => {
    useMemoryProposalsStore.getState().add(proposal());
    const [item] = useMemoryProposalsStore.getState().items;
    expect(item.resolved).toBe(false);
    useMemoryProposalsStore.getState().resolve(item.id);
    expect(useMemoryProposalsStore.getState().items[0].resolved).toBe(true);
  });

  it("counts the same note proposed twice as one decision, until it is resolved", () => {
    const { add } = useMemoryProposalsStore.getState();
    add(proposal({ ts: 1 }));
    add(proposal({ ts: 2 }));
    expect(useMemoryProposalsStore.getState().items).toHaveLength(1);
    // Another project's identical note is its own decision.
    add(proposal({ ts: 3, project: "/p/b" }));
    expect(useMemoryProposalsStore.getState().items).toHaveLength(2);
    // Once decided, proposing it again asks again.
    useMemoryProposalsStore.getState().resolve(useMemoryProposalsStore.getState().items[0].id);
    add(proposal({ ts: 4 }));
    expect(useMemoryProposalsStore.getState().items).toHaveLength(3);
  });

  it("drops proposals past the pending limit of a project", () => {
    const { add } = useMemoryProposalsStore.getState();
    for (let i = 0; i < MAX_PENDING + 5; i++) {
      add(proposal({ ts: i, name: `note-${i}.md`, body: `fact ${i}` }));
    }
    expect(useMemoryProposalsStore.getState().items).toHaveLength(MAX_PENDING);
    add(proposal({ ts: 99, project: "/p/b" }));
    expect(useMemoryProposalsStore.getState().items).toHaveLength(MAX_PENDING + 1);
  });
});
