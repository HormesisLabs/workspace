import { useSyncExternalStore } from 'react'
import { judgeAwaitsFounder, type JudgeCard } from '../../shared/judge'

/**
 * 416: the pending judge cards that wait on the founder (all projects), ONE copy for the whole renderer: the list once
 * when the first reader subscribes, then every JUDGE_UPDATED. It was a per-component hook (usePendingJudgeCards), so each
 * surface loaded its own copy; the app-level hand set (views/home/hand-set.ts) needs a reader that lives outside any view.
 */
let cards: readonly JudgeCard[] = []
const listeners = new Set<() => void>()
let subscriberCount = 0
let generation = 0
let off: (() => void) | null = null

function publish(next: readonly JudgeCard[]): void {
  cards = next
  for (const l of [...listeners]) l()
}

function start(gen: number): void {
  const api = (window.workspace as unknown as { judge?: { list?: (f: { state: 'pending' }) => Promise<{ cards: JudgeCard[] }>; onUpdated?: (cb: (p: { card: JudgeCard }) => void) => () => void } } | undefined)?.judge
  if (!api) return
  try {
    const unsub = api.onUpdated?.(({ card }) => {
      if (gen !== generation) return
      const rest = cards.filter(c => c.id !== card.id)
      if (card.state !== 'pending' || !judgeAwaitsFounder(card)) { if (rest.length !== cards.length) publish(rest); return }
      publish([...rest, card])
    })
    off = typeof unsub === 'function' ? unsub : null
    void Promise.resolve(api.list?.({ state: 'pending' })).then(r => { if (gen === generation && r) publish(r.cards.filter(judgeAwaitsFounder)) }).catch(() => undefined)
  } catch { /* main not ready; the next update reloads */ }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  if (++subscriberCount === 1) start(++generation)
  return () => {
    listeners.delete(cb)
    if (--subscriberCount === 0) { generation++; off?.(); off = null; cards = [] }
  }
}

export const subscribeJudgeCards = (cb: () => void): (() => void) => subscribe(cb)
export const judgeCardsNow = (): readonly JudgeCard[] => cards
export function useJudgeCards(): readonly JudgeCard[] {
  return useSyncExternalStore(subscribe, judgeCardsNow)
}
