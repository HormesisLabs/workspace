import { describe, expect, it } from 'vitest'
import { HeavySlotsBroker, type HeavySlotsDeps } from './heavy-slots'
import type { HostProcess } from '../../shared/host-governor'

const GREEN = { availableMem: 8 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 }

function makeBroker(over: Partial<HeavySlotsDeps> = {}) {
  const lines: string[] = []
  let clock = 0
  const deps: HeavySlotsDeps = {
    now: () => clock,
    cores: () => 12,
    log: (level, line) => lines.push(`${level}: ${line}`),
    ...over,
  }
  return { broker: new HeavySlotsBroker(deps), lines, tick: (ms = 30_000) => { clock += ms } }
}

const hp = (p: Partial<HostProcess> & { pid: number }): HostProcess => ({
  ppid: 1, cpu: 50, rss: 100 * 1024 ** 2, ageSec: 10, cls: 'vitest',
  command: 'node /repo/node_modules/.bin/vitest run', owner: null, ...p,
})

describe('HeavySlotsBroker', () => {
  it('grants up to the budget and queues the rest', () => {
    const { broker } = makeBroker()
    broker.feedSample([], GREEN) // 642 r2: the governor's first sample (nothing is granted before it)
    for (let i = 0; i < 3; i++) expect(broker.take({ kind: 'vitest', owner: { role: `r${i}` } }).granted).toBe(true)
    const fourth = broker.take({ kind: 'tsc', owner: { role: 'r3' } })
    expect(fourth.granted).toBe(false)
    expect(broker.describe()).toContain('3/3 slots')
    expect(broker.describe()).toContain('1 waiting')
  })

  it('reclaims a grant whose process is gone, and starts the waiter', () => {
    const started: string[] = []
    const { broker, tick } = makeBroker({ onStarted: (t) => started.push(...t.map((x) => x.owner.role)) })
    broker.feedSample([], GREEN) // 642 r2: the governor's first sample (nothing is granted before it)
    for (let i = 0; i < 3; i++) broker.take({ kind: 'vitest', owner: { role: `r${i}` }, pid: 100 + i })
    broker.take({ kind: 'tsc', owner: { role: 'waiter' } })

    const alive = [hp({ pid: 101 }), hp({ pid: 102 })] // 100 died
    tick(); broker.feedSample(alive, GREEN)
    expect(started).toHaveLength(0)
    tick(); broker.feedSample(alive, GREEN)
    expect(started).toEqual(['waiter'])
    expect(broker.current().reclaimed).toBe(1)
  })

  it('names an unbudgeted heavy process once, not once per sample', () => {
    const { broker, lines, tick } = makeBroker()
    const rogue = hp({ pid: 900, owner: { paneId: 'p9', tabId: 't9', title: 'Quill G. — Agent' } })
    broker.feedSample([rogue], GREEN)
    tick(); broker.feedSample([rogue], GREEN)
    tick(); broker.feedSample([rogue], GREEN)
    const named = lines.filter((l) => l.includes('unbudgeted'))
    expect(named).toHaveLength(1)
    expect(named[0]).toContain('pid 900')
    expect(named[0]).toContain('Quill G. — Agent')
  })

  it('names a recycled pid again once the first process is gone', () => {
    const { broker, lines, tick } = makeBroker()
    broker.feedSample([hp({ pid: 900 })], GREEN)
    tick(); broker.feedSample([], GREEN)
    tick(); broker.feedSample([hp({ pid: 900, command: 'node .../vitest run other' })], GREEN)
    expect(lines.filter((l) => l.includes('unbudgeted'))).toHaveLength(2)
  })

  it('reports the reclaim with the role it was charged to, not the pane', () => {
    const { broker, lines, tick } = makeBroker()
    broker.feedSample([], GREEN) // 642 r2: the governor's first sample (nothing is granted before it)
    broker.take({ kind: 'vitest', owner: { role: 'lane:180/host-budget#owner', paneId: 'pane-old' }, pid: 100 })
    tick(); broker.feedSample([], GREEN)
    tick(); broker.feedSample([], GREEN)
    const line = lines.find((l) => l.includes('reclaimed'))
    expect(line).toContain('lane:180/host-budget#owner')
    expect(line).toContain('last pid 100')
  })

  it('holds the queue below a floor and starts it when the floor lifts', () => {
    const { broker, tick } = makeBroker()
    broker.feedSample([], { availableMem: 100 * 1024 ** 2, freeDisk: GREEN.freeDisk })
    const q = broker.take({ kind: 'vitest', owner: { role: 'waiting' } })
    expect(q.granted).toBe(false)
    tick(); broker.feedSample([], { availableMem: 100 * 1024 ** 2, freeDisk: GREEN.freeDisk })
    expect(broker.current().granted).toHaveLength(0)
    tick(); broker.feedSample([], GREEN)
    expect(broker.current().granted.map((t) => t.owner.role)).toEqual(['waiting'])
  })

  it('a release build starts at once and nothing else does until it gives the slot back', () => {
    const { broker } = makeBroker()
    broker.feedSample([], GREEN) // 642 r2: the governor's first sample (nothing is granted before it)
    const rel = broker.take({ kind: 'release', owner: { role: 'release-integrator' }, command: 'npm run dist:founder' })
    expect(rel.granted).toBe(true)
    expect(broker.take({ kind: 'vitest', owner: { role: 'someone' } }).granted).toBe(false)
    const started = broker.give(rel.ticket.id)
    expect(started.map((t) => t.owner.role)).toEqual(['someone'])
  })

  it('survives a sample in which ps returned nothing about our processes', () => {
    const { broker, tick } = makeBroker()
    broker.take({ kind: 'vitest', owner: { role: 'r' }, pid: 100 })
    tick(); broker.feedSample([], GREEN)
    tick(); broker.feedSample([hp({ pid: 100 })], GREEN)
    expect(broker.current().granted).toHaveLength(1)
    expect(broker.current().reclaimed).toBe(0)
  })
})
