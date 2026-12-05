import { describe, expect, it } from 'vitest'
import { turnWait } from './agent-question'

/**
 * 297 (O3 of the 294 verifier): a lead ends its turn "I need your decision on X before I continue." with the wait on a
 * line of its own, and the classifier reads only the final paragraph: "Waiting for you." matched no rule. Nor did a
 * decision asked "from you". Each negative is ordinary end-of-turn text that must never page the founder.
 */
describe('297 turnWait: a wait on the reader as the closing words', () => {
  it.each([
    'I need your decision on whether to ship the migration before I continue.\n\nWaiting for you.',
    'Waiting for you.',
    'Waiting on you.',
    'Pushed the branch and the notes.\n\nStanding by for you.',
    'Pushed the branch.\n\nBlocked on you.',
    'The plan is in PLAN.md.\n\nStill waiting on your decision.',
    'I need a decision from you on the schema before I continue.',
    'We need approval from you before the deploy.',
    // r2: the holding rule keeps the asks themselves.
    "I'll wait for your go.",
    "I'm holding for your approval before the merge.",
    "I am waiting for your reply.",
    "I'll wait for you.",
  ])('flags: %j', (text) => {
    expect(turnWait(text)).toMatchObject({ kind: 'go-ahead' })
  })

  it.each([
    'I am waiting for the build.',
    'Waiting for the build to finish, then I will post the numbers.',
    'I need to wait for CI before I continue.',
    'Nothing is waiting for you; the lane is closed.',
    'Waiting on you: nothing. Done: the DNS change.',
    'Three items are waiting for you in Needs you.',
    'The PR is waiting for your review on GitHub, no rush.',
    'I need a decision from the PM on the schema, which I asked for.',
    'I will be waiting for the verifier.',
    'Lane 273 r2 verified. DELIVERED.',
    // Real turn-ends from the 2 Oct corpus (62 end "… waiting for you."): a report of the founder's open cards, not a wait.
    "I've restarted the judge watch. Judge cards `a4cbdad2` (smart Escape) and `6fdf443b` (gallery linking) are still waiting for you.",
    'It includes everything since your release210, so **install 245**. Nothing else is in progress. The open items from before are still waiting on you.',
    'Waiting for you to finish is not needed; I will carry on with the tests.\n\nDone.',
    // r2 (297v F5 and its observation): a colon starts no sentence; "from the founder" reports another's ask; "your CI run".
    'Status: judge card a4cb: waiting for you.',
    'Open items:\n\n- Judge card 297: waiting for you.',
    'We need approval from the founder before the deploy, which the PM already has.',
    'I am waiting for your CI run to finish.',
  ])('stays quiet: %j', (text) => {
    expect(turnWait(text)).toBeNull()
  })
})
