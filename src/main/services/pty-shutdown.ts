/**
 * 293: quit-time PTY teardown that cannot abort the process.
 *
 * node-pty (unix) watches every child from its own thread and delivers the exit
 * through a napi ThreadSafeFunction. If that call lands after Electron has begun
 * freeing the JS environment (node::FreeEnvironment → CleanupHandles → uv_run),
 * calling the JS callback fails, node-addon-api rethrows it as a C++ exception
 * from Napi::Error::ThrowAsJavaScriptException, and std::terminate aborts the
 * app: SIGABRT on quit (crash reports 2026-10-01 18:52 and 2026-10-02 07:46).
 * A child is still alive at that point whenever quit stops waiting for it: the
 * 262 drain sent SIGHUP only and gave up after 3 s (the 07:46 log shows
 * `shutdownAll finished in 3134ms`), and never waited for terminals that had
 * been killed moments earlier and already left the session map. Closing the
 * master fd during teardown then hangs those children up, they exit, and the
 * exit lands in the dying environment.
 *
 * Data never crosses that bridge (it arrives on a JS tty stream, which node
 * stops servicing once JS can't run), so the only safe quit is: every PTY this
 * process ever spawned has DELIVERED its exit while JS is still alive. This
 * tracker owns that set — independent of any session map — and drains it with
 * SIGHUP, then SIGKILL for whatever ignores the hangup, each step bounded.
 */

/** The slice of node-pty's IPty the tracker needs. */
export interface TrackablePty {
  readonly pid: number
  kill(signal?: string): void
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void }
}

export interface Disposable { dispose(): void }

export interface PtyDrainOptions {
  /** How long children get to exit after SIGHUP before they are SIGKILLed. */
  hupGraceMs?: number
  /** How long SIGKILLed children get to have their exit delivered. */
  killGraceMs?: number
  /** Extra time, past the HUP and KILL graces, for PTYs that appear while the drain runs. */
  lateGraceMs?: number
  /** One beat after the last exit, for node-pty's trailing callbacks. */
  settleMs?: number
}

export interface PtyDrainReport {
  total: number
  /** Exits delivered before SIGKILL was needed. */
  exitedOnHup: number
  /** Exits delivered only after SIGKILL. */
  exitedOnKill: number
  /** pids whose exit never delivered: these can still abort the quit. */
  stragglers: number[]
  /** Passes over the live set: more than 1 means PTYs appeared while the drain ran. */
  rounds: number
  ms: number
}

interface Tracked {
  pty: TrackablePty
  label: string
  exited: Promise<void>
  /** Owner subscriptions (onData…), disposed when shutdown begins. */
  subscriptions: Disposable[]
  /** The tracker's own exit listener, disposed once the exit has delivered or the drain gives up. */
  exitSubscription?: Disposable
  /** Already sent its hangup (a pane closed before quit): the drain must not hang it up twice. */
  hungUp: boolean
  done: boolean
}

export const DEFAULT_DRAIN: Required<PtyDrainOptions> = { hupGraceMs: 2500, killGraceMs: 2000, lateGraceMs: 1000, settleMs: 120 }
/** The drain re-reads the live set at most this many times (a PTY spawned mid-drain is drained too). */
export const MAX_DRAIN_ROUNDS = 3

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class PtyExitTracker {
  private live = new Set<Tracked>()
  private byPty = new WeakMap<TrackablePty, Tracked>()
  private stopping = false

  /** True from the moment quit begins: every guarded callback is a no-op from then on. */
  get shuttingDown(): boolean { return this.stopping }

  get liveCount(): number { return this.live.size }

  /**
   * Track a freshly spawned PTY until its exit has been delivered. The tracker
   * holds the PTY's ONE exit subscription: it always records the delivery, and
   * runs the owner's `onExit` (guarded) only while the app is not shutting down.
   * That listener is deliberately not dropped at quit: disposing a JS listener
   * cannot cancel node-pty's native exit call, it would only blind the wait.
   */
  track(
    pty: TrackablePty,
    opts: { label?: string; onExit?: (e: { exitCode: number; signal?: number }) => void; onError?: (err: unknown) => void } = {},
  ): { exited: Promise<void> } {
    let resolve!: () => void
    const entry: Tracked = { pty, label: opts.label ?? String(pty.pid), exited: new Promise<void>((r) => { resolve = r }), subscriptions: [], hungUp: false, done: false }
    const owner = opts.onExit ? this.guard(`exit ${entry.label}`, opts.onExit, opts.onError) : null
    this.live.add(entry)
    this.byPty.set(pty, entry)
    const sub = pty.onExit((e) => {
      if (entry.done) return
      entry.done = true
      this.live.delete(entry)
      for (const s of entry.subscriptions.splice(0)) safeDispose(s)
      try { owner?.(e) } finally {
        if (entry.exitSubscription) safeDispose(entry.exitSubscription)
        resolve()
      }
    })
    if (sub) entry.exitSubscription = sub
    return { exited: entry.exited }
  }

  /** Remember an owner's subscription on this PTY so quit can dispose it. */
  adopt(pty: TrackablePty, subscription: Disposable | undefined | void): void {
    if (!subscription) return
    const entry = this.byPty.get(pty)
    if (!entry || entry.done) { safeDispose(subscription); return }
    entry.subscriptions.push(subscription)
  }

  /**
   * Wrap a node-pty callback. Once shutdown has begun it does nothing, and it
   * never lets an exception escape into node-pty's native caller.
   */
  guard<A extends unknown[]>(label: string, fn: (...args: A) => void, onError?: (err: unknown) => void): (...args: A) => void {
    return (...args: A) => {
      if (this.stopping) return
      try { fn(...args) } catch (err) {
        try { onError?.(err) } catch { /* the reporter itself must not throw either */ }
        if (!onError) console.warn(`[pty-shutdown] ${label} callback threw:`, err)
      }
    }
  }

  /**
   * Hang up a PTY (node-pty's default signal, SIGHUP) and remember it, so a quit
   * that follows does not send a second hangup into the child's own shutdown —
   * it only waits for it, and SIGKILLs it if it is still there after the grace.
   */
  hangUp(pty: TrackablePty): void {
    const entry = this.byPty.get(pty)
    if (entry) entry.hungUp = true
    try { pty.kill() } catch { /* already gone */ }
  }

  /** Enter shutdown: guarded callbacks stop running and owner subscriptions are disposed. Idempotent. */
  begin(): void {
    if (this.stopping) return
    this.stopping = true
    for (const entry of this.live) for (const sub of entry.subscriptions.splice(0)) safeDispose(sub)
  }

  /**
   * Kill every live PTY and wait, bounded, until each one's exit has DELIVERED:
   * SIGHUP (unless already hung up), up to hupGraceMs; SIGKILL to the rest, up to
   * killGraceMs; then one settle beat. PTYs that appear while it runs are drained
   * in further rounds (at most MAX_DRAIN_ROUNDS), all inside one deadline of
   * hupGraceMs + killGraceMs + lateGraceMs. Resolves with what happened; never rejects.
   */
  async drain(opts: PtyDrainOptions = {}): Promise<PtyDrainReport> {
    const { hupGraceMs, killGraceMs, lateGraceMs, settleMs } = { ...DEFAULT_DRAIN, ...opts }
    const started = Date.now()
    this.begin()
    if (this.live.size === 0) return { total: 0, exitedOnHup: 0, exitedOnKill: 0, stragglers: [], rounds: 0, ms: 0 }
    const deadline = started + hupGraceMs + killGraceMs + lateGraceMs
    const remaining = () => Math.max(0, deadline - Date.now())
    const seen: Tracked[] = []
    let exitedOnHup = 0
    let rounds = 0
    while (rounds < MAX_DRAIN_ROUNDS) {
      const batch = [...this.live].filter((e) => !seen.includes(e))
      if (batch.length === 0) break
      const first = rounds === 0
      rounds++
      seen.push(...batch)
      for (const e of batch) {
        if (e.hungUp) continue
        e.hungUp = true
        signal(e.pty, 'SIGHUP')
      }
      await waitAll(batch, first ? hupGraceMs : Math.min(hupGraceMs, remaining() / 2))
      const afterHup = batch.filter((e) => !e.done)
      exitedOnHup += batch.length - afterHup.length
      if (afterHup.length) {
        for (const e of afterHup) signal(e.pty, 'SIGKILL')
        await waitAll(afterHup, first ? killGraceMs : remaining())
      }
    }
    // Rounds exhausted with PTYs still appearing: SIGKILL them, no further wait.
    for (const e of this.live) if (!seen.includes(e)) { signal(e.pty, 'SIGKILL'); seen.push(e) }
    const stragglers = seen.filter((e) => !e.done)
    // Whatever never answered SIGKILL: stop listening. (Its native exit can still cross into a dying env; the
    // report names it so the caller can log it — nothing in JS can do more.)
    for (const e of stragglers) if (e.exitSubscription) safeDispose(e.exitSubscription)
    await delay(settleMs)
    return {
      total: seen.length,
      exitedOnHup,
      exitedOnKill: seen.length - exitedOnHup - stragglers.length,
      stragglers: stragglers.map((e) => e.pty.pid),
      rounds,
      ms: Date.now() - started,
    }
  }

  /** Last resort for a forced exit: SIGKILL everything still live, synchronously. */
  killAllNow(): number {
    this.begin()
    let n = 0
    for (const e of this.live) { signal(e.pty, 'SIGKILL'); n++ }
    return n
  }
}

function signal(pty: TrackablePty, sig: string): void {
  try { pty.kill(sig) } catch { /* already gone */ }
}

function safeDispose(sub: Disposable): void {
  try { sub.dispose() } catch { /* already disposed */ }
}

async function waitAll(entries: Tracked[], ms: number): Promise<void> {
  if (entries.every((e) => e.done)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.allSettled(entries.map((e) => e.exited)),
    new Promise<void>((r) => { timer = setTimeout(r, ms) }),
  ])
  if (timer) clearTimeout(timer)
}
