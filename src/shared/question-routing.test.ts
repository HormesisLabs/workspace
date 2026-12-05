import { describe, it, expect } from 'vitest'
import { describeAge, nudgeDelayMs, ownerInboxContent, ownerOfQuestion, ownerRelayLine, handoverDetail, waitingLine, QUESTION_NUDGE_STEPS_MS, type QuestionPane, type QuestionReceipt } from './question-routing'

/**
 * Owner resolution, over the two shapes that actually failed on 21 Sep: a pane
 * ROTATED by context caps (fresh pane, no spawn parent) and a pane RE-ASSIGNED
 * by brief (never spawned by its owner at all).
 */

const pane = (paneId: string, over: Partial<QuestionPane> = {}): QuestionPane => ({
  paneId, sessionId: over.sessionId ?? `s-${paneId}`, name: over.name ?? paneId, projectId: over.projectId ?? 'hw',
  spawnedByPaneId: over.spawnedByPaneId ?? null, fleetId: over.fleetId ?? null, fleetRole: over.fleetRole ?? null,
  lead: over.lead ?? false, lastActivityMs: over.lastActivityMs ?? 1,
})
const delegation = (from: QuestionPane, to: QuestionPane, over: Partial<QuestionReceipt> = {}): QuestionReceipt => ({
  at: over.at ?? 1000, status: over.status ?? 'delivered', kind: over.kind ?? 'delegation',
  source: over.source ?? { paneId: from.paneId, sessionId: from.sessionId },
  target: over.target ?? { paneId: to.paneId, sessionId: to.sessionId },
})

describe('ownerOfQuestion', () => {
  const lena = pane('p-lena', { name: 'Lena T.', lead: true, lastActivityMs: 1 })
  const busier = pane('p-orch', { name: 'Orchestrator', lead: true, lastActivityMs: 999 })

  it('the ROTATED case: a fresh pane with no spawn parent still resolves to the lead that briefed it, not to the busiest lead in the project', () => {
    const will = pane('p-will2', { name: 'Will B.' }) // rotation spawned this pane; spawnedByPaneId is severed
    const panes = [will, lena, busier]
    // Without the ledger this is a guess, and the guess is wrong:
    expect(ownerOfQuestion('p-will2', panes)).toMatchObject({ paneId: 'p-orch', via: 'project-lead' })
    // With it, it is recorded fact:
    expect(ownerOfQuestion('p-will2', panes, [delegation(lena, will)])).toEqual({ paneId: 'p-lena', sessionId: 's-p-lena', name: 'Lena T.', via: 'ledger-delegation' })
  })

  it('the RE-ASSIGNED case: a successor handed a lane by brief is owned by whoever briefed it, over a spawn parent that is also a lead', () => {
    const priya = pane('p-priya', { name: 'Priya I.', spawnedByPaneId: 'p-orch' })
    expect(ownerOfQuestion('p-priya', [priya, lena, busier])).toMatchObject({ paneId: 'p-orch', via: 'spawn-chain' })
    expect(ownerOfQuestion('p-priya', [priya, lena, busier], [delegation(lena, priya)])).toMatchObject({ paneId: 'p-lena', via: 'ledger-delegation' })
  })

  it('only a DELIVERED delegation into this exact pane + PTY counts, and only from a pane still running the recorded PTY', () => {
    const w = pane('p-w')
    const other = pane('p-other')
    const fall = { paneId: 'p-orch', via: 'project-lead' }
    // not delivered / not a delegation / addressed elsewhere / a different PTY of the same pane
    expect(ownerOfQuestion('p-w', [w, lena, busier], [delegation(lena, w, { status: 'pending' })])).toMatchObject(fall)
    expect(ownerOfQuestion('p-w', [w, lena, busier], [delegation(lena, w, { kind: 'message' })])).toMatchObject(fall)
    expect(ownerOfQuestion('p-w', [w, lena, busier], [delegation(lena, other)])).toMatchObject(fall)
    expect(ownerOfQuestion('p-w', [w, lena, busier], [delegation(lena, w, { target: { paneId: 'p-w', sessionId: 's-old' } })])).toMatchObject(fall)
    // the briefing pane has since been rotated out: its recorded PTY is not the one that pane runs now
    const rotatedLena = { ...lena, sessionId: 's-p-lena-new' }
    expect(ownerOfQuestion('p-w', [w, rotatedLena, busier], [delegation(lena, w)])).toMatchObject(fall)
    // newest delegation decides
    expect(ownerOfQuestion('p-w', [w, lena, busier], [delegation(lena, w, { at: 1 }), delegation(busier, w, { at: 2 })])).toMatchObject({ paneId: 'p-orch', via: 'ledger-delegation' })
  })

  it('below the ledger the existing chain is unchanged: spawn chain, then fleet chief, then the project lead — and a lead pane has no owner', () => {
    const big = pane('p-big', { name: 'BIG LEAD', lead: true })
    expect(ownerOfQuestion('p-w', [pane('p-w', { spawnedByPaneId: 'p-mid' }), pane('p-mid', { spawnedByPaneId: 'p-big' }), big, busier])).toMatchObject({ paneId: 'p-big', via: 'spawn-chain' })
    expect(ownerOfQuestion('p-f', [pane('p-f', { fleetId: 'F', fleetRole: 'worker' }), pane('p-chief', { name: 'Chief', fleetId: 'F', fleetRole: 'chief', lead: true })])).toMatchObject({ paneId: 'p-chief', via: 'fleet-chief' })
    expect(ownerOfQuestion('p-lena', [lena, busier], [delegation(busier, lena)])).toBeNull() // a lead's asks are the founder's
    expect(ownerOfQuestion('p-w', [pane('p-w', { projectId: 'birdbite' }), lena])).toBeNull() // another project's lead is nobody's owner
    expect(ownerOfQuestion('p-gone', [pane('p-w')])).toBeNull()
  })

  it('a spawn cycle ends rather than looping', () => {
    const a = pane('p-a', { spawnedByPaneId: 'p-b' }), b = pane('p-b', { spawnedByPaneId: 'p-a' })
    expect(ownerOfQuestion('p-a', [a, b])).toBeNull()
  })
})

describe('the three surfaces, none of which may go silent', () => {
  const owner = { paneId: 'p-lena', sessionId: 's-p-lena', name: 'Lena T.', via: 'ledger-delegation' as const }
  const NOW = 1_800_000_000_000

  it('the asking pane names the owner and the age, and never asks the human for anything', () => {
    expect(waitingLine(owner, NOW - 12 * 60_000, NOW)).toBe('waiting on Lena T. · asked 12m ago')
    expect(waitingLine(owner, NOW - 3 * 3_600_000, NOW)).toBe('waiting on Lena T. · asked 3h ago')
    expect(describeAge(10_000)).toBe('just now')
    expect(describeAge(3 * 24 * 3_600_000)).toBe('3d ago')
  })

  it("the owner's line is bounded, names the pane, and says which verb to use — a nudge says it is still unanswered", () => {
    const line = ownerRelayLine({ askerName: 'Priya I.', summary: 'ship p1 with a known-red test, or the carve-out? '.repeat(20), paneId: 'f7204b7b-7685-4c45-b09d-f933268d5ae4' })
    expect(line.length).toBeLessThanOrEqual(240)
    expect(line).toMatch(/^\[question\] Priya I\. asks: /)
    expect(line).toMatch(/yours to answer \(pane f7204b7b\); workspace\.questions\.answer, or \.toHuman/)
    expect(ownerRelayLine({ askerName: 'X', summary: '', paneId: null, nudge: 2 })).toMatch(/^\[question\] \(still unanswered\) X asks: \(see its pane\)/)
  })

  it("the owner's inbox record carries the id, the question, and the window after which it is the founder's (192)", () => {
    const content = JSON.parse(ownerInboxContent({ questionId: 'q1', askerName: 'Priya I.', askerPaneId: 'p-priya', askerSessionId: 's-p-priya', question: 'carve-out or red test?', askedAt: NOW, via: 'ledger-delegation', nudges: 0 }))
    expect(content).toMatchObject({ status: 'waiting-on-you', questionId: 'q1', from: 'Priya I.', askerSessionId: 's-p-priya', question: 'carve-out or red test?' })
    expect(content.why).toBe('You own this pane: it briefed this pane.')
    expect(content.instruction).toMatch(/within 30 minutes it goes to the founder, marked as unanswered by you/)
  })

  it('a handover carries the owner\'s reason verbatim; the nudge clock lengthens and then holds, and never ends', () => {
    expect(handoverDetail(owner, '  this is a spend call, not mine  ')).toBe('Lena T. handed this to you: this is a spend call, not mine')
    expect(handoverDetail(owner, '')).toBe('Lena T. handed this to you: no reason given')
    expect([0, 1, 2, 3, 99].map(nudgeDelayMs)).toEqual([15, 30, 60, 60, 60].map((m) => m * 60_000))
    expect(QUESTION_NUDGE_STEPS_MS[0]).toBe(15 * 60_000)
  })
})
