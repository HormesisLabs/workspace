import { rendererInputDiagnostics } from './terminal-input-diagnostics'

/**
 * Renderer-side performance probe (PERF-PLAN items 1 + 2).
 *
 * THE metric: keystroke→echo round-trip. A keystroke's bytes go
 * renderer → IPC → main → PTY, and the shell's echo comes all the way back —
 * so this one number contains every hop the human's typing crosses, which is
 * exactly what "typing feels slow" measures. Sampled on whichever pane is
 * being typed in; p50/p95/max per minute.
 *
 * Attribution: a PerformanceObserver('longtask') counts main-thread blocks
 * >50ms — when echo p95 spikes AND longtasks spike, the renderer is the
 * culprit; echo spikes without longtasks point at main/PTY.
 *
 * Summaries go to the console AND through workspace.perfReport into the real
 * log (grep `[perf]`), beside main's heartbeat line.
 */

const REPORT_EVERY_MS = 60_000
/** An echo sampled more than this after the keystroke is not an echo — the
 *  agent was mid-render or the human hit a dead prompt. Discard, don't skew. */
const ECHO_WINDOW_MS = 2_000

let echoSamples: number[] = []
let pendingKeyAt = 0
let pendingSession = ''
let longTasks = 0
let longTaskMaxMs = 0

/** Percentile over a copy — pure and exported for tests. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

/** Call when the human types into a pane (xterm onData). Overwrites any
 *  unanswered keystroke — only the LATEST press is awaiting its echo. */
export function markKeyInput(sessionId: string): void {
  pendingKeyAt = performance.now()
  pendingSession = sessionId
}

/** Call when PTY output arrives for a pane. Closes the pending sample when it
 *  is the echo the keystroke was waiting for. */
export function markOutput(sessionId: string): void {
  if (!pendingKeyAt || sessionId !== pendingSession) return
  const dt = performance.now() - pendingKeyAt
  pendingKeyAt = 0
  if (dt <= ECHO_WINDOW_MS) echoSamples.push(dt)
}

/** Start the probe. Returns a stopper. `report` receives the per-minute
 *  summary line (wired to main's logger via workspace.perfReport). */
export function startPerfProbe(report?: (line: string) => void): () => void {
  let observer: PerformanceObserver | null = null
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks++
        longTaskMaxMs = Math.max(longTaskMaxMs, entry.duration)
      }
    })
    observer.observe({ entryTypes: ['longtask'] })
  } catch {
    observer = null // longtask unsupported in this runtime — echo still works
  }

  const flushInput = () => {
    // Diagnostics still flush when typing produced no echo or long task.
    // One bounded line/session (+ sampled focus) fits the existing IPC cap.
    for (const diagnostic of rendererInputDiagnostics.drain('renderer')) {
      try {
        if (report) report(diagnostic)
        else console.info(diagnostic)
      } catch { console.info(diagnostic) }
    }
  }
  const timer = setInterval(() => {
    flushInput()
    if (echoSamples.length === 0 && longTasks === 0) return
    const line =
      `[perf] echo p50=${Math.round(percentile(echoSamples, 50))}ms ` +
      `p95=${Math.round(percentile(echoSamples, 95))}ms ` +
      `max=${Math.round(percentile(echoSamples, 100))}ms n=${echoSamples.length} | ` +
      `longtasks=${longTasks} max=${Math.round(longTaskMaxMs)}ms`
    console.info(line)
    try {
      report?.(line)
    } catch {
      /* main not reachable — console has it */
    }
    echoSamples = []
    longTasks = 0
    longTaskMaxMs = 0
  }, REPORT_EVERY_MS)

  return () => {
    clearInterval(timer)
    observer?.disconnect()
    flushInput()
  }
}
