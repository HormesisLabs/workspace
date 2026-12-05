import { useSyncExternalStore } from 'react'
import type { JudgeCard } from '../../shared/judge'
import { judgeCardsNow, subscribeJudgeCards } from './judgeCards'
import { lanesNow, subscribeLanes } from './lanes'
import { notificationCenter } from './notificationCenter'
import { laneCardPanes } from '../lib/asleep-age'
import { owedHandoffEnds, type OwedInteraction } from '../../shared/handoff-owed'
import { mapPinnedKeyNow } from '../views/home/map-pins-report'
import { useHomeConstraints } from '../views/home/constraints-store'

/**
 * 674 (PM ruling 2): the panes the sidebar's age rule never folds into its "Asleep" row: an open lane's owner (while it
 * works) and reviewers (while they review), the poster of a pending judge card, the owner of a pending question, held ask
 * or approval (the records Needs you reads), a pane pinned on Home, and r2 (review) both ends of an undelivered message.
 * 733: both ends of a hand-off still owed by GC's reading (`shared/handoff-owed.ts`: no answer yet, or only an "ACK,
 * waiting", inside GC's horizon), as Home keeps them; and (733) the owner of a lane's Needs-you row however stale the lane.
 * Home builds a wider set of its own
 * (`views/AgentInteractions.tsx` `openPanes`: + open delegations, packets in flight, the inspected pane).
 * A derived store: one newline-joined, sorted string, recomputed when a source changes; a project tree re-renders only when
 * the string does, so a lane, card or notice update that changes nobody re-renders none of the 13 trees. A "Keep visible"
 * toggle (localStorage, no store) is picked up at the next source change.
 */
/** r2 (review): the ends of every undelivered message (a pending receipt), as Home's `packetEndpoints` keeps them. Read on
 *  the first subscription and every RECEIPTS_POLL_MS while a tree is mounted; a failed or missing read keeps the last.
 *  733: the same read (Home's ledger) gives the owed hand-offs; their ends are worked out at each refresh, so one that
 *  leaves GC's horizon releases its ends at the next tick. */
const RECEIPTS_POLL_MS = 30_000
let pendingEnds: string[] = []
type Receipt = OwedInteraction & { source: { paneId?: string | null }; target: { paneId?: string | null } }
let ledger: Receipt[] = []
/** 733: main's owed hand-off ends over GC's whole horizon (Home's ledger holds only the newest receipts). */
let owedEnds: string[] = []
async function loadOwedEnds(): Promise<void> {
  const read = (window as unknown as { workspace?: { owedHandoffEnds?: () => Promise<unknown> } }).workspace?.owedHandoffEnds
  if (typeof read !== 'function') return
  try {
    const ends = await read()
    if (!Array.isArray(ends)) return
    owedEnds = ends.filter((id): id is string => typeof id === 'string' && !!id)
    refresh()
  } catch { /* keep the last answer */ }
}
async function loadReceipts(): Promise<void> {
  void loadOwedEnds()
  const read = (window as unknown as { workspace?: { agentInteractions?: () => Promise<unknown> } }).workspace?.agentInteractions
  if (typeof read !== 'function') return
  try {
    const list = await read()
    if (!Array.isArray(list)) return
    pendingEnds = list.filter((r) => r?.status === 'pending').flatMap((r) => [r?.source?.paneId, r?.target?.paneId]).filter((id): id is string => typeof id === 'string' && !!id)
    ledger = list.filter((r): r is Receipt => !!r && typeof r.id === 'string' && typeof r.at === 'number' && !!r.source && !!r.target)
    refresh()
  } catch { /* keep the last answer */ }
}

function compute(): string {
  const cards = judgeCardsNow() as readonly JudgeCard[]
  const pending = notificationCenter.getState().pending ?? []
  const pins = mapPinnedKeyNow()
  return [...new Set([
    // 732: a lane keeps its parties for a day after it last moved; the 30 s receipts read re-runs this, so a lane that
    // crosses the day releases them with nothing else changing.
    ...laneCardPanes(lanesNow(), Date.now()), ...(pins ? pins.split('\n') : []), ...pendingEnds, ...owedHandoffEnds(ledger, Date.now()), ...owedEnds,
    ...cards.map(c => c?.provenance?.paneId),
    ...pending.filter(n => n.pending !== false).flatMap(n => [n.agentNotice?.paneId, n.source?.paneId]),
  ].filter((id): id is string => !!id))].sort().join('\n')
}

let key = ''
let readers = 0
let offs: Array<() => void> = []
let receiptsTimer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()
const refresh = () => {
  const next = compute()
  if (next === key) return
  key = next
  for (const l of listeners) l()
}
function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  if (readers++ === 0) {
    offs = [subscribeLanes(refresh), subscribeJudgeCards(refresh), notificationCenter.subscribe(refresh), useHomeConstraints.subscribe(refresh)]
    key = compute()
    void loadReceipts()
    // 732: a refresh on every tick too, so the lane clock is read again even when the receipts read fails or is missing.
    receiptsTimer = setInterval(() => { refresh(); void loadReceipts() }, RECEIPTS_POLL_MS)
  }
  return () => {
    listeners.delete(cb)
    if (--readers === 0) { for (const off of offs) off(); offs = []; if (receiptsTimer) clearInterval(receiptsTimer); receiptsTimer = null }
  }
}
const snapshot = () => (readers > 0 ? key : compute())

export function useNeverFoldKey(): string {
  return useSyncExternalStore(subscribe, snapshot)
}
