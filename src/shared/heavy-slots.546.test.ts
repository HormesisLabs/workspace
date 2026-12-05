/** 546: the untracked list: heavy runs and Docker / VM / simulator groups no slot pays for, with cost and owner. */
import { describe, expect, it } from 'vitest'
import { createState, markBusy, untrackedHeavy, type SampledProcess } from './heavy-slots'

const NOW = 1_000_000_000
const MB = 1024 ** 2
const proc = (o: Partial<SampledProcess> & { pid: number; cls: SampledProcess['cls']; command: string }): SampledProcess =>
  ({ ppid: 1, owner: null, rss: 100 * MB, cpu: 10, startedAt: NOW - 300_000, ...o })
const pane = { paneId: 'p1', tabId: 't1', title: 'Kip (tests)' }

describe('546 untrackedHeavy', () => {
  const procs = [
    proc({ pid: 10, cls: 'vitest', command: 'node vitest run', owner: pane, cpu: 250, rss: 900 * MB }),
    proc({ pid: 11, ppid: 10, cls: 'vitest', command: 'node vitest worker', owner: pane, cpu: 90 }),
    proc({ pid: 20, cls: 'vm', command: '/Applications/Docker.app/Contents/MacOS/com.docker.virtualization', cpu: 120, rss: 4000 * MB }),
    proc({ pid: 21, cls: 'other', command: 'com.docker.backend run', cpu: 5 }),
    proc({ pid: 30, cls: 'other', command: '/Library/Developer/CoreSimulator/Devices/ABC/launchd_sim', cpu: 40 }),
    proc({ pid: 40, cls: 'other', command: '/usr/bin/vim' }),
  ]

  it('lists one row per run and one per Docker / simulator group, labelled, with project, cpu, rss, age', () => {
    const rows = untrackedHeavy(createState({ budget: 3 }), procs, NOW, (tab) => (tab === 't1' ? 'LeadSeeker' : null))
    expect(rows.map((r) => r.kind)).toEqual(['test', 'Docker', 'simulator'])
    expect(rows[0]).toMatchObject({ pid: 10, owner: { title: 'Kip (tests)', project: 'LeadSeeker' }, rssMb: 1000, cpu: 340, ageSec: 300 })
    expect(rows[1]).toMatchObject({ pid: 20, owner: null, cpu: 125, rssMb: 4100 })
  })

  it('a ticketed run is not listed', () => {
    const state = { ...createState({ budget: 3 }), granted: [{ id: 'test-1', kind: 'test', pid: 10, owner: { role: 'pane:p1', paneId: 'p1', title: null } }] } as never
    expect(untrackedHeavy(state, procs, NOW).map((r) => r.pid)).toEqual([20, 30])
  })

  it('a run costs its whole tree: an idle coordinator does not hide its busy worker', () => {
    const tree = [
      proc({ pid: 50, cls: 'vitest', command: 'node vitest run', cpu: 0, rss: 50 * MB }),
      proc({ pid: 51, ppid: 50, cls: 'vitest', command: 'node vitest worker', cpu: 300, rss: 2000 * MB }),
    ]
    expect(untrackedHeavy(createState({ budget: 3 }), tree, NOW)).toMatchObject([{ pid: 50, cpu: 300, rssMb: 2050 }])
  })

  it('a simulator with a known pane keeps its owner and project; a detached one stays ownerless', () => {
    const sims = [
      proc({ pid: 60, cls: 'other', command: '/CoreSimulator/launchd_sim', owner: pane }),
      proc({ pid: 61, cls: 'other', command: '/CoreSimulator/simdiskimaged' }),
    ]
    const rows = untrackedHeavy(createState({ budget: 3 }), sims, NOW, () => 'TestProject')
    expect(rows.map((r) => r.owner)).toEqual(expect.arrayContaining([{ ...pane, project: 'TestProject' }, null]))
    expect(rows).toHaveLength(2)
  })

  it('exposes the program name only: no arguments, paths or tokens', () => {
    const secret = [proc({ pid: 70, cls: 'vitest', command: '/opt/homebrew/bin/node /Users/me/app/node_modules/.bin/vitest run --token=sk-SECRET123' })]
    const [row] = untrackedHeavy(createState({ budget: 3 }), secret, NOW)
    expect(row.program).toBe('node vitest')
    expect(JSON.stringify(row)).not.toMatch(/SECRET|\/Users|--token/)
    expect(row).not.toHaveProperty('command')
  })

  it('markBusy: sustained counts from the first sample at the floor; one sample below resets it', () => {
    const since = new Map<number, number>()
    const row = (cpu: number) => untrackedHeavy(createState({ budget: 3 }), [proc({ pid: 80, cls: 'vitest', command: 'node vitest run', cpu })], NOW)
    expect(markBusy(row(90), since, NOW)[0].busySec).toBe(0)
    expect(markBusy(row(90), since, NOW + 150_000)[0].busySec).toBe(150)
    expect(markBusy(row(3), since, NOW + 180_000)[0].busySec).toBe(0)
    expect(markBusy(row(90), since, NOW + 210_000)[0].busySec).toBe(0)
    expect(markBusy(row(90), since, NOW + 240_000)[0].busySec).toBe(30)
    markBusy([], since, NOW + 270_000)
    expect(since.size).toBe(0)
  })
})
