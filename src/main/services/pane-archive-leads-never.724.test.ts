/** 724 (founder, 28 Nov: "we're also putting leads to sleep that shouldn't sleep and are active"). At 30 of 30 each queued
 *  spawn made the budget sleep an idle pane: PROD Lead 24 min after a restart, a PM, the Secretary and a Lead-group agent. */
import { describe, expect, it } from 'vitest'
import type { GcInteraction, GcLane, GcPane, GcSnapshot } from './agent-gc'
import { criticalHold, evaluateAgentForArchive, stalledHold, type ArchiveOptions, type ArchiveRules, type ArchiveSignals } from './pane-archive'

const NOW = 1_800_000_000_000
const MIN = 60_000
const pane = (over: Partial<GcPane> = {}): GcPane => ({
  paneId: 'p', sessionId: 's-p', tabId: 't', kind: 'claude', title: 'Agent', projectId: 'hw', group: 'Backend', state: 'idle', suspended: false, archived: false, visible: false, pinned: false,
  conversationId: 'conv', lastAgentOutputAt: NOW - 3 * 60 * MIN, lastHumanInputAt: 0, lastOutputAt: NOW - 3 * 60 * MIN, ...over,
} as GcPane)
const clear: ArchiveSignals = { monitor: { active: false, evidence: [] } }
const keeps = (rules: ArchiveRules, sig: Partial<ArchiveSignals> = {}, over: Partial<GcPane> = {}, lanes: GcLane[] = [], opts: Partial<ArchiveOptions> = {}) => {
  const p = pane(over)
  const gc: GcSnapshot = { now: NOW, panes: [p], runs: [], interactions: [], assignments: [], lanes, isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1 }
  return evaluateAgentForArchive({ gc, signals: new Map([['p', { ...clear, ...sig }]]), shells: [], archived: [] }, p, { olderThanMs: 5 * MIN, rules, ...opts }).keeps.map((k) => k.code)
}
const lane = (over: Partial<GcLane>): GcLane => ({ id: 'l1', state: 'working', ownerPaneId: 'x', reviewerPaneId: 'y', updatedAt: NOW - 60 * MIN, ...over } as GcLane)
const user = (role: string, name = 'Ava V.') => ({ name, role, source: 'user' }) as ArchiveSignals['identity']
const BUDGET: ArchiveRules[] = ['slot', 'suspend']

describe('724 · the budget never sleeps a lead to make room, idle or not', () => {
  it.each(BUDGET)('%s: a lead with nothing open stays', (rules) => {
    expect(keeps(rules, { identity: user('PM') })).toContain('lead')
    expect(keeps(rules, { identity: user('PROD Lead') })).toContain('lead')
    expect(keeps(rules, { identity: user('Release coordinator') })).toContain('lead')
    expect(keeps(rules, { fleetRole: 'chief' })).toContain('lead')
  })
  it.each(BUDGET)('%s: anyone in the Lead group stays, an agent-spawned helper and the Secretary too', (rules) => {
    expect(keeps(rules, { creator: 'other' }, { group: 'Lead' })).toContain('lead')
    expect(keeps(rules, { creator: 'other', identity: user('Secretary') }, { group: 'Lead' })).toContain('lead')
    expect(keeps(rules, { leftLeadAt: NOW - MIN })).toContain('lead')
  })
  it('a human\'s own ask for a slot does not sleep a lead either, on both of its passes', () => {
    for (const rules of ['policy', 'demand'] as const) expect(keeps(rules, { identity: user('PM') }, {}, [], { makingRoom: true })).toContain('lead')
  })
  it('the idle timer, not making room, is unchanged', () => {
    expect(keeps('policy', { identity: user('PM') })).not.toContain('lead')
  })
})

describe('724 · nor an agent working with others, asked by the founder, or just woken', () => {
  it.each(BUDGET)('%s: owner, reviewer or integrator of an open lane stays', (rules) => {
    expect(keeps(rules, {}, {}, [lane({ state: 'delivered', ownerPaneId: 'p' })])).toContain('open-lane')
    expect(keeps(rules, {}, {}, [lane({ state: 'failed', reviewerPaneId: 'p' })])).toContain('open-lane')
    expect(keeps(rules, {}, {}, [lane({ state: 'working', integratorPaneId: 'p' })])).toContain('open-lane')
    expect(keeps(rules, {}, {}, [lane({ state: 'passed', integratorPaneId: 'p' })])).toContain('open-lane')
  })
  it('a lane that is over for it, or untouched for a day, holds nobody', () => {
    expect(keeps('slot', {}, {}, [lane({ state: 'passed', ownerPaneId: 'p' })])).toEqual([])
    expect(keeps('slot', {}, {}, [lane({ state: 'working', integratorPaneId: 'p', updatedAt: NOW - 25 * 60 * MIN })])).toEqual([])
  })
  it.each(BUDGET)('%s: a pane with a founder ask stays', (rules) => {
    expect(keeps(rules, { decisionPending: 'judge card' })).toContain('needs-you')
    expect(keeps(rules, { needsYou: 1 })).toContain('needs-you')
  })
  it.each(BUDGET)('%s: woken or restarted under 30 min ago stays', (rules) => {
    expect(keeps(rules, { wokeAt: NOW - 24 * MIN })).toContain('recent-wake')
    expect(keeps(rules, { wokeAt: NOW - 31 * MIN })).toEqual([])
  })
  it.each(BUDGET)('%s: an agent waiting on others stays', (rules) => {
    const p = pane()
    const gc: GcSnapshot = { now: NOW, panes: [p, pane({ paneId: 'w', sessionId: 's-w', state: 'working', title: 'Worker' })], runs: [], assignments: [], lanes: [], isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1,
      interactions: [{ id: 'i', kind: 'delegation', status: 'accepted', source: { paneId: 'p', sessionId: 's-p' }, target: { paneId: 'w', sessionId: 's-w' }, createdAt: NOW - 10 * MIN, updatedAt: NOW - 10 * MIN }] as never }
    expect(evaluateAgentForArchive({ gc, signals: new Map([['p', clear]]), shells: [], archived: [] }, p, { olderThanMs: 5 * MIN, rules }).keeps.map((k) => k.code)).toContain('waiting-on-others')
  })
  it.each(BUDGET)('%s: a finished, idle worker still sleeps', (rules) => {
    expect(keeps(rules)).toEqual([])
  })
})

describe('724 r2', () => {
  const chief = { fleetRole: 'chief' as const, identity: user('Inspector') }
  it.each<ArchiveRules>(['slot', 'suspend', 'policy', 'demand', 'memory', 'stalled', 'failed-start'])('%s: a fleet chief keeps the lead hold whatever its other role', (rules) => {
    expect(keeps(rules, chief, {}, [], { makingRoom: rules === 'policy' || rules === 'demand' })).toContain('lead')
  })
  it('(the same predicate at critical memory and for a stuck pane)', () => {
    expect(criticalHold({ group: 'Backend' }, chief as ArchiveSignals)?.code).toBe('lead')
    expect(stalledHold({ group: 'Backend' }, { gc: {} } as never, chief as ArchiveSignals)?.code).toBe('lead')
  })
  it.each<ArchiveRules>(['policy', 'demand'])('%s, making room for a human: restarted, carded, on a lane or waited-on workers stay', (rules) => {
    const room = { makingRoom: true }
    expect(keeps(rules, { wokeAt: NOW - 24 * MIN }, {}, [], room)).toContain('recent-wake')
    expect(keeps(rules, { wokeAt: NOW - 24 * MIN }, {}, [], { ...room, wakeYields: true })).toEqual([])
    expect(keeps(rules, { decisionPending: 'judge card' }, {}, [], room)).toContain('needs-you')
    expect(keeps(rules, {}, {}, [lane({ state: 'delivered', ownerPaneId: 'p' })], room)).toContain('open-lane')
  })
})

// Founder, 30 Nov (724b): under the idle timer's rules (`policy`) a lead stays while anything is in flight.
describe('724b · what counts as coordinating', () => {
  const lead = { identity: user('PM') }
  /** The lead `p` judged by the idle timer (30 min) beside real rows for its workers, as the live snapshot has them
   *  (r3: archived targets included, `agent-gc-host.ts:361`). */
  const judge = (sig: Partial<ArchiveSignals>, others: GcPane[] = [], interactions: GcInteraction[] = [], theirs: Record<string, Partial<ArchiveSignals>> = {}) => {
    const p = pane({ lastAgentOutputAt: NOW - 40 * MIN, lastOutputAt: NOW - 40 * MIN })
    const gc: GcSnapshot = { now: NOW, panes: [p, ...others], runs: [], interactions, assignments: [], lanes: [], isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1 }
    const signals = new Map<string, ArchiveSignals>([['p', { ...clear, ...sig }], ...others.map((o) => [o.paneId, { ...clear, ...theirs[o.paneId] }] as [string, ArchiveSignals])])
    return evaluateAgentForArchive({ gc, signals, shells: [], archived: [] }, p, { olderThanMs: 30 * MIN, rules: 'policy' }).keeps.map((k) => k.code)
  }
  const worker = (over: Partial<GcPane> = {}) => pane({ paneId: 'w', sessionId: 's-w', title: 'Worker', group: 'Backend', ...over })
  /** As `liveGcSnapshotNow` adds an archived pane: idle, suspended, its archive stamp as its last output. */
  const archivedWorker = (at = NOW - 50 * MIN) => worker({ state: 'idle', suspended: true, archived: true, lastAgentOutputAt: at, lastOutputAt: at })
  const handOff = (over: Partial<GcInteraction> = {}): GcInteraction => ({ id: 'd', kind: 'delegation', status: 'delivered', at: NOW - 60 * MIN, updatedAt: NOW - 60 * MIN, source: { paneId: 'p', sessionId: 's-p' }, target: { paneId: 'w', sessionId: 's-w', title: 'Worker' }, ...over })
  const reply = (status: GcInteraction['status']): GcInteraction => ({ id: 'r', kind: 'reply', status, at: NOW - 45 * MIN, updatedAt: NOW - 45 * MIN, source: { paneId: 'w', sessionId: 's-w' }, target: { paneId: 'p', sessionId: 's-p' }, replyTo: 'd' })
  const spawned = { w: { spawnedByPaneId: 'p' } }

  it('an open lane it runs, a card or question of its own', () => {
    expect(keeps('policy', lead, {}, [lane({ state: 'passed', integratorPaneId: 'p' })])).toContain('lead')
    expect(keeps('policy', { ...lead, decisionPending: 'judge card' })).toContain('lead')
    expect(keeps('policy', { ...lead, needsYou: 1 })).toContain('lead')
  })

  // r3, required fix 2: a worker it spawned counts by its agent's state, not by being listed.
  it('a worker it spawned that is live or queued for a slot', () => {
    expect(judge(lead, [worker({ state: 'working' })], [], spawned)).toContain('lead')
    expect(judge(lead, [worker({ state: 'idle' })], [], spawned)).toContain('lead')
    expect(judge(lead, [worker({ state: 'idle', suspended: true })], [], { w: { spawnedByPaneId: 'p', queued: true } })).toContain('lead')
  })
  it('not one whose agent exited to its shell, one asleep or archived, with nothing open', () => {
    expect(judge(lead, [worker({ state: 'gone' })], [], spawned)).toEqual([])
    expect(judge(lead, [worker({ state: 'idle', suspended: true })], [], spawned)).toEqual([])
    expect(judge(lead, [archivedWorker()], [], { w: { creator: 'p' } })).toEqual([])
  })

  // r3, required fix 1 (the reviewer's probes): a worker it delegated to, with a real target row.
  it('an archived worker that owes it an answer, though the lead has spoken since the worker went to sleep', () => {
    expect(judge(lead, [archivedWorker()], [handOff()])).toContain('lead')
    // A reply that failed never reached it.
    expect(judge(lead, [archivedWorker()], [handOff(), reply('failed')])).toContain('lead')
    // So for a worker it spawned whose agent exited before answering.
    expect(judge(lead, [worker({ state: 'gone' })], [handOff()], spawned)).toContain('lead')
  })
  it('a delegated worker still working, or queued for a slot, after an interim reply', () => {
    expect(judge(lead, [worker({ state: 'working', lastAgentOutputAt: NOW - MIN })], [handOff(), reply('delivered')])).toContain('lead')
    expect(judge(lead, [worker({ state: 'idle', suspended: true })], [handOff(), reply('delivered')], { w: { queued: true } })).toContain('lead')
  })
  // r3 review (round 1 of the fix): a progress reply leaves the hand-off open; the live worker at its prompt still holds
  // the lead, and closing that same hand-off releases it.
  it('a live delegated worker at an idle prompt after a progress reply, until the hand-off closes', () => {
    const live = worker({ state: 'idle', lastAgentOutputAt: NOW - MIN, lastOutputAt: NOW - MIN })
    expect(judge(lead, [live], [handOff(), reply('delivered')])).toContain('lead')
    expect(judge(lead, [live], [handOff({ closed: true }), reply('delivered')])).toEqual([])
  })
  it('controls, the work completed: answered while asleep, or closed; never reached; or not a lead', () => {
    expect(judge(lead, [archivedWorker()], [handOff(), reply('delivered')])).toEqual([])
    expect(judge(lead, [archivedWorker()], [handOff({ closed: true })])).toEqual([])
    expect(judge(lead, [archivedWorker()], [handOff({ status: 'failed' })])).toEqual([])
    expect(judge({}, [worker({ state: 'working' })], [], spawned)).not.toContain('lead')
  })
  it('nothing in flight: no such keep', () => {
    expect(keeps('policy', lead)).toEqual([])
  })
})
