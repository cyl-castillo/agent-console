/// Fuzzy matching shared by the command palette and the composer's `@file`
/// and `/command` suggestions: one ranking, so both find the same things.

/** Subsequence fuzzy score. Higher is better. Returns -1 if not a match. */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (q === t) return 1_000_000;
  const direct = t.indexOf(q);
  if (direct !== -1) return 100_000 - direct;
  // subsequence
  let ti = 0;
  let score = 0;
  let lastMatch = -2;
  let streak = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === ch) {
        found = ti;
        ti++;
        break;
      }
      ti++;
    }
    if (found === -1) return -1;
    if (found === lastMatch + 1) {
      streak++;
      score += 5 + streak * 2;
    } else {
      streak = 0;
      score += 1;
    }
    // boost on word boundaries
    if (found === 0 || /[/_\-. ]/.test(t[found - 1])) score += 8;
    lastMatch = found;
  }
  // shorter targets win ties
  score += Math.max(0, 40 - t.length);
  return score;
}

/** A file path against a query: the file name counts double. */
export function scoreFile(query: string, path: string): number {
  const base = path.split("/").pop() ?? path;
  const baseScore = fuzzyScore(query, base);
  const pathScore = fuzzyScore(query, path);
  if (baseScore === -1 && pathScore === -1) return -1;
  return Math.max(baseScore * 2, pathScore);
}
