/** 434e (founder, through the BirdBite BigLead, 15 Oct): Nils X.'s "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s
 *  round-6 verdict" CLOSED his task as failed, so his real answer 9.8 h later ("DELIVERED …; waiting on BIG LEAD's
 *  results") found nothing open: no close, no [finished], nobody told. Measured on 38 real NOT DELIVERED lines (6–15 Oct):
 *  all were work in flight. Such a line is a report, never the end of a task; a NOT DELIVERED that states no wait and
 *  nothing left still ends it as failed. Fixture: delegation-close.414.test.ts. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from './agent-interactions'
import { closesTask, notDeliveredInFlight, ownAnswers } from './answer-line'
import { closesForAssigneeWords, notesForTurnEnd } from './delegation-close'
import { finishedLines } from './finished-turn'

const lead = { sessionId: 's-big', paneId: 'p-big', title: 'BirdBite BigLead' }
const nils = { sessionId: 's-nils', paneId: 'p-nils', title: 'Nils X.' }
const tk = (id: string, taskId: string): AgentInteraction => ({
  id, at: 1_000, updatedAt: 1_100, source: lead, target: nils, kind: 'delegation', status: 'delivered', text: `do ${taskId}`, truncated: false, taskId,
})
const said = (items: AgentInteraction[], text: string, at = 5_000) => closesForAssigneeWords(items, { from: nils, text, at, via: 'turn' })

// The real lines (workspace.agents.lastMessage, pasted by the BigLead) and real in-flight lines of 6–15 Oct.
const NOAH_EARLY = "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict.\nNOT DELIVERED T-S3MKE2: prep is written; Wade Z.'s review is pending."
const NOAH_LATE = "After nine hours, BIG LEAD's query results still haven't appeared.\n\nDELIVERED T-6XPR8E: Wade Z. passed rev 7 in REVIEW_WILL_R6.md; waiting on BIG LEAD's G1–G3 results.\nDELIVERED T-S3MKE2: Wade Z. passed rev 2 in REVIEW_WILL_R2.md; waiting on BIG LEAD's B1–B3 results and rulings."
const IN_FLIGHT = [
  "NOT DELIVERED: the delivery soak is still running in the background (task bg93ejqfq).",
  "NOT DELIVERED: soak not started; waiting for the release276 build window to be lifted in LANE-RULES.",
  "NOT DELIVERED: 922 capture in progress (1/3 months downloaded); latest.md pending.",
  "NOT DELIVERED: soak running (about 55 min); the report and its RESULT come next.",
  "NOT DELIVERED T-BADBS2: draft 3 is written and queued for Wade Z.'s check; it goes to BIG LEAD after his PASS.",
  "NOT DELIVERED: uid 919 is finishing its verification; seven more rows, library filing and this run's latest.md remain.",
  "NOT DELIVERED T-PN2X0S: P1 waits on your relaunch with `--ceiling 24`.",
  "NOT DELIVERED T-S3MKE2 per-account table: B1 chunks still arriving.",
  // Workspace's own lanes (9–15 Oct): both closed wrongly until the rule read them.
  "NOT DELIVERED T-YM19Y6: B is done and proven; A is stopped at 3.76 dB of limiting (over the 3 dB limit) and needs your ruling.",
  "NOT DELIVERED T-10TCM0: the overnight run hasn't finished.",
]
const FINAL = [
  // Real (Workspace's own lanes, 13–15 Oct).
  "NOT DELIVERED T-F38QQR: cancelled by the PM before I ran anything; Leo K. applies it. I made no change in the worktree.",
  "NOT DELIVERED T-7GA3YG: the delete was refused by the permission check; the proof, the exact command list and the report are in tmp/next191/disk-14oct/REPORT.md",
  "NOT DELIVERED T-XZJGJJ: the card was cancelled by Lena T. after the founder answered all three picks; the build plan is in ALPHA-PLAN.md instead.",
  'NOT DELIVERED T-6XPR8E: the vendor API refuses our key; this cannot be done without new credentials.',
  'NOT DELIVERED: the permission check refused the write to the founder\'s worktree.',
  'NOT DELIVERED: dropped by the PM.',
]

describe('434e · an in-flight NOT DELIVERED is a report, never the end of the task', () => {
  it.each(IN_FLIGHT)('in flight, closes nothing: %s', (line) => {
    const [a] = ownAnswers(line)
    expect(notDeliveredInFlight(a)).toBe(true)
    expect(closesTask(a)).toBe(false)
  })
  it.each(FINAL)('a NOT DELIVERED that states no wait and nothing left still ends the task: %s', (line) => {
    expect(closesTask(ownAnswers(line)[0])).toBe(true)
  })
  it('DELIVERED, DONE and VERDICT lines are untouched (they end the task as before)', () => {
    for (const line of ['DELIVERED: patch at x', 'DONE', 'VERDICT: PASS', 'VERDICT: FAIL — R1 still open']) expect(closesTask(ownAnswers(line)[0]), line).toBe(true)
  })

  it("Nils's case: the early in-flight lines close nothing; the later DELIVERED lines close both tasks and tell the lead", () => {
    const items = [tk('r1', 'T-6XPR8E'), tk('r2', 'T-S3MKE2')]
    expect(said(items, NOAH_EARLY)).toEqual([])
    const late = said(items, NOAH_LATE, 9_000)
    expect(late.map(d => d.id).sort()).toEqual(['r1', 'r2'])
    expect(late.every(d => d.closed.by === 'delivered' && !d.closed.failed)).toBe(true)
    const closed = late.map(d => ({ receipt: items.find(r => r.id === d.id)!, closed: d.closed }))
    expect(finishedLines({ closed }).map(l => l.leadPaneId)).toEqual(['p-big', 'p-big'])
  })

  it('an in-flight NOT DELIVERED turn is a report: its task gets the "reported" note, as any turn without a close', () => {
    const items = [tk('r1', 'T-6XPR8E')]
    const notes = notesForTurnEnd(items, { from: nils, text: "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict.", asked: false, at: 5_000 })
    expect(notes).toEqual([{ id: 'r1', reported: { at: 5_000, line: "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict." } }])
  })

  it('a final NOT DELIVERED still ends its task as failed', () => {
    const items = [tk('r1', 'T-6XPR8E')]
    const [d] = said(items, FINAL.find(l => l.includes('T-6XPR8E'))!)
    expect(d).toMatchObject({ id: 'r1', closed: { by: 'delivered', failed: true } })
  })
})

// 434e r2: the agent's REJECT (1) (tmp/next191/434-delivery-gaps/e/REVIEW-codex-final.md): an explicit terminal outcome
// wins over a wait word in the same line; a refusal that says the work goes on is still in flight.
describe('434e r2 · a stated terminal outcome ends the task, whatever wait word it mentions', () => {
  it.each([
    'cancelled by the PM while waiting for review; this task is abandoned.',
    'refused by the permission check; I will not continue, even once approval arrives.',
    "I won't do this. The request is cancelled; no work remains.",
    'abandoned permanently; the reviewer is still running, but this task is closed.',
    'cancelled; nothing is pending.',
    'cancelled; I left the repository untouched.',
    'refused; the next step belongs to another task.',
    'cannot be done; there is no way to go further.',
  ])('closes as failed: NOT DELIVERED T-6XPR8E: %s', (rest) => {
    const line = `NOT DELIVERED T-6XPR8E: ${rest}`
    expect(closesTask(ownAnswers(line)[0])).toBe(true)
    const [d] = said([tk('r1', 'T-6XPR8E')], line)
    expect(d).toMatchObject({ id: 'r1', closed: { by: 'delivered', failed: true } })
  })
  it('a refusal that says the work goes on stays in flight', () => {
    expect(notDeliveredInFlight(ownAnswers("NOT DELIVERED T-6XPR8E: refused by the permission check for now; I'll retry once you grant it.")[0])).toBe(true)
  })
})


// 434e r3: the agent's REJECT (1) on r2 (e/r2/REVIEW-codex-final.md): continuation of THIS task, by its writer, is enough;
// another task's continuation is not.
describe('434e r3 · the writer carrying on with this task keeps it open; someone else carrying on does not', () => {
  it.each([
    "NOT DELIVERED T-6XPR8E: refused by the check; I'll retry tomorrow.",
    'NOT DELIVERED T-6XPR8E: refused by the check; I will try again.',
  ])('in flight: %s', (line) => { expect(notDeliveredInFlight(ownAnswers(line)[0])).toBe(true) })
  it('final: cancelled while waiting for review; a different task will continue tomorrow.', () => {
    expect(closesTask(ownAnswers('NOT DELIVERED T-6XPR8E: cancelled while waiting for review; a different task will continue tomorrow.')[0])).toBe(true)
  })
})
