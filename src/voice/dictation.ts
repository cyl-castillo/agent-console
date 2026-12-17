/// A dictated take added to the prompt being written: after what is already
/// there, on the same line, one space apart. Exported for tests — pure.
export function draftWithDictation(draft: string, heard: string): string {
  const said = heard.trim();
  if (!said) return draft;
  const before = draft.replace(/[ \t]+$/, "");
  if (!before) return said;
  return /\n$/.test(before) ? `${before}${said}` : `${before} ${said}`;
}
