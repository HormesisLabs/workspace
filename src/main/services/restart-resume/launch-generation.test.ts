import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { beginLaunchGeneration, readLaunchGeneration, stampLaunchGeneration, MAX_ACTIVE_TURNS } from './launch-generation'

/** Counts the heartbeat's disk flushes (R3-F9); the real fsync still runs. */
const { flushes, countingFs } = vi.hoisted(() => {
  const flushes = { count: 0 }
  const countingFs = async (importOriginal: () => Promise<typeof import('fs')>) => {
    const fs = await importOriginal()
    const fsyncSync = (fd: number) => { flushes.count++; fs.fsyncSync(fd) }
    return { ...fs, fsyncSync, default: { ...fs, fsyncSync } }
  }
  return { flushes, countingFs }
})
vi.mock('fs', countingFs)
vi.mock('node:fs', countingFs)

const BOOT = Date.parse('2026-09-28T16:01:00+03:00')
const path = () => join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-generation-'))), 'launch.json')

describe('252 durable launch generation', () => {
  it('advances with no scan, panes, transcript or auto setting; a new process reads that boundary', () => {
    const p = path(), log = vi.fn()
    expect(beginLaunchGeneration(p, BOOT, log)).toBeNull() // first upgrade, fail closed
    expect(beginLaunchGeneration(p, BOOT + 60_000, log)).toBe(BOOT)
    expect(beginLaunchGeneration(p, BOOT + 240_000, log)).toBe(BOOT + 60_000)
    expect(JSON.parse(readFileSync(p, 'utf8'))).toEqual({ version: 2, bootAt: BOOT + 240_000, lastAliveAt: BOOT + 240_000, activeTurns: [] })
  })

  it.each(['broken', '{}', '{"version":2,"bootAt":42}', '{"version":1,"bootAt":"42"}', '{"version":1,"bootAt":-1}'])('corrupt or unsupported state is manual-only for this launch: %s', contents => {
    const p = path()
    writeFileSync(p, contents)
    expect(beginLaunchGeneration(p, BOOT, vi.fn())).toBeNull()
    expect(beginLaunchGeneration(p, BOOT + 60_000, vi.fn())).toBe(BOOT)
  })

  it('clock regression never moves the consumption boundary backwards', () => {
    const p = path()
    beginLaunchGeneration(p, BOOT, vi.fn())
    expect(beginLaunchGeneration(p, BOOT - 60_000, vi.fn())).toBeNull()
    expect(beginLaunchGeneration(p, BOOT, vi.fn())).toBeNull()
    expect(beginLaunchGeneration(p, BOOT + 60_000, vi.fn())).toBe(BOOT)
  })

  it('a failed durable write cannot authorize automatic input', () => {
    const p = path(), log = vi.fn()
    beginLaunchGeneration(p, BOOT, log)
    mkdirSync(`${p}.${process.pid}.tmp`) // cannot open for writing, even as root
    expect(beginLaunchGeneration(p, BOOT + 60_000, log)).toBeNull()
    expect(log).toHaveBeenCalledWith('launch generation could not be saved; automatic continue disabled')
  })
})


it('r2 legacy boot-only state is manual-only; heartbeat state advances monotonically', () => {
  const p = path(), log = vi.fn()
  writeFileSync(p, JSON.stringify({ version: 1, bootAt: BOOT - 60_000 }))
  expect(beginLaunchGeneration(p, BOOT, log)).toBeNull()
  expect(stampLaunchGeneration(p, BOOT, BOOT + 30_000, [], log)).toBe(true)
  expect(stampLaunchGeneration(p, BOOT, BOOT + 20_000, [], log)).toBe(false)
  expect(readLaunchGeneration(p)?.lastAliveAt).toBe(BOOT + 30_000)
  expect(beginLaunchGeneration(p, BOOT + 25_000, log)).toBeNull()
  expect(readLaunchGeneration(p)?.bootAt).toBe(BOOT + 30_000)
})

it('r2 rejects malformed or future last-alive evidence and old-generation exception entries', () => {
  const p = path()
  for (const extra of [
    { lastAliveAt: BOOT - 1, activeTurns: [] },
    { lastAliveAt: null, activeTurns: [] },
    { lastAliveAt: BOOT, activeTurns: [{ kind: 'graph', paneId: 'p', conversationId: null, cutAt: BOOT }] },
    { lastAliveAt: BOOT, activeTurns: [{ kind: 'tool', paneId: 'p', conversationId: 'c', cutAt: BOOT - 1 }] },
    { lastAliveAt: BOOT, activeTurns: [{ kind: 'tool', paneId: 'p', conversationId: 'c', cutAt: BOOT + 1 }] },
  ]) {
    writeFileSync(p, JSON.stringify({ version: 2, bootAt: BOOT, ...extra }))
    expect(readLaunchGeneration(p)).toBeNull()
  }
})

it('r2 snapshot size is bounded and only identity/timing fields are persisted', () => {
  const p = path()
  beginLaunchGeneration(p, BOOT, vi.fn())
  const turns = Array.from({ length: MAX_ACTIVE_TURNS + 1 }, (_, i) => ({ kind: 'tool' as const, paneId: `p${i}`, conversationId: `c${i}`, cutAt: BOOT + 1, prompt: 'PRIVATE' }))
  expect(stampLaunchGeneration(p, BOOT, BOOT + 30_000, turns, vi.fn())).toBe(true)
  expect(readLaunchGeneration(p)?.activeTurns).toHaveLength(MAX_ACTIVE_TURNS)
  expect(readFileSync(p, 'utf8')).not.toContain('PRIVATE')
})

it('265: the stamp records panes working at quit; the next launch reads them; a malformed list is refused whole', () => {
  const p = path(), log = vi.fn()
  beginLaunchGeneration(p, BOOT, log)
  expect(stampLaunchGeneration(p, BOOT, BOOT + 30_000, [], log, ['pane-elena', 'pane-hana', 'pane-elena', ''])).toBe(true)
  expect(readLaunchGeneration(p)?.workingPanes).toEqual(['pane-elena', 'pane-hana'])
  // Nobody working: the field is left out, so files stay byte-identical to 252's.
  expect(stampLaunchGeneration(p, BOOT, BOOT + 60_000, [], log)).toBe(true)
  expect(JSON.parse(readFileSync(p, 'utf8'))).toEqual({ version: 2, bootAt: BOOT, lastAliveAt: BOOT + 60_000, activeTurns: [] })
  writeFileSync(p, JSON.stringify({ version: 2, bootAt: BOOT, lastAliveAt: BOOT, activeTurns: [], workingPanes: [42] }))
  expect(readLaunchGeneration(p)).toBeNull()
})


it('538: persists an explicit empty/live census independently of working evidence', () => {
  const p = path(), log = vi.fn()
  beginLaunchGeneration(p, BOOT, log)
  stampLaunchGeneration(p, BOOT, BOOT + 1, [], log, [], ['idle-live'])
  expect(readLaunchGeneration(p)?.livePanes).toEqual(['idle-live'])
  stampLaunchGeneration(p, BOOT, BOOT + 2, [], log, [], [])
  expect(readLaunchGeneration(p)?.livePanes).toEqual([])
})

describe('669 · rule 7: panes queued for a slot at the stamp', () => {
  it('are stored apart from working and live (bounded, deduplicated); absent when none; a malformed list is refused', () => {
    const p = path()
    beginLaunchGeneration(p, BOOT, vi.fn())
    expect(stampLaunchGeneration(p, BOOT, BOOT + 1000, [], vi.fn(), ['w'], ['w'], ['q1', 'q1', 'q2', ''])).toBe(true)
    expect(readLaunchGeneration(p)).toMatchObject({ workingPanes: ['w'], livePanes: ['w'], queuedPanes: ['q1', 'q2'] })
    expect(stampLaunchGeneration(p, BOOT, BOOT + 2000, [], vi.fn(), [], [])).toBe(true)
    expect(readLaunchGeneration(p)).not.toHaveProperty('queuedPanes')
    writeFileSync(p, JSON.stringify({ version: 2, bootAt: BOOT, lastAliveAt: BOOT + 1, activeTurns: [], queuedPanes: [42] }))
    expect(readLaunchGeneration(p)).toBeNull()
  })
})

it('R3-F9: a heartbeat that only moves lastAliveAt is written but not flushed; a change of turns or working panes is', () => {
  const p = path(), log = vi.fn()
  const tool = { kind: 'tool' as const, paneId: 'p', conversationId: 'c', cutAt: BOOT + 10_000 }
  flushes.count = 0
  beginLaunchGeneration(p, BOOT, vi.fn())
  expect(flushes.count).toBe(1) // the launch boundary itself stays durable
  const beat = (n: number, turns = [tool], working = ['p']) => {
    const before = flushes.count
    expect(stampLaunchGeneration(p, BOOT, BOOT + n * 30_000, turns, log, working)).toBe(true)
    expect(readLaunchGeneration(p)?.lastAliveAt).toBe(BOOT + n * 30_000) // always written: autoSkip reads it
    return flushes.count - before
  }
  expect(beat(1)).toBe(1) // turns and working panes changed from the empty boundary
  expect(beat(2)).toBe(0) // unchanged: no flush
  expect(beat(3)).toBe(0)
  expect(beat(4, [{ ...tool, cutAt: BOOT + 100_000 }])).toBe(1) // a new tool call
  expect(beat(5, [{ ...tool, cutAt: BOOT + 100_000 }], ['p', 'q'])).toBe(1) // another pane started working
  expect(beat(6, [{ ...tool, cutAt: BOOT + 100_000 }], ['p', 'q'])).toBe(0)
  expect(beat(7, [], [])).toBe(1) // everyone idle
  expect(beat(8, [], [])).toBe(0)
  expect(log).not.toHaveBeenCalled()
  // 352's censuses: a change in either is flushed too.
  const census = (n: number, live: string[] | undefined, queued: string[]) => {
    const before = flushes.count
    stampLaunchGeneration(p, BOOT, BOOT + n * 30_000, [], log, [], live, queued)
    return flushes.count - before
  }
  expect(census(9, [], [])).toBe(1) // an empty live census is not an absent one
  expect(census(10, ['p'], [])).toBe(1)
  expect(census(11, ['p'], [])).toBe(0)
  expect(census(12, ['p'], ['q'])).toBe(1)
})
