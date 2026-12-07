import { describe, it, expect } from 'vitest'
import type { LaneRecord } from '../../../shared/lanes'
import { laneWaits, laneWorkRows, projectsWithOpenLanes } from './lane-rows'
import type { HomeAgent } from '../home-map-model'

// Local noon, not a UTC instant: "today" starts at local midnight, and 1_800_000_000_000 is local midnight in UTC-8.
const NOW = new Date(2027, 0, 15, 12).getTime()
const mk = (id: string, state: LaneRecord['state'], over: Partial<LaneRecord> = {}): LaneRecord => ({
  id, project: 'hw', release: 153, title: `Lane ${id}`,
  owner: { paneId: 'p-o', sessionId: 's-o', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', sessionId: 's-r', name: 'Priya Z.' }, integrator: { paneId: 'p-i', sessionId: 's-i', name: 'Sam' }, lead: { paneId: 'p-lead', sessionId: 's-l', name: 'Orchestrator' },
  base: '/b', baseSha: null, brief: '/B.md', state, round: 1, maxRounds: 3, artifacts: { patch: '/p', sha: null, report: '/R', review: null }, gate: 'x', gateResult: null, stalled: null, required: [],
  events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: NOW - 3_600_000, updatedAt: NOW - 600_000, stateSince: NOW - 600_000, ...over,
})
const agents = [{ paneId: 'p-o', projectId: 'hw', group: 'Backend' }, { paneId: 'p-r', projectId: 'hw', group: 'Testing' }, { paneId: 'p-lead', projectId: 'hw', group: 'Lead' }] as unknown as HomeAgent[]

describe('lanes on Home', () => {
  it('one WORK row per lane, grouped by where it waits, reading owner → reviewer', () => {
    const rows = laneWorkRows([mk('a', 'reviewing'), mk('b', 'failed', { round: 2, required: ['toast 5 s'] }), mk('c', 'escalated'), mk('d', 'passed'), mk('e', 'shipped', { stateSince: NOW - 60_000 }), mk('f', 'shipped', { stateSince: NOW - 3 * 86_400_000 }), mk('g', 'assigned', { stalled: 'working for 130 min with no owner output' })], NOW)
    expect(rows.map((r) => [r.laneId, r.group])).toEqual([['a', 'In review'], ['b', 'Working'], ['c', 'Needs you'], ['d', 'Waiting'], ['e', 'Done today'], ['g', 'Working']])
    const a = rows[0]
    expect(a).toMatchObject({ source: 'lane', glyph: 'review', state: 'In review', owner: { paneId: 'p-r', title: 'Priya Z.' }, sender: { paneId: 'p-o', title: 'Nils Y.' } })
    expect(rows[1]).toMatchObject({ state: 'Fixing · round 2', reason: 'toast 5 s', owner: { paneId: 'p-o' }, sender: { paneId: 'p-r' } })
    expect(rows[2]).toMatchObject({ glyph: 'needs-you', owner: { paneId: 'p-o' } })
    expect(rows[3]).toMatchObject({ owner: { paneId: 'p-i' }, sender: { paneId: 'p-r' } })
    expect(rows[5].reason).toMatch(/no owner output/)
    expect(a.details).toMatch(/Patch: \/p\nReport: \/R\nBrief: \/B.md/)
  })

  it('the hourglass sits on the waiting side and names the other', () => {
    const waits = laneWaits([mk('a', 'reviewing'), mk('b', 'delivered'), mk('c', 'failed'), mk('d', 'passed'), mk('e', 'assigned'), mk('f', 'shipped')], agents)
    expect(waits.map((w) => [w.id, w.paneId, w.otherPaneId])).toEqual([
      ['lane:a:reviewing', 'p-o', 'p-r'], ['lane:b:delivered', 'p-o', 'p-r'], ['lane:c:failed', 'p-r', 'p-o'], ['lane:d:passed', 'p-lead', 'p-i'],
    ])
    expect(waits[1].text).toMatch(/Waiting for Priya Z.: gate, then review of Lane b/)
    expect(waits[0]).toMatchObject({ kind: 'lane', projectKey: 'hw', groupKey: 'hw::Backend' })
    expect(projectsWithOpenLanes([mk('a', 'reviewing'), mk('f', 'shipped', { project: 'other' })])).toEqual(new Set(['hw']))
  })
})
