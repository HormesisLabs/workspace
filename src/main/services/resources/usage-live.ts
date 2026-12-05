import { wakeUsage } from './wake-usage'
import { resourceLedger } from './ledger-live'
import { lanes } from '../lanes/host'
import { lastCapacitySnapshot } from '../accounts/capacity-host'
import { weightedTokens } from '../accounts/capacity'
import { buildUsageReport, USAGE_GROUPS, type UsageGroup } from './usage-report'
import { parseSinceParam } from './ledger'
import { PRICING_SYNCED, OPENAI_PRICING_SYNCED } from '../../../shared/model-pricing'

export function usageQuery(query: Record<string, unknown>, now: number) {
  const by = query.by ?? 'pane'
  if (typeof by !== 'string' || !USAGE_GROUPS.includes(by as UsageGroup)) return { error: 'by must be pane, lane, project, role, model or day' }
  const since = query.since === undefined ? now - 24 * 3600_000 : parseSinceParam(query.since)
  if (since === null || since < 0 || since > now) return { error: 'since must be a valid past ISO timestamp or epoch timestamp' }
  return { by: by as UsageGroup, since }
}

export async function usageReport(query: Record<string, unknown>) {
  const now = Date.now()
  const spec = usageQuery(query, now)
  if ('error' in spec) return spec
  const events = await resourceLedger().usageEventsSince(spec.since)
  events.push(...await wakeUsage(spec.since, now, events))
  const service = lanes()
  const records = service.list()
  const report = buildUsageReport(events, records, spec.by, spec.since, now)
  for (const row of report.lanes) {
    const record = records.find(l => l.id === row.id)!
    if (spec.since <= record.createdAt && row.tokens.owner + row.tokens.reviewer > 0) service.recordUsage(row.id, row.tokens)
  }
  const capacity = lastCapacitySnapshot()
  // The provider never publishes an absolute weekly token limit. Keep the
  // calibrated estimate, its age and confidence alongside the percentage.
  const accounts = (capacity?.accounts ?? []).map(a => {
    const observed = events.filter(e => e.accountId && a.profileIds.includes(e.accountId))
    const weighted = observed.reduce((n, e) => n + weightedTokens(e.tokens), 0)
    return { id: a.id, weightedTokens: weighted, estimatedWeeklyLimitSharePercent: observed.length && a.budget.tokens && a.budget.confidence !== 'none' ? weighted / a.budget.tokens * 100 : null,
      confidence: a.budget.confidence, capacityAt: capacity?.at ?? null, window: 'requested usage window divided by estimated weekly budget' }
  })
  return { ...report, pricingSynced: { claude: PRICING_SYNCED, codex: OPENAI_PRICING_SYNCED }, accounts,
    notes: [...report.notes, 'Weekly limit shares use the last calibrated capacity snapshot, not a provider billing allocation. Missing account mappings or budgets remain unknown. lanes.tokens refreshes only when since covers the full lane window.'] }
}
