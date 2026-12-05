import { describe, expect, it } from 'vitest'
import { OWNER_WAIT_RULE, turnWait } from './agent-question'

/**
 * 434 D2: a worker's closing line that waits on its OWNER is an ask of the owner without an answer line.
 * D1'' read only DELIVERED / NOT DELIVERED lines. Measured on the 380 corpus, recent BirdBite and Workspace turns, and
 * the real lines (tmp/next191/434-delivery-gaps/d2), with each pane's real owner: a top lead has none, so its
 * founder-facing "still waiting on your push" stays 380's stated wait. A line that NAMES the owner counts. "you" /
 * "your" count only when the owner spoke to the pane after the human last typed in it (`youMeansOwner`): the founder
 * talking to a worker directly gets "it waits for your OK typed in this pane", which is his, not its lead's.
 */
const BIGLEAD = { ownerNames: ['BirdBite BigLead'] }
const asks = (text: string, ctx: Parameters<typeof turnWait>[2]) => turnWait(text, undefined, ctx)?.rule === OWNER_WAIT_RULE

describe('434 D2: a closing line that waits on the owner, no answer line needed', () => {
  it('names the owner: Timo U.\'s real lines (corpus, 7 and 9 Oct)', () => {
    expect(asks('Its full suite is queued behind high machine load. Then it goes to Ava V. and Hana, then the rc14 port.\n\n**Waiting on BIG LEAD:** which storage access to use for the 200-document PDF sample.', BIGLEAD)).toBe(true)
    expect(asks('- **The deny-list fails open:** it accepts every token if Redis errors, and it is not durable.\n\nI\'m waiting for BIG LEAD to say whether to build it.', BIGLEAD)).toBe(true)
    expect(turnWait('Done.\n\nI\'m waiting for BIG LEAD to say whether to build it.', undefined, BIGLEAD)).toMatchObject({ kind: 'go-ahead', rule: OWNER_WAIT_RULE })
  })
  it('"your": Priya S.\'s case without NOT DELIVERED, Jules D.\'s and Uma O.\'s, only when the owner spoke last', () => {
    const priya = 'P1 is built and the dry run passed.\n\nP1 waits on your relaunch with --ceiling 24.'
    const jules = 'My acceptance is queued for Norah\'s pane. The v41 batch plan still waits on your five decisions.'
    const uma = 'The delivery note is DELIVERY.md in the same folder.\n\nThe auto-pair plan is unchanged and still waiting on your three decisions.'
    for (const text of [priya, jules, uma]) {
      expect([text.slice(0, 20), asks(text, { ...BIGLEAD, youMeansOwner: true })]).toEqual([text.slice(0, 20), true])
      expect([text.slice(0, 20), asks(text, { ...BIGLEAD, youMeansOwner: false })]).toEqual([text.slice(0, 20), false])
      expect([text.slice(0, 20), asks(text, BIGLEAD)]).toEqual([text.slice(0, 20), false])
    }
  })
  it('the founder talking to a worker directly: Jules I.\'s "your OK typed in this pane" is not its lead\'s', () => {
    expect(asks('The decision-moment beat is still not started; it waits for your OK typed in this pane.', { ownerNames: ['Hormesis Workspace PM', 'Lena T.'], youMeansOwner: false })).toBe(false)
  })
  it('a top lead (no owner) is untouched: its founder-facing waits stay what 380 made them', () => {
    for (const text of ['The extension deploy is still waiting on your push.', 'Batch A waits for your "go batch A deploy".', 'The reel is still waiting on you: the pacing sample.']) {
      expect([text, turnWait(text, undefined, { ownerNames: [], youMeansOwner: true })]).toEqual([text, turnWait(text)])
    }
  })
  it('the established rules decide first and keep their labels (380\'s stated wait)', () => {
    const stated = 'All five checks pass.\n\nI\'m waiting on you to pick the batch size.'
    expect(turnWait(stated, undefined, { ...BIGLEAD, youMeansOwner: true })).toEqual(turnWait(stated))
  })
  it('not a wait on the owner: another agent, a negation, a quote, code, an earlier paragraph, a quoted line', () => {
    const ctx = { ...BIGLEAD, youMeansOwner: true }
    expect(asks('r7 is built.\n\nIt is waiting on Wade Z.\'s review (T-46M42X).', ctx)).toBe(false)
    expect(asks('All green.\n\nNothing is waiting on BIG LEAD any more.', ctx)).toBe(false)
    expect(asks('All green.\n\nThe log said "waiting on your relaunch" twice; it has cleared.', ctx)).toBe(false)
    expect(asks('All green.\n\nThe rejected input was `waiting on BIG LEAD`.', ctx)).toBe(false)
    expect(asks('P1 waits on your relaunch.\n\nUpdate: you relaunched it and it passed; nothing is left.', ctx)).toBe(false)
    expect(asks('All green.\n\n> P1 waits on your relaunch', ctx)).toBe(false)
    expect(asks('All green.\n\nThe queue waits for the test runner for your branch.', ctx)).toBe(false)
  })
  it('D1\'\' is unchanged: an answer line\'s "your" still means the owner without the flag', () => {
    expect(asks('NOT DELIVERED T-PN2X0S: P1 waits on your relaunch with --ceiling 24.', BIGLEAD)).toBe(true)
  })
})

describe('434 D2 r2 (Ben J., P2): examples are not waits', () => {
  const ctx = { ...BIGLEAD, youMeansOwner: true }
  it('a fenced block (closed or not) and a single-quoted example are removed; an apostrophe is not a quote', () => {
    expect(asks('All done.\n\n```text\nP1 waits on BIG LEAD.\n```', ctx)).toBe(false)
    expect(asks('All done.\n\n~~~\nP1 waits on BIG LEAD.', ctx)).toBe(false)
    expect(asks("All done.\n\nThe rejected example was 'P1 waits on BIG LEAD.'", ctx)).toBe(false)
    expect(asks('All done.\n\nThe example was ‘P1 waits on BIG LEAD.’', ctx)).toBe(false)
    expect(asks("All done.\n\nP1 waits on BIG LEAD's go for the 200-document sample.", ctx)).toBe(true)
    expect(asks("All done.\n\nI'm waiting for BIG LEAD to say whether to build it.", ctx)).toBe(true)
    expect(asks('Here is the log:\n\n```\nwaiting on BIG LEAD\n```\n\nP1 waits on BIG LEAD.', ctx)).toBe(true) // own prose after the fence
  })
})
