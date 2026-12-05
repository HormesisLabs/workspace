import {
  ARRIVAL_RULES, REPORT_LIMITS, REPORT_PERIODS, REPORT_SEVERITIES, RETENTION, ReportInputError,
  bucketOf, decideArrival, deltaOf, effectiveRule, latestRevision, nextIncidents, projectRuleKey, reportRuleKey,
  type ArrivalOutcome, type ArrivalRule, type MonitorRevision, type ReportArrival, type Report, type ReportDelta, type ReportHeadline,
  type ReportPeriod, type ReportRevision, type ReportRuleEntry, type ReportRules, type ReportSecondary, type ReportSeverity,
} from '../../../shared/reports'

/**
 * Agent reports (lane 338) — the service. One stable record per (project,
 * name); revisions in period buckets; every decision (bucket, delta, arrival,
 * incident) made here and committed synchronously, then pushed. All I/O goes
 * through ports, so the whole flow runs in a test.
 *
 * Trust boundary: the caller is attributed from the pane headers the MCP
 * server sends with the shared bearer key. That is attribution, not a
 * pane-bound credential — it stops agents updating each other's reports by
 * mistake, not a local process that forges headers.
 */

/** reports.json: the records and the founder's arrival rules, in one atomic file (no boot race with settings). */
export interface ReportsState { reports: Record<string, Report>; rules: ReportRules }

/** Resolved by the host from main's own records before publish (sync). */
export interface ReportCaller {
  /** null = the human (no pane). */
  paneId: string | null
  projectId: string | null
  projectName: string | null
  agentName: string | null
  /** `perma:<projectId>:<definitionId>` | `graph:<projectId>:<graphName>` | `pane:<paneId>`; null for the human. */
  owner: string | null
}

export type ArrivalEvent = ReportArrival

export interface ReportsPorts {
  load(): ReportsState
  save(s: ReportsState): void
  /** The founder typed into any terminal within TYPING_WINDOW_MS. */
  typing(): boolean
  /** Compact summary of one changed report (renderer store). */
  broadcast(summary: Report): void
  broadcastRules(rules: ReportRules): void
  /** Only for outcome 'card'. */
  arrival(e: ArrivalEvent): void
  /** A one-time Health note (throttling), never a toast. */
  note(code: string, text: string): void
  now(): number
  newId(): string
  log: { info(msg: string): void; warn(msg: string): void }
}

export interface PublishInput {
  projectId: string
  name: string
  period: ReportPeriod
  periodOf: string | null
  runId: string | null
  at: Date
  title: string
  severity: ReportSeverity
  headline: ReportHeadline
  secondary?: ReportSecondary
  line?: string
  table?: Array<[string, string | number]>
  series?: number[]
  incident?: string
  milestone?: boolean
  decisionPending?: boolean
}

export type PublishResult =
  | { ok: true; reportId: string; revision: number; bucket: string; delta: ReportDelta; arrival: ArrivalOutcome; folded: boolean }
  | { ok: false; error: string; code: 'bad-input' | 'not-owner' | 'no-caller' }

const keyOf = (projectId: string, name: string) => `${projectId}::${name}`
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Validate the raw body from the API. Throws ReportInputError with a message the agent can act on. */
export function parsePublishInput(raw: Record<string, unknown>, projectId: string, now: Date): PublishInput {
  const name = str(raw.name ?? raw.key)
  if (!REPORT_LIMITS.name.test(name)) throw new ReportInputError('name must be 1–80 chars of a-z 0-9 . _ - (e.g. "sales.daily")')
  const period = (str(raw.period) || 'none') as ReportPeriod
  if (!REPORT_PERIODS.includes(period)) throw new ReportInputError(`period must be one of ${REPORT_PERIODS.join(', ')}`)
  const severity = (str(raw.severity) || 'info') as ReportSeverity
  if (!REPORT_SEVERITIES.includes(severity)) throw new ReportInputError(`severity must be one of ${REPORT_SEVERITIES.join(', ')}`)
  const title = str(raw.title)
  if (!title) throw new ReportInputError('title is required')
  const h = (raw.headline ?? {}) as Record<string, unknown>
  const headline: ReportHeadline = {}
  if (typeof h.value === 'number' && Number.isFinite(h.value)) headline.value = h.value
  if (str(h.text)) headline.text = clip(str(h.text), REPORT_LIMITS.text)
  if (headline.value === undefined && !headline.text) throw new ReportInputError('headline needs a numeric value or a text')
  if (headline.value !== undefined && headline.text) throw new ReportInputError('headline is either {value, unit?, better?} or {text}, not both')
  if (str(h.unit)) headline.unit = clip(str(h.unit), REPORT_LIMITS.unit)
  if (h.better === 'down' || h.better === 'up') headline.better = h.better
  let at = now
  if (raw.at !== undefined) {
    const d = new Date(String(raw.at))
    if (Number.isNaN(d.getTime())) throw new ReportInputError('at must be an ISO timestamp')
    at = d.getTime() > now.getTime() ? now : d
  }
  const input: PublishInput = {
    projectId, name, period, severity, headline, at,
    title: clip(title, REPORT_LIMITS.title),
    periodOf: str(raw.periodOf) || null,
    runId: str(raw.runId) || null,
  }
  if (input.runId && input.runId.length > REPORT_LIMITS.runId) throw new ReportInputError(`runId must be at most ${REPORT_LIMITS.runId} chars`)
  const sec = raw.secondary as Record<string, unknown> | undefined
  if (sec && typeof sec.value === 'number' && Number.isFinite(sec.value)) {
    input.secondary = { value: sec.value, ...(str(sec.unit) ? { unit: clip(str(sec.unit), REPORT_LIMITS.unit) } : {}), ...(str(sec.prefix) ? { prefix: str(sec.prefix).slice(0, 2) } : {}) }
  }
  if (str(raw.line)) input.line = clip(str(raw.line), REPORT_LIMITS.line)
  if (Array.isArray(raw.table)) {
    input.table = raw.table.slice(0, REPORT_LIMITS.tableRows)
      .filter((r): r is unknown[] => Array.isArray(r) && r.length >= 2)
      .map((r) => [clip(String(r[0]), 40), typeof r[1] === 'number' ? r[1] : clip(String(r[1]), 40)] as [string, string | number])
  }
  if (Array.isArray(raw.series)) input.series = raw.series.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).slice(-REPORT_LIMITS.series)
  if (str(raw.incident)) input.incident = clip(str(raw.incident), 80)
  if (raw.milestone === true) input.milestone = true
  if (raw.decisionPending === true) input.decisionPending = true
  // Validate the bucket now so a bad periodOf / missing runId is an input error, not a crash later.
  bucketOf(period, at, input.periodOf, input.runId)
  return input
}

/**
 * What the renderer store gets: the last 15 buckets, each with only its latest
 * revision, except the newest (all revisions). Monitor tables never travel in a
 * push (the detail pane fetches the full report), so a 50-row table costs
 * nothing per run.
 */
export function summarize(r: Report): Report {
  const tail = r.buckets.slice(-15)
  const lean = (rev: ReportRevision): ReportRevision => (rev.monitor?.tables ? { ...rev, monitor: { ...rev.monitor, tables: undefined } } : rev)
  return { ...r, buckets: tail.map((b, i) => ({ ...b, revisions: (i === tail.length - 1 ? b.revisions : [latestRevision(b)]).map(lean) })) }
}

/** A monitor run, published by main itself (lane 338 v2): never an agent, never a caller-supplied owner. */
export interface MonitorPublishInput {
  projectId: string
  projectName: string | null
  /** The monitor's name; the report is keyed (project, name) like any report. */
  name: string
  title: string
  period: ReportPeriod
  periodOf: string | null
  at: Date
  card: Omit<MonitorRevision, 'runs'>
}

/** Owners only main assigns (monitor runs, Pulse digests): never an agent pane's, never released to one. */
export const isMainOwner = (owner: string) => /^(?:monitor|pulse):/.test(owner)

export const monitorOwner = (projectId: string, name: string) => `monitor:${projectId}:${name}`

/** Same content as the previous run (status, numbers, anomalies, summary) → fold instead of a new revision. */
function sameCard(a: MonitorRevision | undefined, b: Omit<MonitorRevision, 'runs'>): boolean {
  return !!a && a.status === b.status && a.summary === b.summary && JSON.stringify(a.kpis) === JSON.stringify(b.kpis) && JSON.stringify(a.anomalies) === JSON.stringify(b.anomalies)
}

export class ReportsService {
  private state: ReportsState
  private throttled = new Set<string>()
  private rate = new Map<string, number[]>()

  constructor(private ports: ReportsPorts) {
    const loaded = ports.load()
    this.state = { reports: loaded.reports ?? {}, rules: loaded.rules ?? {} }
  }

  list(filter: { projectId?: string | null } = {}): Report[] {
    return Object.values(this.state.reports)
      .filter((r) => !filter.projectId || r.projectId === filter.projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  summaries(filter: { projectId?: string | null } = {}): Report[] {
    return this.list(filter).map(summarize)
  }

  get(id: string): Report | null {
    return this.state.reports[id] ?? null
  }

  /**
   * Publish one revision. Synchronous from validation to save: no await sits
   * between reading the record and writing it, so two runs publishing the
   * same bucket can't interleave. Effects (push, arrival) follow the commit.
   */
  publish(input: PublishInput, caller: ReportCaller): PublishResult {
    if (!caller.owner || !caller.paneId) return { ok: false, code: 'no-caller', error: 'reports are published by an agent pane (no caller pane was identified)' }
    if (isMainOwner(caller.owner)) return { ok: false, code: 'not-owner', error: `owner ${caller.owner} is reserved for Workspace itself` }
    return this.commit(input, { ...caller, owner: caller.owner })
  }

  /**
   * A digest Workspace itself produces (lane 360 Pulse): no pane, owner `pulse:<projectId>` in a namespace no agent
   * pane can hold or take over (releaseOwner refuses it). Arrival and incidents are exactly publish()'s.
   */
  publishFromMain(input: PublishInput, by: { owner: `pulse:${string}`; agentName: string }): PublishResult {
    if (by.owner !== `pulse:${input.projectId}`) return { ok: false, code: 'bad-input', error: `owner ${by.owner} does not match project ${input.projectId}` }
    return this.commit(input, { paneId: null, projectId: input.projectId, projectName: null, agentName: by.agentName, owner: by.owner })
  }

  private commit(input: PublishInput, caller: ReportCaller & { owner: string }): PublishResult {
    if (caller.projectId && caller.projectId !== input.projectId) {
      return { ok: false, code: 'not-owner', error: `this pane belongs to another project; publish reports for your own project (${caller.projectName ?? caller.projectId})` }
    }
    const nowMs = this.ports.now()
    const nowIso = new Date(nowMs).toISOString()
    const k = keyOf(input.projectId, input.name)
    let report = Object.values(this.state.reports).find((r) => keyOf(r.projectId, r.name) === k)
    // The founder released it (⋯ → "Let another agent update this"): the next publisher takes it over.
    if (report && report.owner === 'released') report.owner = caller.owner
    if (report && report.owner !== caller.owner) {
      return { ok: false, code: 'not-owner', error: `report "${input.name}" belongs to ${report.owner}; the founder can let another agent take it over from the report's ⋯ menu in Reports` }
    }
    if (report && report.period !== input.period) {
      return { ok: false, code: 'bad-input', error: `report "${input.name}" uses period "${report.period}"; publish a new name to change period` }
    }
    if (!report && Object.values(this.state.reports).filter((r) => r.projectId === input.projectId).length >= REPORT_LIMITS.reportsPerProject) {
      return { ok: false, code: 'bad-input', error: `this project already has ${REPORT_LIMITS.reportsPerProject} reports; publish to an existing name` }
    }
    if (!report) {
      report = {
        id: `rp_${this.ports.newId()}`, projectId: input.projectId, projectName: caller.projectName, name: input.name, period: input.period,
        owner: caller.owner, buckets: [], incidents: {}, seenRev: 0, lastRev: 0, createdAt: nowIso, updatedAt: nowIso,
      }
    }
    const bucketKey = bucketOf(input.period, input.at, input.periodOf, input.runId)
    let bucket = report.buckets.find((b) => b.key === bucketKey)
    const isFirstInBucket = !bucket
    if (!bucket) {
      bucket = { key: bucketKey, period: input.period, revisions: [], arrived: false }
      report.buckets.push(bucket)
      // Chronological order for dated buckets; runs keep insertion order.
      if (input.period !== 'run') report.buckets.sort((a, b) => a.key.localeCompare(b.key))
    }
    const isLatestBucket = report.buckets[report.buckets.length - 1] === bucket
    const prev = bucket.revisions.length ? latestRevision(bucket) : null

    // Throttle: past the hourly budget a revision replaces the newest instead of appending.
    // Counted per publish, in memory: stored revisions are capped per bucket and can't measure the rate.
    const hourAgo = nowMs - 3_600_000
    const stamps = (this.rate.get(report.id) ?? []).filter((t) => t >= hourAgo)
    const recent = stamps.length
    stamps.push(nowMs)
    this.rate.set(report.id, stamps)
    // Bounded: reports that went quiet for an hour leave both maps.
    if (this.rate.size > 200) for (const [id, s] of this.rate) if (!s.length || s[s.length - 1] < hourAgo) { this.rate.delete(id); this.throttled.delete(id) }
    const folded = recent >= REPORT_LIMITS.revisionsPerHour && !!prev
    if (folded && !this.throttled.has(report.id)) {
      this.throttled.add(report.id)
      this.ports.note('reports-throttled', `${caller.agentName ?? (caller.paneId ? `pane ${caller.paneId.slice(0, 8)}` : caller.owner)} publishes "${input.name}" more than ${REPORT_LIMITS.revisionsPerHour}×/hour; only the newest value is kept`)
    }

    const incidentKey = input.incident ?? input.name
    const rule: ReportRuleEntry = effectiveRule(this.state.rules, input.projectId, input.name, input.severity)
    const arrival = isLatestBucket || input.severity === 'bad'
      ? decideArrival({
        severity: input.severity, headline: input.headline, incidentKey, incident: report.incidents[incidentKey],
        bucketArrived: bucket.arrived, isFirstInBucket,
        prevValueInBucket: typeof prev?.headline.value === 'number' ? prev.headline.value : null,
        rule, typing: this.ports.typing(), decisionPending: !!input.decisionPending,
      })
      // A backfill into an older day never interrupts.
      : 'not-eligible'

    const revision: ReportRevision = {
      rev: folded && prev ? prev.rev : report.lastRev + 1,
      at: input.at.toISOString(), runId: input.runId, title: input.title, severity: input.severity, headline: input.headline,
      ...(input.secondary ? { secondary: input.secondary } : {}), ...(input.line ? { line: input.line } : {}),
      ...(input.table ? { table: input.table } : {}), ...(input.series ? { series: input.series } : {}),
      ...(input.incident ? { incident: input.incident } : {}), ...(input.milestone ? { milestone: true } : {}),
      ...(input.decisionPending ? { decisionPending: true } : {}),
      publisher: { paneId: caller.paneId, agentName: caller.agentName },
      arrival,
    }
    if (folded && prev) bucket.revisions[bucket.revisions.length - 1] = revision
    else {
      bucket.revisions.push(revision)
      if (bucket.revisions.length > REPORT_LIMITS.revisionsPerBucket) bucket.revisions.splice(0, bucket.revisions.length - REPORT_LIMITS.revisionsPerBucket)
      report.lastRev = revision.rev
    }
    if (arrival === 'card' || arrival === 'held-typing') bucket.arrived = true
    report.incidents = nextIncidents(report.incidents, input.severity, incidentKey, arrival, nowIso, isLatestBucket)
    // Retention: oldest buckets go first.
    const keep = RETENTION[input.period]
    if (report.buckets.length > keep) report.buckets.splice(0, report.buckets.length - keep)
    report.projectName = caller.projectName ?? report.projectName
    report.updatedAt = nowIso
    this.state.reports[report.id] = report
    this.ports.save(this.state)

    const delta = deltaOf(report, bucketKey)
    this.ports.broadcast(summarize(report))
    if (arrival === 'card') {
      this.ports.arrival({ reportId: report.id, projectId: report.projectId, projectName: report.projectName, name: report.name, revision, delta })
    }
    this.ports.log.info(`report ${report.projectName ?? report.projectId}/${report.name} rev ${revision.rev} ${bucketKey} ${input.severity} → ${arrival}${folded ? ' (folded)' : ''}`)
    return { ok: true, reportId: report.id, revision: revision.rev, bucket: bucketKey, delta, arrival, folded }
  }

  /** The founder saw this report up to its newest revision. */
  markSeen(id: string): Report | null {
    const r = this.state.reports[id]
    if (!r) return null
    if (r.seenRev >= r.lastRev) return r
    r.seenRev = r.lastRev
    this.ports.save(this.state)
    this.ports.broadcast(summarize(r))
    return r
  }

  /**
   * A monitor run → a revision (lane 338 v2). Storage only: no arrival
   * decision and no incident here — the monitor engine owns its incidents and
   * a FAIL card is silent for the founder (the lead hears first). A run whose
   * card didn't change folds into the newest revision, so a 15-minute poll
   * doesn't mint 96 "updates" a day or mark the report unread.
   */
  publishFromMonitor(input: MonitorPublishInput): { ok: true; reportId: string; revision: number; folded: boolean } | { ok: false; error: string } {
    const owner = monitorOwner(input.projectId, input.name)
    const nowIso = new Date(this.ports.now()).toISOString()
    let report = Object.values(this.state.reports).find((r) => r.projectId === input.projectId && r.name === input.name)
    if (report && report.owner !== owner) return { ok: false, error: `a report named "${input.name}" in this project belongs to ${report.owner}; rename the monitor` }
    if (report && report.period !== input.period) report.period = input.period
    if (!report) {
      report = { id: `rp_${this.ports.newId()}`, projectId: input.projectId, projectName: input.projectName, name: input.name, period: input.period,
        owner, buckets: [], incidents: {}, seenRev: 0, lastRev: 0, createdAt: nowIso, updatedAt: nowIso }
    }
    const bucketKey = bucketOf(input.period, input.at, input.periodOf, input.period === 'run' ? input.card.runId : null)
    let bucket = report.buckets.find((b) => b.key === bucketKey)
    if (!bucket) {
      bucket = { key: bucketKey, period: input.period, revisions: [], arrived: false }
      report.buckets.push(bucket)
      if (input.period !== 'run') report.buckets.sort((a, b) => a.key.localeCompare(b.key))
    }
    const c = input.card
    const prev = bucket.revisions.length ? latestRevision(bucket) : null
    const kpi = c.kpis.find((k) => typeof k.value === 'number')
    const headline: ReportHeadline = kpi && typeof kpi.value === 'number'
      ? { value: kpi.value, ...(kpi.unit ? { unit: kpi.unit } : {}), ...(kpi.better ? { better: kpi.better } : {}) }
      : { text: (c.summary ?? c.status).slice(0, REPORT_LIMITS.text) }
    const folded = !!prev && sameCard(prev.monitor, c)
    const revision: ReportRevision = {
      rev: folded && prev ? prev.rev : report.lastRev + 1,
      at: input.at.toISOString(), runId: c.runId, title: input.title.slice(0, REPORT_LIMITS.title),
      severity: c.status === 'FAIL' ? 'bad' : c.status === 'WARN' ? 'warn' : 'good', headline,
      ...(c.summary ? { line: c.summary.slice(0, REPORT_LIMITS.line) } : {}),
      publisher: { paneId: null, agentName: `monitor ${input.name}` },
      arrival: 'not-eligible',
      monitor: { ...c, runs: folded && prev?.monitor ? prev.monitor.runs + 1 : 1 },
    }
    if (folded && prev) bucket.revisions[bucket.revisions.length - 1] = revision
    else {
      bucket.revisions.push(revision)
      if (bucket.revisions.length > REPORT_LIMITS.revisionsPerBucket) bucket.revisions.splice(0, bucket.revisions.length - REPORT_LIMITS.revisionsPerBucket)
      report.lastRev = revision.rev
    }
    // Older buckets keep their last revision only, with its tables (the detail shows that day).
    for (const b of report.buckets) if (b !== bucket && b.revisions.length > 1) b.revisions = [latestRevision(b)]
    const keep = RETENTION[input.period]
    if (report.buckets.length > keep) report.buckets.splice(0, report.buckets.length - keep)
    report.projectName = input.projectName ?? report.projectName
    report.updatedAt = nowIso
    this.state.reports[report.id] = report
    this.ports.save(this.state)
    this.ports.broadcast(summarize(report))
    return { ok: true, reportId: report.id, revision: revision.rev, folded }
  }

  /**
   * A monitor's new events (lane 338 v2): the manifest declared them worth an
   * arrival and the founder approved it, so the default is a card; the founder's
   * explicit report or project rule can quiet it. Never over typing (consumed,
   * no late pop). Dedupe already happened in the engine (by rule + event id).
   */
  arriveFromMonitor(e: { projectId: string; name: string; rule: string; title: string; lines: string[]; eventIds: string[] }): ArrivalOutcome {
    const report = Object.values(this.state.reports).find((r) => r.projectId === e.projectId && r.name === e.name)
    if (!report || !report.buckets.length) return 'not-eligible'
    const explicit = this.state.rules[reportRuleKey(e.projectId, e.name)] ?? this.state.rules[projectRuleKey(e.projectId)]
    if (explicit && explicit.rule !== 'card') return explicit.rule
    if (this.ports.typing()) return 'held-typing'
    const bucket = report.buckets[report.buckets.length - 1]
    const revision = latestRevision(bucket)
    this.ports.arrival({ reportId: report.id, projectId: report.projectId, projectName: report.projectName, name: report.name, revision, delta: deltaOf(report, bucket.key),
      event: { rule: e.rule, title: e.title, lines: e.lines.slice(0, 8), eventIds: e.eventIds } })
    return 'card'
  }

  rules(): ReportRules {
    return this.state.rules
  }

  /** The founder's choice for a project (name omitted) or one report; rule null clears it. */
  setRule(scope: { projectId: string; name?: string | null }, entry: { rule: ArrivalRule | null; threshold?: number | null }): ReportRules {
    this.state.rules = applyRule(this.state.rules, scope, entry)
    this.ports.save(this.state)
    this.ports.broadcastRules(this.state.rules)
    return this.state.rules
  }

  /** The founder lets the next publishing agent take this report over (the explicit hand-over). */
  releaseOwner(id: string): Report | null {
    const r = this.state.reports[id]
    if (!r || isMainOwner(r.owner)) return null
    r.owner = 'released'
    this.ports.save(this.state)
    this.ports.broadcast(summarize(r))
    return r
  }
}

/** Rules: validated writes of the founder's arrival choices. */
export function applyRule(rules: ReportRules, scope: { projectId: string; name?: string | null }, entry: { rule: ArrivalRule | null; threshold?: number | null }): ReportRules {
  const key = scope.name ? reportRuleKey(scope.projectId, scope.name) : projectRuleKey(scope.projectId)
  const next = { ...rules }
  if (entry.rule === null) { delete next[key]; return next }
  if (!ARRIVAL_RULES.includes(entry.rule)) throw new ReportInputError(`rule must be one of ${ARRIVAL_RULES.join(', ')}`)
  const e: ReportRuleEntry = { rule: entry.rule }
  if (entry.rule === 'card' && typeof entry.threshold === 'number' && Number.isFinite(entry.threshold) && scope.name) e.threshold = entry.threshold
  next[key] = e
  return next
}

