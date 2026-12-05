/**
 * Concurrency gate for HIDDEN panes' journal replays.
 *
 * Every restored pane replays its journal into xterm at mount. Chunking (64KB
 * per frame) keeps any ONE replay off the main thread's back — but a 45-pane
 * boot ran 45 chunked replays interleaved, so every frame still parsed up to
 * ~3MB of ANSI and the first minute of the app felt like typing through mud.
 *
 * The visible pane's replay is what the human is waiting for: it BYPASSES the
 * gate entirely. Hidden panes queue here, a couple at a time — their replays
 * finish over the first minute instead of all at once, which nobody can see
 * the difference of, because nobody is looking at them.
 */

const MAX_CONCURRENT_HIDDEN_REPLAYS = 2

let active = 0
const waiting: Array<() => void> = []

/** Resolves with a release fn once a slot frees. Callers MUST call release
 *  exactly once — on completion OR abandonment — or the gate starves. The
 *  returned release is idempotent, so belt-and-suspenders double calls are
 *  safe. */
export function acquireHiddenReplaySlot(): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = (): void => {
      active++
      let released = false
      resolve(() => {
        if (released) return
        released = true
        active--
        waiting.shift()?.()
      })
    }
    if (active < MAX_CONCURRENT_HIDDEN_REPLAYS) grant()
    else waiting.push(grant)
  })
}

/** Test hook. */
export function __resetReplayGate(): void {
  active = 0
  waiting.length = 0
}
