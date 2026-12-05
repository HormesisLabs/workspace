import { execFile } from 'child_process'
import { promisify } from 'util'
import { type ProcessRow } from './process-table'

/** `startedAt` (578): the process's start from `ps -o lstart`, in ms: absolute, so it does not depend on when `ps` ran.
 *  Absent when `ps` printed none: an identity check then has nothing to compare and refuses. */
export interface SnapshotRow extends ProcessRow { pgid: number; tpgid: number; cpu: number; rss: number; elapsed: string; startedAt?: number }
export interface ProcessSnapshot { rows: SnapshotRow[]; startedAt: number }
export const PROCESS_SNAPSHOT_TTL_MS = 1_000
export const HUMAN_SLEEP_SNAPSHOT_MAX_MS = 60_000
export const PROCESS_SNAPSHOT_TIMEOUT_MS = 10_000
const run = promisify(execFile)

/** One `ps -o lstart` value (LC_ALL=C, TZ=UTC): "Fri Oct 17 05:41:00 2026", UTC, whole seconds. */
export const LSTART = String.raw`\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4}`
const LSTART_PARTS = /^\w{3}\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 452: read as UTC by hand, never by `Date.parse` in this process's zone: Electron's main process keeps the zone it started
 *  in, while a `ps` child uses the system's current one, so after a time-zone change every read was an hour off. */
export function lstartMs(text: string): number | undefined {
  const m = LSTART_PARTS.exec(text.trim())
  const month = m ? MONTHS.indexOf(m[1]) : -1
  if (!m || month < 0) return undefined
  const at = Date.UTC(+m[6], month, +m[2], +m[3], +m[4], +m[5])
  return Number.isFinite(at) ? at : undefined
}

const SNAPSHOT_ROW = new RegExp(String.raw`^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+([\d.,]+)\s+(\d+)\s+(\S+)\s+(?:(${LSTART}|-)\s+)?(.+)$`)

/** Both free-text columns must be last in their own ps read on macOS.
 * Join by pid; an exited process missing from the argv read keeps its full comm. */
export function parseProcessSnapshot(text: string, commandText: string): SnapshotRow[] {
  const commands = new Map<number, string>()
  for (const line of commandText.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m) commands.set(+m[1], m[2].trim())
  }
  const rows: SnapshotRow[] = []
  let malformed = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const m = SNAPSHOT_ROW.exec(line)
    const cpu = m ? Number(m[5].replace(',', '.')) : NaN
    if (!m || !Number.isFinite(cpu)) { malformed++; continue }
    const comm = m[9].trim()
    const startedAt = m[8] ? lstartMs(m[8]) : undefined
    rows.push({ pid: +m[1], ppid: +m[2], pgid: +m[3], tpgid: +m[4], cpu, rss: +m[6], elapsed: m[7],
      ...(startedAt !== undefined ? { startedAt } : {}), comm, command: commands.get(+m[1]) ?? comm })
  }
  if (!rows.length) throw new Error('ps returned no complete rows')
  // Always tolerate one damaged row, even in a small table. Otherwise reject
  // corruption above 5%; consumers must not trust a substantially partial table.
  if (malformed > 1 && malformed / (rows.length + malformed) > 0.05) {
    throw new Error(`Incomplete process snapshot: ${malformed} malformed rows exceed 5%`)
  }
  return rows
}

/** Single flight even for strict callers. A strict read arriving during an older
 * read waits, then starts/joins a new one; it never overlaps another ps. */
export class ProcessSnapshotReader {
  private lastGood?: ProcessSnapshot
  private pending?: { startedAt: number; result: Promise<ProcessSnapshot> }
  constructor(private readonly read: () => Promise<SnapshotRow[]>, private readonly now = () => Date.now()) {}

  async get(opts: { fresh?: boolean; humanSleep?: boolean } = {}): Promise<ProcessSnapshot> {
    const requestedAt = this.now()
    try {
      if (opts.fresh && this.pending && this.pending.startedAt < requestedAt) {
        // The creator's finally clears pending before this catch-derived
        // continuation resumes, so strict callers start/join the next read.
        await this.pending.result.catch(() => undefined)
      }
      if (this.pending) return await this.pending.result
      if (!opts.fresh && this.lastGood && requestedAt - this.lastGood.startedAt < PROCESS_SNAPSHOT_TTL_MS) return this.lastGood
      const startedAt = this.now()
      const result = (async () => {
        let error: unknown
        for (let attempt = 0; attempt < 2; attempt++) {
          const readAt = this.now()
          try {
            const rows = await this.read()
            if (!rows.length) throw new Error('ps returned no rows')
            const snapshot = { rows, startedAt: readAt }
            this.lastGood = snapshot
            return snapshot
          } catch (err) { error = err }
        }
        throw error
      })()
      const pending = { startedAt, result }
      this.pending = pending
      try { return await result } finally { if (this.pending === pending) this.pending = undefined }
    } catch (err) {
      // Policy/agent/fresh safety checks always fail closed. The human's explicit
      // Sleep is the sole caller authorized to use this recent fallback.
      if (opts.humanSleep && !opts.fresh && this.lastGood
        && this.now() - this.lastGood.startedAt < HUMAN_SLEEP_SNAPSHOT_MAX_MS) return this.lastGood
      throw err
    }
  }
}

const shared = new ProcessSnapshotReader(async () => {
  // 578: lstart costs nothing here (median 60 ms with or without it, 1,056 rows, load 14) and printed the same value as a
  // `ps -p` read on 400 of 400 processes. 452: TZ=UTC, as every lstart read.
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,pgid=,tpgid=,pcpu=,rss=,etime=,lstart=,comm=', '-ww'], {
    timeout: PROCESS_SNAPSHOT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  })
  const { stdout: commands } = await run('ps', ['-axo', 'pid=,command=', '-ww'], {
    timeout: PROCESS_SNAPSHOT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' },
  })
  return parseProcessSnapshot(stdout, commands)
})
export const readSharedProcessSnapshot = (opts: { fresh?: boolean; humanSleep?: boolean } = {}) => shared.get(opts)
