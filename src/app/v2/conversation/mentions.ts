/// The composer's `@file` and `/command` suggestions. Pure, so the rules have
/// unit tests: where a trigger is, what it offers, what picking one writes.
import { fuzzyScore, scoreFile } from "../../../lib/fuzzy";
import { quotePath } from "./dropPaths";

export interface Trigger {
  kind: "file" | "command";
  /// What was typed after the `@` or `/`.
  query: string;
  /// Index of the `@` or `/` in the draft.
  start: number;
}

/// The trigger the caret is in, if any. `@` opens anywhere a word starts.
/// `/` opens only as the first character of the draft: that is where an agent
/// CLI reads a command, and a path like `src/app` must not open a menu.
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  const candidates: Trigger[] = [];
  if (at !== -1 && (at === 0 || /\s/.test(before[at - 1]))) {
    candidates.push({ kind: "file", query: before.slice(at + 1), start: at });
  }
  if (before.startsWith("/")) {
    candidates.push({ kind: "command", query: before.slice(1), start: 0 });
  }
  // A space ends the token: the user moved on.
  return candidates.find((t) => !/\s/.test(t.query)) ?? null;
}

export interface Suggestion {
  /// Stable key and what is matched against.
  id: string;
  label: string;
  hint?: string;
  /// What replaces the trigger token in the draft.
  insert: string;
}

export const SUGGESTION_LIMIT = 8;

/// Files of the session's checkout for an `@` query, best first. The paths are
/// relative to that checkout, which is where the agent runs.
export function fileSuggestions(files: string[], query: string): Suggestion[] {
  const scored: { path: string; score: number }[] = [];
  for (const path of files) {
    const score = query ? scoreFile(query, path) : 0;
    if (score >= 0) scored.push({ path, score });
  }
  if (query) scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.slice(0, SUGGESTION_LIMIT).map(({ path }) => ({
    id: path,
    label: path.split("/").pop() ?? path,
    hint: path,
    // Quoted, exactly as a dropped file: the form every agent CLI reads as
    // "this file", with no engine-specific mention syntax to get wrong.
    insert: `${quotePath(path)} `,
  }));
}

export interface CommandSource {
  name: string;
  kind: "skill" | "command" | "agent";
  source: "project" | "user";
  description: string | null;
}

/// Installed skills and commands for a `/` query. Agents are not invoked with
/// a slash, so they are left out.
export function commandSuggestions(installed: CommandSource[], query: string): Suggestion[] {
  const seen = new Set<string>();
  const scored: { c: CommandSource; score: number }[] = [];
  for (const c of installed) {
    if (c.kind === "agent" || seen.has(c.name)) continue;
    const score = query ? fuzzyScore(query, c.name) : 0;
    if (score < 0) continue;
    // The project's entry wins over the user's of the same name, as it does
    // in the CLI: project entries come first in the list the backend returns.
    seen.add(c.name);
    scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  return scored.slice(0, SUGGESTION_LIMIT).map(({ c }) => ({
    id: `${c.kind}:${c.name}`,
    label: `/${c.name}`,
    hint: c.description ?? (c.kind === "skill" ? "skill" : "command"),
    insert: `/${c.name} `,
  }));
}

/// The draft after picking a suggestion, and where the caret goes.
export function applySuggestion(
  text: string,
  trigger: Trigger,
  caret: number,
  insert: string,
): { text: string; caret: number } {
  const head = text.slice(0, trigger.start);
  // The insert ends in a space: drop only the spaces that would double it.
  // A line break after the token is the draft's own structure and stays.
  const tail = text.slice(caret).replace(/^[ \t]+/, "");
  return { text: `${head}${insert}${tail}`, caret: head.length + insert.length };
}
