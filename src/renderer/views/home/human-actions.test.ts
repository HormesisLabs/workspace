import { describe, expect, it } from 'vitest'
import type { WorkRow } from '../home-work-model'
import type { HomeAgent } from '../home-map-model'
import { WAIT_HORIZON_MS, agentWaitSummary, agentWaits, ageLabel, humanActionSummary, humanActions, humanKeys, paneKey, rollUp, waitKeys } from './human-actions'

const agent = (paneId: string, over: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: paneId, title: paneId, state: 'working', projectId: 'billy', group: 'Backend', displayName: paneId[0].toUpperCase() + paneId.slice(1), ...over })
const row = (over: Partial<WorkRow>): WorkRow => ({ id: 'r', source: 'prompt', task: 'Task', group: 'Needs you', state: 'x', glyph: 'needs-you', ...over })

describe('human actions (§3.8)', () => {
  it('turns Needs-you rows into plain headlines with the action that goes to the decision', () => {
    const agents = [agent('lior'), agent('nora')]
    const items = humanActions({ agents, rows: [
      row({ id: 'q', owner: { paneId: 'lior', sessionId: 'l', title: 'Lior' }, task: 'Which candidate should I rebase onto?', at: 2 }),
      row({ id: 'j', owner: { paneId: 'nora', sessionId: 'n', title: 'Nora' }, task: 'Ship 147?', judgeCardId: 'card', at: 1 }),
      row({ id: 'o', source: 'obligation', owner: { paneId: 'nora', sessionId: 'n', title: 'Nora' }, task: 'Approve scope', at: 3 }),
    ] })
    expect(items.map(i => [i.kind, i.text, i.verb])).toEqual([
      ['decision', 'Nora needs a decision: Ship 147?', 'Decide…'],
      ['question', 'Lior asks: Which candidate should I rebase onto?', 'Answer in pane'],
      ['escalation', 'Nora needs you: Approve scope', 'Open agent'],
    ])
  })
  it('WS-027 r8 #3: a parked message is a "message" item that opens the agent, counted without prose', () => {
    const items = humanActions({ agents: [agent('lior')], rows: [
      row({ id: 'inbox:pty', source: 'inbox', owner: { paneId: 'lior', sessionId: 'pty', title: 'Lior' }, task: 'Message waiting · draft in composer', at: 5, inboxSessionId: 'pty' }),
      row({ id: 'inbox:pty2', source: 'inbox', owner: { paneId: 'lior', sessionId: 'pty', title: 'Lior' }, task: '2 messages waiting · delivers in 4:32', at: 6, inboxSessionId: 'pty' }),
    ] })
    expect(items.map(i => [i.kind, i.text, i.verb, i.paneId])).toEqual([
      ['message', 'Lior has a message waiting · draft in composer', 'Open agent', 'lior'],
      ['message', 'Lior has 2 messages waiting · delivers in 4:32', 'Open agent', 'lior'],
    ])
    expect(humanActionSummary(items)).toBe('2 things need you: 2 messages waiting')
  })
  // 416 (PM ruling, 11 Oct): the hand is exactly the Needs-you rows; a pane state with no row adds nothing.
  it('counts the rows only: a blocked or asking pane with no row is not a hand', () => {
    const agents = [agent('lior', { state: 'blocked' }), agent('sam', { state: 'awaiting' }), agent('kip', { state: 'idle' })]
    const items = humanActions({ agents, rows: [row({ id: 'q', owner: { paneId: 'sam', sessionId: 's', title: 'Sam' } })] })
    expect(items.map(i => [i.id, i.kind])).toEqual([['q', 'question']])
  })
  it('never counts work that is not waiting on a person', () => {
    expect(humanActions({ agents: [agent('a')], rows: [row({ group: 'Working' }), row({ group: 'Waiting' }), row({ group: 'Done today' })] })).toEqual([])
  })
  it('names held graph steps by run and step', () => {
    const items = humanActions({ agents: [agent('w')], runs: [{ runId: 'r1', graph: 'Release contracts', root: '/', nodes: {}, edges: {}, verifies: {} }],
      rows: [row({ id: 'h', source: 'graph', runId: 'r1', nodeId: 'sign_off', owner: { paneId: 'w', sessionId: 'w', title: 'W' } })] })
    expect(items[0]).toMatchObject({ kind: 'hold', text: 'Release contracts is waiting for your sign-off at Sign off', verb: 'Open run' })
  })
  it('summarises for the tooltip', () => {
    const agents = [agent('a', { state: 'blocked' }), agent('b', { state: 'blocked' }), agent('c', { state: 'awaiting' })]
    const rows = [row({ id: 'pa', approval: true, task: 'needs approval', owner: { paneId: 'a', sessionId: 'a', title: 'A' } }), row({ id: 'pb', approval: true, task: 'needs approval', owner: { paneId: 'b', sessionId: 'b', title: 'B' } }), row({ id: 'qc', owner: { paneId: 'c', sessionId: 'c', title: 'C' } })]
    expect(humanActionSummary(humanActions({ agents, rows }))).toBe('3 things need you: 2 approvals, 1 question')
  })
})

describe('agent waits (§18.3)', () => {
  it('counts hand-offs and reviews the sender still waits on, and unopened messages on the recipient', () => {
    const agents = [agent('lead', { group: 'Lead' }), agent('amira')]
    const waits = agentWaits({ agents, now: 100, rows: [
      row({ id: 'delivery:1', source: 'delivery', group: 'In review', glyph: 'review', state: 'Reviewing', task: 'review of A4', sender: { paneId: 'lead', sessionId: 'l', title: 'Lead' }, owner: { paneId: 'amira', sessionId: 'a', title: 'Amira' }, at: 5 }),
      row({ id: 'delivery:2', source: 'delivery', group: 'Waiting', glyph: 'pending', state: 'Sent', task: 'fix C3', sender: { paneId: 'lead', sessionId: 'l', title: 'Lead' }, owner: { paneId: 'amira', sessionId: 'a', title: 'Amira' }, at: 6 }),
      row({ id: 'delivery:3', source: 'delivery', group: 'Done today', glyph: 'accepted', sender: { paneId: 'lead', sessionId: 'l', title: 'Lead' }, owner: { paneId: 'amira', sessionId: 'a', title: 'Amira' } }),
    ] })
    // One wait per recipient: the newest open hand-off stands for the thread (the review folds into it).
    expect(waits.map(w => [w.paneId, w.kind, w.text])).toEqual([
      ['lead', 'handoff', 'Waiting for Amira: fix C3 (+1 earlier)'],
      ['amira', 'message', 'Message from Lead not opened yet'],
    ])
    expect(agentWaitSummary(waits.filter(w => w.paneId === 'lead'))).toBe('Waiting for Amira')
  })
  it('counts graph steps waiting on unfinished dependencies, with the other agent to go to', () => {
    const run = { runId: 'r', graph: 'g', root: '/', nodes: { build: { state: 'running', paneId: 'kip' }, test: { state: 'pending', paneId: 'mia' }, lint: { state: 'passed' } }, edges: { test: ['build', 'lint'] }, verifies: {} }
    const waits = agentWaits({ agents: [agent('kip'), agent('mia')], runs: [run as never], now: 100, rows: [
      row({ id: 'node:t', source: 'graph', group: 'Waiting', glyph: 'waiting', runId: 'r', nodeId: 'test', reason: 'Waiting for build, lint', owner: { paneId: 'mia', sessionId: 'm', title: 'Mia' } }),
    ] })
    expect(waits).toHaveLength(1)
    expect(waits[0]).toMatchObject({ paneId: 'mia', otherPaneId: 'kip', otherName: 'Kip', text: 'Waiting for Kip: build' })
  })
})

describe('agent waits on a real fleet (151 §3: no historical relays)', () => {
  const lead = { paneId: 'lead', sessionId: 'l', title: 'Lead' }, amira = { paneId: 'amira', sessionId: 'a', title: 'Amira' }, sam = { paneId: 'sam', sessionId: 's', title: 'Sam' }
  const handoff = (id: string, owner: typeof amira, at: number) => row({ id: `delivery:${id}`, source: 'delivery', group: 'Waiting', glyph: 'waiting', state: 'Sent', task: `relay ${id}`, sender: lead, owner, at })
  it('counts one wait per recipient, not one per relay, and names the earlier ones', () => {
    const now = 10 * 3_600_000
    const rows = [...Array.from({ length: 20 }, (_, i) => handoff(`a${i}`, amira, now - i * 60_000)), handoff('s1', sam, now - 5 * 60_000)]
    const waits = agentWaits({ agents: [agent('lead', { group: 'Lead' }), agent('amira'), agent('sam')], rows, now })
    expect(waits.filter(w => w.paneId === 'lead')).toHaveLength(2)
    expect(waits.find(w => w.otherPaneId === 'amira')).toMatchObject({ id: 'delivery:a0:sender', text: 'Waiting for Amira: relay a0 (+19 earlier)' })
    expect(agentWaitSummary(waits.filter(w => w.paneId === 'lead'))).toBe('Waiting for Sam, Amira')
  })
  it('ignores hand-offs older than the wait horizon even when the Work rail still lists them', () => {
    const now = 100 * 3_600_000
    const rows = [handoff('old', amira, now - WAIT_HORIZON_MS - 1), handoff('fresh', sam, now - WAIT_HORIZON_MS + 60_000), handoff('undated', amira, undefined as unknown as number)]
    const waits = agentWaits({ agents: [agent('lead'), agent('amira'), agent('sam')], rows, now })
    expect(waits.map(w => w.id)).toEqual(['delivery:fresh:sender'])
  })
  it('rolls a lead with 300 open relays to 37 recipients up to the project as 37, never 300', () => {
    const now = 10 * 3_600_000
    const targets = Array.from({ length: 37 }, (_, i) => ({ paneId: `w${i}`, sessionId: `w${i}`, title: `Worker ${i}` }))
    const rows = Array.from({ length: 300 }, (_, i) => handoff(`r${i}`, targets[i % 37], now - i * 1000))
    const agents = [agent('lead', { group: 'Lead' }), ...targets.map(t => agent(t.paneId))]
    const byKey = rollUp(agentWaits({ agents, rows, now }), waitKeys)
    expect(byKey.get(paneKey('lead'))).toHaveLength(37)
    expect(byKey.get('project:billy')).toHaveLength(37)
  })
})

describe('roll-up', () => {
  it('counts unique items per pane, group and project', () => {
    const agents = [agent('a', { state: 'blocked' }), agent('b', { state: 'awaiting', group: 'Testing' }), agent('c', { state: 'blocked', projectId: 'hw' })]
    const rows = ['a', 'b', 'c'].map(p => row({ id: `r-${p}`, owner: { paneId: p, sessionId: p, title: p } }))
    const byKey = rollUp(humanActions({ agents, rows }), humanKeys)
    expect(byKey.get(paneKey('a'))).toHaveLength(1)
    expect(byKey.get('group:billy::Backend')).toHaveLength(1)
    expect(byKey.get('project:billy')).toHaveLength(2)
    expect(byKey.get('project:hw')).toHaveLength(1)
  })
  it('does not double-count an item whose keys repeat', () => {
    const byKey = rollUp([{ id: 'x', paneId: 'p', projectKey: 'k', groupKey: 'k::g' }, { id: 'x', paneId: 'p', projectKey: 'k', groupKey: 'k::g' }] as never[], waitKeys)
    expect(byKey.get('project:k')).toHaveLength(1)
  })
  it('labels age briefly and leaves unknown age out', () => {
    expect([ageLabel(undefined, 0), ageLabel(0 + 1, 4 * 60_000), ageLabel(1, 3 * 3_600_000), ageLabel(1, 4 * 86_400_000)]).toEqual(['', '4 min', '3 h', '4 d'])
  })
})
