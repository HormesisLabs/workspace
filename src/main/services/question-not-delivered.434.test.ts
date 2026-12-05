import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 434 D1 (founder, through the BirdBite BigLead, 15 Oct): Nils X. ended his turns for 9.8 h on "NOT DELIVERED … waiting
 * on BIG LEAD's G1–G3 results"; nobody was told and his pane read idle. Through the REAL emission path
 * (`pushAttributedAgentToast`, the notice built as the Stop route builds it), a turn that declares itself NOT DELIVERED
 * is an ask of its lead, whatever task it is about. 380's stated waits stay quiet. Harness: question-stated-wait.380.
 */
const f = {
  panes: [] as any[], receipts: [] as any[], toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  log: [] as string[],
}
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => { f.log.push(m) }, warn: () => {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./permission-coordinator', () => ({ coordinatorEligible: () => false, routePermissionToCoordinator: async () => false }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }), getAttentionMutesSync: () => [], setAttentionMutes: async () => {} }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
  getTabDisplayName: (id: string) => id,
} }))
const spoke = vi.hoisted(() => ({ at: undefined as number | undefined }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  listSessions: () => f.panes.map((p) => ({ id: p.sessionId, lastHumanInputAt: 0 })),
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'awaiting'])),
  getSpawnedAt: () => 1,
  // 397: a question closes at its asker's boundary only when the human spoke there; the clean-up below says he did.
  humanKeyAt: () => spoke.at,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => [],
}))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { questionsForOwner, settleQuestionsFor } from './question-coordinator'
import { awaitingToast, finalMessageAsksQuestion } from '../../shared/agent-question'
import { paneWaitOf } from './pane-waits'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: 'hw', lastActivityMs: 1, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})
/** A Claude turn ends on `message`: what api-server's Stop route does with it (the notice, the card, the kind). */
async function turnEnds(sessionId: string, message: string, denial?: string, ownerNames: string[] = ['Lena T.']): Promise<void> {
  expect(finalMessageAsksQuestion(message, denial, { ownerNames }), 'the Stop route reads this turn as parked').toBe(true)
  const toast = awaitingToast(message, 'Claude', denial, { ownerNames })
  await pushAttributedAgentToast({
    agentNotice: { sourceEvent: 'claude-hook:stop', sessionId, kind: 'question', turnWait: toast.wait },
    severity: toast.severity, title: toast.title, detail: toast.detail, ttlMs: toast.ttlMs,
  }, sessionId)
}
const filedWithLena = () => ({ records: f.published.filter((p) => p.recipientId === 'pane:p-lena').length, relays: f.queued.filter((q) => q.sessionId === 's-p-lena').length, open: questionsForOwner('p-lena').length })

beforeEach(() => {
  f.panes = [pane('p-quill', { title: 'Quill R.' }), pane('p-lena', { title: 'Lena T.', group: 'Lead' })]
  f.receipts = [{ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'p-lena', sessionId: 's-p-lena' }, target: { paneId: 'p-quill', sessionId: 's-p-quill' } }]
  f.toasts = []; f.queued = []; f.published = []; f.log = []
  vi.useFakeTimers()
})
afterEach(() => { spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-quill'); spoke.at = undefined; vi.useRealTimers() })


// Nils X.'s closing line as the BigLead quoted it (14–15 Oct), and its shape in this harness, where the lead is the agent
// Nils X.'s real lines (workspace.agents.lastMessage, pasted by the BigLead): the 9.8 h ones say DELIVERED, because an
// earlier in-flight NOT DELIVERED had already closed both tasks; and that earlier one waits on his reviewer, not his lead.
const NOAH_REAL = "After nine hours, BIG LEAD's query results still haven't appeared in any `out/` folder inside the two task folders. I've restarted the background check for another three hours.\n\nDELIVERED T-6XPR8E: Wade Z. passed rev 7 in REVIEW_WILL_R6.md; waiting on BIG LEAD's G1–G3 results.\nDELIVERED T-S3MKE2: Wade Z. passed rev 2 in REVIEW_WILL_R2.md; waiting on BIG LEAD's B1–B3 results and rulings."
const NOAH_EARLY = "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict.\nNOT DELIVERED T-S3MKE2: prep is written; Wade Z.'s review is pending."
// the agent's real closing paragraph (same source).
const PRIYA_REAL = "When P1 finishes, I'll score it ($0) and send you the result.\n\nNOT DELIVERED T-PN2X0S: P1 waits on your relaunch with `--ceiling 24` (Lena X. PASS, T-1WQPPP)."
const NILS = `Parity table rebuilt for the six providers; portal backfill dry run passes on staging.

NOT DELIVERED: G1–G3 and B1–B3 need Lena T.'s results before I can finish; waiting on Lena T.`
// Real "NOT DELIVERED" turn-ends that are work in flight (380 corpus and BirdBite, 7–15 Oct): never an ask.
const IN_FLIGHT = [
  "NOT DELIVERED: uid 922 capture still running (2023-09 is the last month); waiting for it to exit before updating the row, filing the ZIPs and writing tmp/capture-queue/latest.md.",
  "NOT DELIVERED: soak not started; waiting for the release276 build window to be lifted in LANE-RULES before running `delivery-soak.mjs --full`.",
  "NOT DELIVERED: soak not started; waiting for load under 35 and for 334c-r4 (first in SLOT ORDER) to finish its timing run.",
  "NOT DELIVERED T-BADBS2: draft 4 is waiting on Wade Z.'s re-review before it goes to BIG LEAD.",
  "NOT DELIVERED T-S3MKE2 per-account table: B1 chunks still arriving.",
  "NOT DELIVERED: waiting on Will's review before it goes to BIG LEAD.",
]

describe("434 D1': NOT DELIVERED is an ask of the lead when its wait names the lead", () => {
  it("Nils's 9.8 h DELIVERED lines wait on his lead (BIG LEAD = \"BirdBite BigLead\"): asked; without the lead's names, not", () => {
    expect(awaitingToast(NOAH_REAL, 'Claude', undefined, { ownerNames: ['BirdBite BigLead'] }).wait).toMatchObject({ rule: 'answer-waits-on-owner', kind: 'go-ahead' })
    expect(finalMessageAsksQuestion(NOAH_REAL)).toBe(false)
  })
  it("Nils's earlier NOT DELIVERED waits on his reviewer, not his lead: not an ask of the lead", () => {
    expect(finalMessageAsksQuestion(NOAH_EARLY, undefined, { ownerNames: ['BirdBite BigLead'] })).toBe(false)
  })
  it('Priya\'s "P1 waits on your relaunch" is an ask of her lead', () => {
    expect(awaitingToast(PRIYA_REAL, 'Claude', undefined, { ownerNames: ['BirdBite BigLead'] }).wait).toMatchObject({ rule: 'answer-waits-on-owner' })
  })

  it('filed once with the lead through the real path; the pane waits on her; one quiet card', async () => {
    const wait = awaitingToast(NILS, 'Claude', undefined, { ownerNames: ['Lena T.'] }).wait
    expect(wait).toMatchObject({ rule: 'answer-waits-on-owner', kind: 'go-ahead' })
    expect(wait?.stated).toBeUndefined()
    await turnEnds('s-p-quill', NILS)
    const filed = filedWithLena()
    expect(filed.open).toBe(1)
    expect(filed.records + filed.relays).toBeGreaterThan(0)
    expect(paneWaitOf('s-p-quill')).toMatchObject({ onPaneId: 'p-lena' })
    // As for any real ask a lead holds (380): one QUIET card naming the lead, no founder ping.
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0]).toMatchObject({ quiet: true, nativeFallback: false })
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-lena', stage: 'waiting' })
  })

  it('"you", "your" and "the/my lead" name the owner without a name', () => {
    expect(finalMessageAsksQuestion('Done the dry run.\n\nNOT DELIVERED: waiting on your go-live time.')).toBe(true)
    expect(finalMessageAsksQuestion("Done the dry run.\n\nNOT DELIVERED: waiting for the lead's OK to soak hw-275-release.")).toBe(true)
  })

  it.each(IN_FLIGHT)('work in flight is not an ask, even with the lead named elsewhere: %s', (line) => {
    expect(finalMessageAsksQuestion(`Status.\n\n${line}`, undefined, { ownerNames: ['BirdBite BigLead', 'Hormesis Workspace PM', 'Lena T.'] })).toBe(false)
  })

  it('what is not a declared block stays as it was', () => {
    expect(finalMessageAsksQuestion('DELIVERED T-6XPR8E: parity table in tmp/x.md', undefined, { ownerNames: ['Lena T.'] })).toBe(false)
    expect(finalMessageAsksQuestion('Ben wrote:\n> NOT DELIVERED: waiting on Lena T.', undefined, { ownerNames: ['Lena T.'] })).toBe(false)
    expect(finalMessageAsksQuestion('NOT DELIVERED: waiting on Lena T. earlier.\n\nRe-ran it; all green now, report in tmp/r.md.', undefined, { ownerNames: ['Lena T.'] })).toBe(false)
  })

  it('380 stands: a status sentence without NOT DELIVERED is still a stated wait, filed with nobody', async () => {
    await turnEnds('s-p-quill', "I'm holding until you relay his answer on 369-real-run-how.")
    expect(filedWithLena()).toEqual({ records: 0, relays: 0, open: 0 })
  })
})

// 434d r2: the agent's REJECT (3) on r1 (tmp/next191/434-delivery-gaps/d/REVIEW-codex-final.md), his counterexamples.
const BEN_CTX = { ownerNames: ['Lena T.', 'BirdBite BigLead'] }
describe('434d r2 · only an affirmative wait whose TARGET is the owner (Ben J., P1)', () => {
  it.each([
    'DELIVERED T-ABC123: nothing is waiting on you; no action remains.',
    'DELIVERED T-ABC123: no longer waiting on Lena T.; everything passed.',
    'DELIVERED T-ABC123: waiting on the reviewer you assigned; no action from the lead.',
    'DELIVERED T-ABC123: waiting on the test runner for your branch; the run is in flight.',
    'DELIVERED T-ABC123: waiting on Will X for your branch review.',
    'DELIVERED T-ABC123: waiting on the bigleader service to restart automatically.',
    'DELIVERED T-ABC123: example only: "waiting on Lena T." is the string the test rejects.',
  ])('not an ask: %s', (line) => { expect(finalMessageAsksQuestion(line, undefined, BEN_CTX)).toBe(false) })
  it.each([
    'DELIVERED T-ABC123: waiting on Lena T. to approve the run.',
    'NOT DELIVERED T-ABC123: waiting on BIG LEAD to send the result.',
  ])('still an ask: %s', (line) => { expect(awaitingToast(line, 'Claude', undefined, BEN_CTX).wait.rule).toBe('answer-waits-on-owner') })
})

describe('434d r2 · established rules keep their result on mixed lines (Ben J., P2)', () => {
  it('"NOT DELIVERED: waiting for your approval." above "DELIVERED: waiting on Lena T." stays waiting-on-reader', () => {
    expect(awaitingToast('NOT DELIVERED: waiting for your approval.\nDELIVERED: waiting on Lena T.', 'Claude', undefined, BEN_CTX).wait.rule).toBe('waiting-on-reader')
  })
})

describe('434d r2 · an inferred owner ask goes to the owner, never directly to the founder (Ben J., P1)', () => {
  const founderAsks = () => f.toasts.filter((t) => t.agentNotice?.humanRequest?.basis === 'founder-route' || t.attention?.to === 'founder')
  it('a pane with no lead: nothing is filed and no founder ask is made', async () => {
    f.panes = [pane('p-quill', { title: 'Quill R.' })]; f.receipts = []
    await turnEnds('s-p-quill', 'DELIVERED T-ABC123: waiting on your go-ahead.')
    expect(founderAsks()).toHaveLength(0)
    expect(f.toasts).toEqual([])
  })
  it('an owner-named wait that mentions pricing stays with the owner (no founder-topic card)', async () => {
    await turnEnds('s-p-quill', 'DELIVERED T-ABC123: waiting on Lena T. for the pricing results.')
    expect(founderAsks()).toHaveLength(0)
    expect(filedWithLena().open).toBe(1)
  })
})


// 434d r3: the agent's REJECT (1) on r2 (d/r2/REVIEW-codex-final.md): inline code is an example, never a wait.
describe('434d r3 · an inline-code example is not a wait (through turnWait)', () => {
  it('"the rejected input was `waiting on Lena T.`" is no ask', () => {
    expect(finalMessageAsksQuestion('DELIVERED T-6XPR8E: the rejected input was `waiting on Lena T.`; the test passes.', undefined, { ownerNames: ['Lena T.'] })).toBe(false)
  })
  it('a real wait beside inline code still asks', () => {
    expect(awaitingToast('NOT DELIVERED T-PN2X0S: P1 waits on your relaunch with `--ceiling 24`.', 'Claude', undefined, { ownerNames: ['Lena T.'] }).wait.rule).toBe('answer-waits-on-owner')
  })
})
