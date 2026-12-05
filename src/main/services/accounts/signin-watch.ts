import { watch as fsWatch, type FSWatcher } from 'fs'

/**
 * Notice the moment a sign-in finishes (founder.140: the Settings row never
 * flipped, so nothing said it had worked). Claude writes `oauthAccount` into
 * `<configDir>/.claude.json` on login; we watch the DIRECTORY (the file may not
 * exist yet), re-check on change, and stop after success or `timeoutMs`.
 * `check` only reports signed-in or not; it never returns account data.
 */
export interface SignInWatchOptions {
  dir: string
  check(): boolean
  onSignedIn(): void
  timeoutMs?: number
  debounceMs?: number
  watch?: (dir: string, listener: () => void) => Pick<FSWatcher, 'close'>
}

export function watchForSignIn(opts: SignInWatchOptions): () => void {
  let done = false
  let debounce: ReturnType<typeof setTimeout> | null = null
  let watcher: Pick<FSWatcher, 'close'> | null = null
  let fallback: ReturnType<typeof setInterval> | null = null
  const stop = () => {
    done = true
    if (debounce) clearTimeout(debounce)
    if (fallback) clearInterval(fallback)
    clearTimeout(timeout)
    try { watcher?.close() } catch { /* already closed */ }
  }
  const probe = () => {
    if (done) return
    let signedIn = false
    try { signedIn = opts.check() } catch { signedIn = false }
    if (!signedIn) return
    stop()
    opts.onSignedIn()
  }
  const timeout = setTimeout(stop, opts.timeoutMs ?? 30 * 60_000)
  timeout.unref?.()
  try {
    watcher = (opts.watch ?? ((d, l) => fsWatch(d, l)))(opts.dir, () => {
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(probe, opts.debounceMs ?? 300)
    })
  } catch {
    // Watching unavailable (folder not creatable/visible): poll slowly instead,
    // still bounded by the timeout.
    fallback = setInterval(probe, 3000)
    fallback.unref?.()
  }
  probe()
  return stop
}
