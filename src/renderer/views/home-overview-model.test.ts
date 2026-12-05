import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { GraphRunView } from './graph-model'
import { conversation, groupAgents, messageConnections, messageOpacity, openRequests, replyChain, runCard, runCoordinator } from './home-overview-model'

const lead = { sessionId: 'lead-s', paneId: 'lead', projectId: 'birdbite', title: 'BirdBite Codex Lead' }
const orch = { sessionId: 'orch-s', paneId: 'orch', projectId: 'hw', title: 'Orchestrator · builds + fixes' }
const msg = (id: string, at: number, extra: Partial<AgentInteraction> = {}): AgentInteraction =>
  ({ id, at, updatedAt: at, source: lead, target: orch, kind: 'delegation', status: 'delivered', text: `request ${id}`, truncated: false, ...extra })

describe('message traffic', () => {
  it('aggregates repeated traffic into one cross-project connection and fades it with age', () => {
    const now = 10_000_000
    const receipts = [msg('ef8f6e82', now - 60_000), msg('ba15946c', now - 30_000)]
    const [c] = messageConnections(receipts, { now })
    expect(c.items.map((i) => i.id)).toEqual(['ba15946c', 'ef8f6e82'])
    expect(c.crossProject).toBe(true)
    expect(c.unresolved).toBe(2)
    expect(messageOpacity(now, now)).toBe(1)
    expect(messageOpacity(now - 20 * 60_000, now)).toBeCloseTo(0.5)
    expect(messageOpacity(now - 24 * 3_600_000, now)).toBe(0.14)
  })

  it('drops arrows outside the time window without touching history', () => {
    const now = 10_000_000
    const receipts = [msg('old', now - 3 * 3_600_000)]
    expect(messageConnections(receipts, { now, windowMs: 3_600_000 })).toHaveLength(0)
    expect(messageConnections(receipts, { now })).toHaveLength(1)
    expect(openRequests(receipts).map((r) => r.id)).toEqual(['old'])
  })

  it('keeps a request open until a DELIVERED reply links to it, and shows the reply chain', () => {
    const request = msg('req', 1)
    const pending = msg('rep1', 2, { kind: 'reply', replyTo: 'req', source: orch, target: lead, status: 'pending' })
    expect(openRequests([request, pending]).map((r) => r.id)).toEqual(['req'])
    const reply = { ...pending, id: 'rep2', status: 'delivered' as const }
    expect(openRequests([request, reply])).toEqual([])
    expect(replyChain([request, reply], reply).map((r) => r.id)).toEqual(['req'])
    expect(conversation([request, reply], 'lead', 'orch').map((r) => r.id)).toEqual(['req', 'rep2'])
  })

  it('never merges an unidentified sender with a real pane', () => {
    const external = msg('x', 5, { source: { sessionId: 'external', title: 'Unidentified caller' } })
    const keys = messageConnections([external, msg('y', 6)], { now: 10 }).map((c) => c.key)
    expect(keys).toEqual(['lead→orch', 'external→orch'])
  })
})

describe('run cards and coordinators', () => {
  const base: GraphRunView = {
    runId: 'r1', graph: 'Pipeline completion', root: '/bb', domainId: 'birdbite', activityCheckedAt: 1000,
    nodes: {
      rendering_edges: { state: 'running', attempts: 0, paneId: 'w1', liveAgentState: 'working' } as never,
      rendering_edges_review: { state: 'pending', attempts: 0 } as never,
      domains: { state: 'passed', attempts: 0 } as never,
      domains_review: { state: 'passed', attempts: 0 } as never,
    },
    edges: {}, verifies: { rendering_edges_review: 'rendering_edges', domains_review: 'domains' },
  }
  it('summarises accepted/total producers and the current task', () => {
    const card = runCard(base, 1500)
    expect(card).toMatchObject({ state: 'working', accepted: 1, total: 2, focus: { kind: 'task', node: 'rendering_edges' } })
  })
  it('puts a blocker ahead of the current task and reports completion honestly', () => {
    const needs = { ...base, nodes: { ...base.nodes, rendering_edges: { ...base.nodes.rendering_edges, liveAgentState: 'blocked' } } }
    expect(runCard(needs as GraphRunView, 1500)).toMatchObject({ state: 'needs-you', focus: { kind: 'blocker' } })
    const awaiting = { ...base, nodes: { ...base.nodes, rendering_edges: { ...base.nodes.rendering_edges, liveAgentState: 'awaiting' } } }
    expect(runCard(awaiting as GraphRunView, 1500)).toMatchObject({ state: 'waiting', label: 'Awaiting answer', focus: { kind: 'blocker' } })
    expect(runCard({ ...base, finished: { ok: true, at: 2, reason: 'completed' } }, 1500)).toMatchObject({ state: 'completed', label: 'Completed' })
    expect(runCard({ ...base, activityCheckedAt: 0 }, 1500).state).toBe('scheduling')
  })
  it('names a coordinator only from recorded provenance', () => {
    expect(runCoordinator(base, [base])).toBeUndefined()
    const launched = { ...base, launchedBy: { sessionId: 'lead-s', paneId: 'lead', title: 'BirdBite Codex Lead' } }
    expect(runCoordinator(launched, [launched])).toEqual({ paneId: 'lead', title: 'BirdBite Codex Lead', via: 'launcher' })
    const child = { ...base, runId: 'c', parentRunId: 'r1', parentNodeId: 'rendering_edges' }
    expect(runCoordinator(child, [base, child])).toMatchObject({ paneId: 'w1', via: 'parent-node' })
  })
})

describe('agent groups', () => {
  it('groups by sidebar group with counts, stable order, ungrouped last, unknown kept distinct', () => {
    const agents = [
      { sessionId: 'b', paneId: 'b', group: 'Backend', state: 'working' },
      { sessionId: 'u', paneId: 'u', group: null, state: 'idle' },
      { sessionId: 'a', paneId: 'a', group: 'Backend', state: 'awaiting' },
      { sessionId: 'l', paneId: 'l', group: 'Lead', state: 'starting' },
    ]
    const groups = groupAgents(agents, { a: 1, b: 2 })
    expect(groups.map((g) => g.name)).toEqual(['Backend', 'Lead', 'Ungrouped'])
    expect(groups[0]).toMatchObject({ working: 1, needs: 1, unknown: 0 })
    expect(groups[0].agents.map((a) => a.paneId)).toEqual(['a', 'b'])
    expect(groups[1].unknown).toBe(1)
  })
})

// ── Operations console ────────────────────────────────────────────────────
import { comparableRuns, estimateLabel, leadWorkplates, nodeWorkState, runEstimate, runOutcome, runProgress, taskLabel } from './home-overview-model'
import type { GraphRunView as ConsoleRun } from './graph-model'

const T0 = 1_000_000_000
const pipeline = (over: Partial<ConsoleRun> & { nodes?: ConsoleRun['nodes'] } = {}): ConsoleRun => ({
  runId: 'live', graph: 'Feature X', graphId: '/p/.hormesis/graphs/x.json', version: 'v1', root: '/p', domainId: 'p', startedAt: T0, activityCheckedAt: T0 + 60 * 60_000,
  nodes: ({
    build: { state: 'passed', attempts: 1 }, build_review: { state: 'passed', attempts: 0 },
    wire: { state: 'awaiting-verify', attempts: 0, paneId: 'w', liveAgentState: 'idle' }, wire_review: { state: 'running', attempts: 0, reviewAttempts: 1, paneId: 'r', liveAgentState: 'working' },
    ship: { state: 'pending', attempts: 0 },
  }) as ConsoleRun['nodes'],
  edges: { build: [], build_review: ['build'], wire: ['build'], wire_review: ['wire'], ship: ['wire'] },
  verifies: { build_review: 'build', wire_review: 'wire' },
  ...over,
})
const done = (runId: string, minutes: number, over: Partial<ConsoleRun> = {}): ConsoleRun => {
  const base = pipeline({ runId, startedAt: T0 - 86_400_000, ...over })
  return { ...base, nodes: Object.fromEntries(Object.keys(base.nodes).map(k => [k, { state: 'passed', attempts: 0 }])), finished: { ok: true, at: base.startedAt! + minutes * 60_000, reason: 'completed' } }
}

it('maps recorded node states to distinct work states; delivery or a stale pane never makes work', () => {
  expect(nodeWorkState({ state: 'passed', liveAgentState: 'working' }, true)).toBe('accepted')
  expect(nodeWorkState({ state: 'running', liveAgentState: 'working' }, false)).toBe('unknown')
  expect(nodeWorkState({ state: 'running', liveAgentState: 'blocked' }, true)).toBe('needs-you')
  expect(nodeWorkState({ state: 'running', liveAgentState: 'awaiting' }, true)).toBe('waiting')
  expect(nodeWorkState({ state: 'awaiting-verify', liveAgentState: 'idle' }, true)).toBe('review')
  expect(nodeWorkState({ state: 'pending' }, true)).toBe('pending')
  expect(nodeWorkState({ state: 'running', liveAgentState: 'idle' }, true)).toBe('idle')
})

it('counts stages, review gates and retries from the record, not from time', () => {
  const p = runProgress(pipeline(), [], T0 + 60 * 60_000)
  expect(p.stages.map(s => [s.id, s.state])).toEqual([['build', 'accepted'], ['wire', 'review'], ['ship', 'pending']])
  expect(p.stages[0]).toMatchObject({ sentBack: 1, gate: { id: 'build_review', state: 'accepted' } })
  expect(p.stages[1].gate).toMatchObject({ id: 'wire_review', state: 'working', incomplete: 1 })
  expect(p.accepted).toBe(1)
  expect(p.retries).toBe(2)
})

it('gives no ETA without enough comparable history, and never mixes other graphs, versions, projects or stages', () => {
  const live = pipeline()
  const now = T0 + 20 * 60_000
  const noise = [done('other-version', 30, { version: 'v2' }), done('other-project', 30, { domainId: 'q' }), done('other-graph', 30, { graphId: '/p/y.json' }),
    { ...done('stopped', 30), finished: { ok: false, at: T0, reason: 'stopped' as const } }, done('fewer-stages', 30, { nodes: { build: { state: 'passed', attempts: 0 } }, verifies: {} })]
  expect(comparableRuns(live, noise)).toEqual([])
  expect(runEstimate(live, [...noise, done('a', 40), done('b', 60)], now)).toEqual({ kind: 'insufficient', samples: 2, needed: 3 })
  expect(estimateLabel(runEstimate(live, [], now))).toBe('ETA · not enough history')
})

it('estimates a remaining range from comparable runs, flags retries beyond history and waiting on you, and gives up past the longest', () => {
  const history = [done('a', 40), done('b', 60), done('c', 90)]
  const now = T0 + 30 * 60_000
  expect(runEstimate(pipeline(), history, now)).toEqual({ kind: 'range', low: 10 * 60_000, high: 60 * 60_000, samples: 3, retriesBeyondHistory: true, waitingOnYou: false })
  const blocked = pipeline({ activityCheckedAt: now, nodes: { ...pipeline().nodes, wire: { state: 'running', attempts: 0, paneId: 'w', liveAgentState: 'blocked' } } })
  expect(runEstimate(blocked, history, now)).toMatchObject({ kind: 'range', waitingOnYou: true })
  expect(estimateLabel(runEstimate(blocked, history, now))).toBe('ETA 10m–1h · 3 comparable runs · paused on you · more retries than history')
  expect(runEstimate(pipeline(), history, T0 + 95 * 60_000)).toEqual({ kind: 'exceeded', samples: 3, longest: 90 * 60_000 })
})

it('distinguishes queued from working and has no estimate for finished or interrupted runs', () => {
  const history = [done('a', 40), done('b', 60), done('c', 90)]
  const queued = pipeline({ nodes: Object.fromEntries(Object.keys(pipeline().nodes).map(k => [k, { state: 'pending', attempts: 0 }])) })
  expect(runEstimate(queued, history, T0 + 5 * 60_000)).toEqual({ kind: 'queued' })
  expect(runEstimate(done('finished', 30), history, T0)).toBeUndefined()
  expect(runEstimate({ ...pipeline(), interrupted: true }, history, T0)).toBeUndefined()
})

it('identifies leads only from the Lead group, recorded coordination, or sent delegations — not from plain messages', () => {
  const now = T0 + 60 * 60_000
  const child = pipeline({ runId: 'child', parentRunId: 'parent', parentNodeId: 'integrate' })
  const launched = pipeline({ runId: 'launched', launchedBy: { sessionId: 's', paneId: 'coord', title: 'Coordinator' } })
  const receipts = [
    { id: 'd', at: 1, updatedAt: 1, kind: 'delegation' as const, status: 'delivered' as const, text: 'Do X', truncated: false, source: { sessionId: 'a', paneId: 'assigner', title: 'A' }, target: { sessionId: 'b', paneId: 'worker', title: 'Worker' } },
    { id: 'm', at: 2, updatedAt: 2, kind: 'message' as const, status: 'delivered' as const, text: 'hi', truncated: false, source: { sessionId: 'c', paneId: 'chatty', title: 'Chatty' }, target: { sessionId: 'b', paneId: 'worker', title: 'Worker' } },
  ]
  const plates = leadWorkplates([{ paneId: 'grouped', group: 'Lead' }, { paneId: 'chatty', group: 'Backend' }], [launched, child], receipts, now)
  expect([...plates.keys()].sort()).toEqual(['assigner', 'coord', 'grouped'])
  expect(plates.get('coord')).toMatchObject({ waitingOnRuns: 1, downstream: { review: 1, pending: 1 } })
  expect(plates.get('assigner')!.awaitingReplies.map(r => r.target.title)).toEqual(['Worker'])
  expect(plates.get('grouped')!.roles).toEqual([{ kind: 'lead-group', text: 'Lead group' }])
})

it('#107: a user-sourced Lead identity is Leadership evidence even outside the Lead group; the automatic label is not', () => {
  const plates = leadWorkplates([
    { paneId: 'promoted', group: 'Backend', agentIdentity: { role: 'Lead', source: 'user' } },
    { paneId: 'auto', group: 'Backend', agentIdentity: { role: 'Lead', source: 'automatic' } },
    { paneId: 'both', group: 'Lead', agentIdentity: { role: 'Lead', source: 'user' } },
  ], [], [], T0)
  expect([...plates.keys()].sort()).toEqual(['both', 'promoted'])
  expect(plates.get('promoted')!.roles).toEqual([{ kind: 'lead-group', text: 'Promoted lead' }])
  expect(plates.get('both')!.roles).toEqual([{ kind: 'lead-group', text: 'Lead group' }])
})

it('turns briefs into task labels without paths or boilerplate', () => {
  expect(taskLabel('Work in /Users/me/Work/HW. Shared dirty tree: preserve. You are Martin N. — Interface Specialist. Own renderer files.')).toBe('Interface Specialist')
  expect(taskLabel('Read /Users/me/x/WORK.md and /tmp/y. Repair replay coverage for historical months.')).toBe('Repair replay coverage for historical months.')
  expect(taskLabel('Work in /Users/me/project.')).toBeUndefined()
})

it('summarises an outcome from recorded dependencies and subgraphs only', () => {
  const parent = pipeline({ runId: 'parent', nodes: { ...pipeline().nodes, ship: { state: 'pending', attempts: 0 } } })
  const sub = pipeline({ runId: 'sub', graph: 'Subtask', parentRunId: 'parent', parentNodeId: 'ship' })
  const failed = { ...pipeline({ runId: 'bad', graph: 'Docs', parentRunId: 'parent', parentNodeId: 'ship' }), finished: { ok: false, at: T0, reason: 'failed' as const } }
  const outcome = runOutcome(parent, [parent, sub, failed], T0 + 60 * 60_000)
  expect(outcome.phase).toEqual({ index: 2, of: 3, stages: ['wire'] })
  expect(outcome.next).toEqual(['wire · in review', 'ship · waits on 1 subgraph'])
  expect(outcome.blocker).toBe('Subgraph Docs failed')
  expect(runOutcome(done('all', 10), [], T0).phase).toBeUndefined()
})

it('does not presume a waiting agent is waiting for you: lead, clarification, or human from recorded provenance', async () => {
  const { responderFor, agentWorkState, runCard: card } = await import('./home-overview-model')
  const lead = { sessionId: 'l', paneId: 'lead', title: 'Atlas lead' }
  const at = (id: string, when: number, source: { sessionId: string; paneId?: string; title: string }) => ({ id, at: when, updatedAt: when, kind: 'delegation' as const, status: 'delivered' as const, text: 'x', truncated: false, source, target: { sessionId: 'w', paneId: 'worker', title: 'Worker' } })
  expect(responderFor('worker', [], [])).toEqual({ kind: 'human' })
  expect(responderFor('worker', [at('a', 10, lead)], [])).toEqual({ kind: 'lead', title: 'Atlas lead', paneId: 'lead' })
  expect(responderFor('worker', [at('a', 10, { sessionId: 'external', title: 'Unidentified caller' })], [])).toEqual({ kind: 'clarification' })
  expect(responderFor('worker', [at('a', 10, lead)], [], 20)).toEqual({ kind: 'human' })
  expect(agentWorkState('awaiting', { kind: 'lead', title: 'Atlas lead' })).toBe('waiting')
  expect(agentWorkState('blocked', { kind: 'lead', title: 'Atlas lead' })).toBe('needs-you')
  // D30: background work is never idle; unknown stays unknown. 416 (founder's pick, card fc90687e): it draws as monitoring.
  expect(agentWorkState('monitoring')).toBe('monitoring')
  expect(agentWorkState('unknown')).toBe('unknown')
  const now = T0
  const child = pipeline({ runId: 'c', activityCheckedAt: now, parentRunId: 'p', parentNodeId: 'integrate', nodes: ({ wire: { state: 'running', attempts: 0, paneId: 'w', liveAgentState: 'awaiting' } }) as ConsoleRun['nodes'], edges: {}, verifies: {} })
  expect(card(child, now)).toMatchObject({ state: 'waiting', label: 'Awaiting answer', focus: { kind: 'blocker', text: 'wire waiting for lead · integrate' } })
  const orphan = { ...child, parentRunId: undefined, parentNodeId: undefined }
  expect(card(orphan, now).focus?.text).toBe('wire awaiting clarification (responder not recorded)')
  const stopped = { ...pipeline({ activityCheckedAt: now, nodes: ({ wire: { state: 'running', attempts: 0, paneId: 'w', liveAgentState: 'working' } }) as ConsoleRun['nodes'], edges: {}, verifies: {} }), finished: { ok: false, at: now, reason: 'stopped' as const } }
  expect(card(stopped, now).label).toBe('Scheduling stopped · 1 still working')
})
