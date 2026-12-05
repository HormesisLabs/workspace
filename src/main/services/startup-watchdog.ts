import { readlinkSync } from 'fs'
import { join } from 'path'

/**
 * 232 · the app must never hang invisibly on launch.
 *
 * Measured (tmp/next191/232-relaunch-hang): an instance quit with SIGTERM while a Claude pane was busy sat in the
 * synchronous "Agents are still working — quit anyway?" alert, with nobody to answer it. The next launch on the same
 * userData then waited 20 s in `requestSingleInstanceLock()` for an acknowledgement that never came, was handed the
 * lock anyway, and never received Electron's `ready` — not even after the stuck instance was killed. The log stopped at
 * "Logger ready", with no window: 5/5 on release224, packaged and unpackaged.
 *
 * So: every startup step is timed and logged; a step that stalls is logged by name and skipped (the app continues
 * degraded); and a launch that cannot finish (a slow lock, no `ready`) says so in an alert naming the other instance,
 * then exits — so opening the app again works once that instance is dealt with.
 */

/** A single-instance lock that took this long was not answered by the instance holding it. */
export const SLOW_LOCK_MS = 10_000
/** `ready` normally follows the lock within ~0.1 s. After a slow lock it never came in any run; else a hard ceiling. */
export const READY_AFTER_SLOW_LOCK_MS = 5_000
export const READY_TIMEOUT_MS = 30_000
/** One awaited step between `ready` and the database. They take milliseconds. */
export const STEP_TIMEOUT_MS = 10_000

type Log = { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void }

/** The pid in Chromium's SingletonLock symlink (`<host>-<pid>`) in userData, or null. */
export function lockOwnerPid(userData: string, readlink: (p: string) => string = readlinkSync): number | null {
  try {
    const m = /-(\d+)$/.exec(readlink(join(userData, 'SingletonLock')))
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

/** The alert a launch that cannot finish shows: what happened, and what to do. */
export function stuckLaunchMessage(ownerPid: number | null, waitedMs: number): { title: string; body: string } {
  const who = ownerPid ? `another copy of Hormesis Workspace (process ${ownerPid})` : 'another copy of Hormesis Workspace'
  return {
    title: 'Hormesis Workspace could not open',
    body: [
      `It waited ${Math.round(waitedMs / 1000)} s for ${who}, which is still running but not responding — most likely it is waiting on its "Agents are still working — quit anyway?" dialog.`,
      '',
      'Switch to it and answer that dialog (or force-quit it in Activity Monitor), then open Hormesis Workspace again.',
    ].join('\n'),
  }
}

/** Times the single-instance lock and logs it. `slow` means the holder never answered: this launch won't get `ready`. */
export function takeInstanceLock(request: () => boolean, log: Log, now: () => number = Date.now): { got: boolean; waitedMs: number; slow: boolean } {
  const started = now()
  const got = request()
  const waitedMs = now() - started
  const slow = got && waitedMs >= SLOW_LOCK_MS
  const line = `startup: single-instance lock ${got ? 'taken' : 'held by a running instance (handing off)'} in ${waitedMs}ms`
  if (slow) log.error(`${line} — the instance holding it never answered`)
  else log.info(line)
  return { got, waitedMs, slow }
}

/** If `ready` has not come in time, log it and hand over to `onStuck` (the alert + exit). Returns a disarm function. */
export function armReadyWatchdog(opts: {
  slowLock: boolean
  log: Log
  onStuck: (waitedMs: number) => void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}): () => void {
  const ms = opts.slowLock ? READY_AFTER_SLOW_LOCK_MS : READY_TIMEOUT_MS
  const setTimer = opts.setTimer ?? ((fn, t) => setTimeout(fn, t))
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const t = setTimer(() => {
    opts.log.error(`startup: Electron 'ready' did not fire within ${ms / 1000} s${opts.slowLock ? ' of a slow single-instance lock' : ''} — this launch cannot finish`)
    opts.onStuck(ms)
  }, ms)
  return () => clearTimer(t)
}

/** One awaited startup step: logged when it starts and finishes, with its time. A step that has not settled after
 *  `timeoutMs` is logged by name and left behind — startup continues without it (degraded, never hung). A step that
 *  throws is logged and skipped the same way. Resolves to the step's value, or undefined when it was skipped. */
export async function startupStep<T>(name: string, run: () => Promise<T>, log: Log, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<T | undefined> {
  const timeoutMs = opts.timeoutMs ?? STEP_TIMEOUT_MS
  const now = opts.now ?? Date.now
  const started = now()
  log.info(`startup: ${name} started`)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ late: true }>((resolve) => { timer = setTimeout(() => resolve({ late: true }), timeoutMs) })
  try {
    const r = await Promise.race([run().then((value) => ({ value })), late])
    if ('late' in r) {
      log.error(`startup: ${name} did not finish in ${timeoutMs / 1000} s — continuing without it`)
      return undefined
    }
    log.info(`startup: ${name} finished in ${now() - started}ms`)
    return r.value
  } catch (err) {
    log.warn(`startup: ${name} failed after ${now() - started}ms — continuing without it: ${err}`)
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
