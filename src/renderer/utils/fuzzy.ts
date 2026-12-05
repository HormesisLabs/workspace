// Lightweight fuzzy matcher — chars must appear in order, contiguous runs score higher,
// prefix matches are boosted, length is mildly penalized. Returns 0 if no match.

export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  let qi = 0
  let score = 0
  let streak = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++
      streak++
      score += 1 + streak * 0.5
    } else {
      streak = 0
    }
  }
  if (qi < q.length) return 0
  if (t.startsWith(q)) score += 5
  // Length is only a mild tiebreaker (shorter targets rank slightly higher).
  // It must never sink a real match to <= 0, or fuzzyFilter (which keeps
  // score > 0) would drop it — e.g. a one-char match (score 1.5) against a
  // long "name cwd preview" string (200+ chars → penalty 2.0+) would vanish.
  // Cap the penalty just below the match score so any subsequence match
  // stays positive.
  const lengthPenalty = Math.min(t.length * 0.01, score - 0.01)
  return score - lengthPenalty
}

export function fuzzyFilter<T>(
  query: string,
  items: T[],
  getName: (item: T) => string,
): Array<{ item: T; score: number }> {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, getName(item)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
}
