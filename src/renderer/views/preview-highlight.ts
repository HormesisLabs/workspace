/**
 * Line-level diff for the Preview text view's live-edit gutter.
 *
 * (This module previously also hosted a small syntax highlighter; that was
 * dropped — the text view renders plain monospace. Only the change-diff
 * remains.)
 */

/**
 * Line-level diff: which 1-based lines in `next` are new/changed vs `prev`.
 * Uses an LCS so an inserted block only marks the inserted lines (a naive
 * index compare would light up everything below an insertion). Powers the
 * live "what just changed" gutter when a previewed file is edited on disk.
 *
 * Capped: an LCS is O(m·n) memory, so above `cap` lines we bail and return an
 * empty set (no marks) rather than allocate a huge matrix.
 */
export function diffChangedLines(prev: string[], next: string[], cap = 1500): Set<number> {
  const changed = new Set<number>()
  const m = prev.length
  const n = next.length
  if (m > cap || n > cap) return changed
  // dp[i][j] = LCS length of prev[i:] and next[j:].
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = prev[i] === next[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (prev[i] === next[j]) {
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++ // line only in prev → removed
    } else {
      changed.add(j + 1) // line only in next → added/changed (1-based)
      j++
    }
  }
  while (j < n) changed.add(++j) // trailing additions
  return changed
}
