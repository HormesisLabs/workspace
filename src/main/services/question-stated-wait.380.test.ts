import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 380 (9 Oct), through the REAL emission path (`pushAttributedAgentToast`) with the notice built exactly as the Stop
 * route builds it (`awaitingToast` over the turn's final message): a worker's closing status sentence is not filed with
 * its lead, so the lead's answer can no longer produce the next "question". Real asks keep every path they had.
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
import { answerQuestion, questionsForOwner, settleQuestionsFor } from './question-coordinator'
import { awaitingToast, finalMessageAsksQuestion } from '../../shared/agent-question'
import { paneWaitOf } from './pane-waits'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: 'hw', lastActivityMs: 1, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})
/** A Claude turn ends on `message`: what api-server's Stop route does with it (the notice, the card, the kind). */
async function turnEnds(sessionId: string, message: string, denial?: string): Promise<void> {
  expect(finalMessageAsksQuestion(message, denial), 'the Stop route reads this turn as parked').toBe(true)
  const toast = awaitingToast(message, 'Claude', denial)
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

describe('380: a worker\'s closing status sentence is not a question to its lead', () => {
  it.each([
    "I'm holding until you relay his answer on 369-real-run-how.",
    "I'm keeping the scratch trees and will not run the test on this Mac. Nothing is running and no slot is held. I'm waiting on the founder's answer to card 369-real-run, relayed by Lena.",
    "Hand-off note written at tmp/handoff/Mila K..md. Lane 385 r1 is delivered and nothing is in flight; I'm waiting on the founder's pick on judge card 6f3b1db2 and on Lena T. for staging and the Codex review.",
    "The delivery note is 389-archived-asks/DELIVERY.md. The heavy slot is released. I'm waiting on the founder's card decision and the Codex final review.",
    'The voice card fd5371fb-49f4-4b7c-a05b-a1b9ef65b3bb is still waiting for your pick.',
  ])('nothing is filed, relayed or shown; the pane says on whom it waits: %s', async (message) => {
    await turnEnds('s-p-quill', message)
    expect(filedWithLena()).toEqual({ records: 0, relays: 0, open: 0 })
    expect(f.toasts, 'no founder row either: nobody was asked anything').toEqual([])
    expect(paneWaitOf('s-p-quill')).toMatchObject({ kind: 'go-ahead', on: 'Lena T.', who: 'owner' })
    expect(f.log.join('\n')).toMatch(/stated wait from p-quill not filed with Lena T\./)
  })

  it('the loop (lane 369, 8 Oct): a real question is filed and answered; the closing "holding" lines that follow file nothing', async () => {
    await turnEnds('s-p-quill', 'Should I run the fresh-install test on this Mac, or only in the scratch tree?')
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
    await answerQuestion(questionsForOwner('p-lena')[0].id, 'Not on this Mac until the founder answers card 369-real-run; I will relay it.', 'Lena T.')
    expect(questionsForOwner('p-lena')).toHaveLength(0)
    const before = filedWithLena()
    await turnEnds('s-p-quill', "I'm holding with no real run until you relay the founder's answer.")
    await turnEnds('s-p-quill', "I'm holding until you relay his answer on 369-real-run-how.")
    await turnEnds('s-p-quill', 'Idle until Lena T. wakes me with the founder\'s pick or Lena F.\'s verdict.')
    expect(filedWithLena()).toEqual(before)
  })

  it.each([
    ['a question mark', 'Do you want me to run the verification as written? It only reads local files under tmp/daily-report/.'],
    ['a direct request', 'Reply "go" (with any changes) and I\'ll start.'],
    ['a request said as its condition', 'The check starts when you reply here with a yes.'],
    ['a question, then the wait on its answer', "Lena: what should the rework change? I'm holding until you say. I won't ask the founder directly."],
    ['a declared block (NOT DELIVERED)', 'NOT DELIVERED: waiting for your go before running the uid 922 capture; tmp/capture-queue/latest.md for this run not written yet.'],
    ['a closer under the ask it closes', 'I need your decision on whether to ship the migration before I continue.\n\nWaiting for you.'],
  ])('a real ask is filed with the lead as before: %s', async (_name, message) => {
    await turnEnds('s-p-quill', message)
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-lena', stage: 'waiting' })
  })

  it('a wait stated after a refusal the worker names is filed: it is blocked on a human', async () => {
    await turnEnds('s-p-quill', "I'm stopping here until the founder approves in this pane or adds a permission rule.", 'Permission for this action was denied by the auto mode classifier. Reason: [Create Unsafe Agents]')
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
  })

  it.each([
    'Still waiting on you: the hero zoom, the Project Pulse changes, and the cleanup approval.',
    "release287 is staged and nothing is running. I'm waiting on your pick on the Arrange card.",
    "I'm holding the build until you answer card 368-arrange.",
  ])('r2: a LEAD\'s stated wait on the founder raises no card; its pane says "waiting on you": %s', async (message) => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', message)
    expect(f.toasts, 'no Needs-you card, no count, no ping').toEqual([])
    expect(f.published).toEqual([]); expect(f.queued).toEqual([])
    expect(paneWaitOf('s-p-lena')).toMatchObject({ kind: 'go-ahead', on: 'you', who: 'founder' })
    expect(f.log.join('\n')).toMatch(/stated wait from p-lena not filed with you/)
  })

  it.each([
    ['a question', 'release287 is staged. Do you want Arrange compact by default, or behind the setting?'],
    ['a direct request', 'Reply "go" and I\'ll start the release287 build.'],
    ['a wait under the question it waits on', "Which of the two Arrange layouts ships? I'm holding the build until you say."],
    ['a declared block', 'NOT DELIVERED: waiting for your go before the release287 build.'],
  ])('r2: a LEAD\'s real ask still reaches the founder as today (297): %s', async (_name, message) => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', message)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].quiet).toBeFalsy()
    expect(f.toasts[0].agentNotice.humanRequest).toMatchObject({ basis: 'founder-route' })
    expect(paneWaitOf('s-p-lena')).toMatchObject({ on: 'you', who: 'founder' })
  })

  // r3 (PM ruling on 297's R24 probe): "real asks still reach me" means an ask ANYWHERE in the lead's final message.
  const STATUS = Array.from({ length: 6 }, (_, i) => `- Check ${i + 1}: green, nothing else changed.`).join('\n')
  it.each([
    ['an instruction three paragraphs up', `Drop the production users table.\n\n${STATUS}\n\nNothing else moved today.\n\nWaiting for you.`],
    ['a question three paragraphs up', `Which of the two Arrange layouts should ship?\n\n${STATUS}\n\nNothing else moved today.\n\nWaiting for you.`],
    ['a request in a list above', `Open items:\n- Reply "go" and I will publish the notes.\n- The soak finished.\n\n${STATUS}\n\nI'm waiting on you.`],
    ['a polite instruction mid-message', `The build is staged.\n\nWhen you have a minute, please approve the cleanup in Ravi's pane.\n\n${STATUS}\n\nStill waiting on you.`],
  ])('r3: a LEAD\'s stated closer under %s keeps the founder card', async (_name, message) => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', message)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.turnWait).toMatchObject({ stated: true })
    expect(f.toasts[0].agentNotice.turnWait.asksNothing).toBeUndefined()
    expect(paneWaitOf('s-p-lena')).toMatchObject({ on: 'you', who: 'founder' })
  })

  it.each([
    ['a status list, then the closer', `release287 is staged.\n\n${STATUS}\n\nWaiting for you.`],
    ['a code block that holds a question mark and a command', `The probe printed:\n\n\`\`\`\nrun the gate? yes\nDrop the table\n\`\`\`\n\nI'm waiting on your pick on the Arrange card.`],
    ['an offer and a courtesy above it', `Everything is delivered. If you want the long version, say so.\n\n${STATUS}\n\nI'm holding the build until you answer card 368-arrange.`],
  ])('r3: a LEAD\'s message that asks nothing anywhere stays quiet: %s', async (_name, message) => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', message)
    expect(f.toasts).toEqual([])
    expect(paneWaitOf('s-p-lena')).toMatchObject({ on: 'you', who: 'founder' })
  })

  it('r2: a lead\'s stated wait about money is still the founder\'s card by subject (192)', async () => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', 'The paid run, about $6 with a hard stop at $30, still needs your go.')
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].attention).toMatchObject({ to: 'founder', rule: 'founder-topic:money' })
  })

  // 416 (PM ruling): a pane with no lead is held by nobody, so it takes the founder path; as for a lead, a stated wait is
  // a status line, not an ask: it files nothing and pings nobody (was a quiet board row no one could answer).
  it('a pane with no lead at all: a stated wait files nothing and pings nobody (416)', async () => {
    f.panes = [pane('p-solo', { title: 'Solo' })]; f.receipts = []
    await turnEnds('s-p-solo', "I'm holding until you relay his answer on 369-real-run-how.")
    expect(f.toasts).toEqual([])
    expect(f.queued).toEqual([])
  })

  it('a worker with no delegation, in a project that has a lead: the attention relay to that lead is not sent either', async () => {
    f.receipts = []
    await turnEnds('s-p-quill', "I'm holding until you relay his answer on 369-real-run-how.")
    expect(f.queued).toEqual([])
    expect(f.toasts).toEqual([])
    expect(paneWaitOf('s-p-quill')).toMatchObject({ on: 'Lena T.' })
  })

  it('a worker\'s stated wait about money is still the founder\'s by subject (192)', async () => {
    await turnEnds('s-p-quill', 'The paid run, about $6 with a hard stop at $30, still needs your go.')
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].attention).toMatchObject({ to: 'founder', rule: 'founder-topic:money' })
    expect(filedWithLena()).toEqual({ records: 0, relays: 0, open: 0 })
  })
})

// r4 (the agent's review of r3): the quiet path needs the WHOLE message to ask nothing, for a worker as for a lead.
describe('380 r4: a real ask anywhere in the message is never dropped', () => {
  const LONG_CLOSER = 'The backup is verified and the rollback script is ready. I have not started the migration, and I am waiting for your answer before touching the staging database.'
  it.each([
    ['a question above a long status closer', `Should I run the migration on the staging copy?\n\n${LONG_CLOSER}`],
    ['a direct request beside the wait', 'Please review the failing gate log and choose the next step. I am waiting for your decision.'],
    ['an instruction two paragraphs above the closer', `Pick one of the two rollback plans.\n\nPlan A restores from the snapshot. Plan B replays the log.\n\n${LONG_CLOSER}`],
    ['a quoted reply to give', `Say "render the full script in Victoria" here and I'll start it.\n\n- The short cut is rendered.\n- I'm waiting on the founder's pick on the voice card.`],
    ['an instruction with a named object', `Ship v41 today.\n\n${LONG_CLOSER}`],
  ])('a WORKER\'s ask is filed with its lead as on the base: %s', async (_name, message) => {
    await turnEnds('s-p-quill', message)
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
  })

  it('with no delegation, the attention relay to the project lead is sent for such an ask', async () => {
    f.receipts = []
    await turnEnds('s-p-quill', `Should I run the migration on the staging copy?\n\n${LONG_CLOSER}`)
    expect(f.toasts).toHaveLength(1)
  })

  // r6 (the agent's review of r5): a "?" with no space after it, and a quoted question.
  it.each([
    'Is the snapshot usable?Both plans depend on it.',
    '"Is the snapshot usable?" is the question I need answered.',
  ])('r6: a question in any form reaches the lead (worker) and the founder (lead): %s', async (question) => {
    const message = `${question}\n\nThe gate is green.\n\nWaiting for you.`
    await turnEnds('s-p-quill', message)
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
    spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-quill'); spoke.at = undefined
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []; f.toasts = []
    await turnEnds('s-p-lena', message)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.humanRequest).toMatchObject({ basis: 'founder-route' })
  })
  it('r6: a URL query and an inline code span with a "?" stay quiet', async () => {
    await turnEnds('s-p-quill', 'The run is at https://ci.example/run?id=41 and the harness prints `run the gate? yes`.\n\nThe gate is green.\n\nWaiting for you.')
    expect(filedWithLena()).toEqual({ records: 0, relays: 0, open: 0 })
    expect(f.toasts).toEqual([])
  })

  // r5 (the agent's review of r4): no punctuation, a single digit, a lower-case object.
  it.each(['Decide', 'Pick 2.', 'Deploy staging.', 'restart workspace', '- Ship 41'])('r5: a WORKER\'s instruction in any form is filed with its lead: %s', async (instruction) => {
    await turnEnds('s-p-quill', `${instruction}\n\nThe backup is verified. I am waiting for your answer before touching the staging database.`)
    expect(filedWithLena()).toEqual({ records: 1, relays: 1, open: 1 })
  })

  it.each(['Ship v41 today.', 'Restart Claude.', 'Approve "release v41".', 'Reply "go batch A deploy".', 'Decide.', 'Deploy release287.', 'Decide', 'Pick 2.', 'Deploy staging.', 'restart workspace', '- Ship 41', 'Check passed on both modes.'])('a LEAD\'s instruction with a named, quoted or no object keeps the founder card: %s', async (instruction) => {
    f.panes = [pane('p-lena', { title: 'Lena T.', group: 'Lead' })]; f.receipts = []
    await turnEnds('s-p-lena', `${instruction}\n\nWaiting for you.`)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.humanRequest).toMatchObject({ basis: 'founder-route' })
  })

  it.each([
    "Hand-off note written. I'm holding until you relay the founder's answer on card abc.",
    `Lane 385 r1 is delivered.\n\n- Check 1: green.\n- Review verdict: PASS\n- Update: both modes passed.\n\n${"I'm waiting on the founder's pick on judge card 6f3b1db2 and on Lena T. for staging."}`,
  ])('a WORKER\'s status-only message is still not filed: %s', async (message) => {
    await turnEnds('s-p-quill', message)
    expect(filedWithLena()).toEqual({ records: 0, relays: 0, open: 0 })
    expect(f.toasts).toEqual([])
  })
})
