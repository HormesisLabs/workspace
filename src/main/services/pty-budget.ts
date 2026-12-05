/**
 * The PTY budget: how many pseudo-terminals the kernel will hand out.
 *
 * macOS caps ptys at `kern.tty.ptmx_max` (511 by default). A workspace holding
 * ~246 agent panes, each with a PTY, plus every other terminal on the machine,
 * ran out: new spawns failed with `posix_spawnp failed` or sat `starting`
 * forever (D27). This module reads the cap once, classifies usage against it,
 * and turns exhaustion into one clear error instead of a silent hang.
 *
 * `used` counts the kernel ptys THIS process holds open — its /dev/ptmx fds —
 * not its PTY sessions. node-pty 1.1.0 leaked one ptmx fd per spawn (see
 * scripts/patch-node-pty.mjs), so live HW held 480 ptmx for 216 sessions and
 * a session count said 216/511 while the kernel was out. The fd count is the
 * truth whether or not the leak is patched. Other apps' terminals are still
 * invisible here, so a spawn that fails on exhaustion is reported with the
 * same error and triggers the pressure pass.
 */
import { execFileSync } from 'child_process'
import { fstatSync, readFileSync, readdirSync, readlinkSync, statSync } from 'fs'

/** At this fraction of the cap the oldest eligible idle panes are archived. */
export const PTY_HIGH_WATER = 0.8
/** A budget pass archives down to this fraction, so one pass buys headroom
 *  instead of re-triggering on the next spawn. */
export const PTY_TARGET_RATIO = 0.7

export type PtyBudgetLevel = 'ok' | 'high' | 'full'

export interface PtyUsage {
  used: number
  /** null when the cap could not be read (the guard is then disabled). */
  max: number | null
  level: PtyBudgetLevel
}

export class OutOfTerminalsError extends Error {
  readonly code = 'OUT_OF_TERMINALS'
  constructor(
    readonly used: number,
    readonly max: number | null,
    /** What holds the terminals (tier 3's explanation), when known. */
    readonly holding?: string,
  ) {
    super(outOfTerminalsMessage(used, max, holding))
    this.name = 'OutOfTerminalsError'
  }
}

export function outOfTerminalsMessage(used: number, max: number | null, holding?: string): string {
  return `Out of terminals: ${used}/${max ?? '?'}, archive idle panes${holding ? `. ${holding}` : ''}`
}

/** Read the kernel's PTY cap. Never throws; null means unknown. */
export function readPtyMax(
  platform: NodeJS.Platform = process.platform,
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', timeout: 2000 }),
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): number | null {
  try {
    const raw =
      platform === 'darwin'
        ? run('/usr/sbin/sysctl', ['-n', 'kern.tty.ptmx_max'])
        : platform === 'linux'
          ? readFile('/proc/sys/kernel/pty/max')
          : ''
    const n = parseInt(raw.trim(), 10)
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

export function ptyBudgetLevel(used: number, max: number | null): PtyBudgetLevel {
  if (!max) return 'ok'
  if (used >= max) return 'full'
  if (used >= Math.ceil(max * PTY_HIGH_WATER)) return 'high'
  return 'ok'
}

/** Major device number of a macOS rdev (major:8 | minor:24). */
const darwinMajor = (rdev: number) => (rdev >>> 24) & 0xff

/**
 * How many kernel ptys this process holds open, or null when it cannot tell.
 * macOS: every open fd whose character device shares /dev/ptmx's major (a pty
 * master) — measured identical to `lsof` on 1.1.0 with and without the leak.
 * Linux: fds linking to /dev/ptmx or /dev/pts/ptmx. In-process, no subprocess;
 * one fstat per open fd.
 */
export function countPtmxFds(
  platform: NodeJS.Platform = process.platform,
  fs: { readdir: (p: string) => string[]; fstat: (fd: number) => { isCharacterDevice(): boolean; rdev: number }; stat: (p: string) => { rdev: number }; readlink: (p: string) => string } = {
    readdir: (p) => readdirSync(p),
    fstat: (fd) => fstatSync(fd),
    stat: (p) => statSync(p),
    readlink: (p) => readlinkSync(p),
  },
): number | null {
  try {
    if (platform === 'darwin') {
      const major = darwinMajor(fs.stat('/dev/ptmx').rdev)
      let n = 0
      for (const entry of fs.readdir('/dev/fd')) {
        const fd = Number(entry)
        if (!Number.isInteger(fd)) continue
        try {
          const s = fs.fstat(fd)
          if (s.isCharacterDevice() && darwinMajor(s.rdev) === major) n++
        } catch {
          /* closed between readdir and fstat (the readdir's own fd) */
        }
      }
      return n
    }
    if (platform === 'linux') {
      let n = 0
      for (const entry of fs.readdir('/proc/self/fd')) {
        try {
          const target = fs.readlink(`/proc/self/fd/${entry}`)
          if (target === '/dev/ptmx' || target === '/dev/pts/ptmx') n++
        } catch {
          /* raced with a close */
        }
      }
      return n
    }
    return null
  } catch {
    return null
  }
}

/** PTYs to release to get back under the target ratio. 0 below high water. */
export function ptysToRelease(used: number, max: number | null): number {
  if (!max || ptyBudgetLevel(used, max) === 'ok') return 0
  return Math.max(0, used - Math.floor(max * PTY_TARGET_RATIO))
}

/** Would one more spawn exceed the cap? */
export function spawnWouldExceed(used: number, max: number | null): boolean {
  return !!max && used + 1 > max
}

/** A spawn error that means the kernel is out of ptys, not a bad shell path. */
export function isPtyExhaustionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /posix_spawnp failed|forkpty|openpty|out of pty|no more ptys|ENXIO|EAGAIN.*pty|Device not configured/i.test(msg)
}
