/** 213 B: a delegation closes on exactly three signals — the assignee's pane closed or archived, its explicit
 *  DELIVERED / DONE line, or its sender marking it done — and on no other free text. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from './agent-interactions'
import { closeBySender, closesForAssigneeToast, closesForAssigneeWords, closesForPanes, doneMarker, openHandoffs, resolveAssignee } from './delegation-close'

const pm = { sessionId: 's-pm', paneId: 'p-pm', title: 'PM' }
const lane = { sessionId: 's-lane', paneId: 'p-lane', title: 'Lane' }
const other = { sessionId: 's-other', paneId: 'p-other', title: 'Other' }
const rc = (id: string, over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id, at: 1_000, updatedAt: 1_000, source: pm, target: lane, kind: 'delegation', status: 'delivered', text: 'Lena T. (PM): do X', truncated: false, ...over,
})

describe('doneMarker: the explicit DELIVERED / DONE line, nothing else', () => {
  it.each([
    ['DELIVERED: patch + sha in tmp/next191/213', 'DELIVERED: patch + sha in tmp/next191/213'],
    ['work notes\n\nDONE', 'DONE'],
    ['**DELIVERED** — 213', 'DELIVERED — 213'],
    ['DONE. Toasted.', 'DONE. Toasted.'],
    ['- DELIVERED', 'DELIVERED'],
  ])('closes on %j', (text, line) => expect(doneMarker(text)).toBe(line))
  it.each([
    'NOT DELIVERED: clone denied',
    'delivered the brief to Hana',
    'Done with step 1, starting step 2',
    'Is this DONE?  (a question mid-line)',
    'DONEZO',
    'VERDICT: PASS',
    'ACK',
    '',
  ])('ignores %j', text => expect(doneMarker(text)).toBeUndefined())
})

describe('closesForAssigneeWords', () => {
  const items = [rc('a'), rc('b', { kind: 'review' }), rc('c', { source: other }), rc('d', { target: other }), rc('late', { at: 5_000 })]
  it('a message to the SENDER closes only that sender\'s open hand-offs to the assignee, received before it', () => {
    const got = closesForAssigneeWords(items, { from: lane, to: pm, text: 'DELIVERED: done', at: 2_000, via: 'message' })
    expect(got.map(d => d.id)).toEqual(['a', 'b'])
    expect(got[0].closed).toEqual({ at: 2_000, by: 'delivered', evidence: 'message: DELIVERED: done' })
  })
  it('a turn\'s final message or a toast closes every open hand-off TO the assignee', () => {
    expect(closesForAssigneeWords(items, { from: { sessionId: 's-lane' }, text: 'x\nDONE', at: 2_000, via: 'toast' }).map(d => d.id)).toEqual(['a', 'b', 'c'])
  })
  it('free text without the marker closes nothing', () => {
    expect(closesForAssigneeWords(items, { from: lane, text: 'finished, all done', at: 9_000, via: 'turn' })).toEqual([])
  })
  it('never re-closes, and never closes a failed or replied hand-off', () => {
    const more = [rc('x', { closed: { at: 1, by: 'sender' } }), rc('f', { status: 'failed' }), rc('r'), rc('reply', { kind: 'reply', replyTo: 'r', source: lane, target: pm })]
    expect(closesForAssigneeWords(more, { from: lane, text: 'DONE', at: 2_000, via: 'toast' })).toEqual([])
  })
})

describe('closesForAssigneeToast (r2, PM ruling a): the assignee\'s own info toast closes, warn/error never', () => {
  const items = [rc('a'), rc('b', { kind: 'review' }), rc('c', { source: other }), rc('d', { target: other }), rc('late', { at: 5_000 })]
  it('an info toast — whatever it says — closes every open hand-off TO the assignee that predates it', () => {
    for (const title of ['Lena T., 212 passes. The verdict is in verify/', 'F4d DELIVERED (Lena T.)', 'capture started']) {
      const got = closesForAssigneeToast(items, { from: { sessionId: 's-lane' }, severity: 'info', title, at: 2_000 })
      expect(got.map(d => d.id), title).toEqual(['a', 'b', 'c'])
      expect(got[0].closed).toEqual({ at: 2_000, by: 'delivered', evidence: `toast: ${title}` })
    }
  })
  it('severity defaults to info (the tool\'s default)', () => {
    expect(closesForAssigneeToast(items, { from: lane, title: 'done', at: 2_000 }).map(d => d.id)).toEqual(['a', 'b', 'c'])
  })
  it.each(['warn', 'error'])('a %s toast closes nothing, even one that says DELIVERED', severity => {
    expect(closesForAssigneeToast(items, { from: lane, severity, title: 'DELIVERED: blocked, need you', at: 9_000 })).toEqual([])
  })
  it('a later hand-off stays open; another pane\'s toast closes nothing', () => {
    expect(closesForAssigneeToast(items, { from: lane, severity: 'info', title: 'x', at: 9_000 }).map(d => d.id)).toContain('late')
    expect(closesForAssigneeToast(items, { from: lane, severity: 'info', title: 'x', at: 4_999 }).map(d => d.id)).not.toContain('late')
    expect(closesForAssigneeToast(items, { from: { sessionId: 's-nobody' }, severity: 'info', title: 'x', at: 9_000 })).toEqual([])
  })
})

describe('resolveAssignee (r3): a session-only caller becomes its pane', () => {
  const paneOf = (s: string) => ({ 's-lane-2': 'p-lane' } as Record<string, string>)[s]
  it('adds the pane id the live tree holds for the session; keeps a given pane id; leaves an unknown session alone', () => {
    expect(resolveAssignee({ sessionId: 's-lane-2' }, paneOf)).toEqual({ paneId: 'p-lane', sessionId: 's-lane-2' })
    expect(resolveAssignee({ paneId: 'p-x', sessionId: 's-lane-2' }, paneOf)).toEqual({ paneId: 'p-x', sessionId: 's-lane-2' })
    expect(resolveAssignee({ sessionId: 's-ghost' }, paneOf)).toEqual({ sessionId: 's-ghost' })
  })
  it('after a restart, the resolved caller matches a hand-off recorded on the old session', () => {
    const items = [rc('a')] // target: p-lane on s-lane
    expect(closesForAssigneeToast(items, { from: { sessionId: 's-lane-2' }, title: 'x', at: 2_000 })).toEqual([])
    expect(closesForAssigneeToast(items, { from: resolveAssignee({ sessionId: 's-lane-2' }, paneOf), title: 'x', at: 2_000 }).map(d => d.id)).toEqual(['a'])
  })
})

describe('closesForPanes', () => {
  const items = [rc('a'), rc('b', { target: other }), rc('c', { target: { ...lane, paneId: 'p-arch' } })]
  const tree = new Map([['p-pm', { archived: false }], ['p-other', { archived: false }], ['p-arch', { archived: true }]])
  it('an archived assignee closes at once; a missing one only on the second sweep', () => {
    const first = closesForPanes(items, tree, new Set(), 3_000)
    expect(first.decisions.map(d => d.id)).toEqual(['c'])
    expect(first.decisions[0].closed).toMatchObject({ by: 'pane-closed', evidence: 'assignee pane archived' })
    expect([...first.gone]).toEqual(['p-lane'])
    const second = closesForPanes(items, tree, first.gone, 4_000)
    expect(second.decisions.map(d => d.id)).toEqual(['a', 'c'])
    expect(second.decisions[0].closed).toEqual({ at: 4_000, by: 'pane-closed', evidence: 'assignee pane closed' })
  })
  it('a pane that comes back between sweeps closes nothing', () => {
    const first = closesForPanes(items, tree, new Set(), 3_000)
    const back = new Map([...tree, ['p-lane', { archived: false }]])
    expect(closesForPanes(items, back, first.gone, 4_000).decisions.map(d => d.id)).toEqual(['c'])
  })
  it('an empty tree (not loaded yet) closes nothing', () => {
    expect(closesForPanes(items, new Map(), new Set(['p-lane']), 4_000).decisions).toEqual([])
  })
})

describe('closeBySender', () => {
  const items = [rc('a'), rc('m', { kind: 'message' })]
  it('the sender, or the human, marks its own hand-off done', () => {
    expect(closeBySender(items, 'a', { sessionId: 's-pm' }, 7)).toEqual({ id: 'a', closed: { at: 7, by: 'sender', evidence: 'marked done by the sender' } })
    expect(closeBySender(items, 'a', undefined, 7)).toMatchObject({ closed: { by: 'sender', evidence: 'marked done by you' } })
  })
  it('nobody else, nothing that is not a hand-off, nothing already closed', () => {
    expect(closeBySender(items, 'a', { sessionId: 's-lane' }, 7)).toEqual({ error: 'only the sender can mark this done' })
    expect(closeBySender(items, 'm', undefined, 7)).toEqual({ error: 'not a delegation or review' })
    expect(closeBySender([rc('a', { closed: { at: 1, by: 'delivered' } })], 'a', undefined, 7)).toEqual({ error: 'already closed' })
  })
  it('openHandoffs excludes closed ones', () => {
    expect(openHandoffs([rc('a', { closed: { at: 1, by: 'delivered' } }), rc('b')]).map(r => r.id)).toEqual(['b'])
  })
})
