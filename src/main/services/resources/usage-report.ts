import type { LaneRecord } from '../lanes/schema'
import { addCounts, zeroCounts, type TokenCounts } from './token-usage'

export const USAGE_GROUPS = ['pane', 'lane', 'project', 'role', 'model', 'day'] as const
export type UsageGroup = typeof USAGE_GROUPS[number]
/** Counts and identifiers only. Never transcript text or tool arguments. */
export interface UsageEvent {
  at: number
  paneId: string | null
  projectId: string | null
  role: string | null
  accountId: string | null
  model: string
  tokens: TokenCounts
  usd: number | null
  activeMs: number
  wake: boolean
  providerTurn?: boolean
  turnEnd?: number
  contextAgeMs?: number | null
  context: number | null
  noTool: boolean | null
}
export interface UsageTotals {
  tokens: TokenCounts
  usd: number | null
  unpricedTurns: number
  activeMinutes: number
  wakes: number
  providerTurns: number
  noToolProviderTurns: number
  noToolWakes: number
  unknownToolWakes: number
  largeContextWakes: number
}
const empty = (): UsageTotals => ({ tokens: zeroCounts(), usd: null, unpricedTurns: 0, activeMinutes: 0, wakes: 0, providerTurns: 0, noToolProviderTurns: 0, noToolWakes: 0, unknownToolWakes: 0, largeContextWakes: 0 })
function add(t: UsageTotals, e: UsageEvent): void {
  addCounts(t.tokens, e.tokens)
  if (e.usd !== null) t.usd = (t.usd ?? 0) + e.usd
  else t.unpricedTurns += e.tokens.turns
  t.activeMinutes += e.activeMs / 60_000
  if (e.providerTurn) { t.providerTurns++; if (e.noTool === true) t.noToolProviderTurns++ }
  if (e.wake) {
    t.wakes++
    if (e.noTool === true) t.noToolWakes++
    if (e.noTool === null) t.unknownToolWakes++
    if (e.context !== null && e.context >= 100_000) t.largeContextWakes++
  }
}
function laneEnd(l: LaneRecord, now: number): number {
  const end = l.events.filter(e => e.kind === 'dropped' || e.kind === 'shipped').at(-1)
  return end?.at ?? now
}
function membership(e: UsageEvent, l: LaneRecord, end: number): 'owner' | 'reviewer' | null {
  if (!e.paneId || e.at < l.createdAt || e.at > end) return null
  if (e.paneId === l.owner.paneId) return 'owner'
  if (e.paneId !== l.reviewer.paneId && e.paneId !== l.additionalReviewer?.paneId) return null
  // Review work is attributable only between delivery and the verdict. A
  // standing reviewer serves many lanes; its entire lifetime is not a cost.
  const prior = l.events.filter(x => x.at <= e.at && ['delivered', 'passed', 'failed', 'dropped', 'shipped'].includes(x.kind)).at(-1)
  return prior?.kind === 'delivered' ? 'reviewer' : null
}

export function buildUsageReport(events: UsageEvent[], lanes: LaneRecord[], by: UsageGroup, since: number, now: number) {
  const ends = lanes.map(l => laneEnd(l, now))
  const totals = empty()
  const rows = new Map<string, UsageTotals>()
  const laneRows = lanes.map(l => ({ id: l.id, state: l.state, reviewRounds: l.events.filter(e => e.kind === 'delivered').length,
    tokens: { owner: 0, reviewer: 0 }, usd: null as number | null, unpricedTurns: 0,
    leadShareUsd: null, estimatedLeadShareUsd: null as number | null, estimatedLeadShareTokens: 0, unpricedLeadTurns: 0, attribution: 'unique owner/reviewer interval; lead share unknown' as const,
    sunkCost: l.state === 'dropped', rounds: new Map<number, UsageTotals>(),
  }))
  const cast = new Map<string, number[]>()
  lanes.forEach((l, i) => {
    for (const id of new Set([l.owner.paneId, l.reviewer.paneId, l.additionalReviewer?.paneId].filter((x): x is string => !!x))) cast.set(id, [...(cast.get(id) ?? []), i])
  })
  const leadCast = new Map<string, number[]>()
  lanes.forEach((l, i) => { if (l.lead?.paneId) leadCast.set(l.lead.paneId, [...(leadCast.get(l.lead.paneId) ?? []), i]) })
  for (const e of events) {
    if (e.at < since || e.at > now) continue
    add(totals, e)
    const candidates = (cast.get(e.paneId ?? '') ?? []).map(i => ({ l: lanes[i], i, role: membership(e, lanes[i], ends[i]) })).filter(c => c.role)
    const assigned = candidates.length === 1 ? candidates[0] : null
    if (assigned) {
      const row = laneRows[assigned.i]
      row.tokens[assigned.role!] += e.tokens.freshIn + e.tokens.cacheRead + e.tokens.out
      if (e.usd !== null) row.usd = (row.usd ?? 0) + e.usd
      else row.unpricedTurns += e.tokens.turns
      const round = Math.max(1, assigned.l.events.filter(x => x.at <= e.at && x.kind === 'delivered').length)
      const r = row.rounds.get(round) ?? empty(); add(r, e); row.rounds.set(round, r)
    }
    // Report the lead allocation separately from measured cost: equal shares
    // among its concurrent lanes, never presented as observed task attribution.
    const leadLanes = (candidates.length ? [] : (leadCast.get(e.paneId ?? '') ?? [])).filter(i => e.at >= lanes[i].createdAt && e.at <= ends[i])
    for (const i of leadLanes) {
      const row = laneRows[i]
      if (e.usd !== null) row.estimatedLeadShareUsd = (row.estimatedLeadShareUsd ?? 0) + e.usd / leadLanes.length
      else row.unpricedLeadTurns += e.tokens.turns / leadLanes.length
      row.estimatedLeadShareTokens += (e.tokens.freshIn + e.tokens.cacheRead + e.tokens.out) / leadLanes.length
    }
    const role = assigned ? (assigned.role === 'reviewer' ? 'reviewer' : 'worker') : leadCast.has(e.paneId ?? '') ? 'lead' : e.role
    const key = (by === 'pane' ? e.paneId : by === 'project' ? e.projectId : by === 'role' ? role : by === 'model' ? e.model : by === 'day' ? new Date(e.at).toISOString().slice(0, 10) : assigned?.l.id) ?? '(unattributed)'
    const row = rows.get(key) ?? empty(); add(row, e); rows.set(key, row)
  }
  const sorted = [...rows].map(([key, value]) => ({ key, ...value })).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || b.tokens.out - a.tokens.out)
  const shipped = laneRows.filter((l, i) => l.state === 'shipped' && lanes[i].createdAt >= since && (l.tokens.owner + l.tokens.reviewer > 0))
  const costPerShippedLaneUsd = shipped.length && shipped.every(l => l.usd !== null && !l.unpricedTurns) ? shipped.reduce((n, l) => n + l.usd!, 0) / shipped.length : null
  const sunk = laneRows.filter(l => l.sunkCost && l.tokens.owner + l.tokens.reviewer > 0)
  return {
    version: 1, by, since, generatedAt: now, wakeObservations: events.filter(e => e.wake && e.at >= since && e.at <= now).map(e => ({ at: e.at, paneId: e.paneId, context: e.context, contextAgeMs: e.contextAgeMs ?? null, noTool: e.noTool })), label: 'estimate (list price)', totals, rows: sorted,
    lanes: laneRows.map(l => ({ ...l, rounds: [...l.rounds].map(([round, usage]) => ({ delivery: round, ...usage })) })),
    costPerShippedLaneUsd,
    dailyLine: `Usage estimate (list price): ${totals.usd === null ? 'price unknown' : '$' + totals.usd.toFixed(2)}; ${totals.unpricedTurns} unpriced turns; top 5 ${by}: ${sorted.slice(0, 5).map(r => r.key + ' ' + (r.usd === null ? 'unknown' : '$' + r.usd.toFixed(2))).join(', ')}; cost per fully-windowed shipped lane ${costPerShippedLaneUsd === null ? 'unknown' : '$' + costPerShippedLaneUsd.toFixed(2)}; ${sunk.length} dropped lanes with work; ${totals.noToolProviderTurns} provider turns without tools; ${totals.largeContextWakes} large-context turns.`,
    notes: [
      'Prices use the shared model-pricing table. Unknown models remain unpriced; totals exclude them. Subscription charges are not measured invoices.',
      'Wakes are confirmed idle Claude hook receipts collected since installation; historical and Codex harness wakes are unavailable. providerTurns is a separate completed-turn proxy. Wake context is last observed input, not exact provider state. Large context means >=100,000 input tokens.',
      'Lead share estimate splits lead usage equally among its concurrent lanes; it is separate from observed owner/reviewer cost and is not proof of effort on a lane.',
      'Lane attribution requires a unique owner/reviewer interval. Concurrent matches, past cast changes and lead share cannot be reconstructed reliably: unassigned work stays unattributed. Lead share is unknown, never zero.',
      'Pane identity and role use the retained pane mapping. Missing old conversations stay unowned. Lane totals cover only the requested window, not necessarily the full lifetime.',
    ],
  }
}
