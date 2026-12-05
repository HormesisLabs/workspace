/**
 * Agent reports (lane 338): the shared contract and every pure decision.
 *
 * A report is one stable record per (project, name). Revisions sit in period
 * buckets (a day, an ISO week, a month, a run, or a single `none` bucket), so a
 * daily report updates in place and never stacks. Main owns every decision —
 * buckets, deltas, arrival — through the pure functions below; the renderer
 * only draws what main pushed. No I/O here.
 */

export type ReportSeverity = 'good' | 'info' | 'warn' | 'bad'
export type ReportPeriod = 'day' | 'week' | 'month' | 'run' | 'none'
/** The founder's choice per report or project. */
export type ArrivalRule = 'card' | 'reports-only' | 'hidden'
export type ArrivalOutcome = 'card' | 'reports-only' | 'hidden' | 'held-typing' | 'suppressed-ask' | 'not-eligible'

export const REPORT_SEVERITIES: readonly ReportSeverity[] = ['good', 'info', 'warn', 'bad']
export const REPORT_PERIODS: readonly ReportPeriod[] = ['day', 'week', 'month', 'run', 'none']
export const ARRIVAL_RULES: readonly ArrivalRule[] = ['card', 'reports-only', 'hidden']

export interface ReportHeadline {
  /** Numeric headline ("3 sales"). Mutually exclusive with `text`. */
  value?: number
  unit?: string
  /** Which direction is better; colours the delta. Default 'up'. */
  better?: 'up' | 'down'
  /** Text headline ("Failed · rolled back"). */
  text?: string
}

export interface ReportSecondary { value: number; unit?: string; prefix?: string }

export interface ReportPublisher { paneId: string | null; agentName: string | null }

export interface ReportRevision {
  rev: number
  at: string
  runId: string | null
  title: string
  severity: ReportSeverity
  headline: ReportHeadline
  secondary?: ReportSecondary
  line?: string
  table?: Array<[string, string | number]>
  series?: number[]
  incident?: string
  milestone?: boolean
  /** The agent filed a decision for this in Needs you itself (v1; asks move into reports in v2). Only ever suppresses a card. */
  decisionPending?: boolean
  publisher: ReportPublisher
  arrival: ArrivalOutcome
  /** Set when a monitor (lane 338 v2) produced this revision: its typed card, capped. Tables travel only in `reports.get`. */
  monitor?: MonitorRevision
}

/** A monitor run's card as stored on a revision (shared/monitors.ts validates and caps it first). */
export interface MonitorRevision {
  status: 'OK' | 'WARN' | 'FAIL'
  summary: string | null
  kpis: Array<{ key: string; label: string; value: number | string; unit?: string; better?: 'up' | 'down'; hint?: string }>
  anomalies: string[]
  /** Omitted from pushed summaries (detail fetches the full report). */
  tables?: Array<{ title: string; columns: string[]; rows: Array<Array<string | number | null>> }>
  runId: string
  durationMs: number
  scheduledFor: string
  /** How many identical runs folded into this revision (a revision marks a change, not a poll). */
  runs: number
}

export interface ReportBucket {
  /** `day:2026-10-05`, `week:2026-W40`, `month:2026-10`, `run:<id>`, `none`. */
  key: string
  period: ReportPeriod
  /** The latest revision is always `revisions[revisions.length - 1]`. */
  revisions: ReportRevision[]
  /** An arrival card was shown for this bucket (threshold / first-post rules). */
  arrived: boolean
}

export interface ReportIncident { openedAt: string; arrivedAt: string | null; resolvedAt: string | null }

export interface Report {
  id: string
  projectId: string
  projectName: string | null
  name: string
  period: ReportPeriod
  /** `perma:<key>` | `graph:<projectId>:<graph>` | `agent:<projectId>:<identity>`. Set once. */
  owner: string
  /** Oldest first; bounded by RETENTION[period]. */
  buckets: ReportBucket[]
  incidents: Record<string, ReportIncident>
  /** The founder saw everything up to this revision number (unread = latest rev > seenRev). */
  seenRev: number
  /** Monotonic across buckets. */
  lastRev: number
  createdAt: string
  updatedAt: string
}

export interface ReportRuleEntry { rule: ArrivalRule; threshold?: number }
/** `p:<projectId>` → project rule; `r:<projectId>:<name>` → report rule. */
export type ReportRules = Record<string, ReportRuleEntry>

export const REPORT_LIMITS = {
  name: /^[a-z0-9][a-z0-9._-]{0,79}$/,
  title: 120,
  text: 140,
  line: 280,
  unit: 24,
  tableRows: 8,
  series: 60,
  revisionsPerBucket: 50,
  /** Above this many revisions in a rolling hour, new ones fold into the newest. */
  revisionsPerHour: 60,
  /** A run id names a bucket key; longer is refused, never clipped (two runs must not merge). */
  runId: 80,
  /** Distinct report names per project: past this a new name is refused (reuse a name). */
  reportsPerProject: 100,
} as const

export const RETENTION: Record<ReportPeriod, number> = { day: 90, week: 104, month: 36, run: 60, none: 1 }

/** Arrivals within this window merge into one card (renderer + main agree). */
export const ARRIVAL_MERGE_MS = 60_000
export const ARRIVAL_GOOD_TTL_MS = 8_000
/** "The founder is typing" = human PTY input this recently. */
export const TYPING_WINDOW_MS = 4_000

/** main → renderer when a revision earns an arrival card (outcome 'card' only). */
export interface ReportArrival {
  reportId: string
  projectId: string
  projectName: string | null
  name: string
  revision: ReportRevision
  delta: ReportDelta
  /** A monitor event arrival ("49 lei · Lectura lunii"), painted instead of the report's card. */
  event?: { rule: string; title: string; lines: string[]; eventIds: string[] }
}

// ─── Buckets ─────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0')

/** Local calendar date (the founder's timezone = the main process's). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** ISO-8601 week of a local date, e.g. `2026-W40`. */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dow = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - dow)
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${pad(week)}`
}

/** `YYYY-MM-DD` → a local Date at noon (noon keeps DST edges out of it). */
function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)
  return d.getMonth() === Number(m[2]) - 1 ? d : null
}

export class ReportInputError extends Error {}

/**
 * The bucket a revision belongs to. `periodOf` (a `YYYY-MM-DD` day inside the
 * period) wins over `at`, so a late post for yesterday stays yesterday.
 */
export function bucketOf(period: ReportPeriod, at: Date, periodOf?: string | null, runId?: string | null): string {
  if (period === 'none') return 'none'
  if (period === 'run') {
    if (!runId) throw new ReportInputError('period "run" needs runId')
    return `run:${runId}`
  }
  let d = at
  if (periodOf) {
    const p = parseDay(periodOf)
    if (!p) throw new ReportInputError(`periodOf must be YYYY-MM-DD, got "${periodOf}"`)
    d = p
  }
  if (period === 'day') return `day:${localDay(d)}`
  if (period === 'week') return `week:${isoWeek(d)}`
  return `month:${d.getFullYear()}-${pad(d.getMonth() + 1)}`
}

/** Bucket keys of the same period sort chronologically as strings (runs by insertion). */
export function latestRevision(b: ReportBucket): ReportRevision {
  return b.revisions[b.revisions.length - 1]
}

// ─── Deltas ──────────────────────────────────────────────────────────────────

export interface ReportDelta { vsPrev: number | null; vsMean7: number | null; prevValue: number | null; mean7: number | null }

/** Against the previous bucket and the mean of up to 7 buckets before this one. Numeric headlines only. */
export function deltaOf(report: Pick<Report, 'buckets'>, bucketKey: string): ReportDelta {
  const i = report.buckets.findIndex((b) => b.key === bucketKey)
  const none: ReportDelta = { vsPrev: null, vsMean7: null, prevValue: null, mean7: null }
  if (i < 0) return none
  const now = latestRevision(report.buckets[i]).headline.value
  if (typeof now !== 'number') return none
  const before = report.buckets.slice(Math.max(0, i - 7), i).map((b) => latestRevision(b).headline.value).filter((v): v is number => typeof v === 'number')
  const prevValue = before.length ? before[before.length - 1] : null
  const mean7 = before.length ? before.reduce((a, b) => a + b, 0) / before.length : null
  return {
    prevValue,
    mean7,
    vsPrev: prevValue === null ? null : round(now - prevValue),
    vsMean7: mean7 === null ? null : round(now - mean7),
  }
}

const round = (n: number) => Math.round(n * 100) / 100

/** Is a change better for this headline? null when there is no change or no number. */
export function deltaIsBetter(delta: number | null, better: 'up' | 'down' = 'up'): boolean | null {
  if (delta === null || delta === 0) return null
  return better === 'up' ? delta > 0 : delta < 0
}

// ─── Rules ───────────────────────────────────────────────────────────────────

export const projectRuleKey = (projectId: string) => `p:${projectId}`
export const reportRuleKey = (projectId: string, name: string) => `r:${projectId}:${name}`

/** Severity defaults: only bad interrupts unless the founder says otherwise. */
export function defaultRule(severity: ReportSeverity): ReportRuleEntry {
  return { rule: severity === 'bad' ? 'card' : 'reports-only' }
}

/** Report rule > project rule > severity default. A project rule never lifts a bad report out of `card`
 *  unless it says `hidden` (the founder hid the project), so "Keep in Reports" on a project keeps bad news loud. */
export function effectiveRule(rules: ReportRules, projectId: string, name: string, severity: ReportSeverity): ReportRuleEntry {
  const r = rules[reportRuleKey(projectId, name)]
  if (r) return r
  const p = rules[projectRuleKey(projectId)]
  if (p) {
    if (severity === 'bad' && p.rule === 'reports-only') return defaultRule(severity)
    return { rule: p.rule }
  }
  return defaultRule(severity)
}

// ─── Arrival (ask → rule → eligible event → delivery) ───────────────────────

export interface ArrivalInput {
  severity: ReportSeverity
  headline: ReportHeadline
  /** Incident key for bad/warn; defaults to the report name. */
  incidentKey: string
  incident: ReportIncident | undefined
  /** The bucket before this revision was appended. */
  bucketArrived: boolean
  isFirstInBucket: boolean
  /** The previous numeric headline in the same bucket, if any. */
  prevValueInBucket: number | null
  rule: ReportRuleEntry
  typing: boolean
  /** True when the agent says a decision for this is already in Needs you. */
  decisionPending: boolean
}

export function decideArrival(i: ArrivalInput): ArrivalOutcome {
  if (i.decisionPending) return 'suppressed-ask'
  if (i.rule.rule === 'hidden') return 'hidden'
  if (i.rule.rule === 'reports-only') return 'reports-only'
  let eligible: boolean
  if (i.severity === 'bad' || i.severity === 'warn') {
    eligible = !(i.incident && !i.incident.resolvedAt && i.incident.arrivedAt)
  } else if (typeof i.rule.threshold === 'number') {
    const v = i.headline.value
    const t = i.rule.threshold
    const was = i.prevValueInBucket
    eligible = !i.bucketArrived && typeof v === 'number' && v >= t && (was === null || was < t)
  } else {
    eligible = !i.bucketArrived && i.isFirstInBucket
  }
  if (!eligible) return 'not-eligible'
  return i.typing ? 'held-typing' : 'card'
}

/** A good/info revision closes the report's open incidents; bad/warn opens (or keeps) its own. */
export function nextIncidents(incidents: Record<string, ReportIncident>, severity: ReportSeverity, incidentKey: string, outcome: ArrivalOutcome, at: string, isLatestBucket = true): Record<string, ReportIncident> {
  const next: Record<string, ReportIncident> = {}
  for (const [k, v] of Object.entries(incidents)) next[k] = { ...v }
  // A backfill into an older bucket never resolves (or opens) today's incident.
  if (!isLatestBucket) return next
  if (severity === 'good' || severity === 'info') {
    for (const v of Object.values(next)) if (!v.resolvedAt) v.resolvedAt = at
    return next
  }
  const cur = next[incidentKey]
  const open = cur && !cur.resolvedAt ? cur : { openedAt: at, arrivedAt: null, resolvedAt: null }
  // A held-typing bad still counts as "arrived": the strip showed it and there is no late pop.
  if ((outcome === 'card' || outcome === 'held-typing') && !open.arrivedAt) open.arrivedAt = at
  next[incidentKey] = open
  return next
}

// ─── Highlights (status-bar strip + digest) ──────────────────────────────────

export interface Highlight { reportId: string; projectId: string; projectName: string | null; name: string; revision: ReportRevision; bucketKey: string }

/**
 * Today's strip: up to `goodMax` good headlines (milestone first, then newest)
 * plus every open bad one, never a hidden report. Pure; the renderer memoises
 * it on the store version.
 */
export function stripHighlights(reports: readonly Report[], today: string, rules: ReportRules, goodMax = 2): { good: Highlight[]; bad: Highlight[]; more: number } {
  const good: Highlight[] = []
  const bad: Highlight[] = []
  let total = 0
  for (const r of reports) {
    const b = r.buckets[r.buckets.length - 1]
    if (!b) continue
    const rev = latestRevision(b)
    if (localDay(new Date(rev.at)) !== today) continue
    if (effectiveRule(rules, r.projectId, r.name, rev.severity).rule === 'hidden') continue
    total++
    const h = { reportId: r.id, projectId: r.projectId, projectName: r.projectName, name: r.name, revision: rev, bucketKey: b.key }
    if (rev.severity === 'bad') bad.push(h)
    else if (rev.severity === 'good') good.push(h)
  }
  good.sort((a, b) => Number(!!b.revision.milestone) - Number(!!a.revision.milestone) || b.revision.at.localeCompare(a.revision.at))
  bad.sort((a, b) => b.revision.at.localeCompare(a.revision.at))
  const shownGood = good.slice(0, goodMax)
  return { good: shownGood, bad, more: Math.max(0, total - shownGood.length - bad.length) }
}

/** Human formatting shared by card, strip and digest. */
export function formatHeadline(h: ReportHeadline): string {
  if (h.text) return h.text
  if (typeof h.value !== 'number') return ''
  const v = Number.isInteger(h.value) ? h.value.toLocaleString('en-US') : h.value.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return h.unit ? `${v} ${h.unit}` : v
}

export function formatSecondary(s: ReportSecondary | undefined): string {
  if (!s) return ''
  const cur: Record<string, string> = { EUR: '€', USD: '$', GBP: '£' }
  const sym = s.unit ? cur[s.unit] : undefined
  const n = s.value.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return sym ? `${s.prefix ?? ''}${sym}${n}` : `${s.prefix ?? ''}${n}${s.unit ? ` ${s.unit}` : ''}`
}
