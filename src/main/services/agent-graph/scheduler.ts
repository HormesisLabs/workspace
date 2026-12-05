import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { FEATURES } from '../../../shared/feature-flags'
import { getLogger } from '../logger'
import { cronMatches, minuteKey, parseCron } from './cron'
import { listGraphs } from './library'
import { archiveObsoleteRuns, getRunStatus, restoreRunHistory, scheduledRunOccupants, scheduledRunArchivableHolders, cleanupScheduledRunPanes, releaseOverRunPanes, startRun, reapStaleRuns, reconcileEndedTurns, runIsLive } from './runner'
import { pruneRunWorkdirs } from './node-workdir'

/**
 * Fires scheduled graphs. Ticks once a minute, walks every project root,
 * starts each graph whose cron matches the current minute.
 *
 * Two policies, both chosen by the human:
 *
 *   MISSED runs are SKIPPED. If the app was closed when a schedule should
 *   have fired, nothing happens on launch — opening the app must not start
 *   spawning agents. A graph opts in with `catchUp: true`, and even then a
 *   missed run fires ONCE, however many were missed.
 *
 *   OVERLAP is QUEUED. If a graph's previous run is still going when its
 *   next time comes, the new run waits and starts when the old one finishes.
 *   Every tick eventually produces a run; nothing stacks.
 *
 *   A START NEVER HOLDS THE TICK (518). A graph's start can wait on its first brief, and a brief can be parked
 *   (a capacity-wall pause held one for 14 h on 27 Oct, and no graph anywhere fired). The tick waits
 *   SCHEDULE_FIRE.waitMs for a start, then moves on; until the start settles the graph counts as running.
 *
 *   ORPHAN PANES SKIP (310, narrowed by 561a). An unfinished orphaned run
 *   whose node panes are still live AND archivable makes
 *   the tick a logged skip, never a run beside them; the schedule resumes once the
 *   archive policy has archived them. A hard-kept leftover (pinned, perma…) never
 *   blocks (r2 F1). Two skipped due ticks in a row raise one Workspace Health
 *   finding naming the graph, run and pane; it clears when the graph fires.
 *   Finished runs release the schedule immediately, regardless of pane lifetime.
 *
 * The walk is 30 readdirs and a few small JSON parses a minute — measured
 * against the pattern that bit this codebase before (443 MB rewritten every
 * 2s), it is nothing, but it is stated so nobody has to wonder.
 *
 * Last-fired minutes persist under userData so a restart cannot double-fire
 * the minute it happens to come up in.
 */

const logger = getLogger('graph-scheduler')
const TICK_MS = 60_000

type GraphKey = string // `${root}::${graphId}`
const keyOf = (root: string, id: string): GraphKey => `${root}::${id}`

interface Persisted {
  /** minuteKey of the last fire, per graph. */
  lastFired: Record<GraphKey, number>
}

interface Tracked {
  /** Run started by the scheduler and possibly still going. */
  runId?: string
  /** A tick matched while runId was still running. */
  queued?: boolean
}

const tracked = new Map<GraphKey, Tracked>()

/** 518: how long one tick waits for a graph's start before it goes on to the next graph. */
export const SCHEDULE_FIRE = { waitMs: 30_000 }
/** 518: starts dispatched whose startRun has not settled yet, per graph. Such a graph counts as running. */
const starting = new Map<GraphKey, { since: number }>()

/** 518: a due tick that did not become a run is never silent. One notice per graph and reason until the graph fires,
 *  to the graph's owner and its project's lead (graph-scoped, so toast routing follows the run's lead chain, then
 *  the node pane's project lead), with the reason and the next try. */
const notified = new Map<GraphKey, Set<string>>()
interface NotRun { graph: string; cls: 'leftovers' | 'start-failed' | 'start-held'; title: string; reason: string; next?: string; runId?: string }
function notifyNotRun(key: GraphKey, n: NotRun): void {
  const seen = notified.get(key) ?? new Set<string>()
  if (seen.has(n.cls)) return
  seen.add(n.cls)
  notified.set(key, seen)
  void import('../toast').then(({ pushToast }) => {
    pushToast({
      severity: 'warn',
      title: n.title,
      detail: `${n.reason}${n.next ? ` Next try: ${n.next}.` : ''}`,
      agentNotice: { scope: 'graph', kind: 'failure', ...(n.runId ? { runId: n.runId } : {}), incidentId: `graph-schedule:${key}:${n.cls}` },
    })
  }).catch((err) => logger.warn(`could not raise the notice for "${n.graph}": ${err}`))
}

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
/** The next minute after `at` the schedule matches (within a week), as the local time a human reads. */
function nextDueLabel(spec: ReturnType<typeof parseCron>, at: Date): string | undefined {
  const from = minuteKey(at)
  for (let k = from + 1; k <= from + 60 * 24 * 7; k++) {
    const d = new Date(k * 60_000)
    if (!cronMatches(spec, d)) continue
    const sameDay = d.toDateString() === at.toDateString()
    return sameDay ? hhmm(d) : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${hhmm(d)}`
  }
  return undefined
}

/** 310 r2 (F1 ii): consecutive due ticks skipped for leftover panes, per graph; cleared when the graph fires. */
interface SkipStreak { root: string; graphId: string; graph: string; count: number; since: number; runId: string; paneIds: string[] }
const skips = new Map<GraphKey, SkipStreak>()
/** Two skipped due ticks in a row make one Health finding. */
export const SCHEDULE_HOLD_FINDING_AFTER = 2

/** What Workspace Health shows: graphs whose due ticks were skipped at least twice in a row. */
export function scheduleHolds(): SkipStreak[] {
  return [...skips.values()].filter(s => s.count >= SCHEDULE_HOLD_FINDING_AFTER).map(s => ({ ...s, paneIds: [...s.paneIds] }))
}
let timer: ReturnType<typeof setInterval> | null = null
let listRoots: () => Array<{ root: string; domainId: string | null }> = () => []

function statePath(): string {
  const dir = join(app.getPath('userData'), 'graph-runs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'schedule.json')
}

function load(): Persisted {
  try {
    const p = statePath()
    if (!existsSync(p)) return { lastFired: {} }
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<Persisted>
    return { lastFired: raw.lastFired ?? {} }
  } catch {
    return { lastFired: {} }
  }
}

function save(s: Persisted): void {
  const target = statePath()
  const tmp = `${target}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      /* nothing to clean */
    }
    logger.warn(`could not persist schedule state: ${err}`)
  }
}

let persisted: Persisted = { lastFired: {} }

function runIsActive(runId: string | undefined): boolean {
  if (!runId) return false
  const st = getRunStatus(runId) as { finished?: unknown } | null
  return !!st && !st.finished
}

interface FireContext { graph: string; at: Date; next?: string }
async function fire(root: string, domainId: string | null, id: string, key: GraphKey, now: number, ctx: FireContext) {
  if (starting.has(key)) return
  starting.set(key, { since: Date.now() })
  // This start consumes any queued tick; a tick that comes due while it is still starting queues again.
  const before = tracked.get(key)
  if (before?.queued) tracked.set(key, { ...before, queued: false })
  // A queued run whose start failed stays queued: its slot was earned, and the next tick retries it.
  const requeue = () => { if (before?.queued) tracked.set(key, { ...tracked.get(key), queued: true }) }
  const notStarted = (why: string) => notifyNotRun(key, {
    graph: ctx.graph, cls: 'start-failed', title: `Scheduled graph "${ctx.graph}" did not run at ${hhmm(ctx.at)}`,
    reason: `It could not start: ${why}.`, next: before?.queued ? 'the next minute (it stays queued)' : ctx.next,
  })
  const settled = startRun({ root, graph: id, domainId, scheduled: true }).then(
    (res) => {
      if (res.runId) {
        skips.delete(key)
        notified.delete(key)
        tracked.set(key, { runId: res.runId, ...(tracked.get(key)?.queued ? { queued: true } : {}) })
        persisted.lastFired[key] = now
        save(persisted)
        logger.info(`fired "${id}" in ${root} → ${res.runId}`)
      } else {
        logger.warn(`could not fire "${id}" in ${root}: ${(res.errors ?? []).join('; ')}`)
        requeue()
        notStarted((res.errors ?? []).join('; ') || 'no run was created')
      }
    },
    (err) => { logger.warn(`could not fire "${id}" in ${root}: ${err}`); requeue(); notStarted(String(err)) },
  ).finally(() => { starting.delete(key) })
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = await Promise.race([
    settled.then(() => true),
    new Promise<false>((r) => { timer = setTimeout(() => r(false), SCHEDULE_FIRE.waitMs); timer.unref?.() }),
  ])
  if (timer) clearTimeout(timer)
  if (!done) {
    logger.warn(`"${id}" in ${root} is still starting after ${Math.round(SCHEDULE_FIRE.waitMs / 1000)} s; the tick goes on, and the graph counts as running until its start settles`)
    notifyNotRun(key, {
      graph: ctx.graph, cls: 'start-held', title: `Scheduled graph "${ctx.graph}" is still starting (due ${hhmm(ctx.at)})`,
      reason: `Its start has not settled after ${Math.round(SCHEDULE_FIRE.waitMs / 1000)} s; the graph counts as running until its start settles, and other graphs keep firing.`,
    })
  }
}

/**
 * One scheduler pass at wall-clock `at`. Exported for tests, which drive it
 * with a fixed clock rather than waiting a minute.
 */
let pendingTick: Promise<void> | null = null

export function tick(at: Date = new Date()): Promise<void> {
  // Starting a CLI can exceed one timer interval. Share the in-flight pass
  // so a second tick cannot start the same graph before its runId is stored.
  if (pendingTick) return pendingTick
  pendingTick = tickOnce(at).finally(() => { pendingTick = null })
  return pendingTick
}

async function tickOnce(at: Date): Promise<void> {
  if (!FEATURES.agentGraphs) return
  // Restore persisted ownership BEFORE consulting overlap or dispatching.
  await restoreRunHistory()
  // 446 (1a, 3b): a node whose turn ended in its transcript but whose Stop never reached the run is applied from the
  // transcript (and a turn that ended on Claude's error banner fails or retries), before the reaper judges the run.
  try { await reconcileEndedTurns(at.getTime()) } catch (err) { logger.warn(`ended-turn backstop failed: ${err}`) }
  // 516 C: a run over without completing (abandoned, failed, stopped), whoever started it, releases its node panes, BEFORE
  // obsolete runs leave the list (an archived run's panes are only rescanned every 6 h). One reaped below goes next tick.
  try { await releaseOverRunPanes() } catch (err) { logger.warn(`over-run pane release failed: ${err}`) }
  // Obsolete runs leave the list (archived with their record) before scheduling.
  try { archiveObsoleteRuns(at.getTime()) } catch (err) { logger.warn(`obsolete run archiving failed: ${err}`) }
  // 269 (#134): a run past its time limit stops owning its slot before occupancy is read below.
  try { reapStaleRuns(at.getTime(), (graph) => (graph.schedule ? scheduleIntervalMinutes(graph.schedule) : undefined)) } catch (err) { logger.warn(`stale run reaping failed: ${err}`) }
  // Completed scheduled workers retire through the same restorable GC; 446 (2a): so do the idle panes of a run that is
  // over without completing (abandoned just above, or failed), so its leftovers do not hold the tick below (310).
  try { await cleanupScheduledRunPanes(false) } catch (err) { logger.warn(`scheduled pane cleanup held: ${err}`) }
  // 315: the workdirs of runs that are over, once no pane works in them and they hold no uncommitted change.
  try { await pruneWorkdirs() } catch (err) { logger.warn(`graph workdir prune failed: ${err}`) }
  const now = minuteKey(at)
  for (const { root, domainId } of listRoots()) {
    for (const entry of listGraphs(root)) {
      if (!entry.graph?.schedule) continue
      const key = keyOf(root, entry.id)
      const t = tracked.get(key) ?? {}
      // Covers restarts and the crash window between run persistence and the
      // schedule-state write. Interrupted work still owns its graph's slot.
      const occupants = scheduledRunOccupants(root, entry.id)
      const occupied = occupants.length > 0 || runIsActive(t.runId) || starting.has(key)
      // 561a: only unfinished orphan residue can hold panes; finished runs always release the schedule.
      const holders = occupied ? [] : await scheduledRunArchivableHolders(root, entry.id)

      // A queued run goes first: its slot was already earned by an earlier tick.
      if (t.queued && !occupied) {
        if (holders.length) continue // still queued; it fires once the leftover panes are archived
        await fire(root, domainId, entry.id, key, now, { graph: entry.graph.name ?? entry.id, at, next: 'the next minute (it stays queued)' })
        continue
      }

      let spec
      try {
        spec = parseCron(entry.graph.schedule)
      } catch {
        continue // the library already reports it as an error; don't spam
      }

      const last = persisted.lastFired[key]
      const due = cronMatches(spec, at) && last !== now
      // catchUp: something was due since we last fired and we were not up to
      // see it. Fires once — "a missed run fires, however many were missed".
      const missed =
        !!entry.graph.catchUp && last !== undefined && last < now - 1 && wasDueBetween(spec, last, now)
      if (!due && !missed) continue

      if (occupied) {
        if (!t.queued) {
          tracked.set(key, { ...t, queued: true })
          logger.info(`"${entry.id}" is due but still running — queued`)
        }
        continue
      }
      if (holders.length) {
        const prev = skips.get(key)
        skips.set(key, { root, graphId: entry.id, graph: entry.graph.name ?? entry.id, count: (prev?.count ?? 0) + 1, since: prev?.since ?? at.getTime(), runId: holders[0].runId, paneIds: holders.flatMap(h => h.paneIds) })
        logger.info(`"${entry.id}" skipped tick: earlier run${holders.length === 1 ? '' : 's'} ${holders.map(h => `${h.runId} (pane${h.paneIds.length === 1 ? '' : 's'} ${h.paneIds.join(', ')})`).join('; ')} still hold${holders.length === 1 ? 's' : ''} live panes; the next due tick runs once they are archived`)
        const name = entry.graph.name ?? entry.id
        notifyNotRun(key, {
          graph: name, cls: 'leftovers', runId: holders[0].runId, title: `Scheduled graph "${name}" did not run at ${hhmm(at)}`,
          reason: `An ${holders.map(h => `earlier run ${h.runId} still holds live pane${h.paneIds.length === 1 ? '' : 's'} ${h.paneIds.join(', ')}`).join('; ')}; the schedule resumes once the archive policy has archived ${holders.length === 1 && holders[0].paneIds.length === 1 ? 'it' : 'them'}.`,
          next: nextDueLabel(spec, at),
        })
        continue
      }
      await fire(root, domainId, entry.id, key, now, { graph: entry.graph.name ?? entry.id, at, next: nextDueLabel(spec, at) })
    }
  }
}

/** 315: at most once per 10 minutes; a worktree removal is a few hundred ms of git per run. */
let lastPruneAt = 0
async function pruneWorkdirs(now = Date.now()): Promise<void> {
  if (now - lastPruneAt < 10 * 60_000) return
  lastPruneAt = now
  if (!existsSync(join(app.getPath('userData'), 'graph-workdirs'))) return // nothing made yet: tab-store stays unloaded
  const { tabStore } = await import('../tab-store')
  const reports = await pruneRunWorkdirs({
    base: app.getPath('userData'),
    runLive: runIsLive,
    paneCwds: () => [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])].map(p => p.cwd).filter((c): c is string => !!c),
  })
  for (const r of reports) if (r.removed.length || r.kept.length) logger.info(`graph workdirs of ${r.runId}: removed ${r.removed.join(', ') || 'nothing'}${r.kept.length ? `; kept ${r.kept.join('; ')}` : ''}`)
}

const intervalCache = new Map<string, number | undefined>()
/** 269: the shortest gap, in minutes, between two consecutive firings of `expr` over a week — the interval a
 *  scheduled run's time limit is capped by. Undefined for an unparseable or week-less schedule. */
export function scheduleIntervalMinutes(expr: string): number | undefined {
  if (intervalCache.has(expr)) return intervalCache.get(expr)
  let result: number | undefined
  try {
    const spec = parseCron(expr)
    const start = new Date(2026, 0, 5, 0, 0, 0, 0) // a fixed Monday: the answer must not depend on today
    let prev: number | undefined
    for (let m = 0; m < 8 * 24 * 60; m++) {
      const at = new Date(start.getTime() + m * 60_000)
      if (!cronMatches(spec, at)) continue
      if (prev !== undefined) result = Math.min(result ?? Infinity, m - prev)
      prev = m
    }
  } catch { result = undefined }
  intervalCache.set(expr, result)
  return result
}

/** Did any minute in (fromKey, toKey) match? Bounded so a year-old timestamp
 *  cannot turn into a 500k-iteration scan. */
function wasDueBetween(spec: ReturnType<typeof parseCron>, fromKey: number, toKey: number): boolean {
  const LIMIT = 60 * 24 * 7 // one week of minutes
  const start = Math.max(fromKey + 1, toKey - LIMIT)
  for (let k = start; k < toKey; k++) {
    if (cronMatches(spec, new Date(k * 60_000))) return true
  }
  return false
}

export function startGraphScheduler(
  roots: () => Array<{ root: string; domainId: string | null }>,
): void {
  if (!FEATURES.agentGraphs || timer) return
  listRoots = roots
  persisted = load()
  timer = setInterval(() => { void tick().catch(err => logger.warn(`scheduler tick failed: ${err}`)) }, TICK_MS)
  timer.unref?.()
  logger.info('scheduler started (1 min tick)')
}

export function stopGraphScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
}

/** What the viewer shows next to a scheduled graph. */
export function scheduleStatus(root: string, id: string): { queued: boolean; lastFiredMinute?: number } {
  const key = keyOf(root, id)
  return { queued: !!tracked.get(key)?.queued, lastFiredMinute: persisted.lastFired[key] }
}

/** Test seam. */
export function __resetScheduler(roots?: () => Array<{ root: string; domainId: string | null }>): void {
  stopGraphScheduler()
  tracked.clear()
  skips.clear()
  starting.clear()
  notified.clear()
  SCHEDULE_FIRE.waitMs = 30_000
  lastPruneAt = 0
  persisted = { lastFired: {} }
  if (roots) listRoots = roots
}
