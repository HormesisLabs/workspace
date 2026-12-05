import type { JudgeCard } from './judge'

/**
 * A judge card's one-line headline and its "why" line, as the viewer shows them (JudgeViewer via judge-deck-model).
 * Pure, so the producers' tests on both sides (main posts approval / rotation cards; the renderer shows them) read the
 * same rule. Moved here from renderer/components/judge/judge-deck-model.ts in 238-r2, unchanged except the r2 fixes.
 */

/** The question's first sentence (8–140 characters), or null. 234: a person's initial does not end it — "Rotate the agent
 *  at their next boundary…" headlined as "Rotate the agent", with the rest pushed out of the line. */
function firstSentence(q: string): string | null {
  for (const m of q.matchAll(/[.?!](?=\s|$)/g)) {
    const at = m.index!
    if (at < 8) continue
    if (at > 140) return null
    if (q[at] === '.' && /(?:^|[\s-])[A-Z]$/.test(q.slice(0, at))) continue // an initial, also in a double-barrelled name ("Montgomery-X.")
    // r3 (Verifier D's rule): a "." ends no sentence when the token before it already holds a "." — "v1.2.", "e.g.",
    // "notes.md." — so "…fell short. v2 draws…" still ends at "short." (r2's lowercase rule changed 3 real headlines).
    if (q[at] === '.' && q.slice(q.lastIndexOf(' ', at - 1) + 1, at).includes('.')) continue
    return q.slice(0, at + 1)
  }
  return null
}

/** The card's one-line headline and its 1–2 line "why" (no prose walls): the question's first sentence, and
 *  the card title when it says something the headline doesn't (else the rest of the question). */
export function cardHeadline(card: Pick<JudgeCard, 'title' | 'question'>): { headline: string; why: string | null } {
  // 238: headlines are plain text — inline code (`npm test`) is shown without its backticks, whoever posted the card.
  // r2: only a real code span (no space just inside either backtick, not part of a `` run), so "the ` key and the ` key"
  // and ``a`b`` stay as written.
  const plain = (s: string) => s.replace(/(?<!`)`([^`\s](?:[^`\n]*[^`\s])?)`(?!`)/g, '$1').replace(/\s+/g, ' ').trim()
  const q = plain(card.question)
  const first = firstSentence(q) ?? (q.length > 140 ? `${q.slice(0, q.lastIndexOf(' ', 138))}…` : q)
  const rest = q.slice(first.replace(/…$/, '').length).trim()
  const title = plain(card.title)
  const why = title && title !== q && title !== first ? title : rest ? (rest.length > 180 ? `${rest.slice(0, rest.lastIndexOf(' ', 178))}…` : rest) : null
  return { headline: first, why }
}
