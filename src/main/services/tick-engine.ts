import { BrowserWindow } from 'electron'
import { sql, eq } from 'drizzle-orm'
import { getDb, domains, tasks, signals } from './database'
import { IPC } from '../../shared/ipc-channels'
import { computeSnapshot, type HealthSnapshot } from './pressure'

const DAY = 86_400_000

// ── Engine ────────────────────────────────────────────────────────

class TickEngine {
  private interval: ReturnType<typeof setInterval> | null = null
  private readonly intervalMs = 15_000

  start(): void {
    if (this.interval) return
    // Initial tick on startup
    setImmediate(() => this.tick())
    this.interval = setInterval(() => this.tick(), this.intervalMs)
    console.log(`[tick-engine] started (every ${this.intervalMs}ms)`)
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
  }

  private tick(): void {
    try {
      const db = getDb()
      const allDomains = db.select().from(domains).all()
      let updated = 0

      for (const domain of allDomains) {
        const snapshot = this.computeSnapshot(domain.id, domain.lastSignalAt)
        // Health is derived from tasks and signals, which mostly do not move
        // between ticks. Writing anyway meant 31 domains x 4 ticks/min of
        // synchronous better-sqlite3 UPDATEs (plus a JSON re-serialize of the
        // health blob each time) to store bytes identical to what was already
        // there — the churn behind a WAL that grows while nothing happens.
        if (
          domain.pressure === snapshot.pressure.total &&
          domain.momentum === snapshot.pressure.momentum &&
          domain.healthStatus === snapshot.status
        ) {
          continue
        }
        db.update(domains)
          .set({
            pressure: snapshot.pressure.total,
            momentum: snapshot.pressure.momentum,
            healthStatus: snapshot.status,
            healthData: snapshot as unknown as never, // drizzle json mode serializes
            updatedAt: new Date().toISOString(),
          })
          .where(eq(domains.id, domain.id))
          .run()
        updated++
      }

      // Only when something actually moved. Broadcasting every tick made every
      // subscriber re-read and re-render all 31 domains on a 15s heartbeat that
      // usually carried no news — the same "a tick with nothing in it is not an
      // update" rule agentPaneStates already enforces with its identity check.
      if (updated > 0) {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(IPC.DOMAINS_UPDATED)
        }
      }
    } catch (err) {
      console.error('[tick-engine] tick failed:', err)
    }
  }

  private computeSnapshot(domainId: string, lastSignalAt: string | null): HealthSnapshot {
    const db = getDb()

    const taskRows = db
      .select({ status: tasks.status, count: sql<number>`count(*)`.as('count') })
      .from(tasks)
      .where(eq(tasks.domainId, domainId))
      .groupBy(tasks.status)
      .all()

    const taskCounts = { todo: 0, in_progress: 0, done: 0, total: 0 }
    for (const r of taskRows) {
      const n = Number(r.count)
      taskCounts.total += n
      if (r.status === 'in_progress') taskCounts.in_progress += n
      else if (r.status === 'done') taskCounts.done += n
      else if (r.status !== 'cancelled') taskCounts.todo += n
    }

    const fourteenDaysAgo = new Date(Date.now() - 14 * DAY).toISOString()
    const recentSignals = db
      .select({ magnitude: signals.magnitude, type: signals.type, createdAt: signals.createdAt })
      .from(signals)
      .where(sql`${signals.domainId} = ${domainId} AND ${signals.createdAt} > ${fourteenDaysAgo}`)
      .all()

    return computeSnapshot({ lastSignalAt, recentSignals, taskCounts })
  }
}

export const tickEngine = new TickEngine()
