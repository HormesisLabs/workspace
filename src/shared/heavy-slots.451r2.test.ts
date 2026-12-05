import { describe, expect, it } from 'vitest'
import { RELEASE_STALE_SAMPLES, acquire, createState, reconcile, release, type HeavySlotsState, type SampledProcess } from './heavy-slots'

/**
 * 451 r2 (review FAIL, the agent (2), round 1):
 *  1. A release ticket a SPAWN took (a candidate-tree command) had no end: release grants are never reclaimed, and
 *     the spawn's caller holds no ticket to give back. One finished release build blocked every heavy run forever.
 *     Now a spawn's release ends with its pane's command: held while any command runs in the pane (the build's tree
 *     changes shape, the pane stays the same), taken back after RELEASE_STALE_SAMPLES samples with none, or none ever.
 *  2. Adoption was not exclusive: two grants in one pane both bound the same process, and its RSS cancelled both
 *     reservations. Now a process (and its whole tree) belongs to one grant; a grant whose run has not started keeps
 *     its full reservation, and tree RSS is partitioned at every other grant's root.
 */
const GB = 1024 ** 3
const host = (ram: number) => ({ availableMem: ram * GB, freeDisk: 100 * GB, swapUsed: 0, swapTotal: 0 })
const pane = (id: string) => ({ paneId: id, tabId: 't', title: id })
const proc = (pid: number, ppid: number, paneId: string | null, over: Partial<SampledProcess> = {}): SampledProcess => ({
  pid, ppid, cls: 'node', command: 'node', owner: paneId ? pane(paneId) : null, rss: 0, ...over,
})
const sample = (s: HeavySlotsState, procs: SampledProcess[], ram: number, now: number) => reconcile(s, { procs, host: host(ram), now })

describe('451 r2 · a spawn\'s release ticket ends with its pane\'s command', () => {
  const shell = proc(10, 1, 'p-rel', { command: '-zsh' })
  const build = [proc(11, 10, 'p-rel', { command: 'npm run dist:founder' }), proc(12, 11, 'p-rel', { command: 'node electron-builder' })]

  it('held while the build runs (whatever shape its tree takes), taken back when the pane runs nothing; the queue then starts', () => {
    let s = sample(createState({ budget: 3 }), [], 20, 0).state
    const rel = acquire(s, { kind: 'release', owner: { role: 'pm', paneId: 'p-rel' }, endsWithPane: true }, 0)
    expect(rel.result.granted).toBe(true)
    const q = acquire(rel.state, { kind: 'vitest', owner: { role: 'lane' } }, 0)
    expect(q.result.granted).toBe(false)
    if (!q.result.granted) expect(q.result.reason).toMatch(/release build holds the budget/)
    s = q.state
    // Ten samples of a build that keeps changing shape: codesign, hdiutil, a gap between steps where only npm runs.
    for (let i = 0; i < 10; i++) {
      const step = i % 3 === 0 ? [build[0]] : [build[0], proc(100 + i, 11, 'p-rel', { command: i % 2 ? 'codesign' : 'hdiutil' })]
      s = sample(s, [shell, ...step], 20, (i + 1) * 30_000).state
      expect(s.granted.map((t) => t.kind)).toEqual(['release'])
    }
    // The build ends: the pane's shell is all that is left.
    let started: string[] = []
    for (let i = 0; i < RELEASE_STALE_SAMPLES; i++) {
      const r = sample(s, [shell], 20, (20 + i) * 30_000)
      s = r.state
      started = started.concat(r.started.map((t) => t.owner.role))
    }
    expect(s.granted.map((t) => t.kind)).toEqual(['vitest'])
    expect(started).toEqual(['lane'])
  })

  it('the pane closed (no process at all) or the spawn never got a pane: taken back the same way', () => {
    for (const paneId of ['p-gone', null]) {
      let s = sample(createState({ budget: 3 }), [], 20, 0).state
      s = acquire(s, { kind: 'release', owner: { role: 'pm', paneId }, endsWithPane: true }, 0).state
      for (let i = 0; i < RELEASE_STALE_SAMPLES; i++) s = sample(s, [], 20, (i + 1) * 30_000).state
      expect(s.granted).toHaveLength(0)
      expect(acquire(s, { kind: 'vitest', owner: { role: 'next' } }, 1).result.granted).toBe(true)
    }
  })

  it('one quiet sample is not an end: a step gap shorter than the stale window keeps the barrier', () => {
    let s = sample(createState({ budget: 3 }), [], 20, 0).state
    s = acquire(s, { kind: 'release', owner: { role: 'pm', paneId: 'p-rel' }, endsWithPane: true }, 0).state
    s = sample(s, [shell, ...build], 20, 30_000).state
    for (let i = 0; i < RELEASE_STALE_SAMPLES - 1; i++) s = sample(s, [shell], 20, (2 + i) * 30_000).state
    s = sample(s, [shell, ...build], 20, 10 * 30_000).state
    expect(s.granted.map((t) => [t.kind, t.missed])).toEqual([['release', 0]])
  })

  it('a release taken by a caller that will release it (not a spawn) still ends only when it is released', () => {
    let s = sample(createState({ budget: 3 }), [], 20, 0).state
    const r = acquire(s, { kind: 'release', owner: { role: 'pm' } }, 0)
    s = r.state
    for (let i = 0; i < 10; i++) s = sample(s, [], 20, (i + 1) * 30_000).state
    expect(s.granted.map((t) => t.kind)).toEqual(['release'])
    expect(release(s, r.result.ticket.id, 1).state.granted).toHaveLength(0)
  })
})

describe('451 r2 · one process, one ticket', () => {
  const owner = (role: string, paneId: string) => ({ role, paneId, title: role })

  it('the reviewer\'s probe: two grants in one pane, one run going — the second keeps its reservation, a third waits', () => {
    let s = sample(createState({ budget: 3 }), [], 6, 1).state
    s = acquire(s, { kind: 'vitest', owner: owner('a', 'worker') }, 2).state
    s = acquire(s, { kind: 'vitest', owner: owner('b', 'worker') }, 3).state
    const run = proc(77, 1, 'worker', { cls: 'vitest', command: 'node vitest run', rss: 2 * GB })
    s = sample(s, [run], 4, 4).state
    expect(s.granted.map((t) => [t.owner.role, t.pid, t.rss / GB])).toEqual([['a', 77, 2], ['b', null, 0]])
    // 4 GB available − 2 GB still promised to b − 2 GB reserve = 0: no room for another 2 GB run.
    expect(acquire(s, { kind: 'vitest', owner: owner('c', 'other') }, 5).result.granted).toBe(false)
    // b's run starts: it adopts the new process, not a's.
    const second = proc(78, 1, 'worker', { cls: 'vitest', command: 'node vitest run', rss: 1 * GB })
    s = sample(s, [run, second], 3, 30_004).state
    expect(s.granted.map((t) => [t.owner.role, t.pid])).toEqual([['a', 77], ['b', 78]])
  })

  it('a run\'s own workers are never adopted by another ticket, and the topmost process is the one adopted', () => {
    let s = sample(createState({ budget: 3 }), [], 10, 1).state
    s = acquire(s, { kind: 'vitest', owner: owner('a', 'w') }, 2).state
    s = acquire(s, { kind: 'vitest', owner: owner('b', 'w') }, 3).state
    // ps lists the workers before their parent (higher pid first is possible after a pid wrap).
    const tree = [
      proc(901, 900, 'w', { cls: 'vitest', command: 'node vitest worker', rss: 0.5 * GB }),
      proc(902, 900, 'w', { cls: 'vitest', command: 'node vitest worker', rss: 0.5 * GB }),
      proc(900, 1, 'w', { cls: 'vitest', command: 'node vitest run', rss: 1 * GB }),
    ]
    s = sample(s, tree, 8, 4).state
    expect(s.granted.map((t) => [t.owner.role, t.pid, t.rss / GB])).toEqual([['a', 900, 2], ['b', null, 0]])
  })

  it('two grants bound to overlapping trees count each process once: the tree is split at the inner grant\'s root', () => {
    let s = sample(createState({ budget: 3 }), [], 10, 1).state
    s = acquire(s, { kind: 'build', owner: owner('outer', 'w'), pid: 500 }, 2).state
    s = acquire(s, { kind: 'vitest', owner: owner('inner', 'w'), pid: 510 }, 3).state
    const procs = [
      proc(500, 1, 'w', { rss: 1 * GB }), proc(501, 500, 'w', { rss: 1 * GB }),
      proc(510, 500, 'w', { cls: 'vitest', rss: 2 * GB }), proc(511, 510, 'w', { cls: 'vitest', rss: 0.5 * GB }),
    ]
    s = sample(s, procs, 6, 4).state
    expect(s.granted.map((t) => [t.owner.role, t.rss / GB])).toEqual([['outer', 2], ['inner', 2.5]])
  })
})
