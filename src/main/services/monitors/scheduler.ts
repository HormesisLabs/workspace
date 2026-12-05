import type { MonitorSchedule } from '../../../shared/monitors'
import { cronMatches, parseCron, type CronSpec } from '../agent-graph/cron'
import type { SchedulerPort } from './service'

const MINUTE = 60_000
const DAY = 86_400_000

/** A Date facade keeps the shared cron matcher, without using host-local getters. */
class WallDate extends Date {
  override getMinutes(): number { return this.getUTCMinutes() }
  override getHours(): number { return this.getUTCHours() }
  override getMonth(): number { return this.getUTCMonth() }
  override getDate(): number { return this.getUTCDate() }
  override getDay(): number { return this.getUTCDay() }
}

function calendar(tz: string): (t: number) => number {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
  return (t) => {
    const p = fmt.formatToParts(t)
    const n = (key: string) => Number(p.find((x) => x.type === key)?.value)
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'))
  }
}

function dayOccurrences(spec: CronSpec, wall: (t: number) => number, day: number, from: number, to: number, max: number, latest = false): number[] {
  // Enumerate wall-clock candidates, not every elapsed minute since the last
  // run. A daily monitor waiting for 09:00 costs only a handful of Intl calls.
  const offsets = [...new Set([-2, 0, 2].map((d) => wall(day + d * DAY) - (day + d * DAY)))]
  const out = new Set<number>()
  const order = (values: Set<number>) => [...values].sort((a, b) => latest ? b - a : a - b)
  outer: for (const hour of order(spec.hour)) for (const minute of order(spec.minute)) {
    if (out.size >= max) break outer
    const local = day + (hour * 60 + minute) * MINUTE
    if (!cronMatches(spec, new WallDate(local))) continue
    const candidates = offsets.map((offset) => local - offset).sort((a, b) => a - b)
    if (candidates[0] > to || candidates[candidates.length - 1] <= from) continue
    const exact = candidates.find((t) => wall(t) === local)
    // The first instant wins in a fold, even when a query starts later.
    if (exact !== undefined) { if (exact > from && exact <= to) out.add(exact); continue }
    // A nonexistent minute lies between the two offset interpretations.
    // Find the gap boundary (also works for half-hour and date-line gaps).
    let lo = candidates[0], hi = candidates[candidates.length - 1]
    if (wall(lo) >= local || wall(hi) < local) continue
    while (hi - lo > MINUTE) {
      const mid = Math.floor((lo + hi) / (2 * MINUTE)) * MINUTE
      if (wall(mid) >= local) hi = mid; else lo = mid
    }
    if (hi > from && hi <= to && wall(hi - MINUTE) < local && wall(hi) > local) out.add(hi)
  }
  return [...out].sort((a, b) => a - b)
}

/** Occurrences in (fromMs, toMs], ascending; every is anchored to fromMs. */
export function occurrencesBetween(schedule: MonitorSchedule, tz: string, fromMs: number, toMs: number, max: number): number[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || max <= 0) return []
  const out: number[] = []
  if (schedule.kind === 'every') {
    const step = schedule.minutes * MINUTE
    if (!(step >= MINUTE)) return []
    for (let t = fromMs + step; t <= toMs && out.length < max; t += step) out.push(t)
    return out
  }
  const spec = parseCron(schedule.expr), wall = calendar(tz)
  const end = Math.floor(wall(toMs) / DAY) * DAY
  for (let day = Math.floor(wall(fromMs) / DAY) * DAY; day <= end && out.length < max; day += DAY) {
    for (const t of dayOccurrences(spec, wall, day, fromMs, toMs, max - out.length)) if (out.at(-1) !== t) out.push(t)
  }
  return out
}

export function dueOccurrence(schedule: MonitorSchedule, tz: string, lastScheduledFor: number | null, now: number, firstEnabledAt: number): { scheduledFor: number; reason: 'schedule' | 'catchup' } | null {
  const from = lastScheduledFor ?? firstEnabledAt
  if (!Number.isFinite(from) || !Number.isFinite(now) || now <= from) return null
  if (schedule.kind === 'every') {
    const step = schedule.minutes * MINUTE
    if (!(step >= MINUTE) || now - from < step) return null
    const scheduledFor = from + Math.floor((now - from) / step) * step
    // Like cron: the coalesced latest occurrence is on schedule when it is this minute's, catch-up only when it is older.
    return { scheduledFor, reason: now - scheduledFor < MINUTE ? 'schedule' : 'catchup' }
  }
  const spec = parseCron(schedule.expr), wall = calendar(tz)
  const currentMinute = Math.floor(now / MINUTE) * MINUTE
  const lower = schedule.catchUp === 'skip' ? Math.max(from, currentMinute - 1) : from
  const firstDay = Math.floor(wall(lower) / DAY) * DAY
  for (let day = Math.floor(wall(now) / DAY) * DAY; day >= firstDay; day -= DAY) {
    const t = dayOccurrences(spec, wall, day, lower, now, 1, true)[0]
    if (t !== undefined) return { scheduledFor: t, reason: t === currentMinute ? 'schedule' : 'catchup' }
  }
  return null
}

export interface MonitorJob {
  key: string
  projectId: string
  scheduledFor: number
  generation: number
  reason: 'schedule' | 'catchup' | 'run-now'
  resourceLock: string | null
}

interface QueueOptions {
  concurrency: number
  execute(job: MonitorJob): Promise<void>
  now(): number
  log: { warn(msg: string): void } | ((msg: string) => void)
  /** Read current approval/pause state immediately before execution. */
  isCurrent?(job: MonitorJob): boolean
}

export class MonitorQueue {
  private pending = new Map<string, MonitorJob>()
  private active = new Map<string, MonitorJob>()
  private generations = new Map<string, number>()
  private lastProject: string | null = null
  private projects: string[] = []
  private waiters: Array<() => void> = []
  private pumping = false

  constructor(private opts: QueueOptions) {
    if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 2) throw new Error('monitors allow one or two global slots')
  }

  offer(job: MonitorJob): void {
    if (job.generation < (this.generations.get(job.key) ?? -Infinity)) return
    this.generations.set(job.key, job.generation)
    const active = this.active.get(job.key)
    if (active?.generation === job.generation && active.scheduledFor >= job.scheduledFor) return
    const prev = this.pending.get(job.key)
    if (prev && prev.generation === job.generation && prev.scheduledFor >= job.scheduledFor) return
    this.pending.set(job.key, { ...job })
    if (!this.projects.includes(job.projectId)) this.projects.push(job.projectId)
    this.pump()
  }

  invalidate(key: string, generation: number): void {
    this.generations.set(key, Math.max(generation, this.generations.get(key) ?? -Infinity))
    if ((this.pending.get(key)?.generation ?? Infinity) < generation) this.pending.delete(key)
    this.pump()
  }

  inflight(): string[] { return [...this.active.keys()] }

  drain(): Promise<void> {
    if (!this.active.size && !this.pending.size) return Promise.resolve()
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  private warn(message: string): void {
    if (typeof this.opts.log === 'function') this.opts.log(message)
    else this.opts.log.warn(message)
  }

  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.active.size < this.opts.concurrency && this.pending.size) {
        const locks = new Set([...this.active.values()].map((j) => j.resourceLock).filter(Boolean))
        const start = (this.projects.indexOf(this.lastProject ?? '') + 1) % this.projects.length
        let next: MonitorJob | undefined
        for (let i = 0; i < this.projects.length && !next; i++) {
          const project = this.projects[(start + i) % this.projects.length]
          for (const j of this.pending.values()) {
            if (j.projectId !== project) continue
            if (j.generation !== this.generations.get(j.key) || this.opts.isCurrent?.(j) === false) { this.pending.delete(j.key); continue }
            if (!this.active.has(j.key) && (!j.resourceLock || !locks.has(j.resourceLock))) { next = j; break }
          }
        }
        if (!next) break
        const job = next
        this.pending.delete(job.key); this.active.set(job.key, job); this.lastProject = job.projectId
        // Reserve before invoking: even a reentrant offer cannot bypass a lock.
        void (async () => {
          try { await this.opts.execute(job) }
          catch (err) { this.warn(`monitor ${job.key} at ${this.opts.now()}: ${String(err)}`) }
          finally { this.active.delete(job.key); this.pump() }
        })()
      }
    } finally {
      this.pumping = false
      if (!this.active.size && !this.pending.size) {
        this.projects = []; this.lastProject = null
        for (const resolve of this.waiters.splice(0)) resolve()
      }
    }
  }
}

export function createMonitorScheduler(opts: { execute(job: MonitorJob): Promise<void>; log: { warn(msg: string): void } }): SchedulerPort & { inflight(): string[] } {
  // MonitorsService.execute rereads generation/approval/pause before any spawn.
  const queue = new MonitorQueue({ ...opts, concurrency: 2, now: Date.now })
  return { occurrencesBetween, dueOccurrence, offer: (j) => queue.offer(j), inflight: () => queue.inflight() }
}

export interface OrphanProcess { runId: string; pgid: number }
export interface OrphanStore {
  list(): OrphanProcess[] | Promise<OrphanProcess[]>
  /** Verify process start identity as well as group liveness (PID reuse). */
  isOwnedAlive(run: OrphanProcess): Promise<boolean>
  killGroup(pgid: number): Promise<void>
  forget(runId: string): Promise<void>
}

/** Boot only; failed kills stay persisted. Never signal a PID recovered by guess. */
export async function reapOrphans(store: OrphanStore): Promise<void> {
  const errors: unknown[] = []
  for (const run of await store.list()) {
    if (!Number.isInteger(run.pgid) || run.pgid <= 1) continue
    try { if (await store.isOwnedAlive(run)) await store.killGroup(run.pgid); await store.forget(run.runId) }
    catch (err) { errors.push(err) }
  }
  if (errors.length) throw new AggregateError(errors, 'monitor orphan cleanup incomplete')
}
