/** GAPS 10 (founder 17 Sep: "the link between a new agent and its creator is not visible"): a persistent structural
 *  trace creator → created — from the spawn record, else the first delegation — distinct from message traffic, kept to
 *  the group's port when the created agent's group is collapsed, drawn at every zoom. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { homeMapModel, type HomeAgent } from './home-map-model'

const agent = (i: number, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}`, state: 'idle', projectId: 'proj', projectName: 'Proj', group, ...extra })
const delegation = (from: HomeAgent, to: HomeAgent, at: number): AgentInteraction => ({ id: `d${at}`, at, updatedAt: at, source: from, target: to, kind: 'delegation', status: 'delivered', text: 'do it', truncated: false })

describe('creator → created trace', () => {
  const lead = agent(1, 'Lead', { agentIdentity: { name: 'Lead', role: 'Lead', source: 'user' } })
  const worker = agent(2, 'Backend', { spawnedBy: 'p1' }), other = agent(3, 'Backend'), peer = agent(4, 'Backend', { spawnedBy: 'p2' })
  it('spawn from a lead → exactly one trace lead → agent, kind spawned, keyed by the created pane', () => {
    const m = homeMapModel([], [lead, worker, other], [])
    const traces = m.links.filter(l => l.kind === 'spawned')
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ from: 'p1', to: 'p2', key: 'spawned:p2' })
    expect(m.links.filter(l => l.kind === 'message')).toHaveLength(0)
  })
  it('a worker spawned by a worker traces to that worker; an agent nobody spawned or delegated to has no trace', () => {
    const m = homeMapModel([], [lead, worker, other, peer], [])
    expect(m.links.filter(l => l.kind === 'spawned').map(l => `${l.from}→${l.to}`).sort()).toEqual(['p1→p2', 'p2→p4'])
  })
  it('without a spawn record the first delegation received is the creator; later delegations add message links, not traces', () => {
    const m = homeMapModel([], [lead, other, worker], [delegation(worker, other, 2000), delegation(lead, other, 1000)])
    const traces = m.links.filter(l => l.kind === 'spawned')
    expect(traces.map(l => `${l.from}→${l.to}`).sort()).toEqual(['p1→p2', 'p1→p3'])
  })
  it('the created agent inside a collapsed group: the trace goes to the group node (its port), once', () => {
    const m = homeMapModel([], [lead, worker, other], [], { collapsedGroups: ['proj::Backend'] })
    const traces = m.links.filter(l => l.kind === 'spawned')
    expect(traces).toHaveLength(1)
    expect(traces[0].from).toBe('p1'); expect(traces[0].to).toBe('group:proj::Backend')
  })
})
