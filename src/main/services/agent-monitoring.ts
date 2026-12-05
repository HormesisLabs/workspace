/**
 * "Monitoring" (D30): an agent at its prompt with live background work of its
 * own — a Monitor script, a background Bash task, a poll loop, a pending
 * ScheduleWakeup / CronCreate / /loop. It will act again without the human,
 * so it is live, not idle.
 *
 * Reuses the archive GC's signal readers (pane-archive-signals): the process
 * tree under the pane's shell and the incremental transcript schedule scan.
 * Two differences from the archive keep, both because this is DISPLAY:
 *  - only positive evidence counts. A missing or unreadable transcript, or a
 *    process table that could not be read, shows nothing (the archive keep
 *    fails closed instead).
 *  - schedules count only when created since the agent process started:
 *    Claude's wakeups, session crons and Monitors die with its process, and a
 *    resumed agent's transcript still lists them.
 * Only the AGENT's own children count; a dev server the human runs in the
 * same shell is not the agent monitoring.
 *
 * The tracker refreshes asynchronously on a throttle; the synchronous state
 * classifier reads the cached answer.
 */
import type { MonitoringWait } from '../../shared/agent-busy'
import { paneProcessTasks, readProcessRows, TranscriptScheduleReader, type ProcessRow, type ScheduleEvidence, type ScheduleEvidenceOptions } from './pane-archive-signals'

/** How often the tracker re-reads the process table and transcripts. */
export const MONITORING_REFRESH_MS = 15_000
/** A cached answer older than this is not trusted (no claim either way). */
export const MONITORING_TTL_MS = 60_000
/** Transcripts read per refresh, round-robin; the rest reuse their last
 *  schedule evidence. A fleet of ~200 panes must not re-scan 200 transcripts
 *  every 15s (first scans of 50MB transcripts cost ~0.4s each). */
export const MONITORING_TRANSCRIPTS_PER_REFRESH = 16
/** Reused schedule evidence older than this is dropped rather than claimed. */
export const MONITORING_SCHEDULE_STALE_MS = 10 * 60_000

export interface MonitoringProbe {
  sessionId: string
  /** The pane's shell pid (the PTY's child). */
  shellPid: number
  kind: 'claude' | 'codex'
  /** When the agent process was started in this PTY (ms). */
  agentStartedAt: number
  /** Resolves the pane's Claude transcript; null when unknown or codex. */
  transcriptPath: () => Promise<string | null>
}

export interface MonitoringResult {
  active: boolean
  evidence: string[]
  at: number
}

/** Pure: the answer for one pane from the table and its schedule evidence. */
export function monitoringFrom(rows: ProcessRow[] | null, probe: Pick<MonitoringProbe, 'shellPid' | 'kind'>, schedule: ScheduleEvidence | null, now: number): MonitoringResult {
  const evidence: string[] = []
  if (rows) {
    const { agentPid, agentTasks } = paneProcessTasks(rows, probe.shellPid, probe.kind)
    if (agentPid !== null && agentTasks.length) {
      evidence.push(`background ${agentTasks.length === 1 ? 'task' : 'tasks'}: ${agentTasks.slice(0, 3).map((t) => t.command).join('; ')}`)
    }
  }
  if (schedule && schedule.active && !schedule.unreadable) evidence.push(...schedule.evidence)
  return { active: evidence.length > 0, evidence, at: now }
}

/** 422, pure: what that same evidence is, in the card's fixed vocabulary: a live process of the agent's own first, then
 *  what its schedule says. The evidence text itself (commands, times) stays in main. */
export function monitoringWaits(rows: ProcessRow[] | null, probe: Pick<MonitoringProbe, 'shellPid' | 'kind'>, schedule: ScheduleEvidence | null): MonitoringWait[] {
  const waits = new Set<MonitoringWait>()
  if (rows) {
    const { agentPid, agentTasks } = paneProcessTasks(rows, probe.shellPid, probe.kind)
    if (agentPid !== null && agentTasks.length) waits.add('background-task')
  }
  if (schedule && schedule.active && !schedule.unreadable) for (const w of schedule.waits ?? []) waits.add(w)
  return [...waits].sort()
}

export interface MonitoringDeps {
  /** `fresh` (263, `checkNow`): a table read AFTER the call, never a shared earlier one (readProcessRows). */
  readRows: (opts?: { fresh?: boolean }) => Promise<ProcessRow[]>
  scheduleFor: (path: string, now: number, opts: ScheduleEvidenceOptions) => Promise<ScheduleEvidence>
  /** 422: the answer at `now` from what was last read of this transcript (no file access); null when never read. */
  scheduleCached?: (path: string, now: number, opts: ScheduleEvidenceOptions) => ScheduleEvidence | null
  transcriptsPerRefresh?: number
}

export class AgentMonitoringTracker {
  private readonly results = new Map<string, MonitoringResult>()
  /** 422: what each result's evidence is (monitoringWaits), written with the result. */
  private readonly waits = new Map<string, MonitoringWait[]>()
  /** Last schedule evidence per session, with when it was read. */
  private readonly schedules = new Map<string, { evidence: ScheduleEvidence | null; at: number; agentStartedAt: number; path?: string | null }>()
  private cursor = 0
  private refreshing: Promise<void> | null = null
  private lastRefreshAt = 0

  constructor(private readonly deps: MonitoringDeps = defaultDeps()) {}

  /** The cached answer, when fresh. */
  get(sessionId: string, now: number): MonitoringResult | null {
    const r = this.results.get(sessionId)
    return r && now - r.at <= MONITORING_TTL_MS ? r : null
  }

  /** 422: the one thing a monitoring pane's card names (a live process of its own before a schedule); null when it is
   *  not monitoring or the answer is stale. */
  waitOf(sessionId: string, now: number): MonitoringWait | null {
    return this.get(sessionId, now)?.active ? this.waits.get(sessionId)?.[0] ?? null : null
  }

  forget(sessionId: string): void {
    this.results.delete(sessionId)
    this.waits.delete(sessionId)
    this.schedules.delete(sessionId)
  }

  /** Refresh at most every MONITORING_REFRESH_MS; single-flight. */
  maybeRefresh(probes: () => MonitoringProbe[], now: number): Promise<void> | null {
    if (this.refreshing || now - this.lastRefreshAt < MONITORING_REFRESH_MS) return null
    this.lastRefreshAt = now
    this.refreshing = this.refresh(probes(), now).finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  /**
   * 263: a FRESH answer for one pane, now: the process table (ps, its own ≤ 1 s
   * share window) and that pane's transcript, bypassing the refresh throttle and
   * the round-robin. An account move asks this at the boundary it moves from, so
   * work that ended since the last display refresh is not reported as armed.
   * Null when neither source could be read (no claim either way). Updates the
   * cached answer the display reads.
   */
  async checkNow(probe: MonitoringProbe, now: number): Promise<MonitoringResult | null> {
    let rows: ProcessRow[] | null = null
    try {
      // Never the shared ps table from before this call: a task that just ended must not read as armed.
      rows = await this.deps.readRows({ fresh: true })
    } catch {
      rows = null
    }
    let evidence: ScheduleEvidence | null = null
    let scheduleRead = probe.kind !== 'claude' // codex has no transcript schedule to read
    if (probe.kind === 'claude') {
      try {
        const path = await probe.transcriptPath()
        if (path) {
          evidence = await this.deps.scheduleFor(path, now, { sinceMs: probe.agentStartedAt, display: true })
          scheduleRead = !evidence.unreadable
        }
        this.schedules.set(probe.sessionId, { evidence, at: now, agentStartedAt: probe.agentStartedAt, path })
      } catch {
        evidence = null
        this.schedules.set(probe.sessionId, { evidence, at: now, agentStartedAt: probe.agentStartedAt })
      }
    }
    if (rows === null && !scheduleRead) return null
    const result = monitoringFrom(rows, probe, evidence, now)
    this.results.set(probe.sessionId, result)
    this.waits.set(probe.sessionId, monitoringWaits(rows, probe, evidence))
    return result
  }

  async refresh(probes: MonitoringProbe[], now: number): Promise<void> {
    let rows: ProcessRow[] | null = null
    try {
      rows = await this.deps.readRows()
    } catch {
      rows = null // no claim from an unreadable table
    }
    const live = new Set(probes.map((p) => p.sessionId))
    // Round-robin: this refresh reads the next N claude transcripts.
    const claude = probes.filter((p) => p.kind === 'claude')
    const budget = Math.max(0, this.deps.transcriptsPerRefresh ?? MONITORING_TRANSCRIPTS_PER_REFRESH)
    const readNow = new Set<string>()
    for (let i = 0; i < Math.min(budget, claude.length); i++) readNow.add(claude[(this.cursor + i) % claude.length].sessionId)
    this.cursor = claude.length ? (this.cursor + readNow.size) % claude.length : 0
    for (const probe of probes) {
      if (readNow.has(probe.sessionId)) {
        let evidence: ScheduleEvidence | null = null, path: string | null = null
        try {
          path = await probe.transcriptPath()
          if (path) evidence = await this.deps.scheduleFor(path, now, { sinceMs: probe.agentStartedAt, display: true })
        } catch {
          evidence = null
        }
        this.schedules.set(probe.sessionId, { evidence, at: now, agentStartedAt: probe.agentStartedAt, path })
      }
      const cached = this.schedules.get(probe.sessionId)
      // Evidence from a previous run of the agent, or too old, is not reused.
      const reusable = cached && cached.agentStartedAt === probe.agentStartedAt && now - cached.at <= MONITORING_SCHEDULE_STALE_MS
      // 422: what was read is judged again at THIS refresh's clock: a wakeup that has come due since the transcript
      // was last read is over now, not when the round-robin reaches this pane again.
      const rejudged = reusable && cached.evidence && !cached.evidence.unreadable && cached.path && !readNow.has(probe.sessionId)
        ? this.deps.scheduleCached?.(cached.path, now, { sinceMs: probe.agentStartedAt, display: true }) ?? null : null
      const schedule = reusable ? rejudged ?? cached.evidence : null
      this.results.set(probe.sessionId, monitoringFrom(rows, probe, schedule, now))
      this.waits.set(probe.sessionId, monitoringWaits(rows, probe, schedule))
    }
    for (const id of [...this.results.keys()]) if (!live.has(id)) { this.results.delete(id); this.waits.delete(id) }
    for (const id of [...this.schedules.keys()]) if (!live.has(id)) this.schedules.delete(id)
  }
}

function defaultDeps(): MonitoringDeps {
  const reader = new TranscriptScheduleReader()
  return {
    readRows: readProcessRows,
    scheduleFor: (path, now, opts) => reader.evidenceFor(path, now, opts),
    scheduleCached: (path, now, opts) => reader.cachedEvidence(path, now, opts),
  }
}
