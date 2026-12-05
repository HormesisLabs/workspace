import { execFile } from 'child_process'
import { promisify } from 'util'
import { getLogger } from './logger'
import { cutStaleParents } from './win-native-table-ntqsi'
import { createNativeTableSource, type NativeTableHealth, type NativeTableSourceOptions } from './win-native-table'
import { powershellExe } from './win-tool-paths'

/** Periodic consumers share an x64 Windows worker snapshot or PowerShell CIM fallback.
 * Missing self, empty data and read errors are unknown. Identity callers can require a
 * snapshot started after their observation. The 549 adapter preserves its throwing API. */
export interface WinProcess {
  pid: number
  /** The recorded parent. 0 when that pid now belongs to a process born AFTER this one: Windows never reparents an
   *  orphan, so its ParentProcessId can name an unrelated process that reused a dead parent's pid (seen live:
   *  `csrss.exe → WUDFHost.exe`). Walking such a link would hang strangers under a pane's shell. */
  ppid: number
  /** Image name with its extension, e.g. `claude.exe`. */
  name: string
  /** Null for processes we may not read (system, other users, protected). */
  commandLine: string | null
  executablePath: string | null
  /** Creation time, epoch ms; null when the table did not say. */
  createdAt: number | null
  /** Working set, bytes; null when unread. */
  workingSet: number | null
  /** Kernel + user CPU time since start, ms; null when unread. */
  cpuMs: number | null
}

/** Short keys keep ~550 rows small. Epoch ms and CPU ms are computed in PowerShell, so no date format crosses over
 *  (5.1 and 7 serialize DateTime differently). `@(…)` makes a one-row answer an array too. */
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$rows = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{',
  '  p = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name; c = $_.CommandLine; e = $_.ExecutablePath',
  '  t = if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { $null }',
  '  w = $_.WorkingSetSize',
  '  u = if ($null -ne $_.KernelModeTime) { [int64](($_.KernelModeTime + $_.UserModeTime) / 10000) } else { $null }',
  '} })',
  'ConvertTo-Json -InputObject $rows -Compress',
].join('\n')

/** -EncodedCommand: no argv quoting between Node and PowerShell to get wrong. */
export const WIN_PROCESS_TABLE_ARGS = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')]

/** One table serves a sweep: periodic readers can ask within seconds of each other. The default
 *  `maxAgeMs` of a read. */
export const TTL_MS = 5_000
/** The window while the native source answers (a read costs ~10 ms, so 1 s asks are cheap). PowerShell keeps `TTL_MS`. */
export const NATIVE_TTL_MS = 2_000
/** The listing took 2.9 s on a loaded host; a hung CIM provider must still end. */
export const TIMEOUT_MS = 20_000

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/**
 * Pure: the script's JSON → rows, or null when it is not a usable table. Rows without a numeric pid are dropped;
 * a table left with none is null. Stale parent links are cut (see `WinProcess.ppid`) when both creation times are
 * known; with either unknown the link is kept.
 */
export function parseWinProcessTable(stdout: string): WinProcess[] | null {
  const text = stdout.replace(/^﻿/, '').trim()
  if (!text) return null
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return null }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : []
  const rows: WinProcess[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const pid = num(r.p)
    if (pid === null) continue
    rows.push({
      pid,
      ppid: num(r.pp) ?? 0,
      name: str(r.n) ?? '',
      commandLine: str(r.c),
      executablePath: str(r.e),
      createdAt: num(r.t),
      workingSet: num(r.w),
      cpuMs: num(r.u),
    })
  }
  if (rows.length === 0) return null
  return cutStaleParents(rows)
}

/** One read of the table. `takenAt` is when the read STARTED (epoch ms): every row is at least that new, so a caller
 *  comparing it against an event may trust it. The cache is shared, so "now" would overstate it by seconds. */
export interface WinProcessTable {
  rows: WinProcess[]
  takenAt: number
}

export interface WinTableReadOptions {
  /** Reuse the cached table only while it is younger than this; otherwise read (or join the read in progress).
   *  Default `TTL_MS`; the readiness probe asks for 1 s. The age runs from when the cached read FINISHED, as the ps
   *  memos do, so a slow read is never followed at once by another. */
  maxAgeMs?: number
  /** Only a read STARTED at or after this time (epoch ms) answers (perf plan C14: an account move's boundary check must
   *  not see a task that ended a moment ago as running). Joins such a read in progress; one started earlier is waited
   *  out, then a new one starts. `maxAgeMs` is ignored. */
  startedAfter?: number
}

export type WinTableRunner = () => Promise<string>

export type WinTableSourceName = 'native' | 'powershell'

/** Who reads the rows (perf plan B1). The reader in front of it (cache, single-flight, the incomplete check,
 *  the slow-read log) is the same for every source. Null or a throw is a failed read. */
export interface WinTableSource {
  /** Who answers the next read: the logs name it, and the native source gets the shorter TTL. */
  name(): WinTableSourceName
  read(): Promise<WinProcess[] | null>
  /** Counters since the last call, for the periodic stats line. */
  takeStats?(): { cmdlineMisses: number }
}

/** The PowerShell CIM source: today's runner and parser. */
export function powershellSource(run: WinTableRunner = runPowerShell): WinTableSource {
  return { name: () => 'powershell', read: async () => parseWinProcessTable(await run()) }
}

export interface WinProcessTableOptions {
  /** The PowerShell runner (tests). Ignored when `source` is given. */
  run?: WinTableRunner
  source?: WinTableSource
  now?: () => number
  /** Default: `NATIVE_TTL_MS` while the native source answers, else `TTL_MS`. */
  ttlMs?: number
  /** A table that does not list this pid is incomplete. Default: this process. */
  selfPid?: number
  /** Where a slow read (over `SLOW_READ_MS`) is reported. Default: the app log (main.log), scope `win-process-table`.
   *  Not console: main-process console output never reaches main.log on an installed build. */
  log?: (line: string) => void
  /** Where the periodic stats line goes. Default: the app log, info. */
  info?: (line: string) => void
}

/** A read slower than this is logged with its duration, so a bad hour is visible after the fact. */
export const SLOW_READ_MS = 2_000
/** How often the stats line (`reads=N p50/p95/max`) is written: by the first read that lands after it is due. */
export const STATS_EVERY_MS = 10 * 60_000

const exec = promisify(execFile)
async function runPowerShell(): Promise<string> {
  const { stdout } = await exec(powershellExe(), WIN_PROCESS_TABLE_ARGS, { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true })
  return stdout
}

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0

export interface WinProcessTableReader {
  read(o?: WinTableReadOptions): Promise<WinProcessTable | null>
}

/** A cached, single-flight reader. Never rejects: any failure is null. Failures are cached for the same window, so a
 *  broken CIM provider costs one PowerShell per window, not one per caller. A failure does not throw away the last table
 *  that landed: a caller whose `maxAgeMs` that table still meets gets it (one failed 1 s read while the input gate waits
 *  must not turn the 5 s sweeps into "cannot tell"); a caller asking for newer gets null. A read in progress is joined
 *  by every caller that finds the cache too old, whatever age each asked for: no newer table can exist before it lands. */
export function createWinProcessTable(opts: WinProcessTableOptions = {}): WinProcessTableReader {
  const source = opts.source ?? powershellSource(opts.run)
  // Through Date each call (not a captured Date.now), so fake timers move it.
  const now = opts.now ?? (() => Date.now())
  const ttlOf = (): number => opts.ttlMs ?? (source.name() === 'native' ? NATIVE_TTL_MS : TTL_MS)
  const self = opts.selfPid ?? process.pid
  const log = opts.log ?? ((line: string) => getLogger('win-process-table').warn(line))
  const info = opts.info ?? ((line: string) => getLogger('win-process-table').info(line))
  // `cached`: the last read's outcome, a failure included (it sets the retry rate). `good`: the last table that landed.
  let cached: { at: number; startedAt: number; value: WinProcessTable | null } | null = null
  let good: { at: number; value: WinProcessTable } | null = null
  let inFlight: Promise<WinProcessTable | null> | null = null
  let inFlightStartedAt = 0
  // The stats window: each read's duration, its failures, and which sources answered.
  let stats = { since: now(), ms: [] as number[], failed: 0, sources: new Set<WinTableSourceName>() }
  const report = (t: number): void => {
    if (t - stats.since < STATS_EVERY_MS || stats.ms.length === 0) return
    const sorted = [...stats.ms].sort((a, b) => a - b)
    const misses = source.takeStats?.().cmdlineMisses
    info(`reads=${sorted.length} p50/p95/max=${percentile(sorted, 0.5)}/${percentile(sorted, 0.95)}/${sorted[sorted.length - 1]} ms, failed=${stats.failed}${misses === undefined ? '' : `, cmdline misses=${misses}`}, source=${[...stats.sources].join('+')}`)
    stats = { since: t, ms: [], failed: 0, sources: new Set() }
  }
  const take = async (): Promise<WinProcessTable | null> => {
    const takenAt = now()
    const name = source.name()
    let rows: WinProcess[] | null = null
    let failure = ''
    try {
      rows = await source.read()
      if (!rows) failure = 'unparseable'
      else if (!rows.some((r) => r.pid === self)) { rows = null; failure = 'incomplete' }
    } catch (err) {
      // execFile's message repeats the whole command line: drop the ~4 KB encoded script, keep one short line.
      failure = (err instanceof Error ? err.message : String(err)).split(WIN_PROCESS_TABLE_ARGS[3]).join('…').split('\n')[0].slice(0, 200)
    }
    const t = now()
    const ms = t - takenAt
    if (ms > SLOW_READ_MS) log(`slow read: ${ms} ms, ${rows ? `${rows.length} rows` : `failed: ${failure}`}, source=${name}`)
    stats.ms.push(ms)
    stats.sources.add(name)
    if (!rows) stats.failed++
    report(t)
    return rows ? { rows, takenAt } : null
  }
  const startRead = (): Promise<WinProcessTable | null> => {
    const startedAt = now()
    const p = take().then((value) => {
      cached = { at: now(), startedAt, value }
      if (value) good = { at: cached.at, value }
      return value
    }).finally(() => { if (inFlight === p) inFlight = null })
    inFlight = p
    inFlightStartedAt = startedAt
    return p
  }
  const readStartedAfter = (after: number): Promise<WinProcessTable | null> => {
    if (cached && cached.startedAt >= after) return Promise.resolve(cached.value)
    if (!inFlight) return startRead()
    if (inFlightStartedAt >= after) return inFlight
    // A read that started before the ask cannot answer it, and two reads never run at once: wait it out.
    return inFlight.then(() => readStartedAfter(after))
  }
  return {
    read(o = {}) {
      const t = now()
      if (o.startedAfter !== undefined) return readStartedAfter(o.startedAfter)
      const ttl = ttlOf()
      const maxAge = o.maxAgeMs ?? ttl
      // A cached failure holds the window like a table (the retry rate); the last good table serves whoever it satisfies.
      if (cached && t - cached.at < maxAge) return Promise.resolve(cached.value ?? (good && t - good.at < maxAge ? good.value : null))
      return inFlight ?? startRead()
    },

  }
}

/** The app's source: native with PowerShell behind it, or PowerShell alone under `HW_PROCESS_TABLE=powershell`. Chosen
 *  at the first read, and logged once on Windows. `native` overrides the native source's options (tests). */
export function appWinTableSource(env: NodeJS.ProcessEnv = process.env, native: Partial<NativeTableSourceOptions> = {}): WinTableSource & { health(): NativeTableHealth } {
  const ps = native.fallback ?? powershellSource()
  let chosen: (WinTableSource & { health?: () => NativeTableHealth }) | null = null
  const pick = (): WinTableSource & { health?: () => NativeTableHealth } => {
    if (chosen) return chosen
    const forced = env.HW_PROCESS_TABLE === 'powershell'
    chosen = forced ? ps : createNativeTableSource({ log: (line) => getLogger('win-process-table').warn(line), ...native, fallback: ps })
    if (process.platform === 'win32') getLogger('win-process-table').info(`source=${chosen.name()}${forced ? ' (HW_PROCESS_TABLE=powershell)' : ''}`)
    return chosen
  }
  return {
    name: () => pick().name(),
    read: () => pick().read(),
    takeStats: () => pick().takeStats?.() ?? { cmdlineMisses: 0 },
    health: () => pick().health?.() ?? { source: 'powershell', failuresLastHour: 0, reason: 'HW_PROCESS_TABLE=powershell' },
  }
}

const sharedSource = appWinTableSource()
const shared = createWinProcessTable({ source: sharedSource })

/** The shared Windows table (null = unknown). Call it only on win32. */
export function readWinProcessTable(opts?: WinTableReadOptions): Promise<WinProcessTable | null> {
  return process.platform === 'win32' ? shared.read(opts) : Promise.resolve(null)
}
