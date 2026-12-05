import { judgeRetirementLabel } from '../../components/judge/judge-model'
import type { JudgeCard } from '../../../shared/judge'
import type { LaneEvent, LaneRecord } from '../../../shared/lanes'
import type { HomeIconId } from '../../components/icons/home-icons'

/**
 * The event stream behind the cockpit (BRIEF.md addendum 2, lane 5): one ordered feed of what just happened on the
 * board — lane transitions (delivered / PASS / FAIL / staged / shipped / escalated / stalled), judge cards posted and
 * decided, releases built — as icon · time · names lines. The event feed draws them and fades each after FEED_TTL_MS;
 * the packet lane (addendum 1) animates the same items on the traces. Pure: the store is a plain listener set.
 */
export type FeedKind = 'delivered' | 'passed' | 'failed' | 'staged' | 'shipped' | 'escalated' | 'stalled' | 'judge-posted' | 'judge-decided' | 'judge-retired' | 'built' | 'working'
export interface FeedItem {
  id: string
  at: number
  kind: FeedKind
  icon: HomeIconId
  /** Tone of the line's edge: bad = red, alert = amber, ok = neutral-live. */
  tone: 'ok' | 'alert' | 'bad' | 'done'
  /** Names only as text (§32): `[who, arrow, whom, · what]` rendered by the feed. */
  who?: string
  whom?: string
  /** The panes `who` / `whom` name, when they are agents: the feed resolves their provider marks from these (196). */
  whoPaneId?: string
  whomPaneId?: string
  what: string
  /** Where a click goes: a pane (the map frames it), a judge card (the deck), a lane's file. */
  target?: { paneId?: string; judgeCardId?: string; laneId?: string }
}
export const FEED_TTL_MS = 30_000
export const FEED_MAX = 8

const LANE_KIND: Partial<Record<LaneEvent['kind'], FeedKind>> = { delivered: 'delivered', passed: 'passed', failed: 'failed', 'gate-failed': 'failed', staged: 'staged', shipped: 'shipped', escalated: 'escalated', stalled: 'stalled', 'judge-posted': 'judge-posted', 'judge-decided': 'judge-decided', working: 'working' }
const ICON: Record<FeedKind, HomeIconId> = { delivered: 'sends-to', passed: 'passed', failed: 'failed', staged: 'delivered', shipped: 'delivered', escalated: 'held', stalled: 'no-updates', 'judge-posted': 'waits-human', 'judge-decided': 'passed', 'judge-retired': 'archived', built: 'graph', working: 'working' }
const TONE: Record<FeedKind, FeedItem['tone']> = { delivered: 'ok', passed: 'ok', failed: 'bad', staged: 'done', shipped: 'done', escalated: 'alert', stalled: 'alert', 'judge-posted': 'alert', 'judge-decided': 'ok', 'judge-retired': 'ok', built: 'done', working: 'ok' }

/** Feed items for the lane events `next` has beyond `prev` (the lane record grows its events list). */
export function laneFeedItems(prev: LaneRecord | undefined, next: LaneRecord): FeedItem[] {
  const seen = prev?.events.length ?? 0
  const out: FeedItem[] = []
  for (const [i, e] of next.events.entries()) {
    if (i < seen) continue
    const kind = LANE_KIND[e.kind]
    if (!kind) continue
    const owner = next.owner?.name, reviewer = next.reviewer?.name, integrator = next.integrator?.name
    const pane = (p: { paneId?: string | null } | null | undefined) => p?.paneId ?? undefined
    const line: Pick<FeedItem, 'who' | 'whom' | 'whoPaneId' | 'whomPaneId'> =
      kind === 'delivered' ? { who: owner, whom: reviewer, whoPaneId: pane(next.owner), whomPaneId: pane(next.reviewer) }
      : kind === 'passed' ? { who: reviewer, whom: integrator ?? undefined, whoPaneId: pane(next.reviewer), whomPaneId: pane(next.integrator) }
      : kind === 'failed' ? { who: reviewer, whom: owner, whoPaneId: pane(next.reviewer), whomPaneId: pane(next.owner) }
      : kind === 'staged' || kind === 'shipped' ? { who: integrator ?? undefined, whoPaneId: pane(next.integrator) }
      : { who: owner, whoPaneId: pane(next.owner) }
    out.push({ id: `lane:${next.id}:${i}`, at: e.at, kind, icon: ICON[kind], tone: TONE[kind], ...line, what: next.title, target: { laneId: next.id, paneId: kind === 'passed' ? next.reviewer?.paneId ?? undefined : next.owner?.paneId ?? undefined, judgeCardId: kind.startsWith('judge') ? next.judgeCardId ?? undefined : undefined } })
  }
  return out
}

/** A judge card's transition as a feed item: posted, decided or retired; retirement is never a human decision. `prevState` avoids repeats. */
export function judgeFeedItem(card: Pick<JudgeCard, 'id' | 'state' | 'title' | 'createdAt' | 'provenance' | 'decision'> & Partial<Pick<JudgeCard, 'audit'>>, prevState: string | undefined, now: number): FeedItem | null {
  if (card.state === prevState) return null
  const who = card.provenance?.agentName ?? undefined
  if (card.state === 'pending') return { id: `judge:${card.id}:posted`, at: Date.parse(card.createdAt) || now, kind: 'judge-posted', icon: ICON['judge-posted'], tone: 'alert', who, whoPaneId: who ? card.provenance?.paneId ?? undefined : undefined, what: card.title, target: { judgeCardId: card.id, paneId: card.provenance?.paneId ?? undefined } }
  const retirement = judgeRetirementLabel(card)
  if (retirement) return { id: `judge:${card.id}:${card.state}`, at: now, kind: 'judge-retired', icon: ICON['judge-retired'], tone: 'ok', what: `${retirement} · ${card.title}`, target: { judgeCardId: card.id, paneId: card.provenance?.paneId ?? undefined } }
  const choice = (card.decision as { choice?: string; pick?: string } | null | undefined)?.pick ?? (card.decision as { choice?: string } | null | undefined)?.choice
  return { id: `judge:${card.id}:${card.state}`, at: now, kind: 'judge-decided', icon: card.state === 'rejected' ? 'failed' : 'passed', tone: card.state === 'rejected' ? 'bad' : 'ok', who: 'you', what: `${card.title}${choice ? ` · ${choice}` : ''}`, target: { judgeCardId: card.id, paneId: card.provenance?.paneId ?? undefined } }
}

/** The live feed: newest first, at most FEED_MAX, nothing older than FEED_TTL_MS. */
export function trimFeed(items: FeedItem[], now: number): FeedItem[] {
  const seen = new Set<string>()
  return items.filter(i => now - i.at < FEED_TTL_MS && !seen.has(i.id) && seen.add(i.id)).sort((a, b) => b.at - a.at).slice(0, FEED_MAX)
}

type Listener = (items: FeedItem[]) => void
let items: FeedItem[] = []
const listeners = new Set<Listener>()
/** Push new items (dedup by id) and notify. */
export function pushFeed(next: FeedItem[], now = Date.now()): void {
  if (!next.length) return
  items = trimFeed([...next, ...items], now)
  for (const l of listeners) l(items)
}
export function feedItems(): FeedItem[] { return items }
export function subscribeFeed(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l) } }
export const __resetFeedForTest = (): void => { items = [] }
