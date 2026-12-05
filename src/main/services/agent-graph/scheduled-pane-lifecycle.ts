import { executePrune, recordPlan, selectPruneCandidates, type GcHost, type GcSnapshot, type PruneOutcome } from '../agent-gc'
import { cronMatches, parseCron } from './cron'

/** A durable run snapshot, not a conclusion inferred from idle age. */
export interface ScheduledRunRecord {
  runId: string
  scheduled?: boolean
  startedAt?: number
  launchedBy?: unknown
  parentRunId?: string
  requestKey?: string
  graph?: { schedule?: string }
  finished?: { ok: boolean; reason?: string; at: number }
  nodes: Record<string, { paneId?: string; sessionId?: string; state: string; latestReport?: string; reportAt?: number; undelivered?: unknown }>
}
export interface ScheduledPaneClaim {
  runId: string
  nodeId: string
  paneId: string
  sessionId: string
  startedAt: number
  reportAt: number
  report: string
  /** 446 (2a): a pane a scheduled run that is over WITHOUT completing released (releasedClaims). */
  released?: true
}
export interface ScheduledCleanupHost {
  gc: GcHost
  /** Completed records can live in the run archive; history is never deleted. */
  records(): Promise<ScheduledRunRecord[]>
  prepare?(claim: ScheduledPaneClaim): void
  order?(claims: ScheduledPaneClaim[]): ScheduledPaneClaim[]
  /** Synchronous re-read of persisted outcome, ownership, and live protections.
   * Called at proposal AND inside GC's final recheck, after every await. */
  guard(claim: ScheduledPaneClaim, snapshot: GcSnapshot): string | null
}
export interface ScheduledCleanupResult {
  paneId: string
  runId: string
  outcome: 'eligible' | 'kept' | PruneOutcome['outcome']
  reason: string
}
export const SCHEDULED_CLEANUP_LIMIT = 4

/** Keep codes the scheduled path waives. A completed scheduled run's nodes all
 * reported and passed review, so none holds a half-made edit; the dirt in a
 * project root they share belongs to whoever else works there (measured
 * 2026-09-24: BirdBite root, 268 uncommitted entries, kept every graph pane).
 * Closing never touches the tree. */
export const SCHEDULED_WAIVED_KEEPS: ReadonlySet<string> = new Set(['unstaged-work'])

/** Did the scheduler start this run? `scheduled` is explicit on every run
 * written since provenance was persisted. Older records lack it; for those the
 * record itself decides: no launcher, parent or request key (the Run button
 * sets none of these either), and it started in a minute its own snapshotted
 * schedule matches — the scheduler only fires on such a minute. Measured on
 * the founder's history: 8/8 explicit scheduled runs match, 5/5 agent-launched
 * runs do not. A queued or catch-up legacy fire does not match and stays kept. */
export function scheduledProvenance(record: ScheduledRunRecord): boolean {
  if (typeof record.scheduled === 'boolean') return record.scheduled
  if (record.launchedBy || record.parentRunId || record.requestKey) return false
  if (!record.graph?.schedule || !Number.isFinite(record.startedAt)) return false
  try {
    return cronMatches(parseCron(record.graph.schedule), new Date(Math.floor(record.startedAt! / 60_000) * 60_000))
  } catch {
    return false
  }
}

/** Conservative terminality: failure/stopped/awaiting review is recoverable,
 * not successful completion. */
export function scheduledClaims(record: ScheduledRunRecord): ScheduledPaneClaim[] {
  if (!scheduledProvenance(record) || !record.finished?.ok || record.finished.reason !== 'completed'
    || !record.startedAt || !Number.isFinite(record.startedAt) || !Number.isFinite(record.finished.at)
    || !Object.values(record.nodes).every(n => n.state === 'passed' && !n.undelivered && !!n.latestReport && Number.isFinite(n.reportAt))) return []
  return Object.entries(record.nodes).flatMap(([nodeId, n]) => n.paneId && n.sessionId && n.reportAt! >= record.startedAt! && n.reportAt! <= record.finished!.at
    ? [{ runId: record.runId, nodeId, paneId: n.paneId, sessionId: n.sessionId, startedAt: record.startedAt!, reportAt: n.reportAt!, report: n.latestReport! }]
    : [])
}

/** 446 (2a): run outcomes that release a scheduled run's panes without completing it. */
export const RELEASED_OUTCOMES: ReadonlySet<string> = new Set(['abandoned', 'failed'])

/**
 * 446 (2a): a scheduled run the reaper abandoned, or whose node's turn failed, is over: its node panes are released so
 * the schedule's next tick is not held behind them (310). Each is closed through the same restorable GC path as a
 * completed run's, when nothing keeps it. Unlike a completed run, an unfinished edit may be in its tree, so
 * `unstaged-work` is NOT waived for these, and a pane still working keeps itself.
 */
export function releasedClaims(record: ScheduledRunRecord): ScheduledPaneClaim[] {
  // 640: a run that failed before 640 recorded no reason (runner `stopOnFailedAction`, the only ok:false end without one;
  // the engine, the reaper and stop each name theirs), as stale-run-cleanup already reads it: failed.
  if (!scheduledProvenance(record) || !record.finished || record.finished.ok || !RELEASED_OUTCOMES.has(record.finished.reason ?? 'failed')
    || !record.startedAt || !Number.isFinite(record.startedAt) || !Number.isFinite(record.finished.at)) return []
  return Object.entries(record.nodes).flatMap(([nodeId, n]) => n.paneId && n.sessionId
    ? [{ runId: record.runId, nodeId, paneId: n.paneId, sessionId: n.sessionId, startedAt: record.startedAt!, reportAt: n.reportAt ?? record.finished!.at, report: n.latestReport ?? '', released: true as const }]
    : [])
}

/** Every pane a durable run record lets the scheduled cleanup close: a completed run's, or a released one's (446). */
export function closableClaims(record: ScheduledRunRecord): ScheduledPaneClaim[] {
  return [...scheduledClaims(record), ...releasedClaims(record)]
}

/** Uses the existing GC plan, identity checks, fsync-before-close record and
 * safety policy. The per-pass ceiling binds ATTEMPTS, including failed writes. */
export async function cleanupScheduledPanes(host: ScheduledCleanupHost, opts: { dryRun?: boolean; limit?: number } = {}): Promise<ScheduledCleanupResult[]> {
  const results: ScheduledCleanupResult[] = []
  const seen = new Set<string>()
  const requested = Number.isFinite(opts.limit) ? opts.limit! : SCHEDULED_CLEANUP_LIMIT
  const limit = Math.min(SCHEDULED_CLEANUP_LIMIT, Math.max(0, Math.floor(requested)))
  let attempts = 0
  const claims = (await host.records()).flatMap(closableClaims)
  for (const claim of host.order?.(claims) ?? claims) {
      if (seen.has(claim.paneId)) continue
      seen.add(claim.paneId)
      if (attempts >= limit) return results
      attempts++
      host.prepare?.(claim)
      const guarded: GcHost = {
        ...host.gc,
        snapshotNow: gathered => {
          const snapshot = host.gc.snapshotNow(gathered)
          const pane = snapshot.panes.find(p => p.paneId === claim.paneId)
          if (!pane) return { ...snapshot, panes: [] }
          if (pane.sessionId !== claim.sessionId) throw new Error('pane session changed since the recorded run')
          if (pane.lastHumanInputAt >= claim.startedAt) throw new Error('human touched this pane since the run started')
          const reason = host.guard(claim, snapshot)
          if (reason) throw new Error(reason)
          // SCHEDULED_WAIVED_KEEPS: a shared dirty tree is not this pane's work. 446: a released (unfinished) run's may be.
          if (claim.released) return { ...snapshot, panes: [pane] }
          return { ...snapshot, panes: [pane], hasUnstagedWork: undefined, unstagedWorkDetail: undefined }
        },
      }
      try {
        const snapshot = guarded.snapshotNow(await guarded.gather())
        if (!snapshot.panes.length) continue // already closed: idempotent
        const proposal = selectPruneCandidates(snapshot, { action: 'close', olderThanMs: 0 })
        if (!proposal.candidates.length) {
          results.push({ paneId: claim.paneId, runId: claim.runId, outcome: 'kept', reason: proposal.excluded.flatMap(p => p.exclusions.map(e => `${e.code}: ${e.detail}`)).join('; ') })
          continue
        }
        if (opts.dryRun !== false) {
          results.push({ paneId: claim.paneId, runId: claim.runId, outcome: 'eligible', reason: `durable ${claim.released ? 'released (abandoned or failed)' : 'completed'} scheduled run; existing GC permits restorable close` })
          continue
        }
        const plan = recordPlan(proposal, undefined, snapshot.now)
        const applied = await executePrune(guarded, { planId: plan.planId, paneIds: [claim.paneId] })
        const result = applied.results[0]
        results.push({ paneId: claim.paneId, runId: claim.runId, outcome: result?.outcome ?? 'failed', reason: result?.detail ?? applied.error ?? 'no close result' })
      } catch (err) {
        results.push({ paneId: claim.paneId, runId: claim.runId, outcome: 'kept', reason: String(err) })
      }
  }
  return results
}
