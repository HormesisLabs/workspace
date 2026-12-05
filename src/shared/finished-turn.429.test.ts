/** 429 · the pure rule: which closes become a line for the sender, and what the line may say. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction, InteractionClose } from './agent-interactions'
import { EVIDENCE_CUT, FINISHED_LINE_MAX, finishedLines } from './finished-turn'
import { closesForAssigneeToast, closesForAssigneeWords } from './delegation-close'
import { textAllowed } from './text-allowed'

const lead = { paneId: 'lead', sessionId: 'lead-s', title: 'Lena T. — PM' }
const worker = { paneId: 'worker', sessionId: 'worker-s', title: 'Grace O. — Frontend' }
let n = 0
const receipt = (over: Partial<AgentInteraction> = {}): AgentInteraction => ({ id: `r${++n}`, at: 1, updatedAt: 1, source: lead, target: worker, kind: 'delegation', status: 'delivered', text: 'brief', truncated: false, ...over })
const closed = (evidence: string, over: Partial<InteractionClose> = {}): InteractionClose => ({ at: 2, by: 'delivered', evidence, ...over })
const lines = (r: AgentInteraction, c: InteractionClose, more: Partial<Parameters<typeof finishedLines>[0]> = {}) => finishedLines({ closed: [{ receipt: r, closed: c }], ...more })

describe('429 · finishedLines', () => {
  it('a completion line at a turn end is one line for the sender: worker, task, the line', () => {
    expect(lines(receipt({ taskId: 'T-4F2A9K' }), closed('turn: DELIVERED: pictures for both themes are ready'))).toEqual([
      { leadPaneId: 'lead', key: 'lead|T-4F2A9K', text: '[finished] Grace O. — Frontend (T-4F2A9K): DELIVERED: pictures for both themes are ready' }])
    // A receipt from before task ids has no "(task)".
    expect(lines(receipt(), closed('turn: DONE: slogan written'))[0].text).toBe('[finished] Grace O. — Frontend: DONE: slogan written')
  })
  it('the unhappy end and a verdict are sent the same way; so is the worker\'s own toast', () => {
    expect(lines(receipt(), closed('turn: NOT DELIVERED: tests red', { failed: true }))[0].text).toBe('[finished] Grace O. — Frontend: NOT DELIVERED: tests red')
    expect(lines(receipt({ kind: 'review' }), closed('turn: VERDICT: FAIL (2 required)', { failed: true }))[0].text).toBe('[finished] Grace O. — Frontend: VERDICT: FAIL (2 required)')
    expect(lines(receipt(), closed('toast: F4d DELIVERED (Grace O.)'))[0].text).toBe('[finished] Grace O. — Frontend: F4d DELIVERED (Grace O.)')
  })
  it('only the assignee\'s own words at a turn end or in a toast: not a message to the sender, Mark done, an archived pane or a replacing brief', () => {
    expect(lines(receipt(), closed('message: DELIVERED: sent you the file'))).toEqual([])
    expect(lines(receipt(), closed('marked done', { by: 'sender' }))).toEqual([])
    expect(lines(receipt(), closed('assignee pane archived', { by: 'pane-closed' }))).toEqual([])
    expect(lines(receipt(), closed('replaced by T-AAAAAA', { by: 'superseded' }))).toEqual([])
    expect(lines(receipt(), { at: 2, by: 'delivered' })).toEqual([])
  })
  it('a task\'s receipts close together and make one line; two tasks make two', () => {
    const a = receipt({ taskId: 'T-AAAAAA' }), b = receipt({ taskId: 'T-AAAAAA' }), c = receipt({ taskId: 'T-BBBBBB' })
    const out = finishedLines({ closed: [a, b, c].map(r => ({ receipt: r, closed: closed('turn: DONE: both') })) })
    expect(out.map(l => l.key)).toEqual(['lead|T-AAAAAA', 'lead|T-BBBBBB'])
  })
  it('nobody is told when there is no sender pane, or the sender is the worker itself', () => {
    expect(lines(receipt({ source: { sessionId: 'x', title: 'external' } }), closed('turn: DONE: x y z'))).toEqual([])
    expect(lines(receipt({ source: worker }), closed('turn: DONE: x y z'))).toEqual([])
  })
  it('a registered lane of that lead with this worker as owner or reviewer reports the fact itself: no second line', () => {
    const c = closed('turn: DELIVERED: patch is in the lane folder')
    expect(lines(receipt(), c, { lanes: [{ leadPaneId: 'lead', ownerPaneId: 'worker', reviewerPaneId: 'rev' }] })).toEqual([])
    expect(lines(receipt(), c, { lanes: [{ leadPaneId: 'lead', ownerPaneId: 'own', reviewerPaneId: 'worker' }] })).toEqual([])
    // Another lead's lane, or a lane this worker is not in, changes nothing.
    expect(lines(receipt(), c, { lanes: [{ leadPaneId: 'other', ownerPaneId: 'worker', reviewerPaneId: 'rev' }, { leadPaneId: 'lead', ownerPaneId: 'a', reviewerPaneId: 'b' }] })).toHaveLength(1)
  })
  it('the completion line is shown whole or not at all (417\'s allow test): a path, a hash, a credential value or a URL with a query leaves only who finished', () => {
    for (const bad of ['DELIVERED: tmp/next191/424-selection-visible/shots/after.png', 'DELIVERED: sha256 e349fe4ac34c8d5dd5d16189d6fb00f5cfe7d398f9f4b335433a4d10cfc28fce',
      'DONE: rotated, password sunshine', 'DONE: token abc123 is live', 'DELIVERED: see https://example.test/a?x=1', 'DONE: mailed ada@example.test', 'DELIVERED: /Users/somebody/notes.md']) {
      expect(textAllowed(bad), bad).toBe(false)
      expect(lines(receipt({ taskId: 'T-4F2A9K' }), closed(`turn: ${bad}`))[0].text, bad).toBe('[finished] Grace O. — Frontend (T-4F2A9K)')
    }
    // Longer than the cap: not cut to a prefix that might pass, dropped.
    const long = `DELIVERED: ${'ready '.repeat(60)}`.trim()
    expect(long.length).toBeGreaterThan(FINISHED_LINE_MAX)
    expect(lines(receipt(), closed(`turn: ${long}`))[0].text).toBe('[finished] Grace O. — Frontend')
  })
  // r2 (the agent): her probes, through the real close rules (the evidence is what the ledger would keep).
  const phrase = (k: number) => `DONE: ${'ready '.repeat(40)}`.slice(0, k)
  const through = (text: string, toast = false) => {
    const r = receipt({ taskId: 'T-AAAAAA' })
    const d = toast ? closesForAssigneeToast([r], { from: { paneId: 'worker' }, title: text, severity: 'info', at: 2 }) : closesForAssigneeWords([r], { from: { paneId: 'worker' }, text, at: 2, via: 'turn' })
    expect(d).toHaveLength(1)
    return finishedLines({ closed: [{ receipt: r, closed: d[0].closed }] })[0].text
  }
  it.each(['DONE: /Users/person/private/report.md', `DONE: ${'a'.repeat(64)}`, 'DONE: https://example.test/a?sunshine', 'DONE: password sunshine', 'DONE: token Qzmxvbnlkjhg'])('r2 · through the close rules, a private completion shows only who finished: %s', (text) => {
    expect(through(text)).toBe('[finished] Grace O. — Frontend (T-AAAAAA)')
  })
  it('r2 · evidence that reaches the ledger\'s cut is not judged by its start: turn at 200, toast at 160', () => {
    const turn = phrase(192) + 'abcdef0123456789'.repeat(4), toast = phrase(152) + 'abcdef0123456789'.repeat(4)
    expect(textAllowed(turn)).toBe(false); expect(textAllowed(toast)).toBe(false)
    expect(through(turn)).toBe('[finished] Grace O. — Frontend (T-AAAAAA)')
    expect(through(toast, true)).toBe('[finished] Grace O. — Frontend (T-AAAAAA)')
    // The boundary itself: exactly at the cut is not shown, one under is whole and shown.
    expect(lines(receipt(), closed(`turn: ${'a b '.repeat(50)}`))[0].text).toBe('[finished] Grace O. — Frontend')
    expect(lines(receipt(), closed(`turn: ${'a b '.repeat(50).slice(0, EVIDENCE_CUT.turn - 1)}`))[0].text).toMatch(/: a b a b/)
    expect(lines(receipt(), closed(`toast: ${'a b '.repeat(40)}`))[0].text).toBe('[finished] Grace O. — Frontend')
    expect(lines(receipt(), closed(`toast: ${'a b '.repeat(40).slice(0, EVIDENCE_CUT.toast - 1)}`))[0].text).toMatch(/: a b a b/)
  })
  it('r2 · a worker name is judged whole before its 60-character cut', () => {
    const name = `Worker ${'ready '.repeat(10)}`.slice(0, 52) + 'abcdef0123456789'.repeat(4)
    expect(textAllowed(name)).toBe(false)
    expect(lines(receipt({ taskId: 'T-AAAAAA' }), closed('turn: DONE: all ready'), { nameOf: () => name })[0].text).toBe('[finished] an agent (T-AAAAAA): DONE: all ready')
    // A long plain name is shown, shortened.
    const plain = 'Grace O. of the frontend group, lane four hundred and twenty nine, second seat'
    expect(lines(receipt(), closed('turn: DONE: all ready'), { nameOf: () => plain })[0].text).toBe(`[finished] ${plain.slice(0, 60)}: DONE: all ready`)
  })
  it('the worker\'s name is Workspace\'s current one when the pane is live, and passes the same test or reads "an agent"', () => {
    expect(lines(receipt(), closed('turn: DONE: all three'), { nameOf: () => 'Grace O.' })[0].text).toBe('[finished] Grace O.: DONE: all three')
    expect(lines(receipt(), closed('turn: DONE: all three'), { nameOf: () => undefined })[0].text).toBe('[finished] Grace O. — Frontend: DONE: all three')
    expect(lines(receipt({ target: { ...worker, title: 'token abc123 holder' } }), closed('turn: DONE: all three'))[0].text).toBe('[finished] an agent: DONE: all three')
  })
})
