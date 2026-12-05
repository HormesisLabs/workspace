import type { ThreadRecord } from './pulse'

/**
 * Project Pulse's "Waiting on you" (design §5): the project's slice of the Needs-you items the Work panel already builds
 * (one store, two views), each tied to the thread it holds up, deduplicated and ranked. Pure: the renderer adapts its
 * WorkRows into `AskLike` and renders the result with the existing Needs-you actions.
 */

export interface AskLike {
  id: string
  /** The pane that asked (owner of the Needs-you row). */
  paneId?: string
  /** A judge card behind it. */
  judgeCardId?: string
  /** The asker's own incident id (tasks.escalate `incidentId`, lane escalations, Pulse stall episodes). */
  incidentId?: string
  /** What only the human can give: decision, permission, secret, message (a parked message), review, … */
  need: string
  at: number
  /** A red Pulse stall escalated to the founder: always ranked first. */
  red?: boolean
  /** An explicit thread, when the producer named one (Pulse's own stall asks). */
  threadKey?: string
}

export interface AskGroup<R extends AskLike> {
  head: R
  /** Other items of the same identity ("2 asks merged") — one decision answers them all. */
  merged: R[]
  /** Other open asks on the same thread with the same need (`+N`). */
  more: R[]
  thread: ThreadRecord | null
}

export const threadKey = (t: Pick<ThreadRecord, 'projectId' | 'id'>): string => `${t.projectId}/${t.id}`

/**
 * Which thread an ask holds up: Pulse's own explicit key, else a thread that LINKED this judge card or incident, else the
 * one running thread its asking pane owns or helps on. A pane on two open threads with no explicit link stays unlinked
 * (shown without a thread chip): a guessed thread would be worse than none.
 */
export function threadForAsk(a: AskLike, threads: readonly ThreadRecord[]): ThreadRecord | null {
  if (a.threadKey) return threads.find((t) => threadKey(t) === a.threadKey) ?? null
  const linked = threads.find((t) => t.asks.some((k) => (k.kind === 'judge' && k.id === a.judgeCardId) || (k.kind === 'incident' && k.id === a.incidentId)))
  if (linked) return linked
  if (!a.paneId) return null
  // Only a running thread takes an unlinked ask: a paused or done one is not what the pane is asking about now.
  const mine = threads.filter((t) => t.state !== 'done' && t.state !== 'paused' && (t.owner.paneId === a.paneId || t.helpers.some((h) => h.paneId === a.paneId)))
  return mine.length === 1 ? mine[0]! : null
}

const identity = (a: AskLike): string => a.judgeCardId ? `judge:${a.judgeCardId}` : a.incidentId ? `incident:${a.incidentId}` : `row:${a.id}`

/**
 * Deduplicate and rank (design §5):
 * 1. Same identity (the same judge card or incident id): one group, the rest "merged".
 * 2. Same thread and same need: one group, the rest `+N` (different needs on one thread stay separate).
 * Order: red first, then what it holds up (merged + more), then oldest first.
 */
export function groupAsks<R extends AskLike>(rows: readonly R[], threads: readonly ThreadRecord[]): AskGroup<R>[] {
  const byId = new Map<string, AskGroup<R>>()
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const key = identity(r)
    const g = byId.get(key)
    if (g) g.merged.push(r)
    else byId.set(key, { head: r, merged: [], more: [], thread: threadForAsk(r, threads) })
  }
  const out: AskGroup<R>[] = []
  const byNeed = new Map<string, AskGroup<R>>()
  for (const g of byId.values()) {
    if (!g.thread) { out.push(g); continue }
    const k = `${threadKey(g.thread)}|${g.head.need}`
    const prev = byNeed.get(k)
    if (prev) { prev.more.push(g.head, ...g.merged); prev.head.red ||= g.head.red; continue }
    byNeed.set(k, g)
    out.push(g)
  }
  const weight = (g: AskGroup<R>) => 1 + g.merged.length + g.more.length
  return out.sort((a, b) => Number(!!b.head.red || b.more.some((m) => m.red)) - Number(!!a.head.red || a.more.some((m) => m.red)) || weight(b) - weight(a) || a.head.at - b.head.at)
}

/** Threads an open ask holds: shown as "Waiting on you" whatever their owner last said (design §3). */
export function waitingThreadKeys<R extends AskLike>(groups: readonly AskGroup<R>[]): Set<string> {
  const s = new Set<string>()
  for (const g of groups) if (g.thread && !g.head.red) s.add(threadKey(g.thread))
  return s
}
