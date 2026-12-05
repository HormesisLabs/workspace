import { describe, expect, it } from 'vitest'
import { matchesMoveFilter, parseMoveFilter, type MoveCandidate } from '../../../shared/filtered-move'
import { FilteredMoveController } from './filtered-move'

const fixture: MoveCandidate[] = Array.from({ length: 100 }, (_, i) => ({ paneId: `p${i}`, name: `Agent ${i}`, provider: i % 5 ? 'claude' : 'codex', model: i % 2 ? 'claude-opus-4-6' : 'claude-sonnet-4-6', project: `project${i % 3}`, projectName: `Project ${i % 3}`, group: i % 2 ? 'Backend' : 'Frontend', role: i % 3 ? 'worker' : 'lead', state: i % 4 ? 'idle' : 'working', account: `a${i % 2}`, accountLabel: `Account ${i % 2}` }))

describe('468 filters', () => {
  it('matches all seven filters over 100 panes, with model families and wildcards', () => {
    expect(fixture.filter(p => matchesMoveFilter(p, { model: 'opus' }))).toHaveLength(50)
    expect(fixture.filter(p => matchesMoveFilter(p, { model: 'claude-opus-*', provider: 'claude', project: 'project1', group: 'Backend', role: 'worker', state: 'idle', account: 'a1' })).map(p => p.paneId)).toEqual(['p1','p7','p13','p19','p31','p37','p43','p49','p61','p67','p73','p79','p91','p97'])
    expect(matchesMoveFilter({ ...fixture[1], model: null }, { model: 'opus' })).toBe(false)
    expect(matchesMoveFilter(fixture[1], { model: '.*' })).toBe(false)
  })
  it('rejects malformed filters rather than moving the whole fleet', () => {
    for (const bad of [null, [], 'opus', { typo: 'opus' }, { model: 3 }, { provider: 'other' }]) expect(() => parseMoveFilter(bad)).toThrow()
  })
})

function setup() {
  const panes = fixture.slice(1, 4).map(p => ({ ...p }))
  const calls: string[] = []
  const pending = new Map<string, { batchId: string; toId: string; status: string }>()
  const ctl = new FilteredMoveController({
    candidates: () => panes,
    queue: async (p, to, batchId) => {
      if (p.state === 'working') { pending.set(p.paneId, { batchId, toId: to, status: 'pending' }); return { ok: true, queued: true } }
      calls.push(`${p.paneId}:${to}`); p.account = to; return { ok: true, queued: false }
    },
    pending: id => pending.get(id) ?? null,
    cancel: id => { pending.delete(id); return true },
    targetProblem: () => null,
    changed: () => {},
  })
  return { ctl, panes, calls, pending }
}

describe('468 batch moves', () => {
  it('moves in order, skips working panes and tracks their later boundary', async () => {
    const { ctl, panes, calls, pending } = setup(); panes[0].state = 'working'
    const batch = await ctl.start(panes, 'target')
    expect(calls).toEqual(['p2:target', 'p3:target'])
    expect(batch.rows.map(r => r.status)).toEqual(['waiting', 'moved', 'moved'])
    panes[0].account = 'target'; pending.clear()
    expect(ctl.get(batch.id)?.rows[0].status).toBe('moved')
    await ctl.undo(batch.id)
    expect(calls.slice(2)).toEqual(['p2:a0','p3:a1']) // working p1 waits again
    expect(pending.get('p1')?.toId).toBe('a1')
  })
  it('undo cancels only its own waiting moves and restores each prior account', async () => {
    const { ctl, panes, calls, pending } = setup(); panes[0].state = 'working'
    const batch = await ctl.start(panes, 'target')
    await ctl.undo(batch.id)
    expect(pending.size).toBe(0)
    expect(calls).toEqual(['p2:target','p3:target','p2:a0','p3:a1'])
    expect(ctl.get(batch.id)?.rows.map(r => r.status)).toEqual(['cancelled','undone','undone'])
  })
  it('does not overwrite a newer move, and refuses empty capacity before queueing', async () => {
    const { ctl, panes, calls } = setup()
    const batch = await ctl.start(panes, 'target'); panes[1].account = 'elsewhere'
    await ctl.undo(batch.id)
    expect(calls).not.toContain('p2:a0')
    expect(ctl.get(batch.id)?.rows[1].status).toBe('skipped')
  })
})

it('serializes batches and refuses a target before any queue call', async () => {
  const calls: string[] = []
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const panes = fixture.slice(1, 3).map(p => ({ ...p }))
  const ctl = new FilteredMoveController({ candidates: () => panes, pending: () => null, cancel: () => true,
    targetProblem: t => t === 'empty' ? '0 % capacity left' : null, changed: () => {},
    queue: async (p, target) => { calls.push(p.paneId); if (calls.length === 1) await wait; p.account = target; return { ok: true, queued: false } },
  })
  await expect(ctl.start(panes, 'empty')).rejects.toThrow('0 %')
  expect(calls).toEqual([])
  const first = ctl.start([panes[0]], 'target')
  const second = ctl.start([panes[1]], 'target')
  await Promise.resolve(); expect(calls).toEqual(['p1'])
  release(); await Promise.all([first, second]); expect(calls).toEqual(['p1','p2'])
})
