import { describe, it, expect } from 'vitest'
import { countPtmxFds, isPtyExhaustionError, outOfTerminalsMessage, ptyBudgetLevel, ptysToRelease, readPtyMax, spawnWouldExceed } from './pty-budget'

describe('readPtyMax', () => {
  it('reads kern.tty.ptmx_max on macOS via sysctl, once per call', () => {
    const calls: string[][] = []
    expect(readPtyMax('darwin', (cmd, args) => { calls.push([cmd, ...args]); return '511\n' })).toBe(511)
    expect(calls).toEqual([['/usr/sbin/sysctl', '-n', 'kern.tty.ptmx_max']])
  })

  it('reads /proc on linux and returns null when unknown or unreadable', () => {
    expect(readPtyMax('linux', () => '', () => '4096\n')).toBe(4096)
    expect(readPtyMax('win32')).toBeNull()
    expect(readPtyMax('darwin', () => { throw new Error('no sysctl') })).toBeNull()
    expect(readPtyMax('darwin', () => 'garbage')).toBeNull()
  })
})

describe('levels', () => {
  it('ok below 80%, high from 80%, full at the cap; no cap = ok', () => {
    expect(ptyBudgetLevel(408, 511)).toBe('ok')
    expect(ptyBudgetLevel(409, 511)).toBe('high')
    expect(ptyBudgetLevel(511, 511)).toBe('full')
    expect(ptyBudgetLevel(9999, null)).toBe('ok')
  })

  it('releases down to 70% once high, nothing below high water', () => {
    expect(ptysToRelease(400, 511)).toBe(0)
    expect(ptysToRelease(420, 511)).toBe(420 - 357)
    expect(ptysToRelease(420, null)).toBe(0)
  })

  it('refuses only the spawn that would exceed the cap', () => {
    expect(spawnWouldExceed(510, 511)).toBe(false)
    expect(spawnWouldExceed(511, 511)).toBe(true)
    expect(spawnWouldExceed(10_000, null)).toBe(false)
  })
})

describe('messages', () => {
  it('is the clear out-of-terminals message, with what holds them when known', () => {
    expect(outOfTerminalsMessage(511, 511)).toBe('Out of terminals: 511/511, archive idle panes')
    expect(outOfTerminalsMessage(511, 511, 'Holding terminals: 3 monitors or loops')).toBe('Out of terminals: 511/511, archive idle panes. Holding terminals: 3 monitors or loops')
  })

  it('classifies kernel pty exhaustion errors', () => {
    expect(isPtyExhaustionError(new Error('posix_spawnp failed.'))).toBe(true)
    expect(isPtyExhaustionError(new Error('forkpty(3) failed.'))).toBe(true)
    expect(isPtyExhaustionError(new Error('ENOENT: no such file'))).toBe(false)
  })
})

describe('countPtmxFds', () => {
  const ptmx = { rdev: (15 << 24) | 0 }
  const fakeDarwin = (fds: Record<string, { char: boolean; rdev: number } | 'closed'>) => ({
    readdir: () => Object.keys(fds),
    fstat: (fd: number) => {
      const f = fds[String(fd)]
      if (!f || f === 'closed') throw new Error('EBADF')
      return { isCharacterDevice: () => f.char, rdev: f.rdev }
    },
    stat: () => ptmx,
    readlink: () => '',
  })

  it('macOS: counts fds on the ptmx major (pty masters), skips others and fds closed mid-scan', () => {
    expect(countPtmxFds('darwin', fakeDarwin({
      '0': { char: true, rdev: 16 << 24 }, // a tty slave
      '3': { char: true, rdev: (15 << 24) | 7 },
      '4': { char: true, rdev: (15 << 24) | 9 },
      '5': { char: false, rdev: 15 << 24 },
      '6': 'closed',
    }))).toBe(2)
  })

  it('linux: counts fds linking to /dev/ptmx; unknown platforms and failures are null', () => {
    const links: Record<string, string> = { '3': '/dev/ptmx', '4': '/dev/pts/ptmx', '5': '/dev/null' }
    expect(countPtmxFds('linux', { readdir: () => Object.keys(links), fstat: () => { throw new Error() }, stat: () => ptmx, readlink: (p) => links[p.split('/').pop()!] })).toBe(2)
    expect(countPtmxFds('win32')).toBeNull()
    expect(countPtmxFds('darwin', { ...fakeDarwin({}), stat: () => { throw new Error('no /dev/ptmx') } })).toBeNull()
  })
})
