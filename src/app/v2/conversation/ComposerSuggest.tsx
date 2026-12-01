import { cn } from "@/lib/cn";
import type { Suggestion, Trigger } from "./mentions";

/// The `@file` / `/command` list over the prompt. In the flow of the form (no
/// floating layer to clip); the textarea keeps the focus and drives it with
/// aria-activedescendant, so a screen reader hears each option as it moves.
export function ComposerSuggest({
  id,
  trigger,
  items,
  index,
  note,
  onPick,
  onHover,
}: {
  id: string;
  trigger: Trigger;
  items: Suggestion[];
  index: number;
  /// Shown instead of the list: nothing matched, or this engine has no list.
  note: string | null;
  onPick: (i: number) => void;
  onHover: (i: number) => void;
}) {
  if (note) {
    return (
      <p
        className="m-0 rounded-2 border border-border bg-surface-2 px-2 py-1 font-sans text-small text-muted-foreground"
        data-testid="composer-suggest-note"
        role="status"
      >
        {note}
      </p>
    );
  }
  return (
    <ul
      id={id}
      role="listbox"
      aria-label={trigger.kind === "file" ? "Files of this session" : "Skills and commands"}
      className="m-0 flex max-h-56 list-none flex-col overflow-auto rounded-2 border border-border bg-surface-2 p-1"
      data-testid="composer-suggest"
    >
      {items.map((s, i) => (
        <li
          key={s.id}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === index}
          // The textarea must keep the focus: pick on mousedown, before blur.
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(i);
          }}
          onMouseEnter={() => onHover(i)}
          className={cn(
            "flex cursor-pointer items-baseline gap-2 rounded-1 px-2 py-1 font-sans text-small text-foreground",
            i === index && "bg-[var(--accent-12)]",
          )}
        >
          <span className="shrink-0 font-mono">{s.label}</span>
          {s.hint && <span className="min-w-0 truncate text-muted-foreground">{s.hint}</span>}
        </li>
      ))}
    </ul>
  );
}
