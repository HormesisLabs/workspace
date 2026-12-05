import { describe, it, expect } from 'vitest'
import { denialReason, finalMessageAsksQuestion, turnWait } from './agent-question'
import { founderTopic, nextClockDelayMs, OWNER_ANSWER_WINDOW_MS } from './question-routing'
import { waitingBadgeText, waitingSubject } from './pane-wait'

/**
 * 192 · surface stalled agents. The detector is measured on 11,083 real
 * turn-ends (tmp/next191/192-stalled/PRECISION.md); these are real final
 * paragraphs from that corpus, labelled by hand, pinned so a later edit that
 * loosens or tightens a rule shows up here first.
 */
const WAITS: string[] = [
  'Reply "go" (with any changes) and I\'ll start.',
  '**To go ahead:** the founder needs to allow `closeTab` for this pane, either in the permission settings or by approving the call when prompted. Then send me "resume" and I\'ll close the 93 one at a time.',
  'Say go and I\'ll build it in that order.',
  'Awaiting your go-ahead before any push.',
  'Say which you\'d rather.',
  'Still waiting on your call for 150: ship now, or hold for a render on your real layout first.',
  'Sixteen commits on the branch, tsc clean. Push when you say.',
  'Your call on the gate: I can (a) keep waiting on Codex run 2, (b) kill it and relaunch once more, or (c) have a Claude reviewer do it — the brief says "Codex review", so I won\'t substitute without your OK.',
  'Want me to run step 2 now? It\'s one query and it shapes the entity work.',
  'NOT DELIVERED: prod audit still not run — waiting on you to apply the permission rules (paste above), after which I re-run the full pass.',
  'Tell me strict or net and yes/no on tonight\'s deploy, and I\'ll run the rest.',
]
const NOT_WAITS: string[] = [
  'You\'ll get the result as a "Needs you" card if it needs a decision, and in the next hourly brief either way.',
  'Not re-running the suite: CSS plus a summary string. Say the word if you want a full run before you look further.',
  'After that: test RC2 on a handful of customer months. If it holds up, you decide whether to switch stages on.',
  'I\'ve sent a desktop notification in case you want the founder\'s call on a raise before the stop hits. I\'m not asking for one myself.',
  'I\'m waiting for the full test suite and both type checks to finish before I post the round-3 verdict.',
  'I\'ll hold for the run to land, then write the validation up against the predictions.',
  'If the layout looks off or the toggle misbehaves, tell me what you see and I\'ll fix it directly.',
  'Blocked / stalled: none. Needs you: 0. Next build: 168 when the move redesign passes.',
  'Say the word and I\'ll finish it; otherwise I\'ll leave it.',
  'Waiting on the two reviews.',
  'DELIVERED: 12:15 hourly brief at tmp/hourly-brief/latest.md; prod quiet hour.',
]

describe('turnWait: a turn parked on a human, with or without a question mark', () => {
  it.each(WAITS)('waits: %s', (text) => { expect(turnWait(`Report above.\n\n${text}`)).not.toBeNull() })
  it.each(NOT_WAITS)('does not: %s', (text) => { expect(turnWait(`Report above.\n\n${text}`)).toBeNull() })

  it('reads the FINAL paragraph only: an old ask mentioned earlier in a report is not a wait', () => {
    expect(turnWait('Waiting on your go for the deploy.\n\nUpdate: you approved it; deployed and verified. Nothing else outstanding.')).toBeNull()
  })

  it('a refusal is the cause only when the final paragraph is about it', () => {
    const denial = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Production Reads].'
    expect(turnWait('Blocked. Approve prod access: say "approved" and accept the permission prompt when I re-run it.', denial)).toMatchObject({ kind: 'refusal', denial: 'Production Reads' })
    // Same turn, but the wait is about a budget call: it waits, and it is not labelled a refusal.
    expect(turnWait('That needs your GO and a budget line; ledger stands at $92.74.', denial)).toMatchObject({ kind: 'go-ahead', denial: 'Production Reads' })
    // A refusal, worked around, and a finished turn: not a wait at all.
    expect(turnWait('One thing I couldn\'t do: an ad-hoc prod read was denied by the auto-mode classifier; the dry-run was allowed, so the diff is complete.', denial)).toBeNull()
    // "Run it yourself" means nothing without a refusal, and waits with one.
    expect(turnWait('Either run the rm yourself or grant the permission and I\'ll finish the cleanup.', denial)).toMatchObject({ kind: 'refusal' })
  })

  it('finalMessageAsksQuestion is the same verdict, so graph completion and the Stop route agree', () => {
    for (const t of [...WAITS, ...NOT_WAITS]) expect(finalMessageAsksQuestion(t)).toBe(turnWait(t) !== null)
  })

  it('names the refusal the way Claude Code does', () => {
    expect(denialReason('… classifier. [Interfere With Workloads]. If you have …')).toBe('Interfere With Workloads')
    // 427: only a rule name this build knows is shown; the classifier's free words are not.
    expect(denialReason('Permission for this action was denied by the Claude Code auto mode classifier. Reason: Blocked by classifier. If you')).toBeUndefined()
  })
})

describe('whose ask it is', () => {
  it.each([
    ['Your go on the $5?', 'money'],
    ['Still waiting on you: the v41 round-5 run, $6.27 with a $7.50 hard stop.', 'money'],
    ['Want me to update the landing page with this pricing model?', 'money'],
    ['But that\'s a live change on a paying user mid-backfill, so it\'s your call, not mine.', 'customers'],
    ['Your call on Olin himself: a short welcome note offering exactly that.', 'customers'],
    ['Deploy still needs the founder\'s visual OK on the screenshots.', 'taste'],
  ])('%s → %s', (ask, topic) => { expect(founderTopic(ask)).toBe(topic) })

  it.each([
    'Want me to file it? The £14.5bn across 289 documents is the evidence.',
    'Want me to check those now? It takes a few minutes and costs $0.',
    'I\'d skip him unless you specifically want eyes on a brand-new signup\'s first screen.',
    'Say go and I\'ll push the two PRs.',
    'Is it OK to use the production credentials from Railway for the read-only queries?',
  ])('a lead can answer: %s', (ask) => { expect(founderTopic(ask)).toBeNull() })
})

describe('the clock and the badge', () => {
  it('the owner is nudged once, then the window ends', () => {
    expect(nextClockDelayMs(0, 0, 0)).toBe(15 * 60_000)
    expect(nextClockDelayMs(1, 0, 15 * 60_000)).toBe(OWNER_ANSWER_WINDOW_MS - 15 * 60_000)
    expect(nextClockDelayMs(1, 0, OWNER_ANSWER_WINDOW_MS + 5)).toBe(0)
  })

  it('names who holds it and how long it has waited — never empty', () => {
    expect(waitingBadgeText({ kind: 'go-ahead', on: 'Lena T.', who: 'owner', since: 0 }, 12 * 60_000)).toBe('waiting on Lena T. · 12m')
    expect(waitingBadgeText({ kind: 'refusal', on: 'you', who: 'founder', since: 0 }, 3 * 3_600_000)).toBe('refused · waiting on you · 3h')
    expect(waitingBadgeText({ kind: 'question', on: '', who: 'lead', since: 0 }, 1000)).toBe('waiting on its lead · just now')
    expect(waitingSubject({ kind: 'question', on: 'x', who: 'board', since: 0 })).toBe('you')
  })
})

/**
 * 193 · the verifier's real completed reports (VERDICT-192b, round192b/stalled-real-probe.ts.txt).
 * Both are FINISHED turns whose final paragraph mentions the founder's open items
 * ("four items need you", "(not Done today / Needs you)"). A completed report must
 * never become a wait: the same predicate holds graph nodes open, and after 30 min
 * the owner window would escalate a non-question to the founder.
 */
const COMPLETED_REPORTS: string[] = [
  "The 08:58 brief is written and open in Preview, and the toast went out. It's the first brief in the series, so \"since last hour\" covers everything since the 07:08 daily report.\n\n**Headlines:**\n- **Last hour on staging was quiet:** 0 new accounts, 0 logins, 0 imports, 0 exports and 0 failed tasks.\n- **The v4 test is running:** 652 of about 1,050 calls done, with $10.53 counted against the $14 stop ($4.65 spent plus $5.88 held for calls that timed out). My unconfirmed estimate is that it finishes around $13.4, so one or two more timeouts could hit the stop.\n- **The image-noise fix passed its final review at 08:03.** It removes barcode and label images and lost 0 real documents in testing. It only needs your go to deploy.\n- **The email review answers \"not clean\":** the verify and reset emails are plain and unbranded. They're hard to read on phones.\n- **AI spend today is $0.94 so far,** against a typical day of $2.20. That figure rests on only 7 days of cost records.\n\n**Needs you:**\n1. **Image fix:** say \"deploy\".\n2. **Payments #53:** send a read-only key or an export of the test subscriptions.\n3. **Dashboard:** approve the draft layout.\n4. **Emails:** approve fixing the verify and reset emails first.\n\n**Not checked or not found:**\n- **v4 results file:** not written yet.\n- **Metrics snapshot:** not at the expected path.\n- **5xx count:** skipped to save time.\n- **Subscription count:** the database shows 12 active test subscriptions, but I count 11. One cancelled test account still shows as active, which is the #53 problem.\n\nThe brief is 56 lines, a little over one screen.\n\nDELIVERED: the hourly brief and latest.md written, opened in Preview, and toast sent; quiet hour, v4 test at $10.53 of $14, four items need you",
  "**hr-live-badge-counts: VERDICT: PASS** \u2014 `tmp/next151/hr-live-fixes/REVIEW-badge-counts.md`, INBOX note 06:52.\n\n- Applies clean (`--whitespace=error-all`) on a fresh copy of the delivered-150 tree (1021 files hash-match `76eef8e7`), byte-identical to Omar's copy; `--check` clean on the 151 candidate `zjqLDAEk` too. tsc 0; 58 Home test files, 581/581.\n- **Rule verified in code:** a hand-off counts only if open and unanswered (not Done today / Needs you), sender \u2260 recipient, dated and younger than 24 h; one wait per sender\u2192recipient pair (newest stands, \"+N earlier\"); recipient's unopened-message wait follows the same rule; `99+` cap already in `badgeSlots`; roll-up unchanged, so card and group header agree (PM card 37 = HW/Lead 37).\n- **Real-fleet numbers reproduced independently** from the raw anonymised ledger without the lane's script: 574 open hand-offs \u2192 311 within 24 h \u2192 **59 unique pairs**; PM waits on **37** recipients (from 245 raw relays), BIG LEAD 8 \u2014 exactly the lane's after table (was 99+ / 336).\n- Non-blocking: 37 is the honest count under \"unanswered per ledger\"; if the founder still finds it high, the next lever is treating a recipient whose transcript turn ended as answered, not a shorter horizon. The lane's evidence script uses `Date.now()`, so pin `now` if it's kept as a regression test.",
]
describe('193: a completed report is never a wait', () => {
  it.each(COMPLETED_REPORTS.map((t, i) => [i, t]))('real completed report #%s', (_i, text) => {
    expect(turnWait(text as string)).toBeNull()
    expect(finalMessageAsksQuestion(text as string)).toBe(false)
  })
  it('a mixed completion line that still has a NOT DELIVERED item waiting on the founder still waits (real, 24 Sep corpus)', () => {
    expect(turnWait('Report above.\n\nDELIVERED: nothing new this turn. 175 is the last build. NOT DELIVERED: 176, which is waiting for the founder to approve card f8e0b9b5.')).not.toBeNull()
  })
  it('the genuine go-ahead control still waits', () => { expect(turnWait('Reply go and I will start.')).toMatchObject({ kind: 'go-ahead' }) })
  it('a DELIVERED line ends the turn, whatever it mentions; NOT DELIVERED waiting on you still waits', () => {
    expect(turnWait('Report above.\n\nDELIVERED: brief written; two items need your go.')).toBeNull()
    expect(turnWait('Report above.\n\nNOT DELIVERED: prod audit not run — waiting on you to apply the permission rules.')).not.toBeNull()
  })
})
