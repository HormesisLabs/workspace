import { mainInputDiagnostics } from './terminal-input-diagnostics'
import { getLogger } from './logger'

/**
 * Main-process performance heartbeat (PERF-PLAN item 3 + 4).
 *
 * PTY writes transit the main process, so a stalled main event loop IS typing
 * latency — this measures the loop directly instead of guessing from
 * symptoms. A 500ms timer whose firing drifts is a loop that was busy; the
 * drift is how busy.
 *
 * Per-minute summary to the real log (grep `[perf]`), plus an immediate warn
 * for stalls a human would feel. Also carries the output-IPC counter
 * (pty-manager increments it per TERMINAL_OUTPUT send) and the live/suspended
 * agent tallies, so one line answers "was the machine busy, was the app
 * chatty, how big was the fleet" together.
 */

const logger = getLogger('perf')

const HEARTBEAT_MS = 500
/** Loop lag a human feels as a typing hitch — warn immediately. */
const STALL_WARN_MS = 250
/** Lag worth counting even if not individually reportable. */
const STALL_COUNT_MS = 50
const REPORT_EVERY_MS = 60_000

let timer: ReturnType<typeof setInterval> | null = null
let lastBeatAt = 0
let lastReportAt = 0
let maxDriftMs = 0
let stallCount = 0
let outputSends = 0

/** Incremented by pty-manager on every TERMINAL_OUTPUT IPC send. A counter,
 *  not a wrapper — the hot path pays one integer add. */
export function countOutputSend(): void {
  outputSends++
}

export function startPerfMonitor(opts?: {
  /** Fleet tallies for the summary line (wired from index.ts to avoid an
   *  import cycle with pty-manager). */
  getAgentCounts?: () => { liveAgents: number; suspendedAgents: number }
}): void {
  if (timer) return
  lastBeatAt = Date.now()
  lastReportAt = lastBeatAt
  timer = setInterval(() => {
    const now = Date.now()
    const drift = now - lastBeatAt - HEARTBEAT_MS
    lastBeatAt = now
    if (drift >= STALL_COUNT_MS) {
      stallCount++
      maxDriftMs = Math.max(maxDriftMs, drift)
      if (drift >= STALL_WARN_MS) {
        logger.warn(`[perf] main loop stalled ${drift}ms`)
      }
    }
    if (now - lastReportAt >= REPORT_EVERY_MS) {
      const minutes = (now - lastReportAt) / 60_000
      const counts = opts?.getAgentCounts?.()
      const fleet = counts ? ` | agents live=${counts.liveAgents} suspended=${counts.suspendedAgents}` : ''
      logger.info(
        `[perf] loop maxDrift=${maxDriftMs}ms stalls>${STALL_COUNT_MS}ms=${stallCount} | outputIPC=${Math.round(outputSends / minutes)}/min${fleet}`,
      )
      for (const diagnostic of mainInputDiagnostics.drain('main')) logger.info(diagnostic)
      lastReportAt = now
      maxDriftMs = 0
      stallCount = 0
      outputSends = 0
    }
  }, HEARTBEAT_MS)
  timer.unref?.()
}

export function stopPerfMonitor(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
    // Preserve the last partial interval during an orderly app shutdown.
    for (const diagnostic of mainInputDiagnostics.drain('main')) logger.info(diagnostic)
  }
}
