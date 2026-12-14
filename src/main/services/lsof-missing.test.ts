import { beforeEach, describe, expect, it } from 'vitest'
import { isLsofNotInstalled, lsofHealthErrors, lsofKnownMissing, LSOF_MISSING_MESSAGE, noteLsofFailure, resetLsofMissingForTests } from './lsof-missing'

/** What node's execFile hands the callback when the binary is not on PATH. */
const enoent = (name = 'lsof'): NodeJS.ErrnoException =>
  Object.assign(new Error(`spawn ${name} ENOENT`), { code: 'ENOENT', syscall: `spawn ${name}`, path: name, errno: -2 })

function sink() {
  const lines: string[] = []
  return { lines, warn: (m: string) => { lines.push(m) } }
}

beforeEach(() => resetLsofMissingForTests())

describe('isLsofNotInstalled', () => {
  it('is true for ENOENT on lsof on Linux', () => {
    expect(isLsofNotInstalled(enoent(), 'linux')).toBe(true)
  })

  it('is false for other binaries, other errors, timeouts and non-errors', () => {
    expect(isLsofNotInstalled(enoent('ps'), 'linux')).toBe(false)
    expect(isLsofNotInstalled(Object.assign(new Error('lsof failed'), { code: 1 }), 'linux')).toBe(false)
    expect(isLsofNotInstalled(Object.assign(new Error('timed out'), { code: null, killed: true }), 'linux')).toBe(false)
    expect(isLsofNotInstalled(Object.assign(new Error('lsof: permission denied'), { code: 'EACCES' }), 'linux')).toBe(false)
    expect(isLsofNotInstalled(null, 'linux')).toBe(false)
    expect(isLsofNotInstalled('spawn lsof ENOENT', 'linux')).toBe(false)
  })

  it('leaves macOS and Windows behaviour alone: never classified there', () => {
    expect(isLsofNotInstalled(enoent(), 'darwin')).toBe(false)
    expect(isLsofNotInstalled(enoent(), 'win32')).toBe(false)
  })
})

describe('noteLsofFailure', () => {
  it('remembers a missing lsof and logs once, naming the package, with no distribution-specific command', () => {
    const log = sink()
    expect(lsofKnownMissing()).toBe(false)
    expect(noteLsofFailure(enoent(), log, 'linux')).toBe(true)
    expect(noteLsofFailure(enoent(), log, 'linux')).toBe(true)
    expect(noteLsofFailure(enoent(), log, 'linux')).toBe(true)
    expect(lsofKnownMissing()).toBe(true)
    expect(log.lines).toEqual([LSOF_MISSING_MESSAGE])
    expect(LSOF_MISSING_MESSAGE).toMatch(/install the lsof package/)
    expect(LSOF_MISSING_MESSAGE).not.toMatch(/apt|dnf|pacman|emerge|zypper|brew|sudo/i)
  })

  it('does not remember or log anything for other failures or other platforms', () => {
    const log = sink()
    expect(noteLsofFailure(Object.assign(new Error('boom'), { code: 1 }), log, 'linux')).toBe(false)
    expect(noteLsofFailure(enoent(), log, 'darwin')).toBe(false)
    expect(lsofKnownMissing()).toBe(false)
    expect(log.lines).toEqual([])
  })

  it('a log sink that throws never breaks the caller', () => {
    expect(noteLsofFailure(enoent(), { warn: () => { throw new Error('disk full') } }, 'linux')).toBe(true)
    expect(lsofKnownMissing()).toBe(true)
  })

  it('feeds the health report: no entry until lsof is seen missing, then the plain message', () => {
    expect(lsofHealthErrors()).toEqual([])
    noteLsofFailure(enoent(), sink(), 'linux')
    expect(lsofHealthErrors()).toEqual([LSOF_MISSING_MESSAGE])
  })
})
