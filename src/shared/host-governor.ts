/**
 * Host governor (startup-priority step 0, founder 2026-09-17: load 92 on 12
 * cores and 13 GB free while using the app): every 30 s the main process
 * samples the machine and names who is eating it. Red refuses new harness /
 * test spawns through the API until the host is back to amber.
 *
 * Pure parts live here (shared with the renderer's Health panel and tests);
 * the sampler is main/services/host-governor.ts.
 */

export type HostLevel = 'green' | 'amber' | 'red'

export type MemPressure = 'normal' | 'warn' | 'critical'

export type HostProcessClass = 'chromium' | 'vitest' | 'tsc' | 'vm' | 'electron' | 'node' | 'agent' | 'other'

export interface HostProcess {
  pid: number
  ppid: number
  cpu: number
  /** Resident set, bytes. */
  rss: number
  /** Seconds since the process started. */
  ageSec: number
  command: string
  /** 381 r3: the executable as `ps` reports it (`comm`), with no argument. Absent when the listing had none. */
  comm?: string
  /** 451 r3: process group and the terminal's foreground group; absent when the listing had none. */
  pgid?: number
  tpgid?: number
  cls: HostProcessClass
  /** The Workspace pane whose shell this process descends from, when it does. */
  owner: { paneId: string; tabId: string; title: string } | null
}

export interface HostSample {
  at: number
  cores: number
  load1: number
  /** Memory the kernel can hand out now: free + inactive + speculative pages
   *  on macOS (`os.freemem()` alone is the free list, ~tens of MB on a busy
   *  Mac, which is not the number that hurts). Bytes. */
  availableMem: number
  totalMem: number
  /** Free bytes on the volume holding the app's data. */
  freeDisk: number | null
  /** Swap in use / its current size, bytes (`sysctl vm.swapusage`); null when unread. macOS grows swap by itself. */
  swapUsed?: number | null
  swapTotal?: number | null
  /** The kernel's own memory-pressure level (`kern.memorystatus_vm_pressure_level`); null when unread. */
  memPressure?: MemPressure | null
  counts: Record<HostProcessClass, number>
  /** Top offenders by CPU, then RSS. */
  top: HostProcess[]
  level: HostLevel
  reasons: string[]
  /** Memory level and reasons: raw legacy reading, overridden by the 629 latched pressure brake. */
  memLevel?: HostLevel
  memReasons?: string[]
  /** Which reads failed this sample (level still computed from the rest). */
  errors: string[]
}

export interface HostGovernorState {
  /** 629: pressure/RAM brake, released after two healthy samples. */
  memoryBrake?: boolean
  sample: HostSample | null
  /** Sticky level: red clears only after HOST_CLEAR_SAMPLES consecutive non-red samples. */
  level: HostLevel
  /** When the current red began; null when not red. */
  redSince: number | null
  /** Harness / test spawns refused during this red. 451: always 0; a heavy spawn is queued on a ticket, never refused. */
  refused: number
  /** 451: memory's own sticky level (`memoryLevelOf`); red clears after HOST_CLEAR_SAMPLES non-red samples. */
  memLevel?: HostLevel
}

export const HOST_SAMPLE_MS = 30_000
/** Consecutive samples under the red thresholds before red clears (no flapping). */
export const HOST_CLEAR_SAMPLES = 2
export const HOST_THRESHOLDS = {
  red: { loadPerCore: 2, availableMem: 500 * 1024 ** 2, freeDisk: 20 * 1024 ** 3 },
  amber: { loadPerCore: 1, availableMem: 1024 ** 3, freeDisk: 40 * 1024 ** 3 },
} as const

/** Commands whose spawn the governor refuses while red: harnesses and test / typecheck runs. */
export const HARNESS_COMMAND = /\b(vitest|playwright|jest|mocha|pytest|cargo\s+test|go\s+test|tsc\b|electron-vite|typing-harness|npm\s+(run\s+)?test|pnpm\s+test|yarn\s+test|dist:founder|electron-builder|founder-build)\b/i

export function classifyCommand(command: string, windowsImage?: string): HostProcessClass {
  const c = command
  if (/Virtualization|VirtualBuddy|\bqemu|\blimactl|\bvfkit|\bUTM\b|com\.apple\.Virtualization/i.test(c)) return 'vm'
  if (/\bvitest\b/i.test(c)) return 'vitest'
  if (/\btsc\b|typescript\/(lib|bin)\/tsc|tsserver/i.test(c)) return 'tsc'
  // 669c C4 r3: Remotion 4's `chrome-headless-shell` (hyphens) is Chromium too (it read `other`, so a render lost its slot).
  if (/chrome-mac|Chromium|Google Chrome|chrome_crashpad|Chrome Helper|headless_shell|chrome-headless-shell|playwright/i.test(c)) return 'chromium'
  if (/Electron|electron\b|Hormesis Workspace\.app/i.test(c)) return 'electron'
  // Windows supplies the executable independently of its arguments. Bash-tool shells
  // mention .claude/shell-snapshots in argv even when they are only running git.
  const agent = windowsImage === undefined
    ? /\bclaude\b|\bcodex\b/i.test(c) && !/node_modules/.test(c)
    : /^(claude|codex)(\.exe)?$/i.test(windowsImage)
  if (agent) return 'agent'
  if (/\bnode\b|\bbun\b|\bdeno\b/i.test(c)) return 'node'
  return 'other'
}

export function emptyCounts(): Record<HostProcessClass, number> {
  return { chromium: 0, vitest: 0, tsc: 0, vm: 0, electron: 0, node: 0, agent: 0, other: 0 }
}

export function levelOf(s: Pick<HostSample, 'cores' | 'load1' | 'availableMem' | 'freeDisk'>): { level: HostLevel; reasons: string[] } {
  const reasons: string[] = []
  let level: HostLevel = 'green'
  const bump = (l: HostLevel, why: string) => { reasons.push(why); if (l === 'red' || level === 'green') level = l }
  const t = HOST_THRESHOLDS
  if (s.load1 > t.red.loadPerCore * s.cores) bump('red', `load ${s.load1.toFixed(0)} on ${s.cores} cores (red above ${t.red.loadPerCore * s.cores})`)
  else if (s.load1 > t.amber.loadPerCore * s.cores) bump('amber', `load ${s.load1.toFixed(0)} on ${s.cores} cores`)
  if (s.availableMem < t.red.availableMem) bump('red', `${mb(s.availableMem)} MB of RAM available (red below ${mb(t.red.availableMem)} MB)`)
  else if (s.availableMem < t.amber.availableMem) bump('amber', `${mb(s.availableMem)} MB of RAM available`)
  if (s.freeDisk !== null) {
    if (s.freeDisk < t.red.freeDisk) bump('red', `${gb(s.freeDisk)} GB free on disk (red below ${gb(t.red.freeDisk)} GB)`)
    else if (s.freeDisk < t.amber.freeDisk) bump('amber', `${gb(s.freeDisk)} GB free on disk`)
  }
  return { level, reasons }
}

const mb = (n: number) => Math.round(n / 1024 ** 2)
const gb = (n: number) => Math.round(n / 1024 ** 3)

/**
 * 451 (PM ruling A + Q3, 21 Oct): MEMORY on its own scale, for the heavy budget and the live-agent budget.
 * `levelOf` above is the host's alarm and never read swap; that morning the Mac ran at 95 % swap with load 158 from
 * processes waiting on memory, and the alarm saw 7 GB "available".
 *
 * r4 (PM ruling 1, 22 Oct, after release309's delivery soak): red needs BOTH swap above 85 % AND under 2 GB of RAM
 * available. Swap alone is amber: macOS frees swap lazily, this Mac sits at 94 % for days, and red on swap alone held
 * every message wake of an asleep agent (soak scenario D, "the r1 pane never went idle after wake (state queued)").
 * This legacy scale is now only the fallback when kernel pressure is unavailable (629).
 * With kernel pressure, the pressure/RAM brake below drives sleeping and heavy admission.
 */
export const MEMORY_THRESHOLDS = {
  red: { swapShare: 0.85, availableMem: 2 * 1024 ** 3 },
  amber: { swapShare: 0.7, availableMem: 2 * 1024 ** 3 },
} as const

/** 629: swap occupancy is historical; only current kernel pressure engages the brake. */
type BrakeReading = { availableMem?: number; totalMem?: number; memPressure?: MemPressure | null; swapUsed?: number | null; swapTotal?: number | null }
export function memoryBrakeRecovering(m: BrakeReading): boolean {
  if (m.memPressure === 'critical') return false
  return m.memPressure === 'normal' || (Number.isFinite(m.availableMem) && m.availableMem! >= memoryBrakeFloor(m, true))
}
function memoryBrakeFloor(m: BrakeReading, recovery = false): number {
  // A higher recovery threshold prevents warn-pressure RAM oscillations from reopening admission.
  return m.totalMem != null && Number.isFinite(m.totalMem) && m.totalMem > 0
    ? m.totalMem * (recovery ? 0.20 : 0.15)
    : (recovery ? 3 : 2) * 1024 ** 3
}
export function memoryBrakeActive(m: BrakeReading, previous = false, recoverySamples = 0): boolean {
  if (m.memPressure === 'critical') return true
  if (memoryBrakeRecovering(m) && recoverySamples >= HOST_CLEAR_SAMPLES) return false
  return previous || (m.memPressure === 'warn' && m.availableMem != null && m.availableMem < memoryBrakeFloor(m))
}

export function memoryLevelOf(m: BrakeReading & { availableMem: number }): { level: HostLevel; reasons: string[] } {
  if (m.memPressure != null) {
    const ram = `${(m.availableMem / 1024 ** 3).toFixed(1)} GB of RAM available`
    if (m.memPressure === 'critical') return { level: 'red', reasons: ['kernel memory pressure critical'] }
    if (memoryBrakeActive(m)) return { level: 'red', reasons: [`kernel memory pressure warn with ${ram} (below ${(memoryBrakeFloor(m) / 1024 ** 3).toFixed(1)} GB)`] }
    return { level: m.memPressure === 'warn' ? 'amber' : 'green', reasons: m.memPressure === 'warn' ? ['kernel memory pressure warn; available RAM is healthy'] : [] }
  }
  const t = MEMORY_THRESHOLDS
  const share = m.swapUsed != null && m.swapTotal ? m.swapUsed / m.swapTotal : null
  const swap = share === null ? null : `swap ${Math.round(share * 100)} % of ${gb(m.swapTotal!)} GB in use`
  const ram = `${(m.availableMem / 1024 ** 3).toFixed(1)} GB of RAM available`
  if (share !== null && share > t.red.swapShare && m.availableMem < t.red.availableMem) {
    return { level: 'red', reasons: [`${swap} and ${ram} (red: swap above ${Math.round(t.red.swapShare * 100)} % with RAM under ${gb(t.red.availableMem)} GB)`] }
  }
  const reasons: string[] = []
  if (share !== null && share > t.amber.swapShare) reasons.push(swap!)
  if (m.availableMem < t.amber.availableMem) reasons.push(ram)
  return { level: reasons.length ? 'amber' : 'green', reasons }
}

/** Sticky level transitions: red clears after HOST_CLEAR_SAMPLES consecutive non-red samples. */
export function nextLevel(prev: HostLevel, sampleLevel: HostLevel, nonRedStreak: number): HostLevel {
  if (sampleLevel === 'red') return 'red'
  if (prev === 'red' && nonRedStreak < HOST_CLEAR_SAMPLES) return 'red'
  return sampleLevel
}

/** Parse `ps -axo pid=,ppid=,pcpu=,rss=,etime=,command=` (no header). */
export function parsePs(text: string): Array<Omit<HostProcess, 'cls' | 'owner'>> {
  const out: Array<Omit<HostProcess, 'cls' | 'owner'>> = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), rss: Number(m[4]) * 1024, ageSec: parseEtime(m[5]), command: m[6].trim() })
  }
  return out
}

/** `[[dd-]hh:]mm:ss` → seconds. */
export function parseEtime(s: string): number {
  const [days, rest] = s.includes('-') ? s.split('-') : ['0', s]
  const parts = rest.split(':').map(Number)
  while (parts.length < 3) parts.unshift(0)
  return Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]
}

export function formatAge(sec: number): string {
  if (sec < 90) return `${Math.round(sec)}s`
  if (sec < 5400) return `${Math.round(sec / 60)}m`
  if (sec < 172800) return `${Math.round(sec / 3600)}h`
  return `${Math.round(sec / 86400)}d`
}

/** The executable's own name plus a short tail of its arguments: a macOS
 *  bundle path with spaces ("…/Hormesis Workspace Helper (Renderer).app/…")
 *  keeps its readable basename, and `node …/vitest run src/x` keeps what it
 *  ran. */
export function shortCommand(command: string, max = 56): string {
  const flagAt = command.search(/ --?[a-zA-Z]/)
  const exe = (flagAt > 0 ? command.slice(0, flagAt) : command).trim()
  const args = flagAt > 0 ? command.slice(flagAt).trim() : ''
  const parts = exe.split(' ')
  // `node /x/node_modules/.bin/vitest run src/a` → "node vitest run src/a"; a bundle path → its last segment.
  // Interpreter + script: keep the interpreter's and the script's basenames, and the script's own args as typed.
  const named = parts.length > 1 && /(^|\/)(node|bun|deno|python3?|sh|zsh|bash|electron)$/i.test(parts[0])
    ? [parts[0].split('/').pop()!, parts[1].split('/').pop()!, ...parts.slice(2)].join(' ')
    : exe.split('/').pop() || exe
  return `${named}${args ? ' ' + args : ''}`.slice(0, max)
}

/** What a public build shows when the executable is unknown or its name cannot be trusted. */
export const UNNAMED_PROGRAM = 'a program'
const BUNDLE_EXECUTABLE = '.app/Contents/MacOS/'

/**
 * 381 r3: the program's name for the public build, from the EXECUTABLE alone (`ps`'s `comm`) — never from the
 * command line, whose arguments can name a project, a file or a URL. An executable inside `X.app/Contents/MacOS/`
 * is "X" (a bundle's name can hold spaces); any other is its file name. A `comm` that is missing, or that holds a
 * space outside a bundle (a process title such as "postgres: alice secretdb", a folder with a space), is not
 * guessed at: it reads "a program".
 */
export function programName(comm: string | undefined | null, max = 40): string {
  const c = (comm ?? '').trim().replace(/^-/, '') // a login shell is "-zsh"
  if (!c) return UNNAMED_PROGRAM
  const at = c.lastIndexOf(BUNDLE_EXECUTABLE)
  const name = at >= 0 ? c.slice(0, at).split('/').pop()! : /\s/.test(c) ? '' : c.split('/').pop()!
  return /^[\p{L}\p{N}][\p{L}\p{N} ._()+&'-]*$/u.test(name) ? name.slice(0, max) : UNNAMED_PROGRAM
}

/** One line per offender: process, owner pane, age. */
/** Where a process comes from: the pane whose shell it descends from, Workspace itself, or outside Workspace. */
export function offenderWhere(p: Pick<HostProcess, 'owner' | 'command'>): string {
  return p.owner ? `pane “${p.owner.title}”` : /Hormesis Workspace/.test(p.command) ? 'Workspace itself' : 'outside Workspace'
}

export function describeOffender(p: HostProcess): string {
  const owner = offenderWhere(p)
  return `${p.cls} · ${shortCommand(p.command)} · pid ${p.pid} · ${p.cpu.toFixed(0)}% CPU · ${Math.round(p.rss / 1024 ** 2)} MB · ${formatAge(p.ageSec)} · ${owner}`
}

/** Sort by CPU then RSS, take `n`. */
export function topOffenders(procs: HostProcess[], n = 5): HostProcess[] {
  return [...procs].sort((a, b) => b.cpu - a.cpu || b.rss - a.rss).slice(0, n)
}

/** Resolve each process to the Workspace pane whose PTY shell it descends from. */
export function attachOwners<T extends { pid: number; ppid: number }>(procs: T[], shells: Map<number, { paneId: string; tabId: string; title: string }>): Array<T & { owner: HostProcess['owner'] }> {
  const parent = new Map<number, number>()
  for (const p of procs) parent.set(p.pid, p.ppid)
  return procs.map((p) => {
    let pid: number | undefined = p.pid
    for (let hops = 0; hops < 16 && pid !== undefined && pid > 1; hops++) {
      const owner = shells.get(pid)
      if (owner) return { ...p, owner }
      pid = parent.get(pid)
    }
    return { ...p, owner: null }
  })
}
