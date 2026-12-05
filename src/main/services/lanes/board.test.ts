import { describe, it, expect } from 'vitest'
import { buildStatusBoard, isLaneBoard, parseTrainInput, rowState, trainStrip, waitingOn } from './board'
import { newLane, transition } from './machine'
import type { LaneRecord } from './schema'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

const NOW = 1_800_000_000_000
const SHA = 'a'.repeat(64)
const mk = (id: string, over: Partial<LaneRecord> = {}): LaneRecord => ({ ...newLane({
  id, title: `Lane ${id}`, project: 'hw', release: 153,
  owner: { paneId: 'p-o', sessionId: 's', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', sessionId: 's', name: 'Priya Z.' }, integrator: { paneId: 'p-i', sessionId: 's', name: 'Sam' },
  lead: { paneId: 'p-lead', sessionId: 's', name: 'Orchestrator' }, base: '/b', baseSha: null, brief: '/B.md', gate: 'x',
}, NOW), ...over })

describe('status board (generated from the lane store)', () => {
  it('rows carry state, who waits on whom, gate, round and pointers; open lanes first; decisions from escalated + stalled', () => {
    const a = mk('153/a')
    let b = mk('153/b'); b = (transition(b, { type: 'deliver', by: 'p-o', patch: '/p', sha: SHA, report: '/R' }, NOW + 1) as { record: LaneRecord }).record
    let c = mk('153/c', { maxRounds: 1 }); c = (transition(c, { type: 'deliver', by: 'p-o', patch: '/p', sha: SHA, report: '/R' }, NOW) as { record: LaneRecord }).record
    c = (transition(c, { type: 'gate', ok: true, summary: 'g', durationMs: 1 }, NOW) as { record: LaneRecord }).record
    c = (transition(c, { type: 'review', by: 'p-r', verdict: 'FAIL', reviewPath: '/REV', required: ['fix x'] }, NOW + 2) as { record: LaneRecord }).record
    const d = { ...mk('153/d'), state: 'shipped' as const, updatedAt: NOW + 9 }
    const stalled = { ...mk('153/e'), state: 'reviewing' as const, stalled: 'reviewing for 50 min without a verdict', updatedAt: NOW + 3 }
    const board = buildStatusBoard({ lanes: [d, a, b, c, stalled], lead: { paneId: 'p-lead', name: 'Orchestrator' }, project: 'hw', release: 153, note: 'freeze at 11:15', now: NOW + 100 })
    expect(isLaneBoard(board)).toBe(true)
    expect(board.rows.map((r) => r.id)).toEqual(['153/e', '153/c', '153/b', '153/a', '153/d']) // open first, newest first; shipped last
    expect(board.rows.find((r) => r.id === '153/b')).toMatchObject({ state: 'delivered', waitingOn: 'gate', gate: 'running', patch: '/p', report: '/R', owner: { name: 'Nils Y.' }, reviewer: { name: 'Priya Z.' } })
    expect(board.rows.find((r) => r.id === '153/c')).toMatchObject({ state: 'escalated', waitingOn: 'human', gate: 'green', required: ['fix x'], review: '/REV' })
    expect(board.rows.find((r) => r.id === '153/a')).toMatchObject({ state: 'assigned', waitingOn: 'owner', gate: 'none' })
    expect(board.counts).toMatchObject({ assigned: 1, delivered: 1, escalated: 1, shipped: 1, reviewing: 1 })
    expect(board.decisions.map((x) => [x.laneId, x.kind])).toEqual([['153/e', 'stalled'], ['153/c', 'escalated']]) // oldest first
    expect(board.decisions[1].text).toMatch(/failed 1 round — another round, a different owner, or drop\?/)
    expect(board.note).toBe('freeze at 11:15')
    expect(board.updatedAt).toBe(NOW + 100)
  })

  it('waitingOn covers every state', () => {
    const r = mk('x')
    const at = (state: LaneRecord['state'], over: Partial<LaneRecord> = {}) => waitingOn({ ...r, state, ...over })
    expect(at('assigned')).toBe('owner'); expect(at('working')).toBe('owner'); expect(at('failed')).toBe('owner')
    expect(at('delivered')).toBe('gate'); expect(at('delivered', { gate: '' })).toBe('reviewer'); expect(at('reviewing')).toBe('reviewer')
    expect(at('passed')).toBe('integrator'); expect(at('passed', { integrator: null })).toBe('human'); expect(at('escalated')).toBe('human')
    expect(at('staged')).toBeNull(); expect(at('shipped')).toBeNull(); expect(at('dropped')).toBeNull()
  })

  it('the service publishes the lead\'s board on create and on every transition, and a lead note survives regeneration', async () => {
    const boards: Array<{ lead: string; rows: number; note: string; states: string[] }> = []
    const ports: LaneServicePorts = {
      store: new MemoryLaneStore(),
      pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: { 'p-o': 'Nils Y.', 'p-r': 'Priya Z.', 'p-lead': 'Orchestrator' }[id] ?? id, projectId: 'hw', lastOutputAt: null }),
      brief: async () => ({ status: 'delivered', detail: '' }),
      runGate: async () => ({ ok: true, summary: 'g', durationMs: 1 }),
      sha256: async () => SHA, fileExists: () => true, escalate: () => {}, inbox: () => {},
      board: async (lead, data) => { boards.push({ lead: lead.name, rows: data.rows.length, note: data.note, states: data.rows.map((r) => r.state) }) },
      now: () => NOW, log: { info: () => {}, warn: () => {} },
    }
    const svc = new LaneService(ports)
    await svc.create({ id: '153/one', title: 'One', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    expect(boards.at(-1)).toMatchObject({ lead: 'Orchestrator', rows: 1, states: ['assigned'] })
    expect(await svc.setNote('p-lead', 'freeze 11:15')).toEqual({ ok: true })
    expect(boards.at(-1)!.note).toBe('freeze 11:15')
    await svc.create({ id: '153/two', title: 'Two', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    expect(boards.at(-1)).toMatchObject({ rows: 2, note: 'freeze 11:15' })
    await svc.deliver('153/one', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    expect(boards.at(-1)!.states.sort()).toEqual(['assigned', 'delivered'])
    expect(svc.boardFor('p-lead')!.rows).toHaveLength(2)
    expect(svc.boardFor('p-nobody')).toBeNull()
    expect(await svc.setNote('p-nobody', 'x')).toMatchObject({ ok: false })
    // a lane opened by a human (no pane) has no lead and no board
    await svc.create({ id: '153/human', title: 'H', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, null)
    expect(svc.get('153/human')!.lead).toBeNull()
  })
})

describe('status board v2 (lanes Addendum 2: header, train strip, glyph rows, groups)', () => {
  const at = (id: string, state: LaneRecord['state'], over: Partial<LaneRecord> = {}) => ({ ...mk(id), state, ...over })

  it('every state maps to a glyph, a short label, progress and tone; stalled open rows are amber', () => {
    const cases: Array<[LaneRecord, string, string, number, string]> = [
      [at('q', 'assigned'), 'queued', 'queued', 0, 'muted'],
      [at('b', 'working'), 'building', 'building', 1, 'ok'],
      [at('g', 'delivered'), 'review', 'gate', 2, 'ok'],
      [at('r', 'reviewing'), 'review', 'review', 2, 'ok'],
      [at('f', 'failed', { round: 1 }), 'fail', 'fail r1', 1, 'bad'],
      [at('rb', 'failed', { round: 2, rebase: { count: 1, base: '/b', round: 2 } }), 'fail', 'rebase r2', 1, 'bad'],
      [at('p', 'passed'), 'passed', 'passed', 3, 'ok'],
      [at('pj', 'passed', { visible: true }), 'judge', 'needs card', 3, 'ok'],
      [at('pc', 'passed', { visible: true, judgeCardId: 'c' }), 'judge', 'judge card', 3, 'ok'],
      [at('s', 'staged'), 'staged', 'staged', 4, 'done'],
      [at('sh', 'shipped'), 'shipped', 'merged', 4, 'done'], // 694 5a: no release name → "merged"
      [at('e', 'escalated'), 'escalated', 'needs you', 2, 'bad'],
      [at('d', 'dropped'), 'dropped', 'dropped', 0, 'muted'],
      [at('st', 'reviewing', { stalled: 'reviewing for 50 min' }), 'review', 'review', 2, 'warn'],
    ]
    for (const [r, glyph, label, step, tone] of cases) expect(rowState(r), r.id).toEqual({ glyph, label, progress: { step, of: 4 }, tone })
  })

  it('the strip counts lanes per stage for one release and shows the integrator-reported gate / DMG', () => {
    const lanes = [at('a', 'working'), at('b', 'failed'), at('c', 'reviewing'), at('d', 'passed', { visible: true }), at('e', 'passed'), at('f', 'staged')]
    expect(trainStrip(lanes, { gate: 'running' })).toEqual([
      { stage: 'lanes', count: 2, state: 'active' },
      { stage: 'review', count: 2, state: 'active' },
      { stage: 'staged', count: 2, state: 'active' },
      { stage: 'gate', count: null, state: 'active' },
      { stage: 'dmg', count: null, state: 'unknown' },
    ])
    expect(trainStrip([at('x', 'shipped')], {})).toEqual([
      { stage: 'lanes', count: 0, state: 'done' }, { stage: 'review', count: 0, state: 'done' }, { stage: 'staged', count: 0, state: 'done' },
      { stage: 'gate', count: null, state: 'unknown' }, { stage: 'dmg', count: null, state: 'done' },
    ])
    expect(trainStrip([], { gate: 'red', dmg: 'failed' }).slice(3).map((s) => s.state)).toEqual(['red', 'red'])
  })

  it('header: installable (reported, else the newest shipped release), next build, need-you = decisions; groups by release, newest first, closed releases collapsed', () => {
    const lanes = [
      at('157/a', 'shipped', { release: 157, updatedAt: NOW + 1 }),
      at('158/b', 'reviewing', { release: 158, stalled: 'reviewing for 50 min', updatedAt: NOW + 2 }),
      at('158/c', 'escalated', { release: 158, updatedAt: NOW + 3 }),
      at('x/d', 'working', { release: null, updatedAt: NOW + 4 }),
    ]
    const board = buildStatusBoard({ lanes, lead: null, project: 'hw', release: 158, now: NOW + 10, train: { nextBuildAt: NOW + 3_600_000, gate: 'idle' } })
    expect(board.header).toMatchObject({ installable: 157, nextBuildAt: NOW + 3_600_000, needYou: 2, release: 158 })
    expect(board.header!.train.map((s) => [s.stage, s.count, s.state])).toEqual([['lanes', 1, 'active'], ['review', 1, 'active'], ['staged', 0, 'idle'], ['gate', null, 'idle'], ['dmg', null, 'unknown']])
    expect(board.groups).toEqual([
      { release: 158, rowIds: ['158/c', '158/b'], open: 2, collapsed: false },
      { release: 157, rowIds: ['157/a'], open: 0, collapsed: true },
      { release: null, rowIds: ['x/d'], open: 1, collapsed: false },
    ])
    expect(board.rows.find((r) => r.id === '158/b')).toMatchObject({ tone: 'warn', release: 158, changedAt: NOW + 2 })
    expect(buildStatusBoard({ lanes, lead: null, project: 'hw', release: 158, now: NOW, train: { installable: 158 } }).header!.installable).toBe(158)
  })

  it('train input: known fields only, sane values, ISO next-build accepted; junk refused', () => {
    expect(parseTrainInput({ release: 158, installable: 157, nextBuildAt: '2026-09-17T10:00:00Z', gate: 'green', dmg: 'building', extra: 1 })).toEqual({ release: 158, installable: 157, nextBuildAt: Date.parse('2026-09-17T10:00:00Z'), gate: 'green', dmg: 'building' })
    expect(parseTrainInput({ gate: 'purple', release: -1, nextBuildAt: 'soon' })).toBeNull()
    expect(parseTrainInput('158')).toBeNull()
    expect(parseTrainInput({ installable: null })).toEqual({ installable: null })
  })

  it('service: setTrain merges over earlier facts and republishes; refused for a pane with no lanes or bad input', async () => {
    const store = new MemoryLaneStore()
    const published: Array<{ header?: unknown }> = []
    const ports: LaneServicePorts = {
      store, pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
      brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: 'g', durationMs: 1 }),
      sha256: async () => SHA, fileExists: () => true, escalate: () => {}, inbox: () => {}, board: async (_l, data) => { published.push(data) },
      now: () => NOW, log: { info: () => {}, warn: () => {} },
    }
    const svc = new LaneService(ports)
    await svc.create({ id: '158/x', title: 'X', release: 158, owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md' }, 'p-lead')
    expect(await svc.setTrain('p-lead', { nextBuildAt: NOW + 60_000 })).toEqual({ ok: true })
    expect(await svc.setTrain('p-lead', { gate: 'running' })).toEqual({ ok: true })
    expect(svc.boardFor('p-lead')!.header).toMatchObject({ nextBuildAt: NOW + 60_000, train: expect.arrayContaining([{ stage: 'gate', count: null, state: 'active' }]) })
    expect(published.length).toBeGreaterThanOrEqual(3)
    expect(await svc.setTrain('p-nobody', { gate: 'green' })).toMatchObject({ ok: false })
    expect(await svc.setTrain('p-lead', { gate: 'purple' })).toMatchObject({ ok: false })
  })
})
