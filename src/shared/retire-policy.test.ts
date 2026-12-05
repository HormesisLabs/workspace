import { describe, expect, it } from 'vitest'
import { handoffsFor, retireDecision, RETIRE_DEFAULTS, type RetireInput, type RetireKeepCode } from './retire-policy'

const NOW = 1_800_000_000_000, MIN = 60_000
const base = (over: Partial<RetireInput> = {}): RetireInput => ({ paneId: 'p', name: 'Amira A.', group: 'Frontend', lead: false, state: 'idle', lastAgentOutputAt: NOW - 50 * MIN, lastHumanInputAt: null, parkedMessages: 0, handoffs: [], lanes: [], monitor: false, draft: false, ...over })
const codes = (i: RetireInput, mode: 'live' | 'dry-run' = 'live') => retireDecision(i, NOW, RETIRE_DEFAULTS, mode).keeps.map(k => k.code)

describe('retireDecision — the policy table', () => {
  it('retires an idle pane with no open work, and says why', () => {
    const d = retireDecision(base(), NOW)
    expect(d.retire).toBe(true); expect(d.keeps).toEqual([]); expect(d.reason).toMatch(/^Idle 50 min/)
  })
  it.each<[string, Partial<RetireInput>, RetireKeepCode]>([
    ['recent output', { lastAgentOutputAt: NOW - 30 * MIN }, 'recently-active'],
    ['recent key press', { lastHumanInputAt: NOW - 5 * MIN }, 'recently-active'],
    ['lead flag', { lead: true }, 'lead'],
    ['Lead group', { group: 'Lead' }, 'lead'],
    ['orchestrator group', { group: 'Orchestrator' }, 'lead'],
    ['monitor or loop', { monitor: true }, 'monitor-or-loop'],
    ['always-on perma agent', { perma: 'always-on' }, 'perma-agent'],
    ['scheduled perma agent', { perma: 'scheduled' }, 'perma-agent'],
    ['pinned Keep', { pinned: true }, 'pinned'],
    ['scheduled graph node', { scheduledGraphNode: true }, 'scheduled-graph-node'],
    ['unfinished graph node', { graphNode: { run: 'QC', node: 'prepare', state: 'running' } }, 'open-graph-node'],
    ['parked message', { parkedMessages: 1 }, 'parked-message'],
    ['human draft', { draft: true }, 'human-draft'],
    ['awaiting a human answer', { state: 'awaiting' }, 'needs-you'],
    ['the caller', { isCaller: true }, 'caller'],
    ['open lane as owner', { lanes: [{ id: 'hr-x', role: 'owner', state: 'working' }] }, 'open-lane'],
    ['open lane as reviewer', { lanes: [{ id: 'hr-x', role: 'reviewer', state: 'reviewing' }] }, 'open-lane'],
    ['failed lane (owner still fixing)', { lanes: [{ id: 'hr-x', role: 'owner', state: 'failed' }] }, 'open-lane'],
  ])('%s keeps it with a visible reason', (_, over, code) => {
    const d = retireDecision(base(over), NOW)
    expect(d.retire).toBe(false); expect(d.keeps.map(k => k.code)).toContain(code)
    expect(d.keeps.every(k => k.detail.length > 0)).toBe(true)
  })
  it('an on-demand perma agent and a closed lane as integrator do not keep', () => {
    expect(retireDecision(base({ perma: 'on-demand' }), NOW).retire).toBe(true)
    expect(retireDecision(base({ lanes: [{ id: 'x', role: 'integrator', state: 'staged' }] }), NOW).retire).toBe(true)
  })
  it('lane-closed fast path: every lane passed/staged/shipped/dropped → a candidate after 10 min idle', () => {
    for (const state of ['passed', 'staged', 'shipped', 'dropped']) {
      const d = retireDecision(base({ lastAgentOutputAt: NOW - 12 * MIN, lanes: [{ id: 'a', role: 'owner', state }, { id: 'b', role: 'reviewer', state: 'shipped' }] }), NOW)
      expect(d.retire, state).toBe(true); expect(d.fastPath).toBe(true); expect(d.floorMs).toBe(10 * MIN); expect(d.reason).toMatch(/lanes closed/)
    }
    expect(codes(base({ lastAgentOutputAt: NOW - 8 * MIN, lanes: [{ id: 'a', role: 'owner', state: 'passed' }] }))).toEqual(['recently-active'])
    // One lane still open: no fast path, the normal floor applies too.
    const mixed = retireDecision(base({ lastAgentOutputAt: NOW - 12 * MIN, lanes: [{ id: 'a', role: 'owner', state: 'passed' }, { id: 'b', role: 'owner', state: 'working' }] }), NOW)
    expect(mixed.fastPath).toBe(false); expect(mixed.keeps.map(k => k.code)).toEqual(['open-lane', 'recently-active'])
  })
  it('ledger fallback (no lane store): an unanswered delegation or review < 24 h keeps; answered, failed or older does not', () => {
    const noStore = (handoffs: RetireInput['handoffs']) => base({ lanes: undefined, handoffs })
    expect(codes(noStore([{ id: '1', at: NOW - 3 * 3_600_000, kind: 'delegation', direction: 'incoming', peer: 'pm', peerName: 'PM', status: 'delivered' }]))).toEqual(['open-delegation'])
    expect(codes(noStore([{ id: '1', at: NOW - 3 * 3_600_000, kind: 'review', direction: 'outgoing', peer: 'r', status: 'delivered' }]))).toEqual(['open-delegation'])
    expect(codes(noStore([{ id: '1', at: NOW - 3 * 3_600_000, kind: 'delegation', direction: 'incoming', peer: 'pm', status: 'delivered', answeredAt: NOW - 2 * 3_600_000 }]))).toEqual([])
    expect(codes(noStore([{ id: '1', at: NOW - 3 * 3_600_000, kind: 'delegation', direction: 'incoming', peer: 'pm', status: 'failed' }]))).toEqual([])
    expect(codes(noStore([{ id: '1', at: NOW - 25 * 3_600_000, kind: 'delegation', direction: 'incoming', peer: 'pm', status: 'delivered' }]))).toEqual([])
    expect(codes(noStore([{ id: '1', at: NOW - 1 * 3_600_000, kind: 'message', direction: 'incoming', peer: 'pm', status: 'delivered' }]))).toEqual([])
    // With a lane store the ledger is not consulted (the D48 false keep: reports arrive by file).
    expect(codes(base({ lanes: [], handoffs: [{ id: '1', at: NOW - 3_600_000, kind: 'delegation', direction: 'incoming', peer: 'pm', status: 'delivered' }] }))).toEqual([])
  })
  it('fails closed on evidence it could not gather in live mode; the dry run reports it instead', () => {
    const blind = base({ monitor: undefined, draft: undefined })
    expect(codes(blind)).toEqual(['evidence-missing'])
    const dry = retireDecision(blind, NOW, RETIRE_DEFAULTS, 'dry-run')
    expect(dry.retire).toBe(true); expect(dry.unchecked).toEqual(['monitor', 'draft'])
    // No recorded activity at all is unknown, never "idle forever".
    const silent = retireDecision(base({ lastAgentOutputAt: null, lastHumanInputAt: null }), NOW, RETIRE_DEFAULTS, 'dry-run')
    expect(silent.retire).toBe(false); expect(silent.unchecked).toContain('activity')
  })
  it('disabled or a custom idle floor', () => {
    expect(codes(base(), 'live')).toEqual([])
    expect(retireDecision(base(), NOW, { ...RETIRE_DEFAULTS, enabled: false }).keeps.map(k => k.code)).toEqual(['disabled'])
    expect(retireDecision(base(), NOW, { ...RETIRE_DEFAULTS, idleMin: 60 }).keeps.map(k => k.code)).toEqual(['recently-active'])
  })
})

describe('handoffsFor', () => {
  it('marks a hand-off answered when the other side writes back later, in either direction', () => {
    const ag = (paneId: string, title: string) => ({ paneId, title })
    const L = [
      { id: 'd1', at: 100, kind: 'delegation' as const, status: 'delivered', source: ag('pm', 'PM'), target: ag('me', 'Me') },
      { id: 'r1', at: 200, kind: 'message' as const, status: 'delivered', source: ag('me', 'Me'), target: ag('pm', 'PM') },
      { id: 'd2', at: 300, kind: 'review' as const, status: 'delivered', source: ag('me', 'Me'), target: ag('rev', 'Reviewer') },
      { id: 'x', at: 400, kind: 'message' as const, status: 'delivered', source: ag('pm', 'PM'), target: ag('rev', 'Reviewer') },
    ]
    const h = handoffsFor('me', L)
    expect(h.map(x => [x.id, x.direction, x.peer, x.answeredAt])).toEqual([['d1', 'incoming', 'pm', 200], ['r1', 'outgoing', 'pm', undefined], ['d2', 'outgoing', 'rev', undefined]])
  })
})
