import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// G2b round 3 (357 pre-release; Kip Z.'s round-2 review, item 3). Claude's `.claude.json.lock` is a folder (proper-lockfile,
// mkdir). Two Workspace processes can run side by side (a source build with its own data folder), and Claude itself takes a
// lock over once it is older than 10 s. Workspace takes over only the stale folder it judged, and lets go only of its own:
// a fresh lock another writer made meanwhile is never removed. In between Workspace's steps this file acts as that writer.

const hooks = vi.hoisted(() => ({
  /** After each stat of a path (Workspace's look at a lock). */
  afterStat: null as null | ((path: string) => void),
}))
const logs = vi.hoisted(() => [] as string[])

vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const mocked = {
    ...real,
    statSync: ((path: Parameters<typeof real.statSync>[0], opts?: Parameters<typeof real.statSync>[1]) => {
      const out = real.statSync(path, opts)
      hooks.afterStat?.(String(path))
      return out
    }) as typeof real.statSync,
    lstatSync: ((path: Parameters<typeof real.lstatSync>[0], opts?: Parameters<typeof real.lstatSync>[1]) => {
      const out = real.lstatSync(path, opts)
      hooks.afterStat?.(String(path))
      return out
    }) as typeof real.lstatSync,
  }
  return { ...mocked, default: mocked }
})
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), isPackaged: false } }))
vi.mock('../logger', () => ({
  getLogger: () => ({
    info: (...a: unknown[]) => { logs.push(`info ${a.join(' ')}`) },
    warn: (...a: unknown[]) => { logs.push(`warn ${a.join(' ')}`) },
    error: () => {},
    debug: () => {},
  }),
}))

import { withConfigLock } from './claude-config-file'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g2b3-lock-'))) // the lock is named by the real folder
const file = () => join(dir, '.claude.json')
const lock = () => `${file()}.lock`
const ino = (path: string) => statSync(path, { bigint: true }).ino
/** A lock left by a run that died: older than Claude's 10 s rule. */
const staleLock = () => {
  mkdirSync(lock())
  utimesSync(lock(), new Date(0), new Date(0))
}
/** Another writer that judged the same stale lock first, as Claude's own rule does (by path): it removes it and holds a
 *  fresh one. */
const competitorTakesOver = () => {
  rmdirSync(lock())
  mkdirSync(lock())
}
/** A second Workspace that found the lock older than 10 s: it moves that folder aside and holds a fresh one. */
const secondWorkspaceTakesOver = () => {
  renameSync(lock(), `${lock()}.theirs-aside`)
  mkdirSync(lock())
  rmSync(`${lock()}.theirs-aside`, { recursive: true })
}
/** Lock folders and their leftovers beside the file. */
const lockNames = () => readdirSync(dir).filter((n) => n.includes('.lock'))

beforeEach(() => {
  for (const n of readdirSync(dir)) rmSync(join(dir, n), { recursive: true, force: true })
  writeFileSync(file(), '{}')
  hooks.afterStat = null
  logs.length = 0
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('Reviewer r2 3: a stale lock is taken over only as Workspace judged it, and released only when it is Workspace\'s own', () => {
  it('Workspace judges the lock stale, then another writer takes it over first: Workspace is busy and the fresh lock stays', () => {
    staleLock()
    let fired = false
    hooks.afterStat = (path) => {
      if (fired || path !== lock()) return
      fired = true
      competitorTakesOver() // right after Workspace's look at its age
    }
    const theirs = () => ino(lock())
    let inside = false
    const outcome = withConfigLock(file(), () => { inside = true; return 'ran' })
    expect(fired).toBe(true)
    expect(outcome).toBe('busy')
    expect(inside).toBe(false)
    expect(existsSync(lock())).toBe(true) // the other writer still holds its lock
    expect(readdirSync(lock())).toEqual([]) // and Workspace left nothing in it
    expect(theirs()).toBe(ino(lock()))
  })

  it('a lock taken over from Workspace while it held it (Workspace paused past 10 s) is not removed at release', () => {
    let theirs: bigint | null = null
    const outcome = withConfigLock(file(), () => {
      secondWorkspaceTakesOver() // as a second Workspace that found this one's lock older than 10 s
      theirs = ino(lock())
      return 'ran'
    })
    expect(outcome).toBe('ran')
    expect(existsSync(lock())).toBe(true)
    expect(ino(lock())).toBe(theirs)
    expect(logs.some((l) => l.startsWith('warn') && l.includes(lock()))).toBe(true)
  })

  it('while Workspace holds the lock, a writer that takes locks over by path (Claude\'s stale rule) cannot remove it', () => {
    let removed = true
    expect(withConfigLock(file(), () => {
      try { rmdirSync(lock()); removed = true } catch { removed = false }
      return 'ran'
    })).toBe('ran')
    expect(removed).toBe(false)
    expect(lockNames()).toEqual([]) // and Workspace let go of its own at the end
  })

  it('a lock a Workspace run left when it died holding it (its token in it, older than 10 s) is taken over; nothing is left', () => {
    staleLock()
    writeFileSync(join(lock(), 'hw-owner-0123456789abcdef'), '4242\n')
    utimesSync(join(lock(), 'hw-owner-0123456789abcdef'), new Date(0), new Date(0))
    utimesSync(lock(), new Date(0), new Date(0))
    expect(withConfigLock(file(), () => 'ran')).toBe('ran')
    expect(lockNames()).toEqual([])
  })

  it('a stale folder holding something that is not Workspace\'s is never taken over', () => {
    staleLock()
    writeFileSync(join(lock(), 'other'), '')
    utimesSync(lock(), new Date(0), new Date(0))
    expect(withConfigLock(file(), () => 'ran')).toBe('busy')
    expect(readdirSync(lock())).toEqual(['other'])
  })

  it('Workspace\'s own lock is released at the end, and a stale one with no competitor is taken over and released', () => {
    expect(withConfigLock(file(), () => 'ran')).toBe('ran')
    expect(lockNames()).toEqual([])
    staleLock()
    expect(withConfigLock(file(), () => 'ran')).toBe('ran')
    expect(lockNames()).toEqual([])
    expect(logs.some((l) => l.startsWith('warn') && l.includes('taken over'))).toBe(true)
  })

  it('a fresh lock is busy, and Workspace adds nothing to it', () => {
    mkdirSync(lock())
    expect(withConfigLock(file(), () => 'ran')).toBe('busy')
    expect(existsSync(lock())).toBe(true)
    expect(readdirSync(lock())).toEqual([])
  })

  it('another Workspace pinning the same stale lock for its takeover: this one yields and leaves its pin', () => {
    staleLock()
    writeFileSync(join(lock(), 'hw-pin-0123456789abcdef'), '') // the other's pin, made just now
    utimesSync(lock(), new Date(0), new Date(0))
    expect(withConfigLock(file(), () => 'ran')).toBe('busy')
    expect(readdirSync(lock())).toEqual(['hw-pin-0123456789abcdef'])
  })

  it('a pin left by a takeover that died (older than 10 s) does not block the lock for ever', () => {
    staleLock()
    const pin = join(lock(), 'hw-pin-0123456789abcdef')
    writeFileSync(pin, '')
    utimesSync(pin, new Date(0), new Date(0))
    utimesSync(lock(), new Date(0), new Date(0))
    expect(withConfigLock(file(), () => 'ran')).toBe('ran')
    expect(lockNames()).toEqual([])
  })
})
