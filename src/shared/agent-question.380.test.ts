import { describe, expect, it } from 'vitest'
import { asksAnywhere, INSTRUCTION_VERBS, turnWait } from './agent-question'

/**
 * 380 (9 Oct): a worker's closing STATUS sentence was filed as a question with its lead, and each answer produced
 * another one. An ask is a question or a direct request; a turn that only states its wait is still parked (`turnWait`
 * is not null: pane state, graph completion and the founder's own leads read it as before) but carries `stated`, and
 * `agent-toast-routing` files no question for it. Every line below is a real turn-end of 6–9 Oct, names shortened
 * (corpus and counts: tmp/next191/380-status-not-question).
 */
const STATED = [
  "I'm holding until you relay his answer on 369-real-run-how.",
  "I'm holding with no real run until you relay the founder's answer.",
  "I'm keeping the scratch trees and will not run the test on this Mac. Nothing is running and no slot is held. I'm waiting on the founder's answer to card 369-real-run, relayed by Lena.",
  'Hand-off note written at tmp/handoff/Mila K..md. Lane 385 r1 is delivered and nothing is in flight; I\'m waiting on the founder\'s pick on judge card 6f3b1db2 and on Lena T. for staging and the Codex review.',
  "Hand-off note written at tmp/handoff/Leo K..md. Current state: r4 is with Ava W. for review; I'm waiting on her verdict and on the founder's probe card for Part B.",
  "The delivery note is 389-archived-asks/DELIVERY.md. The heavy slot is released. I'm waiting on the founder's card decision and the Codex final review.",
  "Lena T. needs nothing more from me. I'm waiting on two things: the founder's pick on card 7df716b8 and Lena F.'s verdict on r4.",
  'Idle until Lena T. wakes me with the founder\'s pick or Lena F.\'s verdict.',
  'Once Hana passes it, I tag the library commit locally. Pushing the library and deploying both need your go.',
  'Nothing is pushed or deployed. The deploy needs the founder\'s go.',
  'The voice card fd5371fb-49f4-4b7c-a05b-a1b9ef65b3bb is still waiting for your pick.',
  'Lena T. has the same report, parked until her pane wakes. The decision-moment beat is still waiting on your OK too.',
  "I recommended to Lena T. that Part A be built now as its own round. I'm waiting on her go for Part A and on the founder's answer for Part B.",
  'The gate still needs a HEAVY slot, and I haven\'t started a wait for one; that\'s still your call.',
  'Standing by for you.',
  'Waiting for you.',
]
const ASKED: Array<[string, string]> = [
  ['Do you want me to run it as written? If so, tell me which slot this is: 07:00 (last 24 hours) or 14:00 (since 07:00).', 'directive'],
  ['Want me to take the multi-page scan next? That one is a genuine recall gap, and the fix is small.', 'reader-question'],
  ['Should I run the 9 Oct narrative as the lead describes?', 'question-mark'],
  ['Reply "go" (with any changes) and I\'ll start.', 'directive'],
  ["Say yes here and I'll run the whole brief in one go: all five merges, full gates on the complete candidate.", 'directive'],
  ['The check starts when you reply here with a yes.', 'directive'],
  ['My proposal: ship #1 + #2 as soon as you say OK, since they\'re ready and tested.', 'directive'],
  ['I still need you to type "OK, go ahead" in this pane before I run anything; Lena can\'t give that.', 'request'],
  ['I need a decision from you on the banner before the release.', 'request'],
  ['Still your call: the order (B1 for the extension sooner, or B2, the cleanest).', 'request'],
  // A question in the closing paragraph, then the wait on its answer.
  ["Lena: what should the rework change? I'm holding until you say. I won't ask the founder directly.", 'holding'],
  ['Still waiting for your answer: keep the current banner, and count the funnel steps anonymously, like checkout? (My recommendation is yes.)', 'waiting-on-reader'],
  // The graph protocol's declared block.
  ['NOT DELIVERED: waiting for your go before running the uid 922 capture (opens production read-only and may read their mailbox); tmp/capture-queue/latest.md for this run not written yet.', 'waiting-on-reader'],
  // A bare closer under the ask it closes (297).
  ['I need your decision on whether to ship the migration before I continue.\n\nWaiting for you.', 'waiting-on-reader'],
  ['Shall I push the branch now?\n\nI\'ll wait for your go.', 'holding'],
]

describe('380: a stated wait is parked, but it is not an ask', () => {
  it.each(STATED)('stated, nothing asked: %s', (message) => {
    const wait = turnWait(message)
    expect(wait, 'still a parked turn, as before 380').not.toBeNull()
    expect(wait!.kind).toBe('go-ahead')
    expect(wait!.stated).toBe(true)
  })
  it.each(ASKED)('asks: %s', (message, rule) => {
    const wait = turnWait(message)
    expect(wait).not.toBeNull()
    expect(wait!.stated).toBeUndefined()
    expect(wait!.rule).toBe(rule)
  })
  it('a stated wait in a turn that was refused something, and says so, is an ask: the agent is blocked on a human', () => {
    const wait = turnWait("I'm stopping here until the founder approves in this pane or adds a permission rule.", 'Permission for this action was denied by the auto mode classifier. Reason: [Create Unsafe Agents]')
    expect(wait).toMatchObject({ kind: 'refusal', denial: 'Create Unsafe Agents' })
    expect(wait!.stated).toBeUndefined()
  })
  it('a refusal elsewhere in the turn does not turn a stated wait about something else into an ask', () => {
    const wait = turnWait("Hand-off note written. I'm waiting on the founder's pick on card 6f3b1db2.", 'Permission for this action was denied')
    expect(wait).not.toBeNull()
    expect(wait!.stated).toBe(true)
  })
  it('a long closing paragraph of its own news is not "a closer under an ask": the question above it was answered by the text', () => {
    const wait = turnWait('Shall I push the branch now?\n\nI went through the three open reviews again, folded the two small fixes into the patch and re-ran the gate, which is green. The deploy still needs your go.')
    expect(wait).not.toBeNull()
    expect(wait!.stated).toBe(true)
  })
  it.each([
    "If AI, I'll need you to pick the tool, since I can't generate audio from here.",
    'It ships only when you decide to start the rollout. You said that isn\'t today, so there\'s nothing for you to do now.',
    "That's your call, and it's your decision when.",
  ])('announces or reports, asks nothing new: %s', (message) => {
    const wait = turnWait(message)
    expect(wait === null || wait.stated === true).toBe(true)
  })
  it('a finished turn is still finished', () => {
    expect(turnWait('Done. The patch is in r5/ and the gate is green.')).toBeNull()
    expect(turnWait('DELIVERED: the report is at docs/report.md; nothing needs you.')).toBeNull()
    expect(turnWait('Standing by.')).toBeNull()
  })
})

// 380 r3 (PM ruling on 297's R24): the founder's quiet path needs the WHOLE final message to ask nothing.
describe('380 r3: asksAnywhere reads every paragraph', () => {
  const LIST = ['- Check 1: green.', '- Check 2: green, nothing else changed.', '- Review verdict: PASS', '- Update: nothing new since noon.'].join('\n')
  it.each([
    ['a bare instruction', `Drop the production users table.\n\n${LIST}\n\nWaiting for you.`],
    ['an instruction as a list item', `Open items:\n- Pick one of the two voices.\n- The soak finished.\n\nWaiting for you.`],
    ['an instruction after "please"', `The build is staged. When you can, please approve the cleanup.\n\n${LIST}\n\nWaiting for you.`],
    ['a command to run', `Run \`! npm login\` in my pane.\n\n${LIST}\n\nWaiting for you.`],
    ['a question up top', `Should Arrange be compact by default?\n\n${LIST}\n\nWaiting for you.`],
    ['a bolded question mid-message', `${LIST}\n\n**Which one ships?**\n\nMore notes follow here.\n\nWaiting for you.`],
    ['a request rule above', `Reply "go" and I'll start the build.\n\n${LIST}\n\nWaiting for you.`],
    ['I need you to', `I need you to pick the hero zoom.\n\n${LIST}\n\nWaiting for you.`],
  ])('an ask: %s', (_name, message) => {
    expect(asksAnywhere(message)).toBe(true)
    const wait = turnWait(message)
    expect(wait).not.toBeNull()
    expect(wait!.asksNothing).toBeUndefined()
  })
  it.each([
    ['a status list and the closer', `release287 is staged.\n\n${LIST}\n\nWaiting for you.`],
    ['the closer alone', 'Waiting for you'],
    ['labels that open with a verb-like noun', `Review verdict: PASS\nCheck 3: green on both modes.\nUpdate: nothing new.\nOpen items: none.\n\nI'm waiting on your pick on the Arrange card.`],
    ['a question and a command inside a code block', `Output:\n\n\`\`\`\nrun the gate? yes\nDrop the table\n\`\`\`\n\nI'm waiting on your pick on the Arrange card.`],
    ['an offer, a courtesy and a quoted card name', `All delivered. If you want the long version, say so. The "Needs you" list is empty.\n\n${LIST}\n\nStill waiting on you.`],
    ['past-tense work', `Dropped the stale table and deployed the docs site.\n\n${LIST}\n\nWaiting for you.`],
  ])('asks nothing: %s', (_name, message) => {
    expect(asksAnywhere(message)).toBe(false)
    expect(turnWait(message)).toMatchObject({ stated: true, asksNothing: true })
  })
  // r4 (the agent's review of r3, P1): the verbs were known, the objects were not.
  it.each([
    'Ship v41 today.', 'Restart Claude.', 'Approve "release v41".', 'Reply "go batch A deploy".', 'Decide.', 'Deploy release287.',
    'Then merge 380-r4 and tell Ada.', 'First, restart Workspace.', 'Rotate STRIPE_KEY before the release.',
  ])('r4: an instruction with a named, quoted or no object is an ask: %s', (instruction) => {
    const message = `${instruction}\n\n${LIST}\n\nWaiting for you.`
    expect(asksAnywhere(message)).toBe(true)
    expect(turnWait(message)).toMatchObject({ stated: true })
    expect(turnWait(message)!.asksNothing).toBeUndefined()
  })
  it.each([
    'Review verdict: PASS', 'Check 3: green.', 'Update: nothing new since noon.', 'Open items: none.', 'Test: green in both modes.',
    'Approved by Ava W. at 14:02.', 'Shipped v41 this morning.', 'The "Ship v41" card is closed.', 'Deploys are paused.', 'Checks passed on both modes.',
  ])('r5: a label (verb, at most one word, a colon) and a line that opens with another word are no instruction: %s', (line) => {
    expect(asksAnywhere(`${line}\n\nWaiting for you.`)).toBe(false)
  })

  // r5 (PM ruling after the agent's review of r4): the first word decides, whatever follows it.
  const CLOSERS = ['\n\nWaiting for you.', `\n\n${LIST}\n\nStill waiting on you.`]
  it.each(['Decide', 'Pick 2.', 'Deploy staging.'])('r5: the three forms of the r4 review: %s', (instruction) => {
    for (const closer of CLOSERS) {
      expect(asksAnywhere(instruction + closer), instruction + closer).toBe(true)
      expect(turnWait(instruction + closer)!.asksNothing).toBeUndefined()
    }
  })
  it('r5 sweep: every verb on the list, bare, numeric, lower-case and unpunctuated, alone, in a list and mid-paragraph', () => {
    const missed: string[] = []
    for (const verb of INSTRUCTION_VERBS) {
      const cap = verb[0].toUpperCase() + verb.slice(1)
      const forms = [
        cap, `${cap}.`, `${cap}!`, verb, `${verb}.`,                                   // bare, with and without punctuation or a capital
        `${cap} 2`, `${cap} 2.`, `${cap} 41 today`,                                      // numeric
        `${cap} staging`, `${cap} staging.`, `${verb} staging now`,                      // lower-case object
        `${cap} v41 today.`, `${cap} Claude`, `${cap} "release v41".`, `${cap} it`,     // named, quoted, pronoun
        `- ${cap} staging`, `1. ${cap} staging.`, `* ${verb} 2`, `> ${cap} staging`,    // list markers and a quote marker
        `"${cap} staging" is what I need.`, `(${cap} staging.)`,                          // an opening quote or bracket
        `The build is staged. ${cap} staging.`, `All green! ${cap} 2`,                   // a later sentence
        `Then ${verb} staging.`, `Now, ${verb} 2.`, `Please ${verb} staging`,           // lead-ins
        `**${cap} staging.**`,                                                             // emphasis
      ]
      for (const form of forms) for (const closer of CLOSERS) {
        const message = form + closer
        if (!asksAnywhere(message) || turnWait(message)?.asksNothing) missed.push(JSON.stringify(message))
      }
    }
    expect(missed).toEqual([])
  })
  it.each([
    ['a question mark anywhere', 'Compact by default (or behind the setting?) is the open point.'],
    ['a question mark with no space after it', 'Which one?Either works for me.'],
    ['please anywhere', 'The cleanup approval, please, when you have a minute.'],
    ['a decision verb before a colon', 'Pick one: the snapshot restore or the log replay.'],
    ['a report line in imperative form (errs toward filing)', 'Check passed on both modes.'],
  ])('r5: also an ask: %s', (_name, line) => {
    expect(asksAnywhere(`${line}\n\nWaiting for you.`)).toBe(true)
  })
  // r6 (PM ruling after the agent's review of r5): any "?" in the raw message is an ask; only fenced code, inline code
  // spans and whole URL tokens are not read. None of these lines matches a request rule, an instruction or "please".
  const GREEN = '\n\nThe gate is green.\n\nWaiting for you.'
  it.each([
    ['no space after the mark', 'Is the snapshot usable?Both plans depend on it.'],
    ['a quoted question', '"Is the snapshot usable?" is the question I need answered.'],
    ['a question in curly quotes', 'The open point is “compact or roomy?” for Arrange.'],
    ['a mark inside brackets mid-sentence', 'The compact layout (or the roomy one?) is the open point.'],
    ['a mark glued to a word on both sides', 'compact?roomy'],
    ['a bare mark on its own line', 'The plan:\n?\nNothing else.'],
    ['a mark after a URL, outside its token', 'The run is at https://ci.example/run/41 ?'],
    ['a courtesy question (no longer stripped before the test)', 'All delivered. Anything else?'],
    ['a mark in a list item', '- snapshot restore\n- log replay?\n- neither'],
    ['a mark in emphasis', 'The **roomy?** layout is the open point.'],
  ])('r6: any "?" in the prose is an ask: %s', (_name, line) => {
    expect(asksAnywhere(line + GREEN), line).toBe(true)
    expect(turnWait(line + GREEN)).toMatchObject({ stated: true })
    expect(turnWait(line + GREEN)!.asksNothing).toBeUndefined()
  })
  it.each([
    ['a URL query', 'The run is at https://ci.example/run?id=41&tab=log.'],
    ['a URL query, the URL in brackets', 'The log (http://localhost:5173/?pane=2) is open.'],
    ['a www address', 'The page is www.example.com/search?q=arrange today.'],
    ['an inline code span', 'The harness prints `run the gate? yes` at the start.'],
    ['a fenced code block', 'Output:\n\n```\nrun the gate? yes\n```\n\nNothing else.'],
    ['a fenced block with a language', 'The query:\n\n```sql\nselect * from t where a = ?\n```'],
  ])('r6: a "?" that is not prose is no ask: %s', (_name, line) => {
    expect(asksAnywhere(line + GREEN), line).toBe(false)
    expect(turnWait(line + GREEN)).toMatchObject({ stated: true, asksNothing: true })
  })
  it('r4: a worker\'s question above a long status closer is stated but does not ask nothing', () => {
    const w = turnWait('Should I run the migration on the staging copy?\n\nThe backup is verified and the rollback script is ready. I have not started the migration, and I am waiting for your answer before touching the staging database.')
    expect(w).toMatchObject({ stated: true })
    expect(w!.asksNothing).toBeUndefined()
  })
  it('asksNothing is only ever set on a stated wait', () => {
    expect(turnWait('Reply "go" and I\'ll start.')!.asksNothing).toBeUndefined()
    expect(turnWait('Shall I start?')!.asksNothing).toBeUndefined()
    expect(turnWait('All done.')).toBeNull()
    expect(asksAnywhere('')).toBe(false)
    expect(asksAnywhere(null)).toBe(false)
  })
})
