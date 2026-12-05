import { describe, expect, it } from 'vitest'
import { HANDOFF_WAIT_HORIZON_MS, handoffWaitText, handoffWaits, type HandoffWaitInteraction, type HandoffWaitPane } from './handoff-wait'

/** 434 B: an idle agent still waiting on a hand-off it sent reads "waiting on <agent>". The cases are the live fleet's
 *  on 15 Oct (tmp/next191/434-delivery-gaps/b): the agent was busy, so every older hand-off to her read as in progress. */
const NOW = 1_792_054_235_815
const H = 3_600_000, M = 60_000
const pane = (paneId: string, state: string, name = paneId, lastAgentOutputAt = NOW - 10 * M): HandoffWaitPane => ({ paneId, sessionId: `s-${paneId}`, state, name, lastAgentOutputAt })
let n = 0
const ix = (source: string, target: string, at: number, more: Partial<HandoffWaitInteraction> = {}): HandoffWaitInteraction =>
  ({ id: `i${++n}`, at, updatedAt: at + 500, kind: 'review', status: 'delivered', source: { paneId: source }, target: { paneId: target }, ...more })
const panes = [pane('ada', 'working', 'Ava V. — Reviewer', NOW), pane('lena-w', 'idle', 'Lena W.'), pane('zoe', 'idle', 'Zoe L.'), pane('uma', 'idle', 'Uma O.'),
  pane('lead', 'idle', 'BirdBite BigLead'), pane('jules', 'idle', 'Jules D.', NOW - 3 * H), pane('pm', 'monitoring', 'Lena T.')]
const run = (interactions: HandoffWaitInteraction[], p = panes) => handoffWaits({ now: NOW, panes: p, interactions })

describe('434 B: who waits on a hand-off (shared/handoff-wait.ts)', () => {
  it('an idle sender whose review the busy recipient has not answered waits on it, with the age', () => {
    const w = run([ix('lead', 'ada', NOW - 2 * M, { taskId: 'T-Q5A1NK' })]).get('lead')
    expect(w).toEqual({ on: 'Ava V. — Reviewer', onPaneId: 'ada', since: NOW - 2 * M, undelivered: false, taskId: 'T-Q5A1NK', more: 0, open: [{ paneId: 'ada', receiptId: expect.any(String) }] })
    expect(handoffWaitText(w!, NOW)).toBe('waiting on Ava V. — Reviewer · 2m')
  })
  it('Lena W.: answered by a plain message from Ada (no replyTo) is not a wait', () => {
    const asked = ix('lena-w', 'ada', NOW - 4 * H)
    expect(run([asked]).has('lena-w')).toBe(true)
    expect(run([asked, ix('ada', 'lena-w', NOW - 3 * H, { kind: 'message' })]).has('lena-w')).toBe(false)
  })
  it('Zoe L.: a sender that closed a task of its own after asking (DELIVERED) is done, not waiting', () => {
    const asked = ix('zoe', 'ada', NOW - 5 * H)
    const ownTask = ix('lead', 'zoe', NOW - 6 * H, { kind: 'delegation', closed: { at: NOW - 4 * H } })
    expect(run([asked, ownTask]).has('zoe')).toBe(false)
    // A close from BEFORE the ask does not end the wait.
    expect(run([asked, { ...ownTask, closed: { at: NOW - 5.5 * H } }]).has('zoe')).toBe(true)
  })
  it("the recipient's turn reported back on it (414 `reported`), a reply, a close or a failure end the wait", () => {
    expect(run([ix('uma', 'ada', NOW - H, { reported: { at: NOW - 30 * M } })]).has('uma')).toBe(false)
    const asked = ix('uma', 'ada', NOW - H)
    expect(run([asked, ix('ada', 'jules', NOW - 30 * M, { kind: 'reply', replyTo: asked.id })]).has('uma')).toBe(false)
    expect(run([ix('uma', 'ada', NOW - H, { closed: { at: NOW - 30 * M, by: 'delivered' } })]).has('uma')).toBe(false)
    expect(run([ix('uma', 'ada', NOW - H, { status: 'failed' })]).has('uma')).toBe(false)
    expect(run([ix('uma', 'ada', NOW - H, { status: 'withdrawn' })]).has('uma')).toBe(false) // 524: the sender took it back
  })
  it('a recipient that finished a turn since, or is gone, or is not a pane, is not waited on', () => {
    expect(run([ix('lead', 'jules', NOW - 4 * H)]).has('lead')).toBe(false) // Jules spoke 3 h ago, after the ask: a report to read
    expect(run([ix('lead', 'jules', NOW - 2 * H)]).has('lead')).toBe(true) // still nothing from Jules since
    expect(run([ix('lead', 'ada', NOW - H)], panes.map(p => p.paneId === 'ada' ? { ...p, state: 'gone' } : p)).has('lead')).toBe(false)
    expect(run([ix('lead', 'archived-pane', NOW - H)]).has('lead')).toBe(false)
  })
  it('only an idle sender, only delegations and reviews, only inside the horizon', () => {
    expect(run([ix('pm', 'ada', NOW - H)]).has('pm')).toBe(false) // monitoring already says what it does
    expect(run([ix('lead', 'ada', NOW - H, { kind: 'message' })]).has('lead')).toBe(false)
    expect(run([ix('lead', 'ada', NOW - HANDOFF_WAIT_HORIZON_MS - M)]).has('lead')).toBe(false)
    expect(run([ix('lead', 'ada', NOW - HANDOFF_WAIT_HORIZON_MS + M, { kind: 'delegation' })]).has('lead')).toBe(true)
  })
  it('names the newest recipient, counts the others once, and says "not delivered" while the hand-off is still pending', () => {
    const w = run([ix('lead', 'ada', NOW - 2 * H, { status: 'pending' }), ix('lead', 'jules', NOW - H), ix('lead', 'jules', NOW - 90 * M), ix('lead', 'ada', NOW - 10 * M, { status: 'pending' })],
      panes.map(p => p.paneId === 'jules' ? { ...p, lastAgentOutputAt: NOW - 4 * H } : p)).get('lead')!
    expect(w).toMatchObject({ onPaneId: 'ada', since: NOW - 10 * M, undelivered: true, more: 1 })
    expect(handoffWaitText(w, NOW)).toBe('waiting on Ava V. — Reviewer +1 · not delivered')
  })
  it('resolves endpoints recorded by session id only', () => {
    const w = run([{ ...ix('lead', 'ada', NOW - M), source: { sessionId: 's-lead' }, target: { sessionId: 's-ada' } }])
    expect(w.get('lead')?.onPaneId).toBe('ada')
  })
})
