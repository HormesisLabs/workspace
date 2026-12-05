/**
 * Run work right after the next frame has painted (map-perf s3). Everything queued before that frame runs in one
 * task, so React batches it into one render. Used for the heavy part of a selection: the ring is written to the
 * DOM at once and paints this frame; the re-render, dock and sidebar follow in the next task.
 */
let queue: Array<() => void> = []
let scheduled = false

export function afterPaint(fn: () => void): void {
  queue.push(fn)
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => setTimeout(flushAfterPaint, 0))
}

/** Run everything queued now (also what the scheduled task does). */
export function flushAfterPaint(): void {
  const fns = queue
  queue = []
  scheduled = false
  for (const fn of fns) fn()
}
