/** 546: the Health row for heavy jobs running without a slot. */
import { describe, expect, it } from 'vitest'
import { INVARIANTS } from './invariants'

const NOW = 1_000_000_000
const pane = { paneId: 'p1', tabId: 't1', title: 'Kip (tests)' }

describe('546 Health row', () => {
  const row = (ageSec: number) => ({ pid: 10, kind: 'test' as const, owner: { ...pane, project: 'LeadSeeker' }, cpu: 200, rssMb: 900, ageSec, busySec: ageSec, program: 'node vitest' })
  const snap = (rows: ReturnType<typeof row>[]) => ({ now: NOW, bootAt: 0, panes: [], untracked: rows }) as unknown as Parameters<typeof INVARIANTS['host-load']>[0]

  it('is silent for idle daemons: under 25 % CPU never counts, however long it runs', () => {
    expect(INVARIANTS['host-load'](snap([{ ...row(3600), cpu: 2.8, busySec: 0 }]))).toEqual([])
  })

  it('is silent under two minutes and amber over, naming project and pane with an Open pane action', () => {
    expect(INVARIANTS['host-load'](snap([row(60)]))).toEqual([])
    const [f] = INVARIANTS['host-load'](snap([row(180), { ...row(600), pid: 20, kind: 'Docker' as never, owner: null as never }]))
    expect(f).toMatchObject({ code: 'untracked-heavy', severity: 'amber' })
    expect(f.title).toBe('2 heavy jobs are running without a slot: test (LeadSeeker, pane “Kip (tests)”), Docker')
    expect(f.actions.map((a) => a.kind)).toEqual(['open-pane'])
    expect(f.actions.some((a) => /kill|stop/i.test(a.kind))).toBe(false)
    expect(f.plain).toBeUndefined()
  })
})
