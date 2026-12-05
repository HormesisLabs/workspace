/**
 * Startup timeline: `[startup]` log lines the boot-timeline tools read
 * (tools/startup/timeline-from-log.py), one per milestone and one per
 * scheduler event, all relative to process start. Cheap: a log line each.
 */
import { getLogger } from './logger'
import type { StartupScheduler, StartupEvent } from './startup-scheduler'

const logger = getLogger('startup')

class StartupTimeline {
  private readonly t0 = Date.now()
  private seen = 0
  private lastLoop = 0

  mark(what: string): void {
    logger.info(`+${((Date.now() - this.t0) / 1000).toFixed(3)}s ${what}`)
  }

  /** Mirror the scheduler's events into the log: started / settled per pane
   *  with class and in-flight count, drained, background release. */
  watch(s: StartupScheduler): void {
    const tick = () => {
      const events = s.timeline()
      for (const e of events.slice(this.seen)) this.line(e, s)
      this.seen = events.length
      if (s.drained(5) && s.inFlightIds().length === 0 && this.lastLoop++ > 2) return
      setTimeout(tick, 250).unref?.()
    }
    tick()
  }

  private line(e: StartupEvent, s: StartupScheduler): void {
    if (e.event === 'queued') return
    const rel = `+${((e.at - this.t0) / 1000).toFixed(3)}s`
    if (e.event === 'drained') return logger.info(`${rel} scheduler: P0–P3 drained (${s.pending().length} idle panes still queued)`)
    if (e.event === 'background') return logger.info(`${rel} scheduler: background work released`)
    logger.info(`${rel} ${e.event} P${e.cls} pane ${e.id}${e.detail ? ` (${e.detail})` : ''} inflight=${s.usage().pty}`)
  }
}

let timeline: StartupTimeline | null = null
export function startupTimeline(): StartupTimeline { return (timeline ??= new StartupTimeline()) }
