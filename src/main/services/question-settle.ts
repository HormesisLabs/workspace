/**
 * The one signal question routing needs from the toast layer: "this pane's
 * question is behind it". A leaf module on purpose — `toast.ts` may not import
 * `question-coordinator` (which pushes toasts), and `api-server.ts` may not
 * grow another free identifier: several suites execute slices of that file
 * through `new Function`, with every binding enumerated by hand, so a new
 * import there breaks tests in five other lanes for no benefit to this one.
 *
 * `resolvePaneQuestion` already runs at exactly the two boundaries that mean a
 * question was answered — the pane's next tool completion and the end of its
 * turn — so the notification happens there and listeners subscribe on import.
 */
type Listener = (sessionId: string) => void
const listeners = new Set<Listener>()

export function onQuestionSettled(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Never throws: a listener's failure must not stop a card being retired. */
export function notifyQuestionSettled(sessionId: string): void {
  for (const listener of listeners) {
    try { listener(sessionId) } catch { /* a settle listener cannot block the toast layer */ }
  }
}
