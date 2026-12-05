import { approveBlocked, judgeAwaitsFounder, judgeOptionPictures, type JudgeCard } from '../../../shared/judge'
import { judgeKey, type JudgeKeyResult, type JudgeKeyState } from './judge-model'

/**
 * The decision deck (hr-live-2 §14): every surface that shows a pending decision opens it in one click.
 * One pending card → that card. Several → the deck, which steps through them. Pure: no React, no DOM.
 */

/** What an entry point knows. A badge knows its items' card ids; a toast knows one card; the status bar
 *  and the API know nothing (all pending). `cardId` is where the deck starts. */
export interface DeckScope {
  cardId?: string | null
  cardIds?: string[] | null
  projectId?: string | null
  paneId?: string | null
}

export type OpenPlan =
  | { kind: 'none' }
  | { kind: 'card'; id: string }
  | { kind: 'deck'; ids: string[]; start: number }

/** Pending cards for a scope, oldest first (the order they were asked). */
export function deckCards(cards: JudgeCard[], scope: DeckScope): JudgeCard[] {
  const ids = scope.cardIds?.length ? new Set(scope.cardIds) : null
  return cards
    .filter(judgeAwaitsFounder)
    .filter(c => !ids || ids.has(c.id))
    .filter(c => ids || scope.projectId == null || (c.provenance.projectId ?? null) === scope.projectId)
    .filter(c => ids || scope.paneId == null || c.provenance.paneId === scope.paneId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

/** How to open a scope. A named card that is no longer pending still opens (its outcome). A named card
 *  outside the scope's pending set joins the front of the deck, so the click always lands on it. */
export function openPlan(cards: JudgeCard[], scope: DeckScope): OpenPlan {
  const pending = deckCards(cards, scope)
  const named = scope.cardId ? cards.find(c => c.id === scope.cardId) : undefined
  if (named && named.state !== 'pending') return { kind: 'card', id: named.id }
  const ids = pending.map(c => c.id)
  if (named && !ids.includes(named.id)) ids.unshift(named.id)
  if (ids.length === 0) return scope.cardId ? { kind: 'card', id: scope.cardId } : { kind: 'none' }
  if (ids.length === 1) return { kind: 'card', id: ids[0] }
  return { kind: 'deck', ids, start: Math.max(0, named ? ids.indexOf(named.id) : 0) }
}

export type DeckKeyResult = JudgeKeyResult | { kind: 'prev' } | { kind: 'next' }

/**
 * Deck keyboard: ←/→ move between cards, ↵ approves (the viewer's guards still apply: never with a
 * comment typed), Esc closes. On a card with pick options the arrows belong to the deck, so options are
 * highlighted with 1–9 instead, then ↵ confirms. Inside the comment box nothing but the viewer's own
 * contract applies.
 */
export function deckKey(card: JudgeCard, state: JudgeKeyState, ev: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; inComment: boolean; commentTyped?: boolean }, deck: { index: number; total: number }): DeckKeyResult {
  if (ev.inComment || ev.key === 'Escape') return judgeKey(card, state, ev)
  if (ev.key === 'ArrowLeft') return deck.index > 0 ? { kind: 'prev' } : { kind: 'none' }
  if (ev.key === 'ArrowRight') return deck.index < deck.total - 1 ? { kind: 'next' } : { kind: 'none' }
  if (/^[1-9]$/.test(ev.key) && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
    const i = Number(ev.key) - 1
    return card.state === 'pending' && i < card.choices.pick.length ? { kind: 'highlight', highlighted: i } : { kind: 'none' }
  }
  return judgeKey(card, state, ev)
}

/** Where the deck goes after a decision: the next still-pending card after `from`, wrapping; -1 when none remain. */
export function nextPending(ids: string[], stateOf: (id: string) => JudgeCard['state'] | undefined, from: number): number {
  for (let step = 1; step <= ids.length; step++) {
    const i = (from + step) % ids.length
    if (stateOf(ids[i]) === 'pending') return i
  }
  return -1
}

/** The open decision deck: its order, the card in front, the cards, and the states of the cards that already left it. */
export interface DeckState { ids: string[]; index: number; cards: Record<string, JudgeCard>; left: Array<JudgeCard['state']> }

/** 226-r2 (Verifier G F2): a card that is decided, withdrawn or superseded leaves the deck — its order AND its count; its
 *  state stays for the closing summary. The card in front moves to the next pending one. `next` is null when no pending
 *  card is left; `states` is every card the deck held, for that summary. */
export function leaveDeck(d: DeckState, id: string, state: JudgeCard['state'] | undefined = d.cards[id]?.state): { next: DeckState | null; states: Array<JudgeCard['state'] | undefined> } {
  const at = d.ids.indexOf(id)
  if (at < 0) return { next: d, states: [...d.left, ...d.ids.map(i => d.cards[i]?.state)] }
  const ids = d.ids.filter(i => i !== id)
  const cards = { ...d.cards }; delete cards[id]
  const left = [...d.left, state ?? 'expired']
  const states = [...left, ...ids.map(i => cards[i]?.state)]
  if (!ids.some(i => cards[i]?.state === 'pending')) return { next: null, states }
  let index = at < d.index ? d.index - 1 : Math.min(d.index, ids.length - 1)
  if (cards[ids[index]]?.state !== 'pending') index = nextPending(ids, i => cards[i]?.state, index)
  return { next: { ids, index, cards, left }, states }
}

/** The one-line close: "3 decided · 2 approved · 1 rejected". Cards left pending are counted as skipped. */
export function deckSummary(states: Array<JudgeCard['state'] | undefined>): string {
  const n = (s: JudgeCard['state']) => states.filter(x => x === s).length
  const decided = n('approved') + n('rejected') + n('picked') + n('answered')
  const parts = [`${decided} decided`]
  if (n('approved')) parts.push(`${n('approved')} approved`)
  if (n('rejected')) parts.push(`${n('rejected')} rejected`)
  if (n('picked')) parts.push(`${n('picked')} picked`)
  if (n('answered')) parts.push(`${n('answered')} answered in text`)
  const skipped = n('pending')
  if (skipped) parts.push(`${skipped} still waiting`)
  const gone = states.filter(x => x === 'superseded' || x === 'expired').length
  if (gone) parts.push(`${gone} replaced`)
  return parts.join(' · ')
}

/** "2 / 3". */
export function deckCounter(index: number, total: number): string {
  return `${index + 1} / ${total}`
}

/**
 * The redesigned card's keyboard (§14 addendum 2), one contract for a single card and the deck:
 *   ↵ approve · ⌫ reject (opens the comment; ↵ in it sends the reject) · 1–9 pick A/B/… · ←/→ previous / next card
 *   [ / ] previous / next picture · Z zoom · C compares the options' pictures (359) · Esc closes the comment first, then the card.
 * A comment typed for an approve is sent with ↵ from the comment box; ↵ outside it never approves while a
 * reject is being written (U2).
 */
export type CardMode = 'idle' | 'reject' | 'comment'
export type CardKeyResult =
  | { kind: 'decide'; intent: { choice: 'approve' } | { choice: 'reject' } | { choice: 'pick'; pick: string } | { choice: 'answer' } }
  | { kind: 'reject-mode' } | { kind: 'cancel-mode' } | { kind: 'close' } | { kind: 'focus-text' }
  | { kind: 'prev' } | { kind: 'next' } | { kind: 'media'; delta: number } | { kind: 'zoom' } | { kind: 'compare' } | { kind: 'none' }

export function cardKey(card: Pick<JudgeCard, 'state' | 'choices'> & { artifacts?: JudgeCard['artifacts'] }, mode: CardMode, ev: { key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; inComment: boolean; textTyped?: boolean }, deck?: { index: number; total: number } | null): CardKeyResult {
  const open = card.state === 'pending'
  // 343: Esc in the answer box leaves the box (back to the card's keys); it never closes the card under the founder's text.
  if (ev.key === 'Escape') return mode !== 'idle' || ev.inComment ? { kind: 'cancel-mode' } : { kind: 'close' }
  if (ev.inComment) {
    // 343 (founder, 6 Oct): every card takes a text answer. ↵ in the box sends it as the decision; ⇧↵ is a new line.
    if (open && mode === 'idle' && ev.key === 'Enter' && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) return ev.textTyped ? { kind: 'decide', intent: { choice: 'answer' } } : { kind: 'none' }
    if (open && ev.key === 'Enter' && !ev.shiftKey) {
      if (mode === 'reject' && card.choices.reject) return { kind: 'decide', intent: { choice: 'reject' } }
      if (mode === 'comment' && card.choices.approve && !approveBlocked(card)) return { kind: 'decide', intent: { choice: 'approve' } }
    }
    return { kind: 'none' }
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return { kind: 'none' }
  if (ev.key === 'ArrowLeft') return deck && deck.index > 0 ? { kind: 'prev' } : { kind: 'none' }
  if (ev.key === 'ArrowRight') return deck && deck.index < deck.total - 1 ? { kind: 'next' } : { kind: 'none' }
  if (ev.key === '[' || ev.key === ']') return { kind: 'media', delta: ev.key === '[' ? -1 : 1 }
  if (ev.key === 'z' || ev.key === 'Z') return { kind: 'zoom' }
  // 359: a card whose options show their own pictures compares them side by side, at one scale.
  if ((ev.key === 'c' || ev.key === 'C') && card.artifacts && judgeOptionPictures({ choices: card.choices, artifacts: card.artifacts })) return { kind: 'compare' }
  if (open && (ev.key === 't' || ev.key === 'T')) return { kind: 'focus-text' }
  if (!open) return { kind: 'none' }
  if (ev.key === 'Enter') {
    // 226: ↵ never approves blind (a command that could not be named).
    if (card.choices.approve && mode !== 'reject' && !approveBlocked(card)) return { kind: 'decide', intent: { choice: 'approve' } }
    // A pick-only card with a recommended outcome: ↵ takes it (never a disabled one).
    const d = card.choices.defaultPick
    if (d !== undefined && card.choices.pick.includes(d) && !card.choices.disabled?.[d] && mode !== 'reject') return { kind: 'decide', intent: { choice: 'pick', pick: d } }
    return { kind: 'none' }
  }
  if (ev.key === 'Backspace' || ev.key === 'Delete') return card.choices.reject ? { kind: 'reject-mode' } : { kind: 'none' }
  if (/^[1-9]$/.test(ev.key)) {
    const pick = card.choices.pick[Number(ev.key) - 1]
    return pick !== undefined && !card.choices.disabled?.[pick] ? { kind: 'decide', intent: { choice: 'pick', pick } } : { kind: 'none' }
  }
  return { kind: 'none' }
}

// 238-r2: pure, and read by main-side tests of the card producers too — it lives in shared.
export { cardHeadline } from '../../../shared/judge-headline'
