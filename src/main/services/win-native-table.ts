import { existsSync } from 'fs'
import { join } from 'path'
import { Worker } from 'worker_threads'
import type { WinProcess, WinTableSource, WinTableSourceName } from './win-process-table-engine'
import type { NativeTableReply } from './win-native-table.worker'

/**
 * The native source of the Windows process table (perf plan B1, decision D1): koffi + NtQuerySystemInformation in a
 * worker_thread of main (`win-native-table.worker.ts`), with PowerShell kept as the fallback. The shared cache and
 * single-flight reader sit in front of it; this file only decides who answers a read.
 *
 * - A request that gets no answer in `NATIVE_TIMEOUT_MS` terminates the worker (the next native read starts a new one);
 *   that read fails (null upstream, as any failed read), and PowerShell answers for the next `NATIVE_BACKOFF_MS`.
 * - An error answer backs off the same way. koffi failing to load (`fatal`), or a worker that cannot start, means
 *   PowerShell for the rest of the app run.
 * - `NATIVE_FAILURES_ALERT` failures inside an hour are logged once per hour and reported by `health()`.
 * - `HW_PROCESS_TABLE=powershell` forces the old path (decided by win-process-table, which builds this).
 */

/** One snapshot takes ~10 ms (~150 ms the first time, when every command line is read); 5 s is a hung worker. */
export const NATIVE_TIMEOUT_MS = 5_000
/** After a native failure, PowerShell serves this long before the native reader is tried again. */
export const NATIVE_BACKOFF_MS = 10 * 60_000
/** This many native failures inside an hour is worth a warning line and a Health finding. */
export const NATIVE_FAILURES_ALERT = 3
const HOUR_MS = 60 * 60_000

/** The part of `worker_threads.Worker` used here, so tests can drive a fake. */
export interface WorkerLike {
  postMessage(msg: { id: number }): void
  on(event: 'message', fn: (reply: NativeTableReply) => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
  on(event: 'exit', fn: (code: number) => void): unknown
  terminate(): unknown
  unref?(): void
}

/** `dist/main/win-native-table-worker.js`, next to the main bundle (a third electron-vite main entry). In vitest this
 *  folder is `src/main/services`, which has no built worker: tests and dev-without-build read through PowerShell. */
export function nativeWorkerPath(): string {
  return join(__dirname, 'win-native-table-worker.js')
}

export interface NativeTableSourceOptions {
  /** PowerShell: serves while the native reader is unavailable or backing off. */
  fallback: WinTableSource
  /** Default: win32 and the built worker exists. Asked once, at the first read. */
  available?: () => boolean
  workerPath?: string
  createWorker?: (path: string) => WorkerLike
  timeoutMs?: number
  backoffMs?: number
  now?: () => number
  /** Warnings (failures, backing off). Default: none; win-process-table passes the app log. */
  log?: (line: string) => void
}

export interface NativeTableHealth {
  /** Who answers the next read. */
  source: WinTableSourceName
  /** Native failures in the last hour. */
  failuresLastHour: number
  /** Why the native reader is not in use, when it is not. */
  reason: string | null
}

export interface NativeTableSource extends WinTableSource {
  health(): NativeTableHealth
  /** Stops the worker (tests; app quit does not need it, the worker is unref'd). */
  close(): void
}

export function createNativeTableSource(o: NativeTableSourceOptions): NativeTableSource {
  const now = o.now ?? (() => Date.now())
  const timeoutMs = o.timeoutMs ?? NATIVE_TIMEOUT_MS
  const backoffMs = o.backoffMs ?? NATIVE_BACKOFF_MS
  const log = o.log ?? (() => {})
  const createWorker = o.createWorker ?? ((path: string): WorkerLike => new Worker(path))
  let decided = false
  /** Set when the native reader is off for the rest of the run. */
  let disabled: string | null = null
  let backoffUntil = 0
  let lastFailure = ''
  let failures: number[] = []
  let alertedAt = -Infinity
  let worker: WorkerLike | null = null
  let nextId = 1
  let cmdlineMisses = 0
  const pending = new Map<number, { resolve: (rows: WinProcess[]) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  const decide = (): void => {
    if (decided) return
    decided = true
    let ok = false
    try { ok = (o.available ?? (() => process.platform === 'win32' && process.arch === 'x64' && existsSync(o.workerPath ?? nativeWorkerPath())))() } catch { ok = false }
    if (!ok) disabled = 'no native reader on this platform or build'
  }
  const dropWorker = (): void => {
    const w = worker
    worker = null
    if (w) try { void w.terminate() } catch { /* already gone */ }
  }
  const failAll = (err: Error): void => {
    for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(err) }
  }
  const startWorker = (): WorkerLike => {
    const w = createWorker(o.workerPath ?? nativeWorkerPath())
    w.on('message', (reply) => {
      const p = pending.get(reply.id)
      if (!p) return
      clearTimeout(p.timer)
      pending.delete(reply.id)
      if ('rows' in reply) {
        cmdlineMisses += reply.cmdlineMisses
        p.resolve(reply.rows)
        return
      }
      if (reply.fatal) {
        disabled = reply.error
        failAll(new Error(reply.error))
        dropWorker()
      }
      p.reject(new Error(reply.error))
    })
    // A worker that cannot start (its file missing from the package, a crash) ends every request it holds.
    w.on('error', (err) => {
      if (worker !== w) return
      worker = null
      disabled ??= `worker failed: ${err.message}`
      failAll(err)
    })
    w.on('exit', (code) => {
      if (worker !== w) return
      worker = null
      failAll(new Error(`native table worker exited (${code})`))
    })
    w.unref?.()
    return w
  }

  const failed = (err: Error): void => {
    const t = now()
    lastFailure = err.message
    failures = failures.filter((at) => t - at < HOUR_MS)
    failures.push(t)
    if (!disabled) backoffUntil = t + backoffMs
    log(disabled
      ? `native process table off for this run (${disabled}); PowerShell serves`
      : `native process table failed (${err.message}); PowerShell serves for ${Math.round(backoffMs / 60_000)} min`)
    if (failures.length >= NATIVE_FAILURES_ALERT && t - alertedAt >= HOUR_MS) {
      alertedAt = t
      log(`native process table failed ${failures.length} times in the last hour (last: ${lastFailure})`)
    }
  }
  const nativeRead = (): Promise<WinProcess[]> => new Promise<WinProcess[]>((resolve, reject) => {
    try {
      worker ??= startWorker()
    } catch (err) {
      disabled = `worker failed: ${err instanceof Error ? err.message : String(err)}`
      throw err
    }
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      // A hung snapshot holds the worker: end it, so the next native read starts clean.
      dropWorker()
      reject(new Error(`timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      worker.postMessage({ id })
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      dropWorker()
      reject(err)
    }
  }).catch((err: Error) => { failed(err); throw err })

  const name = (): WinTableSourceName => {
    decide()
    return disabled || now() < backoffUntil ? 'powershell' : 'native'
  }
  return {
    name,
    read: () => (name() === 'native' ? nativeRead() : o.fallback.read()),
    takeStats() {
      const s = { cmdlineMisses }
      cmdlineMisses = 0
      return s
    },
    health() {
      const t = now()
      const source = name()
      return {
        source,
        failuresLastHour: failures.filter((at) => t - at < HOUR_MS).length,
        reason: disabled ?? (source === 'powershell' ? `backing off after: ${lastFailure}` : null),
      }
    },
    close() { failAll(new Error('closed')); dropWorker() },
  }
}
