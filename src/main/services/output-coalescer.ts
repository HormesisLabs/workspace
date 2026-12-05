/**
 * Batches a stream of string chunks and flushes them as one, to collapse the
 * many small chunks node-pty emits during heavy output into a single
 * downstream operation (one IPC send + one journal append instead of N).
 *
 * Flush triggers:
 *   - a chunk pushes the buffer to/over `flushBytes` → flush immediately
 *     (bounds memory + latency on sustained output)
 *   - no flush in the last `flushMs` → send the leading chunk immediately
 *   - otherwise, batch until the remainder of that window expires
 *
 * Pure of Electron/PTY specifics so it's unit-testable with fake timers; the
 * caller supplies `onFlush`.
 */
export class OutputCoalescer {
  private pending = ''
  private lastFlushAt = -Infinity
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Mutable flush interval. Panes the user can't see are coalesced far more
   *  slowly (see setFlushMs) — same bytes, same order, far fewer IPC messages. */
  private flushMs: number

  constructor(
    private readonly opts: {
      flushMs: number
      flushBytes: number
      onFlush: (data: string) => void
    },
  ) {
    this.flushMs = opts.flushMs
  }

  /**
   * Retune the flush interval at runtime. Called when a pane's visibility
   * flips: the foreground pane wants sub-frame latency, background panes want
   * batching so 50 reprinting sessions don't flood the renderer's event loop.
   *
   * Shortening the interval reschedules an already-pending timer so revealing
   * a pane doesn't wait out the slow background window it was queued under.
   */
  setFlushMs(ms: number): void {
    if (ms === this.flushMs) return
    const shortened = ms < this.flushMs
    this.flushMs = ms
    if (shortened && this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      const remaining = ms - (performance.now() - this.lastFlushAt)
      if (remaining <= 0) this.flush()
      else this.timer = setTimeout(() => this.flush(), remaining)
    }
  }

  push(data: string): void {
    if (!data) return
    this.pending += data
    const remaining = this.flushMs - (performance.now() - this.lastFlushAt)
    if (this.pending.length >= this.opts.flushBytes || remaining <= 0) {
      this.flush()
      return
    }
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), remaining)
    }
  }

  /** Emit whatever is buffered now (no-op if empty). Safe to call any time. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.pending) return
    const data = this.pending
    this.pending = ''
    // Update before the callback: reentrant pushes belong to the following batch.
    this.lastFlushAt = performance.now()
    this.opts.onFlush(data)
  }

  /** Drop any buffered data without emitting and cancel the pending timer. */
  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending = ''
  }
}
