/// What the session list's filter reads of a row.
export interface SessionFilterFields {
  name: string;
  /// The engine's label, as the row shows it ("Claude", "Codex", "OpenCode").
  engine: string;
  /// The worktree branch, when the session has its own.
  branch?: string;
  model?: string;
}

/// The filter of the session list: every word typed must appear in the
/// session's name, branch, engine or model, whatever the case. An empty
/// query matches everything.
export function sessionMatches(query: string, s: SessionFilterFields): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const hay = [s.name, s.branch ?? "", s.engine, s.model ?? ""].join("\n").toLowerCase();
  return terms.every((t) => hay.includes(t));
}
