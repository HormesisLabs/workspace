/**
 * "Wait for runs to finish": the deferred teardown. The human chose neither
 * to cut the runs off nor to stay; the workspace quits (or restarts, or
 * installs) on its own once nothing is in flight. Pure apart from the timer,
 * so the policy is testable; the wiring supplies the facts and the toast.
 */

export interface WaitForRunsDeps {
  /** True when no graph run is scheduling and no agent is working. */
  isQuiet(): boolean
  /** Human-readable count for the toast, e.g. "2 runs, 3 working agents". */
  describe(): string
  /** The deferred teardown: quit, relaunch, or install. */
  perform(): void
  /** Sticky toast with "now" / "cancel" actions; returns a dismiss. */
  notify(text: string, actions: { now: () => void; cancel: () => void }): () => void
  /** The wait ended WITHOUT the teardown ("Keep working", or cancelled): the
   *  caller forgets the restart intent, so a later plain quit stays a quit
   *  (review F3). */
  onCancel?(): void
  pollMs?: number
  log?(line: string): void
}

export const WAIT_FOR_RUNS_POLL_MS = 10_000

let active: { stop: () => void } | null = null

export function isWaitingForRuns(): boolean { return active != null }

/** Arm the watcher (one at a time; arming again replaces the previous). */
export function armWaitForRuns(d: WaitForRunsDeps): void {
  cancelWaitForRuns()
  let done = false
  let dismiss: (() => void) | null = null
  const finish = (why: string, go: boolean) => {
    if (done) return
    done = true
    clearInterval(timer)
    dismiss?.()
    active = null
    d.log?.(`[wait-for-runs] ${why}`)
    if (go) d.perform()
    else d.onCancel?.()
  }
  const timer = setInterval(() => {
    try {
      if (d.isQuiet()) finish('quiet: performing the deferred teardown', true)
    } catch (err) {
      d.log?.(`[wait-for-runs] check failed: ${err}`)
    }
  }, d.pollMs ?? WAIT_FOR_RUNS_POLL_MS)
  timer.unref?.()
  active = { stop: () => finish('cancelled', false) }
  dismiss = d.notify(`Waiting for ${d.describe()} to finish, then continuing.`, {
    now: () => finish('human chose now', true),
    cancel: () => finish('human kept working', false),
  })
  d.log?.(`[wait-for-runs] armed: ${d.describe()}`)
}

export function cancelWaitForRuns(): void {
  active?.stop()
  active = null
}
