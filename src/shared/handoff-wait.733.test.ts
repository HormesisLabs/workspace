/** 733 · the lead's "waiting on" reads an owed hand-off as GC does (Codex RC355 review, required 3; Opus F2: "handoff-wait
 *  reads 'no reply recorded', and the ACK is a reply"). Words that only say the work goes on answer nothing, and the wait
 *  lasts GC's horizon, as long as GC keeps that lead awake for it. 434 B's other rules stand (`handoff-wait.434b.test.ts`). */
import { expect, it } from 'vitest'
import { HANDOFF_WAIT_HORIZON_MS, handoffWaits, type HandoffWaitInteraction, type HandoffWaitPane } from './handoff-wait'
import { OPEN_INTERACTION_HORIZON_MS } from './handoff-owed'

const NOW = 1_800_000_000_000, H = 3_600_000, M = 60_000
const panes: HandoffWaitPane[] = [{ paneId: 'lead', sessionId: 's-lead', state: 'idle', name: 'Lead', lastAgentOutputAt: NOW - 3 * H },
  { paneId: 'w1', sessionId: 's-w1', state: 'working', name: 'Worker 1', lastAgentOutputAt: NOW }]
const brief = (ago: number): HandoffWaitInteraction => ({ id: 'd1', at: NOW - ago, updatedAt: NOW - ago, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w1' } })
const from = (id: string, ago: number, o: Partial<HandoffWaitInteraction>): HandoffWaitInteraction => ({ id, at: NOW - ago, updatedAt: NOW - ago, kind: 'reply', status: 'delivered', source: { paneId: 'w1' }, target: { paneId: 'lead' }, ...o })
const waits = (interactions: HandoffWaitInteraction[]) => handoffWaits({ now: NOW, panes, interactions }).get('lead')?.onPaneId

it('an "ACK w1, waiting." reply leaves the lead waiting on its worker', () => {
  expect(waits([brief(2 * H), from('a1', 2 * H - M, { replyTo: 'd1', text: 'ACK w1, waiting.' })])).toBe('w1')
})
it('an ACK sent as a plain message is not "the worker sent the lead something" either', () => {
  expect(waits([brief(2 * H), from('a1', 2 * H - M, { kind: 'message', text: '**ACK** T-1: starting' })])).toBe('w1')
})
it('a real answer still ends the wait, as a reply or as a message (434 B)', () => {
  expect(waits([brief(2 * H), from('a1', H, { replyTo: 'd1', text: 'DELIVERED T-1: done' })])).toBeUndefined()
  expect(waits([brief(2 * H), from('a1', H, { kind: 'message', text: 'Here is what I found.' })])).toBeUndefined()
  expect(waits([brief(2 * H), from('a1', 2 * H - M, { replyTo: 'd1', text: 'ACK' }), from('a2', H, { replyTo: 'd1', text: 'DELIVERED' })])).toBeUndefined()
})
it('the wait lasts GC\'s horizon: 30 h on, a worker still on it is still waited on', () => {
  expect(HANDOFF_WAIT_HORIZON_MS).toBe(OPEN_INTERACTION_HORIZON_MS)
  expect(waits([brief(30 * H), from('a1', 30 * H - M, { replyTo: 'd1', text: 'ACK w1, waiting.' })])).toBe('w1')
  expect(waits([brief(OPEN_INTERACTION_HORIZON_MS + M)])).toBeUndefined()
})

it('r2 (Codex review r1, item 4): a worker back at its prompt after only an ACK still owes its lead', () => {
  const request = { ...brief(25 * H), reported: { at: NOW - 24 * H, line: 'ACK w1, waiting.' } }
  const ack = from('ack', 24 * H, { replyTo: request.id, text: 'ACK w1, waiting.' })
  for (const lastAgentOutputAt of [ack.at, ack.at + 5 * M, NOW]) { // a status-line redraw moves the output clock
    const atPrompt = [panes[0], { ...panes[1], state: 'idle', lastAgentOutputAt }]
    expect(handoffWaits({ now: NOW, panes: atPrompt, interactions: [request, ack] }).get('lead')?.onPaneId).toBe('w1')
  }
})

it('r2: the genuine completions stand: back at its prompt with no reply at all, or after a real answer, a message or a report', () => {
  const atPrompt = [panes[0], { ...panes[1], state: 'idle', lastAgentOutputAt: NOW - H }]
  const run = (interactions: HandoffWaitInteraction[]) => handoffWaits({ now: NOW, panes: atPrompt, interactions }).get('lead')?.onPaneId
  expect(run([brief(25 * H)])).toBeUndefined() // 434 B: back at its prompt after the hand-off, nothing recorded
  expect(run([brief(25 * H), from('a', 24 * H, { replyTo: 'd1', text: 'ACK' }), from('b', 2 * H, { replyTo: 'd1', text: 'DELIVERED: done' })])).toBeUndefined()
  expect(run([brief(25 * H), from('a', 24 * H, { replyTo: 'd1', text: 'ACK' }), from('b', 2 * H, { kind: 'message', text: 'Found it: the cache.' })])).toBeUndefined()
  expect(run([{ ...brief(25 * H), reported: { at: NOW - 2 * H } }, from('a', 24 * H, { replyTo: 'd1', text: 'ACK' })])).toBeUndefined()
})
