import { describe, expect, it } from 'vitest'
import { asksAnywhere, turnWait, withoutIdentifiers } from './agent-question'

/**
 * 480 (founder, 24 Oct: "codex non-questions end up as needs me for some reason?"). A turn-end is an ask only when it
 * asks something; a status line, a report or a plan is not. Same rule for Claude and Codex (one classifier).
 */

// the agent (2), 24 Oct 05:06–05:27 UTC, verbatim closing paragraphs. Each was filed as a question with his lead (the PM),
// and each answer woke him to end on the same line again. The rule that fired was `waiting-on-reader`, on his branch
// name: "hw/478-needs-you-go-to-agent" reads "needs you go".
const ISAAC = [
  'Round 2 failed only because the judge card is still pending, and the lane has hit its two-round maximum. It is now escalated to the human, so I won\'t deliver again until they decide.\n\nNOT DELIVERED: no new delivery. Round 2 of 2 is used and the lane is escalated to the human. Branch hw/478-needs-you-go-to-agent-53ac8ac6 @7d5f49c79 waits on card 4343f0ee-e8ba-446a-91a9-5b958c25b2e3.',
  'Understood: rig stills are enough, so I won\'t capture the founder\'s layout. I\'m idle until the lead sends changes.\n\nNOT DELIVERED: no new delivery. Branch hw/478-needs-you-go-to-agent-53ac8ac6 @7d5f49c79 waits on judge card 4343f0ee-e8ba-446a-91a9-5b958c25b2e3.',
  'I\'m not starting any alignment work. The lead needs to decide whether to open a new lane or round.\n\nNOT DELIVERED: no new delivery. The lane is with the lead. Branch hw/478-needs-you-go-to-agent-53ac8ac6 @7d5f49c79 stays as is.',
  'The judge card is `4eaa2ff8-cc05-4ca3-aa2e-78bbde9cb183`. The rig is killed and the heavy slot is released.\n\nNOT DELIVERED: 479 has no lane yet, so I haven\'t called deliver. Branch `hw/478-needs-you-go-to-agent-53ac8ac6` @ `c8ad7acb1`, judge card `4eaa2ff8-cc05-4ca3-aa2e-78bbde9cb183` pending. Once the lead creates the lane, I\'ll deliver with `DELIVERY.md`.',
  'The 479 alignment work is separate and still has no lane. I\'m not delivering anything until the lead says so.\n\nNOT DELIVERED: no delivery. 478 is closed by the lead. 479 is committed on `hw/478-needs-you-go-to-agent-53ac8ac6` @ `c8ad7acb1` and waits for a lane from the lead.',
]

describe('480 case 1: status lines are not questions', () => {
  it.each(ISAAC.map((m, i) => [i + 1, m]))('Isaac D. (2) line %i: not parked at all (no question, no lead relay)', (_i, message) => {
    expect(turnWait(message as string)).toBeNull()
    expect(turnWait(message as string, null, { ownerNames: ['Hormesis Workspace PM'], youMeansOwner: true })).toBeNull()
  })

  it('a NOT DELIVERED line that waits on someone else is a stated wait (quiet); one that waits on the reader still asks', () => {
    // the agent (BirdBite), 23 Oct 05:58: the founder already has the card.
    expect(turnWait("NOT DELIVERED T-646 (waiting on the founder's pick on 95cc0f26)")).toMatchObject({ rule: 'waiting-on-reader', stated: true, asksNothing: true })
    expect(turnWait('NOT DELIVERED: blocked until the founder approves card 4eaa2ff8.')).toBeNull()
    const own = turnWait('NOT DELIVERED: waiting on your go to push the branch.')
    expect(own).toMatchObject({ kind: 'go-ahead', rule: 'waiting-on-reader' })
    expect(own?.stated).toBeUndefined()
  })

  it('a real ask that names a branch or a path is still an ask', () => {
    expect(turnWait('I need your go-ahead on hw/480-needs-you-non-questions-2e2cccfd before I push.')).toMatchObject({ kind: 'go-ahead', rule: 'request' })
    expect(turnWait('Reply "go" and I merge tmp/next191/480/DELIVERY.md into the lane.')).toMatchObject({ kind: 'go-ahead', rule: 'directive' })
    expect(turnWait('Should I rebase hw/478-needs-you-go-to-agent-53ac8ac6 onto main?')).toMatchObject({ kind: 'question' })
    expect(turnWait('Still waiting for your go/no-go.')).toMatchObject({ kind: 'go-ahead' })
  })

  it('identifiers out, prose words in', () => {
    const out = withoutIdentifiers('Branch hw/478-needs-you-go-to-agent-53ac8ac6 @7d5f49c79 waits on card 4343f0ee-e8ba-446a-91a9-5b958c25b2e3; see src/shared/agent-question.ts and auto/480-needs-you-non-questions-2e2cccfd.')
    expect(out).not.toMatch(/needs|you|go-to|4343f0ee|agent-question|480-/)
    expect(out).toMatch(/Branch .* waits on card/)
    for (const prose of ['go-ahead', 'sign-off', 'end-to-end', 'approve/reject', 'go/no-go', 'light/dark', 'origin/main'])
      expect(withoutIdentifiers(`your ${prose} please`), prose).toBe(`your ${prose} please`)
  })
})

describe('480 case 3: Codex reports and plans are not questions (same classifier)', () => {
  it.each([
    // Norah A. (2), 23 Oct 10:57, her last turn: a report.
    'Branch retained at `d85831a8`. I created no separate rig copies; tests ran in my assigned worktree. The temporary review copies belong to the reviewers and remain under Workspace’s managed cleanup.',
    // A plan statement.
    'Next I run the guard suite on the merge, then deliver the branch with DELIVERY.md. Nothing is pushed.',
    // A completion line.
    'DELIVERED: lane auto/466-transcript-auto-gzip-c07caf94, branch hw/466-transcript-auto-gzip-c07caf94 @3a1f9e2, report tmp/466/transcript-auto-gzip/REPORT.md',
  ])('%s', (message) => {
    expect(turnWait(message)).toBeNull()
    expect(asksAnywhere(message)).toBe(false)
  })

  it('a Codex turn that asks is still a question (the one of 748 Codex turn-ends on 23–24 Oct that was filed)', () => {
    expect(turnWait('No files changed or delivery submitted. What should "466 transcript auto-gzip" implement—which transcripts, compression timing, and reader compatibility?')).toMatchObject({ kind: 'question', rule: 'question-mark' })
  })
})
