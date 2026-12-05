import { execFile as cpExecFile, spawn as cpSpawn, type ChildProcess } from 'child_process'

/**
 * 373 (369's fresh-install test): every command the scratch-gc worker starts (du, lsof, find, git, tar) goes through
 * here, so the worker can end them when it is stopped. Quit stopped the worker (utilityProcess.kill → SIGTERM), but its
 * children were not part of that: a `du -sk /private/tmp/claude-<uid>/…` was still running 10 s after quit.
 *
 * Drop-in for `child_process.execFile` / `spawn` (same signatures). `killChildren()` is what the worker calls on its way
 * out (scan-worker.ts: the stop message, SIGTERM, the parent's channel closing).
 */

const live = new Set<ChildProcess>()

function track<T extends ChildProcess>(child: T): T {
  live.add(child)
  const forget = () => { live.delete(child) }
  child.once('exit', forget)
  child.once('error', forget)
  return child
}

export const execFile = ((...args: unknown[]) => track((cpExecFile as (...a: unknown[]) => ChildProcess)(...args))) as typeof cpExecFile
export const spawn = ((...args: unknown[]) => track((cpSpawn as (...a: unknown[]) => ChildProcess)(...args))) as typeof cpSpawn

/** Commands started here that have not exited yet. */
export function liveChildren(): number {
  return live.size
}

/** End every command still running (SIGKILL: none of them holds state worth a graceful stop). Returns how many. */
export function killChildren(signal: NodeJS.Signals = 'SIGKILL'): number {
  let n = 0
  for (const child of live) {
    try { if (child.kill(signal)) n++ } catch { /* already gone */ }
  }
  live.clear()
  return n
}
