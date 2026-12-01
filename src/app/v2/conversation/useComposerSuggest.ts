import { useEffect, useId, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { DEFAULT_AGENT, profileFor } from "../../../agents/profiles";
import { samePath } from "../../../lib/sessionCheckout";
import { usePaletteStore } from "../../../stores/paletteStore";
import { useSkillsStore } from "../../../stores/skillsStore";
import type { TerminalSession } from "../../../stores/terminalsStore";
import {
  applySuggestion,
  commandSuggestions,
  fileSuggestions,
  triggerAt,
  type Suggestion,
  type Trigger,
} from "./mentions";

/// `@` finds a project file, `/` an installed skill or command. Arrows move,
/// Enter or Tab pick, Esc closes and leaves what was typed.
export function useComposerSuggest({
  draft,
  setDraft,
  box,
  session,
  projectRoot,
}: {
  draft: string;
  setDraft: (text: string) => void;
  box: RefObject<HTMLTextAreaElement | null>;
  session: TerminalSession | null;
  projectRoot: string | null;
}) {
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  // Esc closes the list for the token it was opened on, not for the next one.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const files = usePaletteStore((s) => s.files);
  const filesLoading = usePaletteStore((s) => s.filesLoading);
  const installed = useSkillsStore((s) => s.installed);

  const found = triggerAt(draft, Math.min(caret, draft.length));
  const key = found ? `${found.kind}:${found.start}` : null;
  const trigger: Trigger | null = found && key !== dismissed ? found : null;
  const agent = session?.agent ?? DEFAULT_AGENT;

  useEffect(() => {
    if (trigger?.kind === "file" && projectRoot)
      void usePaletteStore.getState().ensureIndex(projectRoot);
  }, [trigger?.kind, projectRoot]);
  useEffect(() => {
    if (key === null) setDismissed(null);
  }, [key]);
  // Another session's draft is another text: no list until the caret is
  // placed in it.
  const sessionId = session?.id;
  useEffect(() => {
    setCaret(0);
    setIndex(0);
  }, [sessionId]);

  const items: Suggestion[] = useMemo(() => {
    if (!trigger) return [];
    if (trigger.kind === "command") {
      return agent === "claude" ? commandSuggestions(installed, trigger.query) : [];
    }
    // The index is of the project's tree. A worktree session has the same
    // tree; a linked folder does not, so it gets the absolute path.
    const elsewhere =
      !!session && !!projectRoot && !session.worktree && !samePath(session.cwd, projectRoot);
    return fileSuggestions(files, trigger.query, elsewhere ? `${projectRoot}/` : "");
  }, [trigger, agent, installed, files, session, projectRoot]);

  const note = !trigger
    ? null
    : trigger.kind === "command" && agent !== "claude"
      ? `${profileFor(agent).label}'s own commands are not listed here yet — type the command as you would in its terminal.`
      : items.length > 0
        ? null
        : trigger.kind === "file"
          ? filesLoading
            ? "Indexing the project's files…"
            : "No file matches."
          : "No installed skill or command matches.";

  const active = Math.min(index, Math.max(0, items.length - 1));
  const open = trigger !== null;

  const pick = (i: number) => {
    const s = items[i];
    if (!trigger || !s) return;
    const next = applySuggestion(draft, trigger, Math.min(caret, draft.length), s.insert);
    setDraft(next.text);
    setCaret(next.caret);
    setIndex(0);
    // After React writes the value: put the caret where typing continues.
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  /// True when the key was for the list: the composer must not also send.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(key);
      return true;
    }
    if (items.length === 0) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((active + step + items.length) % items.length);
      return true;
    }
    if ((e.key === "Enter" || e.key === "Tab") && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      pick(active);
      return true;
    }
    return false;
  };

  return {
    open,
    trigger,
    items,
    note,
    index: active,
    listId,
    activeId: open && items.length > 0 ? `${listId}-${active}` : undefined,
    setIndex,
    pick,
    onKeyDown,
    /// Call with the textarea's selectionStart whenever it may have moved.
    onCaret: (pos: number) => {
      if (pos !== caret) {
        setCaret(pos);
        setIndex(0);
      }
    },
  };
}
