import { useEffect, useRef, useState } from 'react'
import type { JudgeCard } from '../../../shared/judge'
import { useDomainStore } from '../../stores/domainStore'
import { notificationCenter } from '../../stores/notificationCenter'
import { deckSummary, leaveDeck, openPlan, type DeckScope, type DeckState } from './judge-deck-model'
import { judgeCardsToReplay, judgeReplayNotification } from './judge-model'
import { JudgeDecisions } from './JudgeDecisions'
import { JudgeViewer } from './JudgeViewer'

/**
 * Mounted once in App, next to ToastContainer. Window events open the judge surfaces from anywhere:
 *
 *   workspace-open-judge       { cardId }                      one card, as asked
 *   workspace-open-judge-list  { projectId: string | null }    the Decisions history
 *   workspace-open-decisions   { scope, anchor? }              §14: one pending card → that card,
 *                                                              several → the decision deck
 *
 * Main opens the deck too (POST /api/judge/open, MCP workspace.judge.open, a click on the native
 * notification) through `judge.onOpen`. The open card, deck and list re-render from JUDGE_UPDATED, so a
 * decision made here — or a supersede / expiry from main — shows without a reload.
 */
export const OPEN_JUDGE_EVENT = 'workspace-open-judge'
export const OPEN_JUDGE_LIST_EVENT = 'workspace-open-judge-list'
export const OPEN_DECISIONS_EVENT = 'workspace-open-decisions'

type Rect = { x: number; y: number; width: number; height: number }
type JudgeAt = { anchor: Rect; avoid?: Rect | null; opener?: Element | null }

/** Open a judge card. From a card glyph pass `anchor` (the glyph) and `avoid` (the card): the viewer is then the
 *  card popover (152 §7); without an anchor it is the centred modal (bell, Decisions list). */
export function openJudgeCard(cardId: string, at?: JudgeAt): void {
  window.dispatchEvent(new CustomEvent(OPEN_JUDGE_EVENT, { detail: { cardId, ...at } }))
}
export function openJudgeDecisions(projectId: string | null): void {
  window.dispatchEvent(new CustomEvent(OPEN_JUDGE_LIST_EVENT, { detail: { projectId } }))
}
/** §14: the one way in from a surface that shows pending decisions. One pending card in scope opens it,
 *  several open the deck (starting on `scope.cardId` when given). */
export function openDecisions(scope: DeckScope = {}, at?: JudgeAt): void {
  window.dispatchEvent(new CustomEvent(OPEN_DECISIONS_EVENT, { detail: { scope, ...at } }))
}

/** U1: rebuild the Needs-you notices for pending cards from the store. Runs
 *  on mount (renderer reload, app restart) and whenever main says the judge
 *  store changed shape while this window was away. Idempotent. */
export async function hydrateJudgeNotices(now: number = Date.now()): Promise<number> {
  let cards: JudgeCard[]
  try {
    cards = (await window.workspace.judge.list({ state: 'pending' })).cards
  } catch {
    return 0
  }
  const missing = judgeCardsToReplay(cards, notificationCenter.getState().pending)
  for (const c of missing) notificationCenter.record(judgeReplayNotification(c, now))
  return missing.length
}

type Deck = DeckState
/** The card shows its one-second confirmation before the deck moves on (§14 addendum 2). */
const ADVANCE_MS = 1000
/** P-V6: a card opened large (presenting) holds its decision long enough for the chosen view to animate in. */
export const LARGE_HOLD_MS = 1800
const SUMMARY_MS = 4000

export function JudgeHost() {
  const [at, setAt] = useState<JudgeAt | null>(null)
  /** P-V5: opened large by main (`judge.open({ size: 'large' })`); any other open is the default size. */
  const [large, setLarge] = useState(false)
  const [card, setCard] = useState<JudgeCard | null>(null)
  const [deck, setDeck] = useState<Deck | null>(null)
  const [summary, setSummary] = useState<string | null>(null)
  const [list, setList] = useState<{ projectId: string | null; cards: JudgeCard[] } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const domains = useDomainStore((s) => s.domains)
  const advance = useRef<number | undefined>(undefined)

  const loadCard = async (id: string) => {
    try {
      const r = await window.workspace.judge.get(id)
      if (r.card) { setDeck(null); setCard(r.card) }
    } catch { /* main not ready; the event can be re-fired */ }
  }
  const loadList = async (projectId: string | null) => {
    try {
      const r = await window.workspace.judge.list({ projectId })
      setList({ projectId, cards: r.cards })
    } catch { /* same */ }
  }
  const loadDecisions = async (scope: DeckScope, where: JudgeAt | null, big = false) => {
    let cards: JudgeCard[]
    try {
      cards = (await window.workspace.judge.list({ state: 'pending' })).cards
    } catch { return }
    const plan = openPlan(cards, scope)
    if (plan.kind === 'none') return
    setAt(where); setLarge(big)
    if (plan.kind === 'card') return void loadCard(plan.id)
    const byId: Record<string, JudgeCard> = Object.fromEntries(cards.map(c => [c.id, c]))
    // A named card that is not in the pending list (it was just posted) is fetched on its own.
    for (const id of plan.ids.filter(id => !byId[id])) {
      try { const r = await window.workspace.judge.get(id); if (r.card) byId[id] = r.card } catch { /* skipped below */ }
    }
    const ids = plan.ids.filter(id => byId[id])
    setCard(null); setList(null); setSummary(null)
    setDeck({ ids, index: Math.min(plan.start, ids.length - 1), cards: byId, left: [] })
  }

  useEffect(() => {
    const onOpen = (e: Event) => { const d = (e as CustomEvent<{ cardId?: string } & Partial<JudgeAt>>).detail; if (d?.cardId) { setAt(d.anchor ? { anchor: d.anchor, avoid: d.avoid ?? null, opener: d.opener ?? null } : null); setLarge(false); void loadCard(d.cardId) } }
    const onList = (e: Event) => { const d = (e as CustomEvent<{ projectId?: string | null }>).detail; void loadList(d?.projectId ?? null) }
    const onDecisions = (e: Event) => { const d = (e as CustomEvent<{ scope?: DeckScope } & Partial<JudgeAt>>).detail; void loadDecisions(d?.scope ?? {}, d?.anchor ? { anchor: d.anchor, avoid: d.avoid ?? null, opener: d.opener ?? null } : null) }
    window.addEventListener(OPEN_JUDGE_EVENT, onOpen)
    window.addEventListener(OPEN_JUDGE_LIST_EVENT, onList)
    window.addEventListener(OPEN_DECISIONS_EVENT, onDecisions)
    void hydrateJudgeNotices()
    // Main asks (API, MCP, native notification click): centred, never anchored.
    const unsubOpen = window.workspace.judge?.onOpen?.((scope) => { void loadDecisions({ cardId: scope?.cardId, projectId: scope?.projectId }, null, scope?.size === 'large') })
    const unsub = window.workspace.judge?.onUpdated?.(({ card: updated }) => {
      // A card posted while this window was reloading has no live notice here.
      if (updated.state === 'pending') void hydrateJudgeNotices()
      // 226: a card resolved ELSEWHERE (withdrawn because the pane answered, timed out, superseded) leaves at once —
      // the single viewer closes and the deck drops it. 226-r2: so does a DECIDED card (here or on another surface) — only
      // the one in front keeps its one-second confirmation, then leaves (the advance below).
      const gone = updated.state === 'expired' || updated.state === 'superseded'
      setCard((cur) => (cur && cur.id === updated.id ? (gone ? null : updated) : cur))
      setDeck((cur) => {
        if (!cur || !cur.cards[updated.id]) return cur
        if (updated.state === 'pending' || (!gone && cur.ids[cur.index] === updated.id)) return { ...cur, cards: { ...cur.cards, [updated.id]: updated } }
        const { next, states } = leaveDeck(cur, updated.id, updated.state)
        if (!next && states.some((st) => st === 'approved' || st === 'rejected' || st === 'picked' || st === 'answered')) setSummary(deckSummary(states))
        return next
      })
      setList((cur) => {
        if (!cur || (updated.provenance.projectId ?? null) !== cur.projectId) return cur
        const rest = cur.cards.filter((c) => c.id !== updated.id)
        return { ...cur, cards: [updated, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
      })
    })
    return () => { window.removeEventListener(OPEN_JUDGE_EVENT, onOpen); window.removeEventListener(OPEN_JUDGE_LIST_EVENT, onList); window.removeEventListener(OPEN_DECISIONS_EVENT, onDecisions); unsub?.(); unsubOpen?.() }
  }, [])

  // The card in front, once decided, holds its confirmation, then leaves the deck (226-r2); after the last it closes with a summary.
  const current = deck ? deck.cards[deck.ids[deck.index]] : null
  useEffect(() => {
    if (!deck || !current || current.state === 'pending') return
    window.clearTimeout(advance.current)
    advance.current = window.setTimeout(() => {
      setDeck((d) => {
        const front = d ? d.ids[d.index] : undefined
        if (!d || !front || d.cards[front]?.state === 'pending') return d
        const { next, states } = leaveDeck(d, front)
        if (!next) setSummary(deckSummary(states))
        return next
      })
    }, large ? LARGE_HOLD_MS : ADVANCE_MS)
    return () => window.clearTimeout(advance.current)
  }, [deck?.index, current?.state])
  useEffect(() => {
    if (!summary) return
    const t = window.setTimeout(() => setSummary(null), SUMMARY_MS)
    return () => window.clearTimeout(t)
  }, [summary])

  useEffect(() => {
    if (!card && !list && !deck) return
    const t = setInterval(() => setNow(Date.now()), 15_000)
    setNow(Date.now())
    return () => clearInterval(t)
  }, [!!card, !!list, !!deck])

  const closeDeck = () => {
    window.clearTimeout(advance.current)
    setDeck((d) => {
      const states = d ? [...d.left, ...d.ids.map(id => d.cards[id]?.state)] : []
      if (states.some(st => st !== 'pending')) setSummary(deckSummary(states))
      return null
    })
    setAt(null); setLarge(false)
  }
  const step = (delta: number) => setDeck((d) => (d ? { ...d, index: Math.max(0, Math.min(d.ids.length - 1, d.index + delta)) } : d))

  const projectName = list ? domains.find((d) => d.id === list.projectId)?.name ?? null : null
  return (
    <>
      {list && !card && !deck && <JudgeDecisions cards={list.cards} projectName={projectName} now={now} onClose={() => setList(null)} onOpenCard={(id) => void loadCard(id)} />}
      {card && !deck && <JudgeViewer key={card.id} card={card} now={now} at={at} size={large ? 'large' : 'default'} holdMs={large ? LARGE_HOLD_MS : undefined} onClose={() => { setCard(null); setAt(null); setLarge(false) }} onOpenCard={(id) => void loadCard(id)} onDecided={() => { setCard(null); setAt(null); setLarge(false) }} />}
      {deck && current && <JudgeViewer key={current.id} card={current} now={now} at={at} size={large ? 'large' : 'default'} deck={{ index: deck.index, total: deck.ids.length, onPrev: () => step(-1), onNext: () => step(1) }} onClose={closeDeck} onOpenCard={(id) => void loadCard(id)} />}
      {summary && <div className="judge-deck-done" role="status"><span aria-hidden>✓</span>{summary}</div>}
    </>
  )
}
