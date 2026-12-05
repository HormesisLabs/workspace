import { asleepBetween, type Asleep, type SleepSpan } from '../../shared/awake-age'

/**
 * 431: where the main process reads the record of sleeps. The record itself is lane 428's (keep-awake.ts, written at
 * powerMonitor suspend and resume); this file keeps none and listens to nothing. 428 gives its reader with
 * `setSleepSpanSource` and calls `sleepSpansChanged` when a sleep begins or ends.
 *
 * Until a source is given, and whenever it fails, there are no spans: every rule then behaves as before 431.
 */
let source: () => readonly SleepSpan[] = () => []
const listeners = new Set<(spans: readonly SleepSpan[]) => void>()

export function setSleepSpanSource(read: () => readonly SleepSpan[]): void {
  source = read
}

export function sleepSpans(): readonly SleepSpan[] {
  try {
    const spans = source()
    return Array.isArray(spans) ? spans : []
  } catch {
    return []
  }
}

/** Ms of [from, to] the Mac was asleep, by the record. */
export const asleepMs: Asleep = (from, to) => asleepBetween(sleepSpans(), from, to)

/** Called by the record's owner at suspend and at resume. A listener that throws does not stop the others. */
export function sleepSpansChanged(): void {
  const spans = sleepSpans()
  for (const fn of [...listeners]) {
    try { fn(spans) } catch { /* one listener's fault */ }
  }
}

export function onSleepSpansChanged(fn: (spans: readonly SleepSpan[]) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** Test seam. */
export function _resetAwakeClockForTests(): void {
  source = () => []
  listeners.clear()
}
