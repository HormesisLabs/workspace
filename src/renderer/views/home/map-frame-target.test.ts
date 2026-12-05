/** P-V1: a frame request resolves to the subject on the map, or to an honest 404 / 409. */
import { describe, expect, it } from 'vitest'
import { resolveFrameTarget, type TargetContainer, type TargetNode } from './map-frame-target'
import { parseFrameRequest, type FrameRequest } from '../../../shared/map-frame'

const req = (body: Record<string, unknown>): FrameRequest => { const p = parseFrameRequest(body); if (!p.ok) throw new Error(p.error); return p.request }
const box = (left: number, top: number, w = 100, h = 60) => ({ left, top, right: left + w, bottom: top + h })
const container = (kind: TargetContainer['kind'], projectKey: string, title: string, b: ReturnType<typeof box>, groupKey?: string): TargetContainer => ({ key: `header:${kind}:${groupKey ?? projectKey}`, kind, projectKey, title, groupKey, ...b })

const nodes: TargetNode[] = [
  { id: 'a1', kind: 'agent', projectKey: 'risk', groupKey: 'risk::Leads', paneId: 'p-a1' },
  { id: 'a2', kind: 'agent', projectKey: 'risk', groupKey: 'risk::Checkers', paneId: 'p-a2' },
  { id: 'a3', kind: 'agent', projectKey: 'ops', groupKey: 'ops::Leads', paneId: 'p-a3' },
  { id: 'r1', kind: 'run', projectKey: 'ops', runId: 'run-1' },
]
const boxes: Record<string, ReturnType<typeof box>> = { a1: box(0, 0), a2: box(200, 0), a3: box(1000, 0), r1: box(1200, 0) }
const containers = [
  container('project', 'risk', 'Risk & Compliance', box(-20, -40, 500, 300)),
  container('project', 'ops', 'Payment Operations', box(980, -40, 500, 300)),
  container('group', 'risk', 'Leads', box(-10, -10, 120, 80), 'risk::Leads'),
  container('group', 'risk', 'Checkers', box(190, -10, 120, 80), 'risk::Checkers'),
  container('group', 'ops', 'Leads', box(990, -10, 120, 80), 'ops::Leads'),
  container('group', 'ops', 'Monitoring', box(990, 100, 120, 80), 'ops::Monitoring'),
]
const map = {
  nodes, containers, boxOf: (id: string) => boxes[id],
  human: [
    { judgeCardId: 'card-pane', paneId: 'p-a2', projectKey: 'risk' },
    { judgeCardId: 'card-run', runId: 'run-1', projectKey: 'ops' },
    { judgeCardId: 'card-group', groupKey: 'ops::Monitoring', projectKey: 'ops' },
  ],
  agents: [{ paneId: 'p-folded', projectKey: 'ops', groupKey: 'ops::Monitoring' }],
}

describe('resolveFrameTarget', () => {
  it('paneId → that card; a folded agent → its collapsed group header', () => {
    expect(resolveFrameTarget(req({ paneId: 'p-a1' }), map)).toEqual({ kind: 'agent', key: 'p-a1', box: boxes.a1, nodeIds: ['a1'] })
    const folded = resolveFrameTarget(req({ paneId: 'p-folded' }), map)
    expect(folded).toMatchObject({ kind: 'agent', key: 'p-folded', box: box(990, 100, 120, 80) })
    expect(resolveFrameTarget(req({ paneId: 'nope' }), map)).toMatchObject({ ok: false, status: 404 })
  })
  it('cardId → the map card carrying that Needs-you item (agent, run, or group), else 404', () => {
    expect(resolveFrameTarget(req({ cardId: 'card-pane' }), map)).toMatchObject({ kind: 'agent', key: 'p-a2', nodeIds: ['a2'] })
    expect(resolveFrameTarget(req({ cardId: 'card-run' }), map)).toMatchObject({ kind: 'run', key: 'run-1', nodeIds: ['r1'] })
    expect(resolveFrameTarget(req({ cardId: 'card-group' }), map)).toMatchObject({ kind: 'group', key: 'ops::Monitoring' })
    expect(resolveFrameTarget(req({ cardId: 'card-decided' }), map)).toMatchObject({ ok: false, status: 404 })
  })
  it('group: unique name resolves; a name in two projects without projectId is a 409 listing BOTH projects, never the first match', () => {
    expect(resolveFrameTarget(req({ group: 'checkers' }), map)).toMatchObject({ kind: 'group', key: 'risk::Checkers', nodeIds: ['a2'] })
    const ambiguous = resolveFrameTarget(req({ group: 'Leads' }), map)
    expect(ambiguous).toMatchObject({ ok: false, status: 409 })
    expect((ambiguous as { candidates: string[] }).candidates.toSorted()).toEqual(['ops', 'risk'])
    expect(resolveFrameTarget(req({ group: 'Leads', projectId: 'ops' }), map)).toMatchObject({ kind: 'group', key: 'ops::Leads', nodeIds: ['a3'] })
    expect(resolveFrameTarget(req({ group: 'Checkers', projectId: 'ops' }), map)).toMatchObject({ ok: false, status: 404 })
  })
  it('two groups in ONE project answering to the same name → 409 naming the group keys; a key selects exactly one', () => {
    const both = { ...map, containers: [...containers, { ...container('group', 'ops', 'Lead', box(990, 200, 120, 80), 'ops::@leadership'), names: ['Leads', 'Lead'] }] }
    const amb = resolveFrameTarget(req({ group: 'Leads', projectId: 'ops' }), both) as { status: number; candidates: string[]; error: string }
    expect(amb.status).toBe(409); expect(amb.candidates.toSorted()).toEqual(['ops::@leadership', 'ops::Leads']); expect(amb.error).toMatch(/keys/)
    expect(resolveFrameTarget(req({ group: 'ops::@leadership' }), both)).toMatchObject({ kind: 'group', key: 'ops::@leadership' })
  })
  it('projectId alone → the project region, lighting every card in it; no subject → the whole map', () => {
    expect(resolveFrameTarget(req({ projectId: 'risk' }), map)).toEqual({ kind: 'project', key: 'risk', box: box(-20, -40, 500, 300), nodeIds: ['a1', 'a2'] })
    expect(resolveFrameTarget(req({ projectId: 'Payment Operations' }), map)).toMatchObject({ kind: 'project', key: 'ops' })
    expect(resolveFrameTarget(req({ projectId: 'ghost' }), map)).toMatchObject({ ok: false, status: 404 })
    expect(resolveFrameTarget(req({}), map)).toEqual({ kind: 'map', key: '*', nodeIds: [] })
  })
})

describe('parseFrameRequest', () => {
  it('defaults: 900 ms, ease-in-out, no focus; named zooms and bounded numbers', () => {
    expect(req({})).toMatchObject({ durationMs: 900, easing: 'ease-in-out', focus: false, clearFocus: false })
    expect(req({ zoom: 'far' }).zoom).toBe('far'); expect(req({ zoom: 1.5 }).zoom).toBe(1.5)
  })
  it('refuses what it cannot honour, naming the accepted values', () => {
    for (const [body, msg] of [
      [{ zoom: 'close' }, /zoom must be one of far, mid, near/], [{ zoom: 9 }, /zoom/], [{ durationMs: -1 }, /durationMs/], [{ durationMs: 60_000 }, /durationMs/],
      [{ easing: 'bounce' }, /easing must be one of/], [{ focus: 'yes' }, /focus must be a boolean/], [{ focus: true, clearFocus: true }, /cannot both/],
      [{ paneId: 'a', cardId: 'b' }, /paneId or cardId/], [{ paneId: 7 }, /paneId must be a string/],
    ] as const) {
      const p = parseFrameRequest(body)
      expect(p.ok, JSON.stringify(body)).toBe(false)
      expect((p as { error: string }).error).toMatch(msg)
    }
  })
})
