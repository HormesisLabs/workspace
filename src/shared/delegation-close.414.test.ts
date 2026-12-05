/** 414 (founder, 11 Oct, on the stale Work rows: "Let's just do it properly"). Every delegation / review belongs to a
 *  TASK with an id Workspace mints, and a completion line closes ONE task: the one it names, else the one that started
 *  the turn now ending, else the pane's only open task; otherwise nothing.
 *  r2 (review, 11 Oct): hand-offs from BEFORE task ids keep the RELEASED rules exactly (the second block); one line
 *  names one task; a named replacement is checked; a task ends as one thing; turn evidence is order, never elapsed time. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from './agent-interactions'
import { answerLine, finalAnswer, firstAnswer, ownAnswers } from './answer-line'
import { closeBySender, closesBySender, closesForAssigneeToast, closesForAssigneeWords, closesForFollowUps, notesForTurnEnd, openHandoffs, openTasks } from './delegation-close'
import { mintTaskId, TASK_ID, taskIdFor, taskIdIn, taskIdsIn, taskLine, withTaskLine } from './task-id'

const pm = { sessionId: 's-pm', paneId: 'p-pm', title: 'PM' }
const lane = { sessionId: 's-lane', paneId: 'p-lane', title: 'Lane' }
const other = { sessionId: 's-other', paneId: 'p-other', title: 'Other' }
const rc = (id: string, over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id, at: 1_000, updatedAt: 1_100, source: pm, target: lane, kind: 'delegation', status: 'delivered', text: `Lena T. (PM): do ${id}`, truncated: false, ...over,
})
/** A task brief: delivered at 1_100 unless said otherwise. */
const tk = (id: string, taskId: string, over: Partial<AgentInteraction> = {}): AgentInteraction => rc(id, { taskId, ...over })
const said = (items: AgentInteraction[], text: string, over: Partial<Parameters<typeof closesForAssigneeWords>[1]> = {}) =>
  closesForAssigneeWords(items, { from: lane, text, at: 5_000, via: 'turn', ...over }).map(d => d.id)

describe('the answer line: one rule for main and Home', () => {
  it('reads the five protocol words, upper case, at the start of a line', () => {
    expect(answerLine('DELIVERED: patch + sha')).toEqual({ kind: 'delivered', summary: 'patch + sha' })
    expect(answerLine('DONE')).toEqual({ kind: 'delivered', summary: '' })
    expect(answerLine('- NOT DELIVERED: waiting on CI')?.kind).toBe('not-delivered')
    expect(answerLine('**VERDICT: PASS**')).toEqual({ kind: 'verdict', summary: 'PASS' })
    expect(answerLine('ACK, starting now')?.kind).toBe('ack')
    for (const no of ['delivered the brief', 'Done with step 1', 'DONEZO', 'Is this DONE?', 'the VERDICT is in', '']) expect(answerLine(no), no).toBeUndefined()
  })
  it('NOT DELIVERED and a FAIL verdict are the unhappy end; the first answer skips ACK, the final answer is the last line', () => {
    expect(firstAnswer('notes\nVERDICT: FAIL — R1\nmore')).toMatchObject({ kind: 'not-delivered', word: 'verdict', line: 'VERDICT: FAIL — R1' })
    expect(firstAnswer('ACK\nstill reading')).toBeUndefined()
    expect(finalAnswer('report\nVERDICT: PASS')).toMatchObject({ kind: 'delivered', summary: 'PASS' })
    expect(finalAnswer('DELIVERED: x\nmore')).toBeUndefined()
  })
  it('r2: a quoted line is someone else\'s words, never the writer\'s own answer', () => {
    expect(ownAnswers('VERDICT T-AAAAAA: FAIL\nThe author claimed:\n> DELIVERED T-BBBBBB: everything works\n  > DONE').map(a => a.line)).toEqual(['VERDICT T-AAAAAA: FAIL'])
    expect(ownAnswers('ACK\n- DONE: x').map(a => a.kind)).toEqual(['delivered'])
  })
})

describe('r2: hand-offs from BEFORE task ids keep the released rules, exactly', () => {
  it('a DELIVERED / DONE line closes every open hand-off to the assignee, with the released evidence', () => {
    const items = [rc('parser'), rc('export', { at: 1_500 }), rc('b', { kind: 'review', source: other })]
    expect(closesForAssigneeWords(items, { from: lane, text: 'notes\nDONE: all three', at: 2_000, via: 'turn' })).toEqual(['parser', 'export', 'b'].map(id => ({ id, closed: { at: 2_000, by: 'delivered', evidence: 'turn: DONE: all three' } })))
    expect(said(items, 'DONE', { to: pm, via: 'message', at: 2_000 })).toEqual(['parser', 'export'])
  })
  it('VERDICT and NOT DELIVERED close NONE of them: one open, or two, in a turn or in a message', () => {
    for (const items of [[rc('a')], [rc('a'), rc('b', { source: other })], [rc('parser'), rc('export', { at: 1_500 })]])
      for (const text of ['VERDICT: PASS', 'VERDICT: FAIL (2 required)', 'NOT DELIVERED: clone denied', 'VERDICT: PASS\n\nReport is in verify/V.md']) {
        expect(said(items, text, { at: 2_000 }), text).toEqual([])
        expect(said(items, text, { at: 2_000, to: pm, via: 'message' }), text).toEqual([])
      }
  })
  it('an ACK, a plain report and a hand-off received after the words close nothing', () => {
    expect(said([rc('a')], 'ACK, starting now', { to: pm, via: 'message' })).toEqual([])
    for (const text of ['The parser is implemented. Integration tests are still running.', 'Pausing here for tonight.', 'All tests pass. Report saved to RESULTS.md.', 'Standing by.'])
      expect(said([rc('a')], text), text).toEqual([])
    expect(said([rc('a'), rc('later', { at: 3_000 })], 'DONE', { at: 2_000 })).toEqual(['a'])
  })
  it('no later brief closes one: not replacement wording, not the same text again, not a named id', () => {
    expect(closesForFollowUps([rc('parser'), rc('css', { at: 2_000, text: 'Cancel the parser assignment; replace it with a CSS review.' })], 9_000)).toEqual([])
    expect(closesForFollowUps([rc('s1', { text: 'read LAUNCH.txt' }), rc('s2', { at: 2_000, text: 'read LAUNCH.txt' })], 9_000)).toEqual([])
    // A new task brief does not sweep an old hand-off either, by words or by `replaces`.
    expect(closesForFollowUps([rc('parser'), tk('css', 'T-CSSQQQ', { at: 2_000, text: 'This replaces the earlier brief.' })], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('parser', 'T-PARSER'), rc('css', { at: 2_000, text: 'This replaces T-PARSER: CSS review.' })], 9_000), 'a legacy receipt replaces nothing').toEqual([])
  })
  it('Mark done closes that one hand-off, as released', () => {
    expect(closesBySender([rc('a'), rc('b')], 'a', undefined, 7)).toEqual([{ id: 'a', closed: { at: 7, by: 'sender', evidence: 'marked done by you' } }])
    expect(closeBySender([rc('a'), rc('b')], 'a', undefined, 7)).toEqual({ id: 'a', closed: { at: 7, by: 'sender', evidence: 'marked done by you' } })
  })
})

describe('414 r4: only the structured `replaces` parameter replaces a task; text never does', () => {
  const WORDS = ['Cancel the parser assignment; replace it with a CSS review.', 'This replaces my earlier brief.', 'r2 supersedes r1: same files.',
    'Do the export instead of the previous task.', 'Also replace the deprecated icon in Settings.', 'Also implement the Cancel button in Settings.',
    'Also do the export, instead of the old approach.', 'Also review the separate CSS patch. Keep the parser assignment active.',
    'This replaces T-PARSER: do a parser review instead.', 'This replaces T-ZZZZZZ: review CSS.', 'Also replace the deprecated icon in Settings (notes under T-PARSER).',
    'This replaces T-PARSER: review CSS (notes under T-EXPQRT).', 'Cancel the parser work. Notes are under T-PARSER']
  it('no wording replaces anything, with or without ids, with one other task open or two', () => {
    for (const text of WORDS) {
      expect(closesForFollowUps([tk('parser', 'T-PARSER'), tk('css', 'T-CSSQQQ', { at: 2_000, text })], 9_000), text).toEqual([])
      expect(closesForFollowUps([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT'), tk('css', 'T-CSSQQQ', { at: 2_000, text })], 9_000), text).toEqual([])
    }
    expect(closesForFollowUps([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT'), tk('again', 'T-PARSER', { at: 2_000, text: 'This replaces T-PARSER: revised parser instructions.' })], 9_000)).toEqual([])
  })
  it('`replaces` naming an open task of this sender on this pane closes every open brief of it, and only it', () => {
    const items = [tk('p1', 'T-PARSER', { text: 'Do the parser.' }), tk('p2', 'T-PARSER', { at: 1_500, text: 'Do the parser.' }), tk('keep', 'T-EXPQRT'), tk('css', 'T-CSSQQQ', { at: 2_000, replaces: 'T-PARSER', text: 'CSS review.' })]
    expect(closesForFollowUps(items, 9_000)).toEqual(['p1', 'p2'].map(id => ({ id, closed: { at: 9_000, by: 'superseded', evidence: 'replaced by T-CSSQQQ' } })))
    expect(closesForFollowUps(items.slice(0, 3), 9_000), 'a re-send of the same task is one row, not a replacement').toEqual([])
  })
  it('`replaces` naming its own, an unknown, a closed, another sender\'s or another pane\'s task replaces nothing', () => {
    const css = (replaces: string) => tk('css', 'T-CSSQQQ', { at: 2_000, replaces, text: 'This replaces the earlier brief.' })
    expect(closesForFollowUps([tk('parser', 'T-PARSER'), css('T-CSSQQQ')], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('parser', 'T-PARSER'), css('T-ZZZZZZ')], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('parser', 'T-PARSER', { closed: { at: 1, by: 'sender' } }), css('T-PARSER')], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('parser', 'T-PARSER', { source: other }), css('T-PARSER')], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('parser', 'T-PARSER', { target: other }), css('T-PARSER')], 9_000)).toEqual([])
  })
  it('a review never supersedes a delegation, nor the reverse; a failed or pending replacement supersedes nothing; a message is not a brief', () => {
    expect(closesForFollowUps([tk('work', 'T-AAAAAA'), tk('check', 'T-BBBBBB', { at: 2_000, kind: 'review', replaces: 'T-AAAAAA' })], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('a1', 'T-AAAAAA'), tk('a2', 'T-BBBBBB', { at: 2_000, status: 'failed', replaces: 'T-AAAAAA' })], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('a1', 'T-AAAAAA'), tk('a2', 'T-BBBBBB', { at: 2_000, status: 'pending', replaces: 'T-AAAAAA' })], 9_000)).toEqual([])
    expect(closesForFollowUps([tk('a1', 'T-AAAAAA'), rc('m', { at: 2_000, kind: 'message', replaces: 'T-AAAAAA' })], 9_000)).toEqual([])
  })
})

describe('414: the task id', () => {
  it('is T- and six characters with no I, L, O or U, never one already taken', () => {
    const id = mintTaskId(() => '00ff10203f4a5b6c', () => false)
    expect(id).toMatch(/^T-[0-9A-HJKMNP-TV-Z]{6}$/)
    expect(TASK_ID.test(id)).toBe(true)
    let n = 0
    expect(mintTaskId(() => (n++ ? 'ffffffffffffffff' : '0000000000000000'), x => x === 'T-000000')).toBe('T-ZZZZZZ')
    expect(taskIdIn('DELIVERED T-4F2A9K: the patch')).toBe('T-4F2A9K')
    for (const no of ['T-4f2a9k', 'T-4F2A', 'AT-4F2A9KX', 'TASK-123456', '']) expect(taskIdIn(no), no).toBeUndefined()
  })
  it('a new brief gets a new id; the same brief again, or a brief that names its open task, keeps the id', () => {
    const items = [tk('a', 'T-AAAAAA', { text: 'Do the parser.' }), tk('other', 'T-BBBBBB', { source: other, text: 'Do the parser.' }), tk('shut', 'T-CCCCCC', { text: 'Old work.', closed: { at: 1, by: 'sender' } })]
    const next = (over: Partial<AgentInteraction>) => taskIdFor(items, { kind: 'delegation', source: pm, target: lane, text: 'Something else.', ...over }, () => '0102030405060708')
    expect(next({})).toMatch(TASK_ID)
    expect(next({})).not.toBe('T-AAAAAA')
    expect(next({ text: 'Do  the parser.\n' }), 'the same text again').toBe('T-AAAAAA')
    expect(next({ taskId: 'T-AAAAAA' }), 'named by its sender').toBe('T-AAAAAA')
    expect(next({ taskId: 'T-BBBBBB' }), 'another sender\'s task is not taken on trust').not.toBe('T-BBBBBB')
    expect(next({ taskId: 'T-CCCCCC' }), 'a closed task is not continued').not.toBe('T-CCCCCC')
    expect(next({ text: 'Old work.' }), 'nor is its text').not.toBe('T-CCCCCC')
    expect(next({ kind: 'review', text: 'Do the parser.' }), 'a review of it is its own task').not.toBe('T-AAAAAA')
  })
  it('r2: a brief whose DELIVERY failed has not ended its task: the retry keeps the id, by name or by text', () => {
    const items = [tk('lost', 'T-AAAAAA', { status: 'failed', text: 'Do the parser.' })]
    const next = (over: Partial<AgentInteraction>) => taskIdFor(items, { kind: 'delegation', source: pm, target: lane, text: '(Resent by Workspace Health.)\n\nDo the parser.', ...over }, () => '0102030405060708')
    expect(next({ taskId: 'T-AAAAAA' })).toBe('T-AAAAAA')
    expect(next({ text: 'Do the parser.' })).toBe('T-AAAAAA')
    expect(next({}), 'another text and no name: a new task').not.toBe('T-AAAAAA')
    expect(next({ taskId: 'T-AAAAAA', source: other }), 'not another sender').not.toBe('T-AAAAAA')
    const replied = [tk('done', 'T-BBBBBB', { text: 'Old work.' }), rc('r', { kind: 'reply', replyTo: 'done', source: lane, target: pm })]
    expect(taskIdFor(replied, { kind: 'delegation', source: pm, target: lane, text: 'Old work.', taskId: 'T-BBBBBB' }, () => '0102030405060708'), 'a replied task has ended').not.toBe('T-BBBBBB')
  })
  it('the line added to a brief names the id and the closing line, once', () => {
    expect(taskLine('T-4F2A9K')).toContain('"DELIVERED T-4F2A9K:"')
    const once = withTaskLine('Do the parser.\n', 'T-4F2A9K')
    expect(once).toBe(`Do the parser.\n\n${taskLine('T-4F2A9K')}`)
    expect(withTaskLine(once, 'T-4F2A9K')).toBe(once)
    // What an agent writes back is an answer line the shared rule reads, id and all.
    expect(answerLine('DELIVERED T-4F2A9K: parser + tests')).toEqual({ kind: 'delivered', summary: 'T-4F2A9K: parser + tests' })
    expect(firstAnswer('NOT DELIVERED T-4F2A9K: no access')).toMatchObject({ kind: 'not-delivered' })
  })
})

describe('414 rule 1: the line names the task', () => {
  const items = [tk('parser', 'T-PARSER'.slice(0, 8)), tk('export', 'T-EXPQRT')]
  it('closes that task and no other, whatever else is open', () => {
    expect(said(items, 'notes\nDELIVERED T-EXPQRT: the export')).toEqual(['export'])
    expect(said(items, 'VERDICT T-PARSER: FAIL, two fixes')).toEqual(['parser'])
    expect(closesForAssigneeWords(items, { from: lane, text: 'VERDICT T-PARSER: FAIL, two fixes', at: 5_000, via: 'turn' })[0].closed.failed, 'a FAIL after the id is still a FAIL').toBe(true)
    expect(closesForAssigneeWords(items, { from: lane, text: 'VERDICT T-PARSER: PASS', at: 5_000, via: 'turn' })[0].closed.failed).toBeUndefined()
    expect(closesForAssigneeWords(items, { from: lane, text: 'NOT DELIVERED T-PARSER: blocked', at: 5_000, via: 'turn' })[0].closed).toMatchObject({ by: 'delivered', failed: true })
  })
  it('a named id that is not open on this pane closes nothing, even when one other task is the only open one', () => {
    const one = [tk('parser', 'T-PARSER')]
    expect(said(one, 'DELIVERED: parser')).toEqual(['parser'])
    expect(said(one, 'DELIVERED T-ZZZZZZ: something else')).toEqual([])
    expect(said([tk('parser', 'T-PARSER', { closed: { at: 1, by: 'sender' } }), tk('export', 'T-EXPQRT')], 'DELIVERED T-PARSER: again')).toEqual([])
    expect(said([tk('theirs', 'T-PARSER', { target: other }), tk('mine', 'T-EXPQRT')], 'DELIVERED T-PARSER: not my task')).toEqual([])
  })
  it('every open brief of the task closes with it (a retry, a re-send)', () => {
    expect(said([tk('first', 'T-PARSER'), tk('again', 'T-PARSER', { at: 2_000, updatedAt: 2_100 }), tk('export', 'T-EXPQRT')], 'DELIVERED T-PARSER: done')).toEqual(['first', 'again'])
  })
})

describe('414 rule 2: the task that started the turn now ending', () => {
  const started = (at: number) => ({ delivery: { mode: 'turn-start' as const, at }, updatedAt: at })
  const handed = (at: number) => ({ delivery: { mode: 'mid-turn' as const, at }, updatedAt: at })
  it('the co-arrival case: the brief that began the turn closes, the one handed over mid-turn stays open', () => {
    const items = [tk('parser', 'T-PARSER', started(3_000)), tk('export', 'T-EXPQRT', handed(4_000))]
    expect(said(items, 'DELIVERED: the parser report, in PARSER.md.\nI have not started the export feature.', { turn: { prevStopAt: 2_000 } })).toEqual(['parser'])
  })
  it('needs the previous turn end: without it (a restart) two open tasks and no id close nothing', () => {
    const items = [tk('parser', 'T-PARSER', started(3_000)), tk('export', 'T-EXPQRT', handed(4_000))]
    expect(said(items, 'DELIVERED: the parser report')).toEqual([])
    expect(said(items, 'DELIVERED: the parser report', { turn: {} })).toEqual([])
  })
  it('a brief that began an EARLIER turn is not this turn\'s; two that began this one are not told apart', () => {
    const earlier = [tk('parser', 'T-PARSER', started(1_500)), tk('export', 'T-EXPQRT', handed(1_600))]
    expect(said(earlier, 'DONE', { turn: { prevStopAt: 2_000 } })).toEqual([])
    const both = [tk('parser', 'T-PARSER', started(3_000)), tk('export', 'T-EXPQRT', started(3_500))]
    expect(said(both, 'DONE', { turn: { prevStopAt: 2_000 } })).toEqual([])
    expect(said(both, 'DONE T-EXPQRT', { turn: { prevStopAt: 2_000 } })).toEqual(['export'])
  })
  it('r2: a brief handed over AT a Stop is answered by a bare line only when the host recorded the handover before this turn end', () => {
    const atStop = tk('next', 'T-NEXTQQ', { delivery: { mode: 'turn-start', at: 4_000, atStop: true }, updatedAt: 4_000 })
    // No record of the handover (the same Stop handled late, a restart): no elapsed time makes it answerable.
    for (const at of [4_001, 5_000, 4_000 + 3_600_000]) expect(said([atStop], 'DONE', { at, turn: { prevStopAt: 2_000 } }), String(at)).toEqual([])
    expect(said([atStop], 'DONE', { at: 9_000_000, turn: { prevStopAt: 5_000, handedBefore: new Set() } })).toEqual([])
    // Recorded before this turn end: the only open task (rule 3), and the task that started this turn (rule 2).
    expect(said([atStop], 'DONE', { turn: { handedBefore: new Set(['next']) } })).toEqual(['next'])
    const two = [atStop, tk('export', 'T-EXPQRT', { delivery: { mode: 'mid-turn', at: 4_500 }, updatedAt: 4_500 })]
    expect(said(two, 'DONE', { turn: { handedBefore: new Set(['next']) } }), 'handed over at an earlier Stop: not this turn').toEqual([])
    expect(said(two, 'DONE', { turn: { handedBefore: new Set(['next']), handedThisTurn: new Set(['next']) } })).toEqual(['next'])
  })
  it('r2: a line that NAMES the task closes it at once, whatever the turn evidence', () => {
    const atStop = tk('next', 'T-NEXTQQ', { delivery: { mode: 'turn-start', at: 4_000, atStop: true }, updatedAt: 4_000 })
    expect(said([atStop], 'DELIVERED T-NEXTQQ: word', { at: 4_005 })).toEqual(['next'])
    expect(said([atStop, tk('export', 'T-EXPQRT')], 'DELIVERED T-NEXTQQ: word', { at: 4_005, turn: { prevStopAt: 4_004 } })).toEqual(['next'])
  })
  it('r2: an open task still waiting on an unproven handover keeps a bare line ambiguous for the other', () => {
    const atStop = tk('next', 'T-NEXTQQ', { delivery: { mode: 'turn-start', at: 4_000, atStop: true }, updatedAt: 4_000 })
    expect(said([atStop, tk('export', 'T-EXPQRT')], 'DONE')).toEqual([])
  })
})

describe('414 r2: one completion line names one task', () => {
  const items = [tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT')]
  it('a line naming two tasks is ambiguous and closes neither', () => {
    expect(taskIdsIn('DELIVERED T-PARSER and T-EXPQRT: reports, see T-PARSER')).toEqual(['T-PARSER', 'T-EXPQRT'])
    expect(said(items, 'DELIVERED T-PARSER and T-EXPQRT: reports')).toEqual([])
    expect(said(items, 'DONE: finished T-PARSER, T-EXPQRT')).toEqual([])
  })
  it('the id right after the word is the name; another id later in the line is a mention', () => {
    expect(said(items, 'DELIVERED T-PARSER: done, this unblocks T-EXPQRT')).toEqual(['parser'])
    expect(said(items, 'DELIVERED: the parser (T-PARSER)')).toEqual(['parser'])
  })
  it('one line each closes each', () => {
    expect(said(items, 'DELIVERED T-PARSER: report\nNOT DELIVERED T-EXPQRT: no access')).toEqual(['parser', 'export'])
    const both = closesForAssigneeWords(items, { from: lane, text: 'DELIVERED T-PARSER: report\nNOT DELIVERED T-EXPQRT: no access', at: 5_000, via: 'turn' })
    expect(both.map(d => !!d.closed.failed)).toEqual([false, true])
  })
  it('a negative verdict is not overridden by a quoted success line for another task', () => {
    const got = closesForAssigneeWords(items, { from: lane, text: 'VERDICT T-PARSER: FAIL\nThe author claimed:\n> DELIVERED T-EXPQRT: everything works', at: 5_000, via: 'turn' })
    expect(got).toEqual([{ id: 'parser', closed: { at: 5_000, by: 'delivered', failed: true, evidence: 'turn: VERDICT T-PARSER: FAIL' } }])
  })
  it('a FAIL for the task stays the unhappy end when a DELIVERED line for it follows; a quoted bare line closes nothing', () => {
    const one = [tk('parser', 'T-PARSER')]
    expect(closesForAssigneeWords(one, { from: lane, text: 'VERDICT T-PARSER: FAIL\nDELIVERED T-PARSER: review written', at: 5_000, via: 'turn' })[0].closed).toMatchObject({ failed: true, evidence: 'turn: VERDICT T-PARSER: FAIL' })
    expect(closesForAssigneeWords(one, { from: lane, text: 'VERDICT: FAIL\nDELIVERED: review written', at: 5_000, via: 'turn' })[0].closed.failed).toBe(true)
    expect(said(one, 'The author wrote:\n> DONE')).toEqual([])
  })
  it('once a line names a task, a bare line in the same text closes nothing else', () => {
    expect(said([tk('parser', 'T-PARSER')], 'DELIVERED T-ZZZZZZ: another pane\'s work\nDONE')).toEqual([])
  })
  it('a toast title naming two tasks closes neither', () => {
    expect(closesForAssigneeToast(items, { from: lane, severity: 'info', title: 'T-PARSER and T-EXPQRT pass', at: 5_000 })).toEqual([])
  })
})

describe('414 r2: a task ends as one thing', () => {
  const two = [tk('first', 'T-PARSER'), tk('again', 'T-PARSER', { at: 2_000, updatedAt: 2_100 }), tk('export', 'T-EXPQRT')]
  it('Mark done on one brief closes every open brief of the task, and no other task', () => {
    expect(closesBySender(two, 'again', undefined, 7)).toEqual(['again', 'first'].map(id => ({ id, closed: { at: 7, by: 'sender', evidence: 'marked done by you' } })))
    expect(closesBySender(two, 'again', { sessionId: 's-lane' }, 7)).toEqual({ error: 'only the sender can mark this done' })
  })
  it('a close or a reply recorded on ONE brief of a task takes the whole task out of the open set', () => {
    const closedOne = two.map(r => r.id === 'again' ? { ...r, closed: { at: 7, by: 'sender' as const } } : r)
    expect(openHandoffs(closedOne).map(r => r.id)).toEqual(['export'])
    expect(openTasks(closedOne).map(r => r.id)).toEqual(['export'])
    const replied = [...two, rc('reply', { kind: 'reply', replyTo: 'again', source: lane, target: pm })]
    expect(openTasks(replied).map(r => r.id)).toEqual(['export'])
    expect(closesBySender(replied, 'first', undefined, 7)).toEqual({ error: 'already closed' })
  })
})

describe('414 rule 3: the pane\'s only open task', () => {
  it('closes it on a plain completion line; a brief not delivered yet is not a candidate', () => {
    expect(said([tk('parser', 'T-PARSER')], 'DELIVERED: parser + tests')).toEqual(['parser'])
    expect(said([tk('parser', 'T-PARSER', { status: 'pending' })], 'DELIVERED: parser + tests')).toEqual([])
    expect(said([tk('parser', 'T-PARSER', { updatedAt: 6_000 })], 'DELIVERED: parser + tests'), 'delivered after the words').toEqual([])
    expect(said([tk('parser', 'T-PARSER'), tk('parked', 'T-PARKED', { status: 'pending' })], 'DONE'), 'the parked one is not open work yet').toEqual(['parser'])
  })
  it('two open tasks and nothing to tell them apart: both stay open (never one line for every row)', () => {
    expect(said([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT')], 'DONE: slogan written.')).toEqual([])
    expect(said([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT', { source: other })], 'VERDICT: PASS')).toEqual([])
  })
  it('a message to the sender is bound among THAT sender\'s tasks', () => {
    const items = [tk('mine', 'T-PARSER'), tk('theirs', 'T-EXPQRT', { source: other })]
    expect(said(items, 'DELIVERED: patch + sha', { to: pm, via: 'message' })).toEqual(['mine'])
  })
  it('hand-offs from before task ids keep their own rules next to a task', () => {
    const items = [rc('old1'), rc('old2', { kind: 'review' }), tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT')]
    expect(said(items, 'DONE')).toEqual(['old1', 'old2'])
    expect(said(items, 'DONE T-EXPQRT')).toEqual(['old1', 'old2', 'export'])
  })
})

describe('414: the assignee\'s info toast is bound to one task too', () => {
  const toast = (items: AgentInteraction[], title: string, turn?: { prevStopAt?: number }) => closesForAssigneeToast(items, { from: lane, severity: 'info', title, at: 5_000, turn }).map(d => d.id)
  it('before task ids: every open hand-off, as shipped; with ids: the named task, the turn\'s task or the only one', () => {
    expect(toast([rc('a'), rc('b')], '212 passes')).toEqual(['a', 'b'])
    expect(toast([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT')], '212 passes')).toEqual([])
    expect(toast([tk('parser', 'T-PARSER'), tk('export', 'T-EXPQRT')], 'T-EXPQRT passes')).toEqual(['export'])
    expect(toast([tk('parser', 'T-PARSER')], 'capture started'), 'the accepted cost of 213 r2, now on one row').toEqual(['parser'])
    expect(closesForAssigneeToast([tk('parser', 'T-PARSER')], { from: lane, severity: 'warn', title: 'blocked', at: 5_000 })).toEqual([])
  })
})

describe('414: a turn that ends with no completion line leaves a note, never a close', () => {
  const end = (items: AgentInteraction[], text: string, over: Partial<Parameters<typeof notesForTurnEnd>[1]> = {}) => notesForTurnEnd(items, { from: lane, text, asked: false, at: 5_000, ...over })
  it('the only open task gets "reported" with the turn\'s last line', () => {
    expect(end([tk('parser', 'T-PARSER')], 'The parser is implemented.\n**Integration tests are still running.**')).toEqual([{ id: 'parser', reported: { at: 5_000, line: 'Integration tests are still running.' } }])
    expect(end([tk('parser', 'T-PARSER')], 'Pausing here for tonight. The integration tests remain unfinished.')[0].reported?.line).toBe('Pausing here for tonight. The integration tests remain unfinished.')
  })
  it('two open tasks and no turn evidence: no note on either; the turn\'s task when the host knows it', () => {
    const items = [tk('parser', 'T-PARSER', { delivery: { mode: 'turn-start', at: 3_000 }, updatedAt: 3_000 }), tk('export', 'T-EXPQRT')]
    expect(end(items, 'Report is in X.md.')).toEqual([])
    expect(end(items, 'Report is in X.md.', { turn: { prevStopAt: 2_000 } }).map(n => n.id)).toEqual(['parser'])
  })
  it('a turn that ended on a question removes the note; a completion line is not a note; a legacy hand-off gets none', () => {
    const noted = tk('parser', 'T-PARSER', { reported: { at: 4_000, line: 'earlier' } })
    expect(end([noted], 'Should the parser accept trailing commas?', { asked: true })).toEqual([{ id: 'parser' }])
    expect(end([tk('parser', 'T-PARSER')], 'Shall I?', { asked: true })).toEqual([])
    expect(end([tk('parser', 'T-PARSER')], 'DELIVERED: parser')).toEqual([])
    expect(end([rc('old')], 'Report is in X.md.')).toEqual([])
    expect(end([tk('parser', 'T-PARSER')], '')).toEqual([])
  })
})

describe('414: replacement and the one open set', () => {
  it('a brief that NAMES the task it replaces closes every open brief of it; receipts of one task never supersede each other', () => {
    const items = [tk('p1', 'T-PARSER', { text: 'Do the parser.' }), tk('p2', 'T-PARSER', { at: 1_500, text: 'Do the parser.' }), tk('keep', 'T-EXPQRT'), tk('css', 'T-CSSQQQ', { at: 2_000, replaces: 'T-PARSER', text: 'CSS review.' })]
    expect(closesForFollowUps(items, 9_000)).toEqual(['p1', 'p2'].map(id => ({ id, closed: { at: 9_000, by: 'superseded', evidence: 'replaced by T-CSSQQQ' } })))
    expect(closesForFollowUps(items.slice(0, 3), 9_000), 'a re-send of the same task is one row, not a replacement').toEqual([])
  })
  it('a named replacement of a task that is not this sender\'s on this pane closes nothing, and is not read as words', () => {
    const items = [tk('parser', 'T-PARSER'), tk('css', 'T-CSSQQQ', { at: 2_000, replaces: 'T-ZZZZZZ', text: 'This replaces the earlier brief.' })]
    expect(closesForFollowUps(items, 9_000)).toEqual([])
  })
  it('openTasks counts a task once (its newest open brief) and a legacy hand-off as itself', () => {
    const items = [tk('p1', 'T-PARSER'), tk('p2', 'T-PARSER', { at: 1_500 }), tk('x', 'T-EXPQRT', { closed: { at: 1, by: 'sender' } }), rc('old'), rc('m', { kind: 'message' })]
    expect(openTasks(items).map(r => r.id)).toEqual(['p2', 'old'])
    expect(openHandoffs(items).map(r => r.id)).toEqual(['p1', 'p2', 'old'])
  })
})
