/**
 * Verifier D probe (238-r2; tmp/next191/verify/d238/r2-headline-diff.probe.test.ts.txt), kept as a regression test — it runs when
 * VD_JUDGE_SNAPSHOT names a read-only copy of a judge store (the founder's cards are not committed), and now asserts that
 * nothing but backtick stripping and the "e.g."-style fix (a '.' inside the token) changed. cardHeadline on 235 (verbatim below) vs 238-r2 (shared/judge-headline) over every real card
 * in a read-only snapshot of the founder's judge store. Differences are classified; a summary goes to VD_OUT.
 */
import { readFileSync, writeFileSync } from 'fs'
import { expect, it } from 'vitest'
import { cardHeadline } from '../../shared/judge-headline'

// ---- 235's cardHeadline, verbatim (renderer/components/judge/judge-deck-model.ts:161–183) ----
function firstSentence235(q: string): string | null {
  for (const m of q.matchAll(/[.?!](?=\s|$)/g)) {
    const at = m.index!
    if (at < 8) continue
    if (at > 140) return null
    if (q[at] === '.' && /(?:^|\s)[A-Z]$/.test(q.slice(0, at))) continue
    return q.slice(0, at + 1)
  }
  return null
}
function cardHeadline235(card: { title: string; question: string }): { headline: string; why: string | null } {
  const q = card.question.replace(/\s+/g, ' ').trim()
  const first = firstSentence235(q) ?? (q.length > 140 ? `${q.slice(0, q.lastIndexOf(' ', 138))}…` : q)
  const rest = q.slice(first.replace(/…$/, '').length).trim()
  const title = card.title.replace(/\s+/g, ' ').trim()
  const why = title && title !== q && title !== first ? title : rest ? (rest.length > 180 ? `${rest.slice(0, rest.lastIndexOf(' ', 178))}…` : rest) : null
  return { headline: first, why }
}
// A code span as r2 defines it, removed — to tell "only backticks changed" from anything else.
const unticked = (s: string) => s.replace(/(?<!`)`([^`\s](?:[^`\n]*[^`\s])?)`(?!`)/g, '$1')

it.skipIf(!process.env.VD_JUDGE_SNAPSHOT)('235 vs 238 headlines over the real judge store', () => {
  const store = JSON.parse(readFileSync(process.env.VD_JUDGE_SNAPSHOT!, 'utf8')) as Record<string, { title?: string; question?: string; source?: unknown }>
  const cards = Object.values(store).filter((c) => typeof c?.question === 'string')
  const rows = { total: cards.length, same: 0, backticksOnly: 0, sentenceCut: 0, other: 0, examples: [] as { kind: string; before: string; after: string }[] }
  for (const c of cards) {
    const card = { title: c.title ?? '', question: c.question! }
    const a = cardHeadline235(card), b = cardHeadline(card)
    if (a.headline === b.headline && a.why === b.why) { rows.same++; continue }
    const ticked = cardHeadline235({ title: unticked(card.title), question: unticked(card.question) })
    let kind: string
    if (ticked.headline === b.headline && ticked.why === b.why) { kind = 'backticksOnly'; rows.backticksOnly++ }
    else if (b.headline.length > a.headline.length && b.headline.startsWith(a.headline.replace(/[.…]$/, '').replace(/`/g, '').slice(0, 20))) { kind = 'sentenceCut'; rows.sentenceCut++ }
    else { kind = 'other'; rows.other++ }
    if (rows.examples.filter((e) => e.kind === kind).length < 6) rows.examples.push({ kind, before: a.headline.slice(0, 150), after: b.headline.slice(0, 150) })
  }
  if (process.env.VD_OUT) writeFileSync(process.env.VD_OUT, JSON.stringify(rows, null, 1))
  console.log(`VD-DIFF total ${rows.total} same ${rows.same} backticksOnly ${rows.backticksOnly} sentenceCut ${rows.sentenceCut} other ${rows.other}`)
  expect(rows.total).toBeGreaterThan(0)
  // r3: no headline changes except backticks, and a sentence now continuing past a token that holds a '.' ("e.g.").
  expect(rows.other).toBe(0)
  for (const e of rows.examples.filter((x) => x.kind === 'sentenceCut')) expect(e.before, e.after).toMatch(/\S\.\S*\.$/)
})
