import { capacityHasCredits, codexCapacitySummary } from '../../../shared/codex-credits'
import type { IpcMain } from 'electron'
import { CODEX_USAGE_STALE_MS } from '../../../shared/codex-usage'
import { codexCapacity } from './codex-capacity'
import { capacityGauge, capacityGaugeText } from '../../../shared/capacity-gauge'
import { claudeModelFamily } from '../../../shared/agent-model'
import { fableShare, fableWeekStart, WEEK_MS, type FableReading } from '../../../shared/fable-share'
import { DEFAULT_CLAUDE_ACCOUNT_ID, CAPACITY_IPC, loginExpiryOf, type AccountCapacity, type CapacitySnapshot } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { resourceLedger } from '../resources/ledger-live'
import { accountHistory } from './history-host'
import { accountStore } from './profiles'
import { claudeJsonFor, identityReader } from './identity-host'
import { liveAccountGroups } from './account-groups-host'
import { oneProfilePerAccount } from './account-groups'
import { capacityLine, capacityPressure, estimateCapacity, shortDuration, shortTokens, weightedTokens, type CapacityEstimate, type CapacitySample, type TokenEvent } from './capacity'

/**
 * Capacity, live (docs/PLAN-CAPACITY.md R5a): joins the accounts' trend
 * samples (provider readings, by fingerprint) with the tokens their agents
 * spent (transcripts, by root and time) and runs the estimator per ACCOUNT.
 *
 * Attribution: a message written under profile P at time t belongs to the
 * account P was signed in as at t — the fingerprint of P's nearest trend
 * sample, so a re-signed directory never mixes two accounts. Recomputed at
 * most every CAPACITY_REFRESH_MS; the ledger's own scan cache does the rest.
 */
const logger = getLogger('accounts')
export const CAPACITY_REFRESH_MS = 60_000
/** How far back the regression looks (the trend store keeps 24 h; transcripts longer). */
const LOOKBACK_MS = 24 * 3600_000
/** 576: the week of transcripts behind the Fable estimate is read at most this often, and only for an account with a
 *  budget and no provider row: alternating a 7-day and a 24-hour ledger scan re-restores the older files each time. */
export const FABLE_ESTIMATE_REFRESH_MS = 30 * 60_000

let cache: { at: number; snapshot: CapacitySnapshot } | null = null
let inflight: Promise<CapacitySnapshot> | null = null
let generation = 0
let dirty = true
type UsageSource = { request(): void; status(profileIds: string[]): { attemptedAt: number; error: string | null } | null }
let usageSource: UsageSource | null = null
export function setCapacityUsageSource(source: UsageSource | null): void { usageSource = source; invalidateCapacity() }
export function invalidateCapacity(): void { generation++; dirty = true }
export function accountUsageStatus(ids: string[]): ReturnType<UsageSource['status']> { return usageSource?.status(ids) ?? null }

type FableEvents = Map<string, TokenEvent[]>
let fableWeek: { at: number; byFp: FableEvents } | null = null
export function forgetFableEstimate(): void { fableWeek = null }

/** This week's Fable messages by fingerprint, weighted as the budget is. Attribution as for the budget's own events;
 *  beyond the 24 h trend a message falls to the directory's current sign-in. */
async function fableEventsByFp(now: number, trendOf: (profileId: string) => Array<{ at: number; fp?: string }>, currentFp: (profileId: string) => string | null): Promise<FableEvents | null> {
  if (fableWeek && now - fableWeek.at < FABLE_ESTIMATE_REFRESH_MS) return fableWeek.byFp
  const byFp: FableEvents = new Map()
  try {
    for (const [profileId, list] of await resourceLedger().claudeMessagesByAccount(WEEK_MS)) {
      for (const m of list) {
        if (claudeModelFamily(m.model) !== 'fable') continue
        const fp = fpAt(trendOf(profileId), m.at, currentFp(profileId))
        if (fp) byFp.set(fp, [...(byFp.get(fp) ?? []), { at: m.at, tokens: weightedTokens(m) }])
      }
    }
  } catch (err) {
    // Unknown, not 0 %: a failed read leaves no estimate and is not cached.
    logger.warn(`capacity: Fable week scan failed: ${err}`)
    return null
  }
  fableWeek = { at: now, byFp }
  return byFp
}

/** A sample this close in time says who the directory was signed in as; further away, its CURRENT sign-in does
 *  (R5a r2: a directory re-signed to another account after its last reading otherwise kept feeding the old account's
 *  budget — 19 Sep, the default directory's messages after the re-sign were counted against the previous account). */
export const FP_SAMPLE_WINDOW_MS = 30 * 60_000
export function fpAt(samples: Array<{ at: number; fp?: string }>, at: number, fallback: string | null): string | null {
  let best: { d: number; fp: string } | null = null
  for (const s of samples) {
    if (!s.fp) continue
    const d = Math.abs(s.at - at)
    if (!best || d < best.d) best = { d, fp: s.fp }
  }
  if (best && best.d <= FP_SAMPLE_WINDOW_MS) return best.fp
  return fallback ?? best?.fp ?? null
}

export async function computeCapacity(now: number = Date.now()): Promise<CapacitySnapshot> {
  const store = accountStore()
  const profiles = store.snapshot().profiles
  const groups = liveAccountGroups()
  const currentFp = (id: string): string | null => { const p = profiles.find((x) => x.id === id); const i = p ? identityReader().read(claudeJsonFor(p)) : null; return i?.state === 'signed-in' ? i.fp : null }
  // Samples per fingerprint, across every profile that carried it.
  const samplesByFp = new Map<string, CapacitySample[]>()
  const latestByFp = new Map<string, import('../../../shared/accounts').AccountTrendSample>()
  const trendByProfile = new Map<string, ReturnType<ReturnType<typeof accountHistory>['trend']>>()
  for (const p of profiles) {
    const trend = accountHistory().trend(p.id, null, true)
    const fp = currentFp(p.id)
    const last = accountHistory().latest?.(p.id, fp, !!fp && p.fingerprint === fp) ?? null
    if (fp && last && (!latestByFp.has(fp) || latestByFp.get(fp)!.at < last.at)) latestByFp.set(fp, last)
    trendByProfile.set(p.id, trend)
    for (const s of trend) {
      const fp = s.fp ?? currentFp(p.id)
      if (fp && (!latestByFp.has(fp) || latestByFp.get(fp)!.at < s.at)) latestByFp.set(fp, s)
      if (!fp || s.sevenDayUsed === null) continue
      const list = samplesByFp.get(fp) ?? []
      list.push({ at: s.at, sevenDayUsed: s.sevenDayUsed, fiveHourUsed: s.fiveHourUsed, sevenDayResetsAt: s.sevenDayResetsAt ?? null, fiveHourResetsAt: s.fiveHourResetsAt ?? null })
      samplesByFp.set(fp, list)
    }
  }
  // Two directories of one account sample it twice: keep one per minute.
  for (const [fp, list] of samplesByFp) {
    list.sort((a, b) => a.at - b.at)
    samplesByFp.set(fp, list.filter((s, i) => i === 0 || s.at - list[i - 1].at >= 60_000))
  }
  // Token events per fingerprint from the transcripts.
  const eventsByFp = new Map<string, TokenEvent[]>()
  let messages: Awaited<ReturnType<ReturnType<typeof resourceLedger>['claudeMessagesByAccount']>> = new Map()
  try { messages = await resourceLedger().claudeMessagesByAccount(LOOKBACK_MS) } catch (err) { logger.warn(`capacity: transcript scan failed: ${err}`) }
  // An idle read can finish while the ledger yields. Its completion event must not return the pre-read gauge to an open view.
  for (const p of profiles) {
    const fp = currentFp(p.id)
    const last = accountHistory().latest?.(p.id, fp, !!fp && p.fingerprint === fp) ?? null
    if (fp && last && (!latestByFp.has(fp) || latestByFp.get(fp)!.at < last.at)) latestByFp.set(fp, last)
  }
  for (const [profileId, list] of messages) {
    const trend = trendByProfile.get(profileId) ?? []
    const fallback = currentFp(profileId)
    for (const m of list) {
      const fp = fpAt(trend, m.at, fallback)
      if (!fp) continue
      const ev = eventsByFp.get(fp) ?? []
      ev.push({ at: m.at, tokens: weightedTokens(m) })
      eventsByFp.set(fp, ev)
    }
  }
  const accounts: AccountCapacity[] = []
  for (const p of oneProfilePerAccount(groups, profiles)) {
    const fp = currentFp(p.id)
    const members = groups.members.get(p.id) ?? [p.id]
    const est: CapacityEstimate = estimateCapacity(fp ? samplesByFp.get(fp) ?? [] : [], fp ? eventsByFp.get(fp) ?? [] : [], now)
    const reading = capacityGauge(fp ? latestByFp.get(fp) ?? null : null, now, usageSource?.status(members))
    const uncertain = reading.gauge.stale
    // Reset values are labelled inferences, never samples or inputs to a wall prediction.
    if (uncertain || reading.gauge.weekResetSince !== null) { est.wallAt = null; est.tokensLeft = null; est.burn15.pctPerHour = null; est.burn60.pctPerHour = null }
    if (uncertain || reading.gauge.fiveHourResetSince !== null) est.fiveHourFillsAt = null
    // 726: the account's folders whose own sign-in is known expired (Claude keeps one per folder): agents there stop at
    // "Please run /login", and new work never goes there.
    const signInExpired = members.map((m) => profiles.find((q) => q.id === m)).filter((q): q is NonNullable<typeof q> => !!q && loginExpiryOf(q) !== null).map((q) => q.label)
    accounts.push({
      id: p.id, label: p.label, fpShort: fp ? fp.slice(0, 4) : null, profileIds: members,
      sameLoginAs: members.filter((m) => m !== p.id).map((m) => profiles.find((q) => q.id === m)?.label).filter((l): l is string => !!l),
      ...reading,
      samples: est.samples,
      budget: est.budget.budgetTokens !== null ? { tokens: Math.round(est.budget.budgetTokens), low: est.budget.budgetLow !== null ? Math.round(est.budget.budgetLow) : null, high: est.budget.budgetHigh !== null ? Math.round(est.budget.budgetHigh) : null, intervals: est.budget.intervals, r2: est.budget.r2, confidence: est.budget.confidence } : { tokens: null, low: null, high: null, intervals: est.budget.intervals, r2: null, confidence: 'none' },
      burn: { pctPerHour15: est.burn15.pctPerHour, pctPerHour60: est.burn60.pctPerHour, tokensPerMinute15: est.burn15.tokensPerMinute, tokensPerMinute60: est.burn60.tokensPerMinute },
      wallAt: est.wallAt, fiveHourFillsAt: est.fiveHourFillsAt, tokensLeft: est.tokensLeft !== null ? Math.round(est.tokensLeft) : null,
      budget5h: { tokens: est.budget5h.budgetTokens !== null ? Math.round(est.budget5h.budgetTokens) : null, low: est.budget5h.budgetLow !== null ? Math.round(est.budget5h.budgetLow) : null, high: est.budget5h.budgetHigh !== null ? Math.round(est.budget5h.budgetHigh) : null, intervals: est.budget5h.intervals, confidence: est.budget5h.confidence },
      checks: est.checks.map((c) => ({ ...c, tokens: Math.round(c.tokens), predictedPercent: Math.round(c.predictedPercent * 10) / 10, error: Math.round(c.error * 10) / 10 })),
      ...(signInExpired.length ? { signInExpired } : {}),
      text: `${capacityText(est, now)} · ${capacityGaugeText(reading.gauge, now)}${signInExpired.length ? ` · sign-in expired: ${signInExpired.join(', ')}` : ''}`,
    })
  }
  // 576: the provider's Fable row, newest across the account's directories; the transcripts only speak without one.
  const rowOf = (a: AccountCapacity): FableReading | null => {
    const fp = a.profileIds.map(currentFp).find((f) => f) ?? null
    return !fp ? null : a.profileIds.map((id) => accountHistory().fable?.(id, fp, profiles.find((p) => p.id === id)?.fingerprint === fp) ?? null)
      .reduce<FableReading | null>((best, r) => r && (!best || r.at > best.at) ? r : best, null)
  }
  const needEstimate = accounts.some((a) => a.budget.tokens !== null && (rowOf(a)?.resetsAt ?? 0) <= now)
  const fableEvents = needEstimate ? await fableEventsByFp(now, (id) => trendByProfile.get(id) ?? [], currentFp) : null
  for (const a of accounts) {
    const fp = a.profileIds.map(currentFp).find((f) => f) ?? null
    const since = fableWeekStart(a.gauge?.weekResetsAt ?? null, now)
    const events = fp && fableEvents && since !== null ? fableEvents.get(fp) ?? [] : null
    a.fable = fableShare({ reading: rowOf(a), estimateTokens: events ? events.filter((e) => e.at >= since! && e.at <= now).reduce((sum, e) => sum + e.tokens, 0) : null, budgetTokens: a.budget.tokens, now })
  }
  accounts.push(await codexCapacity.read(now))
  const current = accounts.filter((a) => !a.gauge?.stale && a.gauge?.weekResetSince === null)
  const line = capacityLine(current.map((a) => ({ label: a.label, creditsAvailable: capacityHasCredits(a, now), estimate: { latest: a.weekLeftPercent === null ? null : { at: a.gauge!.observedAt, sevenDayUsed: 100 - a.weekLeftPercent, fiveHourUsed: null }, burn60: { pctPerHour: a.burn.pctPerHour60, tokensPerMinute: null, windowMinutes: 60 }, wallAt: capacityHasCredits(a, now) ? null : a.wallAt } as CapacityEstimate })), now)
  const pressure = capacityPressure(current.map((a) => ({ wallAt: a.wallAt, weekLeftPercent: a.weekLeftPercent, burnPctPerHour: a.burn.pctPerHour60, creditsAvailable: capacityHasCredits(a, now) })), now)
  const readings = accounts.map((a) => a.provider === 'codex' ? `${codexCapacitySummary(a, now)} · ${capacityGaugeText(a.gauge!, now)}` : `${a.label} ${a.weekLeftPercent === null ? 'unknown' : `${a.weekLeftPercent} % week left`}, ${a.fiveHourLeftPercent === null ? '5-hour unknown' : `${a.fiveHourLeftPercent} % 5-hour left`} · ${capacityGaugeText(a.gauge!, now)}`).join('; ')
  const expired = accounts.flatMap((a) => a.signInExpired ?? [])
  return { at: now, accounts, line: `${line}; ${readings}; pressure ${pressure.level}${expired.length ? `; sign-in expired: ${expired.join(', ')}` : ''}`, pressure }
}

/** One human line per account for chips and the panel. */
export function capacityText(est: CapacityEstimate, now: number): string {
  const parts: string[] = []
  if (est.budget.budgetTokens !== null) parts.push(`~${shortTokens(est.budget.budgetTokens)} weighted tokens per week${est.budget.budgetLow !== null && est.budget.budgetHigh !== null ? ` (${shortTokens(est.budget.budgetLow)}–${shortTokens(est.budget.budgetHigh)})` : ''} · ${est.budget.confidence} confidence`)
  else parts.push(`budget: not enough samples yet (${est.budget.intervals}/6 intervals)`)
  if (est.burn60.pctPerHour !== null) parts.push(`burn ${est.burn60.pctPerHour.toFixed(1)} %/h`)
  if (est.wallAt !== null) parts.push(`wall in ${shortDuration(est.wallAt - now)}`)
  else if (est.burn60.pctPerHour !== null && est.burn60.pctPerHour > 0) parts.push('resets before the wall')
  for (const c of est.checks) parts.push(`checked against the ${c.window === 'week' ? 'weekly' : '5-hour'} reset: predicted ${Math.round(c.predictedPercent)} %, gauge ${Math.round(c.actualPercent)} % (${c.error >= 0 ? '+' : ''}${Math.round(c.error)} pt)`)
  if (est.fiveHourFillsAt !== null) parts.push(`5-hour window fills in ${shortDuration(est.fiveHourFillsAt - now)}`)
  return parts.join(' · ')
}

export async function capacitySnapshot(now: number = Date.now()): Promise<CapacitySnapshot> {
  usageSource?.request()
  const crossedBoundary = cache?.snapshot.accounts.some((a) => {
    const g = a.gauge
    return g && [g.observedAt === null ? null : g.observedAt + (a.provider === 'codex' ? CODEX_USAGE_STALE_MS : 3600_000) + 1, g.weekResetsAt, g.fiveHourResetsAt].some((at) => at !== null && at > cache!.at && at <= now)
  })
  if (cache && !dirty && now - cache.at < CAPACITY_REFRESH_MS && !crossedBoundary) return cache.snapshot
  if (!inflight) {
    const started = generation
    inflight = computeCapacity(now).then((s) => { if (started === generation) { cache = { at: now, snapshot: s }; dirty = false } return s }).finally(() => { inflight = null })
  }
  return inflight
}

/** The last computed snapshot, if any (no computation). */
export function lastCapacitySnapshot(): CapacitySnapshot | null {
  return cache?.snapshot ?? null
}

/** The account's capacity for a profile id (its group's), from the cache when fresh. */
export function capacityForProfile(profileId: string): AccountCapacity | null {
  const snap = cache?.snapshot
  if (!snap) return null
  const account = snap.accounts.find((a) => a.profileIds.includes(profileId))
  return account ? { ...account, computedAt: cache!.at, snapshotStale: dirty || Date.now() - cache!.at > CAPACITY_REFRESH_MS } : null
}

export function registerCapacityHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(CAPACITY_IPC.snapshot, () => capacitySnapshot())
  void import('./idle-usage-host').then(({ startIdleUsage }) => startIdleUsage()).catch(() => undefined)
}

void DEFAULT_CLAUDE_ACCOUNT_ID
