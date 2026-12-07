import { readWinProcessTable, type WinProcess } from './win-process-table'
import { getPerformancePrefsSync } from './settings'
import { readSharedProcessSnapshot, type SnapshotRow } from './process-snapshot'
import { executableName } from './process-program'
/**
 * Host governor — the sampler behind shared/host-governor.ts.
 *
 * Every 30 s: load, available RAM, free disk, one `ps` (the same listing the
 * archive policy reads), classified and resolved to the Workspace pane each
 * process descends from. Red (load > 2×cores, RAM < 500 MB, disk < 20 GB):
 * one `[governor]` log line, one line in the Orchestrator inbox, a red toast,
 * an immediate Health evaluation (the `host-load` finding is the Needs-you
 * item). Nothing here kills a process: it names them.
 *
 * 451 (PM ruling A, 21 Oct): `admit()` no longer refuses anything. It says what
 * a spawn costs (`spawnKind`) and the heavy-slot broker queues it on a ticket.
 * Memory has its own sticky level (`memoryLevelOf`: swap share and RAM), read
 * every sample: at red the live-agent budget sleeps idle agents (memory-budget.ts)
 * and the broker grants nothing.
 */
import { execFile } from 'child_process'
import { appendFile, readFile, statfs } from 'fs/promises'
import { realpathSync } from 'fs'
import os from 'os'
import { app } from 'electron'
import {
  HOST_SAMPLE_MS, attachOwners, classifyCommand, describeOffender, emptyCounts, levelOf, memoryBrakeActive, memoryBrakeRecovering, memoryLevelOf, nextLevel, parseEtime, parsePs, topOffenders,
  type HostGovernorState, type HostLevel, type HostProcess, type HostSample,
} from '../../shared/host-governor'
import { MEMORY_RESERVE, spawnKind, type HeavyKind } from '../../shared/heavy-slots'
import { INITIAL_ADMISSION, agentAdmissionHolds, describeHolds, heavyAdmissionHolds, nextAdmission, type AdmissionState } from '../../shared/memory-admission'
import { parseMemSysctl } from '../../shared/host-bar'
import { createJetsamWatch } from './jetsam-watch'
import { normalize } from './lane-copy/plan'
import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { orchestratorInboxPath } from './orchestrator-inbox'
import { ptyManager } from './pty-manager'
import { pushToast } from './toast'
import { FEATURES } from '../../shared/feature-flags'

const logger = getLogger('governor')

/**
 * A release candidate tree: nothing running inside one is ever refused or
 * throttled.
 *
 * `(/private)?` is not belt-and-braces, it is the bug the agent found in r1
 * (REVIEW-janitor.md §3): on macOS `/tmp` is a symlink to `/private/tmp`, so
 * `cd /tmp/hormesis-founder-177-… && npm run dist:founder` names the SAME
 * tree by a different spelling — and r1 refused it at amber and red. A 503 at
 * spawn means the release build simply does not start.
 */
const CANDIDATE_TREE = /^(\/private)?\/tmp\/hormesis-founder-[^/]+(\/|$)/

/**
 * The cwd as the filesystem sees it. `cwd` arrives from a request body, so it
 * carries whatever spelling the caller typed: a symlinked prefix, `..`, a
 * trailing slash. `realpathSync` resolves all three; a path that does not
 * exist yet (or that we may not stat) falls back to the raw string, which the
 * `(/private)?` alternation still covers for the common case.
 */
export function resolveCwd(cwd: string): string {
  try { return realpathSync(cwd) } catch { /* not on disk yet, or not ours to stat */ }
  // r3, the agent §2: the fallback used to hand the raw string straight to the regex, so a path
  // that does not exist and escapes through `..`
  // (`/private/tmp/hormesis-founder-177-x/../hw-lane-1`) matched the prefix and was ADMITTED.
  // `normalize` folds `.`, `..` and the `/tmp` spelling lexically — the same guard that closed the
  // r2 bug, now on this path too.
  return normalize(cwd)
}

export interface HostGovernorDeps {
  now: () => number
  /** The process listing: `ps` text (`parsePs`), or rows already parsed, which can carry `comm` (381 r3). */
  ps: () => Promise<string | Array<Omit<HostProcess, 'cls' | 'owner'>>>
  vmStat: () => Promise<string>
  /** 201: `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level` (macOS); absent elsewhere. */
  memStats?: () => Promise<string>
  /** 597: independent read so an unavailable kernel level cannot discard pressure/swap. */
  kernelMemLevel?: () => Promise<string>
  /**
   * The text of `/proc/meminfo`; wired on Linux only (absent elsewhere, which keeps macOS and Windows as they were).
   * Its presence is the Linux branch of the sample: `MemAvailable` replaces `os.freemem()` (which on Linux is
   * `MemFree` and ignores reclaimable page cache), and swap is `SwapTotal - SwapFree` of `SwapTotal`. Throws when unreadable.
   */
  memInfo?: () => Promise<string>
  memoryFloorPercent?: () => number | undefined
  freeDisk: () => Promise<number | null>
  loadavg: () => number
  cores: () => number
  totalMem: () => number
  freeMem: () => number
  /** pid of every live PTY shell → its pane. */
  shells: () => Map<number, { paneId: string; tabId: string; title: string }>
  /** Reactions on a red transition (and its clear). */
  onRed: (sample: HostSample, state: HostGovernorState) => void
  onClear: (sample: HostSample, state: HostGovernorState) => void
  /** Amber (BRIEF-janitor.md item 3): reap before the host reaches red. */
  onAmber?: (sample: HostSample, state: HostGovernorState) => void
  /**
   * Every sample, with the FULL process listing — `HostSample.top` keeps five,
   * and the heavy-slot broker has to see all of them to know which grants are
   * still alive. Pushed, never pulled: this file imports nothing from the
   * broker, the same direction the janitor has.
   */
  onProcs?: (procs: HostProcess[], host: HostMemoryReading) => void
  /** 451: every sample, memory's sticky level: red sleeps idle agents batch by batch until amber (memory-budget.ts). */
  onMemory?: (level: HostLevel, sample: HostSample, state: HostGovernorState) => void
  /** 642: the newest Jetsam report's time (jetsam-watch.ts); absent off macOS. Throws when the folder is unreadable. */
  lastJetsamAt?: () => Promise<number | null>
  /** 642: every sample, the admission gate after it (and the one before), for the agent-start hold. */
  onAdmission?: (next: AdmissionState, prev: AdmissionState) => void
}

/** What the heavy-slot broker reads from each sample (451: swap and memory's sticky level beside RAM and disk). */
export interface HostMemoryReading {
  memoryBrake?: boolean
  memPressure?: HostSample['memPressure']
  memoryFloorPercent?: number
  totalMem: number
  availableMem: number
  freeDisk: number | null
  swapUsed: number | null
  swapTotal: number | null
  /** 678: bytes the compressor occupies; null when unread. */
  compressedMem?: number | null
  memLevel: HostLevel
  /** 642: the memory admission gate as of this sample (shared/memory-admission.ts). */
  admission?: AdmissionState
}

const run = (cmd: string, args: string[]): Promise<string> => new Promise((res, rej) => {
  execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (err, stdout) => (err ? rej(err) : res(stdout)))
})

/** macOS: free + inactive + speculative pages; elsewhere `os.freemem()`. */
export function availableMemFromVmStat(text: string, fallback: number): number {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 0)
  if (!page) return fallback
  const pages = (name: string) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0)
  return (pages('free') + pages('inactive') + pages('speculative')) * page
}

/** 678: bytes the compressor occupies (vm_stat "Pages occupied by compressor"); null when the line or page size is missing. */
export function compressedMemFromVmStat(text: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 0)
  const pages = /Pages occupied by compressor:\s+(\d+)/.exec(text)?.[1]
  return page && pages !== undefined ? Number(pages) * page : null
}

/**
 * Linux: `/proc/meminfo` → MemAvailable and swap, in bytes (the file prints kB). A field that is not there is null,
 * never 0. `SwapTotal: 0` is a machine with no swap: 0 used of 0, not an error. SwapFree above SwapTotal (two reads
 * of a moving counter) never reports negative use.
 */
export function parseMemInfo(text: string): { availableMem: number | null; swapUsed: number | null; swapTotal: number | null } {
  const kb = (name: string): number | null => {
    const v = new RegExp(`^${name}:\\s+(\\d+)\\s*kB\\s*$`, 'm').exec(text)?.[1]
    return v === undefined ? null : Number(v) * 1024
  }
  const total = kb('SwapTotal')
  const free = kb('SwapFree')
  return {
    availableMem: kb('MemAvailable'),
    swapTotal: total !== null && free !== null ? total : null,
    swapUsed: total !== null && free !== null ? Math.max(0, total - free) : null,
  }
}

export class HostGovernor {
  private state: HostGovernorState = { sample: null, level: 'green', redSince: null, refused: 0, memLevel: 'green' }
  private nonRedStreak = 0
  private memNonRedStreak = 0
  private memoryRecoveryStreak = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private sampling: Promise<HostSample> | null = null
  /** 642: the memory admission gate, advanced once per sample. */
  private gate: AdmissionState = INITIAL_ADMISSION
  /** 669: the RAM headroom the last admission line was judged on (warn admits at ≥ 8 GB). */
  private lastAdmissionRam?: { ramHeadroom: number | null }

  constructor(private deps: HostGovernorDeps) {}

  current(): HostGovernorState { return this.state }
  /** 642: the memory admission gate as of the last sample. */
  admission(): AdmissionState { return this.gate }
  level(): HostLevel { return this.state.level }

  start(intervalMs = HOST_SAMPLE_MS): void {
    if (this.timer) return
    void this.sample().catch((err) => logger.warn(`sample failed: ${err}`))
    this.timer = setInterval(() => void this.sample().catch((err) => logger.warn(`sample failed: ${err}`)), intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /**
   * What does this command cost the heavy budget?
   *
   * 451 (PM ruling A): never a refusal. Before, harness / test / build commands
   * were refused (503) from amber up, and an agent read "refused" as "the run
   * failed". Now a heavy command is a ticket of its kind (`spawnKind`): the
   * spawn route takes it from the heavy-slot broker and, when it is queued,
   * creates the pane with its command held and answers 202.
   *
   * A run inside a `hormesis-founder-*` tree is the release itself (the agent,
   * INBOX 10:58): a `release` ticket, which is never queued. A release build
   * that cannot start, or is stopped halfway, leaves a signed bundle in an
   * unknown state — the machine being busy is the cheaper problem.
   */
  admit(command: string | undefined | null, opts: { cwd?: string | null } = {}): { ok: true; kind?: HeavyKind } {
    const inCandidate = !!opts.cwd && CANDIDATE_TREE.test(resolveCwd(opts.cwd))
    const kind = spawnKind(command, inCandidate)
    return kind ? { ok: true, kind } : { ok: true }
  }

  async sample(): Promise<HostSample> {
    if (this.sampling) return this.sampling
    this.sampling = this.readSample().finally(() => { this.sampling = null })
    return this.sampling
  }

  private async readSample(): Promise<HostSample> {
    const d = this.deps
    const errors: string[] = []
    const at = d.now()
    const cores = Math.max(1, d.cores())
    const load1 = d.loadavg()
    const totalMem = d.totalMem()
    let availableMem = d.freeMem()
    // 678: the same vm_stat text also says what the compressor holds (named when heavy admission is held).
    let compressedMem: number | null = null
    try { const vm = await d.vmStat(); availableMem = availableMemFromVmStat(vm, availableMem); compressedMem = compressedMemFromVmStat(vm) } catch (err) { errors.push(`vm_stat: ${msg(err)}`) }
    // The kernel includes reclaimable memory that vm_stat's three page lists miss.
    // Read anew each sample; unsupported/invalid readings keep the existing fallback.
    if (d.kernelMemLevel) try {
      const text = (await d.kernelMemLevel()).trim()
      const percent = /^\d+$/.test(text) ? Number(text) : NaN
      if (Number.isFinite(percent) && percent <= 100 && Number.isFinite(totalMem) && totalMem > 0) {
        availableMem = totalMem * percent / 100
      }
    } catch (err) { errors.push(`memorystatus_level: ${msg(err)}`) }
    let freeDisk: number | null = null
    try { freeDisk = await d.freeDisk() } catch (err) { errors.push(`statfs: ${msg(err)}`) }
    let mem: ReturnType<typeof parseMemSysctl> = { swapUsed: null, swapTotal: null, memPressure: null }
    if (d.memStats) try { mem = parseMemSysctl(await d.memStats()) } catch (err) { errors.push(`sysctl: ${msg(err)}`) }
    // Linux (own branch): MemAvailable and swap from /proc/meminfo. The compressor and kernel pressure level are macOS
    // signals with no Linux equivalent and stay null. Unreadable, or no MemAvailable (kernel before 3.14): keep `freeMem`.
    if (d.memInfo) try {
      const info = parseMemInfo(await d.memInfo())
      if (info.availableMem !== null) availableMem = info.availableMem
      else errors.push('meminfo: MemAvailable missing')
      mem = { swapUsed: info.swapUsed, swapTotal: info.swapTotal, memPressure: null }
    } catch (err) { errors.push(`meminfo: ${msg(err)}`) }
    // What the memory gates may read. macOS grows swap on demand, so the thresholds written for it (swap share, swap
    // free counted as headroom) mean "real pressure" there. A Linux swap is a fixed size: a small partition or zram sits
    // full on a healthy machine, and free zram is RAM, not headroom. On Linux swap is reported in the sample and gates
    // nothing; available RAM alone decides.
    const gateMem = d.memInfo ? { ...mem, swapUsed: null, swapTotal: null } : mem
    // 642: a Jetsam report that cannot be read keeps the newest one already seen (`nextAdmission` never moves it back).
    let lastJetsamAt: number | null = null
    let jetsamReadOk = false
    if (d.lastJetsamAt) try { lastJetsamAt = await d.lastJetsamAt(); jetsamReadOk = true } catch (err) { errors.push(`jetsam watch: ${msg(err)}`) }
    const gatePrev = this.gate
    // 681: available RAM lets "warn with healthy RAM" close the recovery window (stale swap keeps warn up for hours),
    // only on a sample whose Jetsam read fully succeeded (r2).
    this.gate = nextAdmission(gatePrev, { now: at, pressure: mem.memPressure, lastJetsamAt, availableMem, jetsamReadOk })
    const recovering = this.gate.recovering
    let procs: HostProcess[] | null = null
    let counts = emptyCounts()
    try {
      const shells = d.shells()
      const listing = await d.ps()
      procs = attachOwners(typeof listing === 'string' ? parsePs(listing) : listing, shells).map((p) => ({ ...p, cls: classifyCommand(p.command, process.platform === 'win32' ? p.comm : undefined) }))
      for (const p of procs) counts[p.cls]++
    } catch (err) {
      // `ps` itself stalls on an overloaded host (that is when it matters):
      // keep the previous sample's process picture and say so.
      errors.push(`ps: ${msg(err)}`)
      const prev = this.state.sample
      if (prev) counts = prev.counts
    }
    // 629: kernel pressure plus available RAM; retain the legacy fallback when pressure is unreadable.
    const memRaw = memoryLevelOf({ ...gateMem, availableMem, totalMem })
    this.memNonRedStreak = memRaw.level === 'red' ? 0 : this.memNonRedStreak + 1
    this.memoryRecoveryStreak = memoryBrakeRecovering({ ...gateMem, availableMem, totalMem }) ? this.memoryRecoveryStreak + 1 : 0
    const memoryBrake = memoryBrakeActive({ ...gateMem, availableMem, totalMem }, this.state.memoryBrake, this.memoryRecoveryStreak)
    // 642: the recovery window is memory red too: idle agents keep sleeping and background wakes keep waiting until it
    // closes, instead of flapping open on warn samples (nine times between 10:50 and 11:34Z on 14 Nov).
    const memLevel = memoryBrake || recovering ? 'red' : nextLevel(this.state.memoryBrake ? memRaw.level : this.state.memLevel ?? 'green', memRaw.level, this.memNonRedStreak)
    this.state.memoryBrake = memoryBrake
    if (procs) {
      try { d.onProcs?.(procs, { availableMem, totalMem, freeDisk, swapUsed: gateMem.swapUsed, swapTotal: gateMem.swapTotal, compressedMem, memPressure: mem.memPressure, memoryFloorPercent: d.memoryFloorPercent?.(), memLevel, memoryBrake, admission: this.gate }) } catch (err) { errors.push(`slots: ${msg(err)}`) }
    }
    this.noteAdmission(gatePrev, this.gate, availableMem)
    const { level, reasons } = levelOf({ cores, load1, availableMem, freeDisk })
    const top = procs ? topOffenders(procs, 5) : this.state.sample?.top ?? []
    const recoveryLine = recovering ? describeHolds(agentAdmissionHolds(this.gate).filter((h) => h.signal === 'recovery-window')) : null
    const sample: HostSample = { at, cores, load1, availableMem, totalMem, freeDisk, ...mem, counts, top, level, reasons,
      memLevel: memoryBrake || recovering ? 'red' : memRaw.level,
      memReasons: [
        ...memRaw.reasons,
        ...(memoryBrake ? ['memory pressure brake: waiting for two samples of normal pressure or healthy available RAM'] : []),
        ...(recoveryLine ? [recoveryLine] : []),
      ], errors }
    this.apply(sample, memLevel)
    return sample
  }

  /** 642: one log line when heavy grants or agent starts close or open, naming the signal; then the host's reaction. */
  private noteAdmission(prev: AdmissionState, next: AdmissionState, availableMem?: number): void {
    // 669: at warn the kernel gate reads RAM headroom (this sample's available RAM less the reserve; the broker also
    // subtracts what running runs were promised, so heavy.status can still hold a ticket this line calls open).
    const ram = { ramHeadroom: availableMem !== undefined && Number.isFinite(availableMem) && availableMem > 0 ? availableMem - MEMORY_RESERVE : null }
    const prevRam = this.lastAdmissionRam ?? ram
    this.lastAdmissionRam = ram
    const was = { heavy: describeHolds(heavyAdmissionHolds(prev, undefined, prevRam)), agent: describeHolds(agentAdmissionHolds(prev)) }
    const now = { heavy: describeHolds(heavyAdmissionHolds(next, undefined, ram)), agent: describeHolds(agentAdmissionHolds(next)) }
    for (const who of ['heavy', 'agent'] as const) {
      const what = who === 'heavy' ? 'heavy grants' : 'agent-requested agent starts'
      if (now[who] && !was[who]) logger.warn(`admission closed for ${what}: ${now[who]}`)
      else if (!now[who] && was[who]) logger.info(`admission open for ${what} (was: ${was[who]})`)
    }
    try { this.deps.onAdmission?.(next, prev) } catch (err) { logger.warn(`admission reaction failed: ${msg(err)}`) }
  }

  private apply(sample: HostSample, memLevel: HostLevel): void {
    const prev = this.state.level
    const prevMem = this.state.memLevel ?? 'green'
    this.nonRedStreak = sample.level === 'red' ? 0 : this.nonRedStreak + 1
    const level = nextLevel(prev, sample.level, this.nonRedStreak)
    this.state = { ...this.state, sample, level, redSince: level === 'red' ? this.state.redSince ?? sample.at : null, refused: 0, memLevel }
    if (memLevel === 'red' && prevMem !== 'red') logger.warn(`memory RED: ${sample.memReasons?.join('; ')} | idle agents sleep and heavy runs queue until amber`)
    else if (memLevel !== 'red' && prevMem === 'red') logger.info(`memory clear → ${memLevel}: ${sample.memReasons?.join('; ') || 'within limits'}`)
    try { this.deps.onMemory?.(memLevel, sample, this.state) } catch (err) { logger.warn(`memory reaction failed: ${msg(err)}`) }
    if (level === 'red' && prev !== 'red') {
      logger.warn(`RED: ${sample.reasons.join('; ')} | ${describeCounts(sample)} | top: ${sample.top.map(describeOffender).join(' || ')}`)
      this.deps.onRed(sample, this.state)
    } else if (level !== 'red' && prev === 'red') {
      logger.info(`clear → ${level}: ${sample.reasons.join('; ') || 'within limits'} (red for ${Math.round((sample.at - (this.state.sample?.at ?? sample.at)) / 1000)}s)`)
      this.deps.onClear(sample, this.state)
    } else if (level === 'red') {
      logger.warn(`still red: ${sample.reasons.join('; ')} | ${describeCounts(sample)}${sample.errors.length ? ` | reads failed: ${sample.errors.join('; ')}` : ''}`)
    }
    if (level === 'amber' && prev !== 'amber') {
      logger.info(`amber: ${sample.reasons.join('; ')} | ${describeCounts(sample)}`)
      this.deps.onAmber?.(sample, this.state)
    }
  }
}

/** What winHostProcesses remembers of a pid between samples: its creation time (a reused pid is another process) and
 *  its CPU time then. */
export type WinCpuSeen = Map<number, { createdAt: number | null; cpuMs: number; at: number }>

/**
 * Windows: the shared table → HostProcess rows. `ps` pcpu has no CIM counterpart, so CPU % is the CPU time used since
 * the previous sample over the wall time between them (100 = one core, as in ps); a pid seen for the first time, or
 * reborn under the same number, gets its lifetime average. rss = working set; age from the creation time.
 */
export function winHostProcesses(table: WinProcess[], now: number, seen: WinCpuSeen): { procs: Array<Omit<HostProcess, 'cls' | 'owner'>>; seen: WinCpuSeen } {
  const next: WinCpuSeen = new Map()
  const procs = table.map((p) => {
    const ageMs = p.createdAt != null ? Math.max(0, now - p.createdAt) : 0
    const before = seen.get(p.pid)
    let cpu = 0
    if (p.cpuMs != null) {
      next.set(p.pid, { createdAt: p.createdAt, cpuMs: p.cpuMs, at: now })
      if (before && before.createdAt === p.createdAt && now > before.at) cpu = (Math.max(0, p.cpuMs - before.cpuMs) / (now - before.at)) * 100
      else if (ageMs > 0) cpu = (p.cpuMs / ageMs) * 100
    }
    return { pid: p.pid, ppid: p.ppid, cpu, rss: p.workingSet ?? 0, ageSec: ageMs / 1000, command: p.commandLine ?? p.name, comm: p.name }
  })
  return { procs, seen: next }
}

function winProcsReader(): HostGovernorDeps['ps'] {
  let seen: WinCpuSeen = new Map()
  return async () => {
    const table = await readWinProcessTable()
    if (!table) throw new Error('Windows process table unavailable')
    const out = winHostProcesses(table.rows, table.takenAt, seen)
    seen = out.seen
    return out.procs
  }
}

export const describeCounts = (s: HostSample): string =>
  `chromium=${s.counts.chromium} vitest=${s.counts.vitest} tsc=${s.counts.tsc} vm=${s.counts.vm} node=${s.counts.node} agents=${s.counts.agent}`

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err))

// ── Live wiring ────────────────────────────────────────────────────────────

/** The snapshot as the governor's rows: each keeps its executable (`comm`) and no argument. */
export function hostProcessRows(rows: SnapshotRow[], platform: NodeJS.Platform = process.platform) {
  return rows.map(p => ({ pid: p.pid, ppid: p.ppid, pgid: p.pgid, tpgid: p.tpgid, cpu: p.cpu, rss: p.rss * 1024, ageSec: parseEtime(p.elapsed), command: p.command.trim(), comm: executableName(p, platform) }))
}

let governor: HostGovernor | null = null

export function hostGovernor(): HostGovernor {
  if (governor) return governor
  governor = new HostGovernor({
    now: () => Date.now(),
    // 381 r3: the same single read as before, kept as rows so each process keeps its executable (`comm`).
    // 451 r3: pgid/tpgid ride along, so the heavy-slot broker can tell a pane's idle prompt from a running command.
    ps: process.platform === 'win32' ? winProcsReader() : async () => hostProcessRows((await readSharedProcessSnapshot()).rows),
    vmStat: () => (process.platform === 'darwin' ? run('vm_stat', []) : Promise.resolve('')),
    memStats: () => (process.platform === 'darwin' ? run('sysctl', ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level']) : Promise.resolve('')),
    memoryFloorPercent: () => getPerformancePrefsSync().heavyMemoryFloorPercent,
    kernelMemLevel: () => (process.platform === 'darwin' ? run('sysctl', ['-n', 'kern.memorystatus_level']) : Promise.resolve('')),
    ...(process.platform === 'linux' ? { memInfo: () => readFile('/proc/meminfo', 'utf8') } : {}),
    ...(process.platform === 'darwin' ? { lastJetsamAt: () => jetsam.latest() } : {}),
    // 642: agent-requested agent starts wait while the gate holds them (pty-manager reads memory-budget's hold); when it
    // opens, the waiters are tried at once.
    onAdmission: (next, prev) => { void applyAgentAdmission(next, prev) },
    freeDisk: async () => { const s = await statfs(app.getPath('userData')); return Number(s.bavail) * Number(s.bsize) },
    loadavg: () => os.loadavg()[0],
    cores: () => os.cpus().length || os.availableParallelism?.() || 1,
    totalMem: () => os.totalmem(),
    freeMem: () => os.freemem(),
    shells: () => {
      const out = new Map<number, { paneId: string; tabId: string; title: string }>()
      for (const p of [...tabStore.listActiveAgentPanes(), ...tabStore.listLiveShellPanes()]) {
        const pid = ptyManager.getSessionRuntime?.(p.sessionId)?.pid
        if (pid) out.set(pid, { paneId: p.paneId, tabId: p.tabId, title: ('displayName' in p && p.displayName) || p.title || p.paneId })
      }
      return out
    },
    onRed: (sample) => {
      const lines = sample.top.map(describeOffender)
      // Alarms are the founder's tool (FEATURES.founderTools); the governor still acts either way.
      if (FEATURES.founderTools) pushToast({
        severity: 'error', title: `⛔ Host overloaded: ${sample.reasons[0]}`,
        detail: `Top: ${lines.slice(0, 3).join(' · ')}. Heavy runs queue for the heavy slot. Health → host load has the list.`, ttlMs: 0,
      })
      const inbox = orchestratorInboxPath()
      if (inbox) {
        const stamp = new Date(sample.at).toTimeString().slice(0, 5)
        void appendFile(inbox, `\n## ${stamp} Host governor → Orchestrator: RED — ${sample.reasons.join('; ')} · ${describeCounts(sample)}. Top 5: ${lines.join(' || ')}. Heavy runs queue for the heavy slot by memory headroom.\n`).catch((err) => logger.warn(`inbox line failed: ${msg(err)}`))
      }
      void import('./workspace-health').then((m) => m.workspaceHealth().evaluate()).catch(() => undefined)
      // Founder 20 Sep: red must ACT, not only name the offenders. Idle agents sleep (their pane and conversation stay,
      // they resume on a click) until RAM is back under the line — the founder's machine sat at 88 live agents, 145 of
      // them idle over a day, with swap full, while this handler only printed a list.
      void import('./tab-store').then((m) => m.tabStore.enforceLiveAgentBudget()).catch((err) => logger.warn(`budget enforcement failed: ${msg(err)}`))
      void import('./pane-archive-host').then((m) => m.runArchivePass('memory')).catch(() => undefined)
      // …and the same for disk: 361 lane copies and 97 % full while this printed "RED — 14 GB free" for hours.
      // At red the janitor also SAYS what it took, because the founder was watching the number and nothing moved.
      void reap('red', sample)
    },
    // Amber: reap before the host is on fire, quietly — one log line, no toast.
    onAmber: () => { void reap('amber', null) },
    // The heavy-slot budget's only source of ground truth (BRIEF-host-budget.md):
    // a slot is held while its process is in this listing, and reclaimed when it
    // is not. Attribution is the role; liveness is the process (the agent, 20:34).
    onProcs: (procs, host) => {
      void import('./heavy-slots').then((m) => m.heavySlots().feedSample(procs, host)).catch(() => undefined)
    },
    // 451 E: the live-agent budget scales with memory. Each red sample sets a target one batch below the live count
    // and runs the budget sweep (single-flight; every hard keep held); leaving red clears it and lets waiters start.
    onMemory: (level) => { void applyMemoryBudget(level) },
    onClear: (sample) => {
      if (FEATURES.founderTools) pushToast({ severity: 'info', title: `Host back to ${sample.level}`, detail: sample.reasons.join('; ') || 'load, RAM and disk within limits', ttlMs: 10_000 })
      void import('./workspace-health').then((m) => m.workspaceHealth().evaluate()).catch(() => undefined)
    },
  })
  return governor
}

let memoryRedWas = false
const jetsam = createJetsamWatch()

/** 642: set the agent-start hold from the gate; nudge the waiters when it opens. Never throws. */
async function applyAgentAdmission(next: AdmissionState, prev: AdmissionState): Promise<void> {
  try {
    const holds = agentAdmissionHolds(next)
    const was = agentAdmissionHolds(prev).length > 0
    const [mb, pty] = await Promise.all([import('./memory-budget'), import('./pty-manager')])
    mb.setAgentAdmissionHold(holds)
    if (!holds.length && was) pty.ptyManager.nudgeBudgetWaiters()
  } catch (err) {
    logger.warn(`agent admission failed: ${msg(err)}`)
  }
}

/** 451 E: one governor sample's reaction to memory (see `onMemory`). Never throws. Exported for its test (640 r2). */
export async function applyMemoryBudget(level: HostLevel): Promise<void> {
  try {
    const [mb, pty] = await Promise.all([import('./memory-budget'), import('./pty-manager')])
    if (level === 'red') {
      memoryRedWas = true
      const { tabStore: store } = await import('./tab-store')
      // 640 r2 (review r1): agents stopped at a limit or a sign-in prompt hold no slot, so the live count below never sees
      // them, but their processes hold memory: they go first, parked with their waiting messages held (tab-store).
      const parked = store.parkStoppedAgents?.() ?? []
      if (parked.some((p) => p.parked)) logger.info(`[memory] red: parked ${parked.filter((p) => p.parked).length} stopped agent(s), ${parked.reduce((n, p) => n + (p.parked ? p.held : 0), 0)} message(s) held`)
      const live = pty.ptyManager.getSuspensionCounts().liveAgents
      mb.setMemoryBudgetTarget(mb.memoryBudgetTarget(level, live))
      await store.enforceLiveAgentBudget()
    } else if (memoryRedWas) {
      memoryRedWas = false
      mb.setMemoryBudgetTarget(null)
      pty.ptyManager.nudgeBudgetWaiters()
    }
  } catch (err) {
    logger.warn(`memory budget at ${level} failed: ${msg(err)}`)
  }
}

/**
 * The governor's disk arm. It PUSHES work into the janitor and reads nothing
 * back from it beyond the summary; the janitor imports nothing from here (the
 * dependency direction agent-sleep-memory settled).
 *
 * A pass only ever deletes what the retention policy marked `delete`: never a
 * candidate tree (those are reported for the integrator), never an
 * unregistered path, and never a process — so this cannot interrupt a release
 * build, whatever the host is doing.
 */
async function reap(level: 'amber' | 'red', sample: HostSample | null): Promise<void> {
  try {
    const m = await import('./scratch-gc/host')
    const result = await m.runJanitorPass(`governor:${level}`)
    if (level !== 'red' || result.deleted === 0) return
    const newestLast = result.paths.slice(-5)
    // The headline number is the volume's REAL delta, not the sum of `du` figures (r3): a "freed
    // 3 GB" that is actually 3 GB is the difference between the founder trusting this and not.
    // It carries an explicit estimate marker only when both disk reads failed.
    if (FEATURES.founderTools) pushToast({ severity: 'info', title: `Janitor freed ${m.describeFreed(result.freed)}`, detail: `${result.summary}. Newest last: ${newestLast.join(' · ')}`, ttlMs: 20_000 })
    const inbox = orchestratorInboxPath()
    if (inbox && sample) {
      const stamp = new Date(sample.at).toTimeString().slice(0, 5)
      await appendFile(inbox, `\n## ${stamp} Host janitor → Orchestrator: RED — reaped ${result.deleted} registered path${result.deleted === 1 ? '' : 's'}, ${result.summary}. Newest last: ${newestLast.join(' · ')}. Candidate trees and unregistered paths were not touched.\n`).catch((err) => logger.warn(`inbox line failed: ${msg(err)}`))
    }
  } catch (err) {
    logger.warn(`janitor pass at ${level} failed: ${msg(err)}`)
  }
}

export function startHostGovernor(): void {
  // The archive policy asks "is RAM tight?" through this (it must not import the governor: that would drag Electron and
  // the database into every module that evaluates a pane).
  void import('./pane-archive-host').then((m) => m.setHostPressureSource(() => hostGovernor().level() !== 'green')).catch(() => undefined)
  hostGovernor().start()
}
export function stopHostGovernor(): void { governor?.stop() }
