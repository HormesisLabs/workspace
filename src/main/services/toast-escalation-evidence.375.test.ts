import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 375 r2 (the agent's review, PM ruling 8 Oct: when in doubt, NEVER auto-close an ask). Through the real pushToast,
 * stale sweep and pane boundaries. An escalation the founder holds closes only on evidence about THAT ask:
 * - explicit supersession: a later escalation names it, from its own asker or the same graph node in a later run;
 * - an explicit close (r5, PM ruling): after its asker could not be resumed and it was transferred to the lead, the
 *   founder's "Mark answered" on the item, or the lead resolving it. Never answer evidence from any pane.
 * Never: a later, different ask from the same node; a keystroke or a draft; its pane closing or being archived.
 */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const lines = vi.hoisted(() => [] as string[])
type Pane = { paneId: string; sessionId: string; title: string; archived?: boolean; graph?: { name: string; nodeId: string } }
const w = vi.hoisted(() => ({ panes: [] as Pane[], typed: {} as Record<string, number>, submitted: {} as Record<string, number> }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (l: string) => lines.push(String(l)), warn: (l: string) => lines.push(String(l)), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_c: string, p: Record<string, any>) => sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined),
  getNeedsYouLearnedSync: () => [],
  addNeedsYouLearned: vi.fn(async () => undefined),
}))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => { const p = w.panes.find(x => x.sessionId === s); return p ? { tabId: `${p.paneId}-tab`, leaf: { id: p.paneId, paneKind: 'claude', userTitle: p.title, ...(p.archived ? { archived: { at: 1, reason: 'idle' } } : {}) } } : null },
  findPaneById: () => null,
  get: (tabId: string) => { const p = w.panes.find(x => `${x.paneId}-tab` === tabId); return p ? { id: tabId, domainId: 'birdbite', ...(p.graph ? { graphRun: { id: `run-${p.paneId}`, ...p.graph } } : {}) } : undefined },
  getTabDisplayName: (tabId: string) => w.panes.find(p => `${p.paneId}-tab` === tabId)?.title,
  getTabDomainId: () => 'birdbite',
  listActiveAgentPanes: () => w.panes,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() }),
  humanKeyAt: (s: string) => w.typed[s],
  humanSubmitAt: (s: string) => w.submitted[s],
  listSessions: () => [],
  getAgentStates: () => ({}),
  getSpawnedAt: () => 1,
} }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (p: unknown) => ({ payload: p, item: { class: 'question' }, decision: { channel: 'now', rule: 'test' } }) }) }))

const toast = await import('./toast')
const { dispatchToastAction } = await import('./toast-actions')
const { markAnsweredAction } = await import('../../shared/needs-you-class')
const { pushToast, sweepStaleCards, resolvePaneQuestion } = toast

// Each test has its own panes, sessions and graph node, so an ask one test leaves open never meets the next test's.
let YESTERDAY: Pane, TODAY: Pane, OTHER: Pane, LEAD: Pane, t = 0
const resolved = () => sent.filter(p => p.resolvedAttentionKey).map(p => p.resolvedAttentionKey as string)
const updates = () => sent.filter(p => p.updateOnly)
/** 713: only a LEAD-OWNED ask is handed over: one a lead held first and let lapse. */
const LEAD_HELD = { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' }
const escalate = (pane: Pane, incidentId: string, ask: string) => pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: pane.sessionId, incidentId, needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: ask }, questionCoordinator: LEAD_HELD } as any })!
const id = (s: string) => `${s}-${t}`
const later = () => Date.now() + 60_000

beforeEach(() => {
  t++
  const report = { name: 'prod-daily-report', nodeId: `report-${t}` }
  YESTERDAY = { paneId: `norah-${t}`, sessionId: `norah-s-${t}`, title: 'Norah F.', graph: report }
  TODAY = { paneId: `felix-${t}`, sessionId: `felix-s-${t}`, title: 'Felix D.', graph: report }
  OTHER = { paneId: `mila-${t}`, sessionId: `mila-s-${t}`, title: 'Mila G.' }
  LEAD = { paneId: `lead-${t}`, sessionId: `lead-s-${t}`, title: 'Big Lead' }
  w.panes = [YESTERDAY, TODAY, OTHER, LEAD]; w.typed = {}; w.submitted = {}; sent.length = 0; lines.length = 0
})

describe('375 r2 · nothing closes an ask without evidence about that ask', () => {
  it("yesterday's unpaid-invoice decision stays when today's report (same node) asks about an outage, even with its pane closed", () => {
    const old = escalate(YESTERDAY, id('invoice'), 'Should we contact customer A about their unpaid invoice?')
    w.panes = [TODAY]
    const fresh = escalate(TODAY, id('outage'), 'Should we restart the failing production service?')
    expect(old).not.toBe(fresh)
    expect(sweepStaleCards()).toBe(0)
    expect(resolved()).toEqual([])
  })

  it('typing without submitting is not an answer: the ask survives the draft, a sweep, and its pane closing', () => {
    const key = escalate(OTHER, id('publish'), 'May I publish this release?')
    w.typed[OTHER.sessionId] = later()
    sweepStaleCards()
    w.panes = []; delete w.typed[OTHER.sessionId]
    expect(sweepStaleCards()).toBe(0)
    expect(resolved()).not.toContain(key)
  })

  it('an archived asker: nothing closes either', () => {
    const key = escalate(YESTERDAY, id('a'), 'first ask')
    w.panes = [{ ...YESTERDAY, archived: true }, TODAY]
    escalate(TODAY, id('b'), 'second ask')
    expect(sweepStaleCards()).toBe(0)
    expect(resolved()).not.toContain(key)
  })
})

describe('375 r2 · explicit supersession of one named ask', () => {
  it('the same graph node in a later run names the item it carried over: that item closes, journalled with both ids; the new one stays', () => {
    const old = escalate(YESTERDAY, id('vanja-07'), 'Vanja (922) exported unsorted: write to them?')
    w.panes = [TODAY] // yesterday's run completed; its pane was closed
    const fresh = escalate(TODAY, id('vanja-08'), 'Vanja (922) exported 22 months unsorted: write to them?')
    expect(toast.escalationOpen(id('vanja-08'))).toBe(true)
    expect(toast.supersedeEscalation(id('vanja-07'), { ref: id('vanja-08'), sessionId: TODAY.sessionId })).toMatchObject({ ok: true })
    expect(resolved()).toEqual([old])
    expect(resolved()).not.toContain(fresh)
    expect(lines.some(l => l.includes(`[escalate] ${id('vanja-07')} closed: superseded by ${id('vanja-08')}, declared by the same graph node`))).toBe(true)
  })

  it('an unrelated ask from that node, not named, stays open beside the superseded one', () => {
    const invoice = escalate(YESTERDAY, id('invoice'), 'Unpaid invoice: contact customer A?')
    const vanja = escalate(YESTERDAY, id('vanja'), 'Vanja: write to them?')
    w.panes = [TODAY]
    escalate(TODAY, id('vanja-2'), 'Vanja again: write to them?')
    toast.supersedeEscalation(id('vanja'), { ref: id('vanja-2'), sessionId: TODAY.sessionId })
    expect(resolved()).toEqual([vanja])
    expect(resolved()).not.toContain(invoice)
  })

  it('its own asker may supersede its earlier ask', () => {
    const old = escalate(OTHER, id('v1'), 'Approve the payout change?')
    escalate(OTHER, id('v2'), 'Approve the payout change (amount corrected)?')
    expect(toast.supersedeEscalation(id('v1'), { ref: id('v2'), sessionId: OTHER.sessionId })).toMatchObject({ ok: true, reason: 'declared by its asker' })
    expect(resolved()).toEqual([old])
  })

  it("another agent cannot close someone else's ask: refused, journalled, the ask stays", () => {
    const key = escalate(YESTERDAY, id('invoice'), 'Unpaid invoice: contact customer A?')
    escalate(OTHER, id('mine'), 'Something of mine')
    expect(toast.supersedeEscalation(id('invoice'), { ref: id('mine'), sessionId: OTHER.sessionId }).ok).toBe(false)
    expect(resolved()).not.toContain(key)
    expect(lines.some(l => l.includes(`${id('invoice')} NOT closed`))).toBe(true)
  })

  it('an unknown id, or itself: nothing closes', () => {
    escalate(OTHER, id('x'), 'An ask')
    expect(toast.supersedeEscalation('no-such-incident', { ref: id('x'), sessionId: OTHER.sessionId }).ok).toBe(false)
    expect(toast.supersedeEscalation(id('x'), { ref: id('x'), sessionId: OTHER.sessionId }).ok).toBe(false)
    expect(resolved()).toEqual([])
  })
})

describe('375 r5 (PM ruling) · a transferred ask is never resolved by answer evidence; it closes only explicitly', () => {
  const lead = () => ({ sessionId: LEAD.sessionId, paneId: LEAD.paneId, name: 'Big Lead' })
  /** The founder's click on Mark answered, as main receives it (the registry runs the handler on a microtask). */
  const markAnswered = async (key: string) => { const taken = dispatchToastAction(markAnsweredAction(key), 'toast-x'); await new Promise<void>(res => setTimeout(res, 0)); return taken }
  const everyBoundary = () => { resolvePaneQuestion(LEAD.sessionId, 'tool'); resolvePaneQuestion(LEAD.sessionId, 'turn-end'); resolvePaneQuestion(LEAD.sessionId, 'turn-end') }

  it('only the selected ask is handed over: its card names the lead; journalled', () => {
    const selected = escalate(YESTERDAY, id('region'), 'Which deployment region should we use?')
    escalate(YESTERDAY, id('sibling'), 'A second, unrelated ask')
    w.panes = [LEAD]; sent.length = 0
    expect(toast.transferEscalation(selected, lead())).toEqual({ ok: true, ref: id('region'), question: 'Which deployment region should we use?', already: false })
    expect(updates()).toEqual([expect.objectContaining({ attentionKey: selected, updateOnly: true, agentNotice: expect.objectContaining({ askerRecovery: { state: 'lead', paneId: LEAD.paneId, name: 'Big Lead' } }) })])
    expect(lines.some(l => l.includes(`[escalate] ${id('region')} transferred`) && l.includes('Big Lead'))).toBe(true)
    expect(toast.transferEscalation(selected, lead())).toMatchObject({ ok: true, already: true }) // pressed again: nothing moves
    expect(updates()).toHaveLength(1)
    expect(resolved()).toEqual([])
  })

  it('nothing typed or submitted in the lead\'s pane closes it: drafts, Enter, tool boundaries, turn ends', () => {
    const selected = escalate(YESTERDAY, id('region'), 'Which deployment region should we use?')
    toast.transferEscalation(selected, lead())
    sent.length = 0
    w.typed[LEAD.sessionId] = later(); w.submitted[LEAD.sessionId] = later()
    everyBoundary()
    expect(resolved()).toEqual([])
  })

  it("the lead's OWN ask (its asker is live) keeps the base rule; the transferred one beside it does not move (review repro, r2 and r3)", () => {
    const own = escalate(LEAD, id('infra'), 'Run a separate infrastructure change?')
    const transferred = escalate(YESTERDAY, id('customer'), 'Retry import A?')
    toast.transferEscalation(transferred, lead())
    sent.length = 0
    everyBoundary() // nothing typed yet
    expect(resolved()).toEqual([])
    w.typed[LEAD.sessionId] = later(); w.submitted[LEAD.sessionId] = later()
    everyBoundary()
    expect(resolved()).toEqual([own]) // base behaviour (222), untouched
    expect(resolved()).not.toContain(transferred)
  })

  it('two asks transferred to one lead: an answer there closes neither (review repro, r2); each closes on its own explicit act', async () => {
    const invoice = escalate(YESTERDAY, id('invoice'), 'Retry the nightly import?')
    const publish = escalate(OTHER, id('publish'), 'Rebuild index 42?')
    toast.transferEscalation(invoice, lead()); toast.transferEscalation(publish, lead())
    sent.length = 0
    w.typed[LEAD.sessionId] = later(); w.submitted[LEAD.sessionId] = later()
    everyBoundary()
    expect(resolved()).toEqual([])
    // The founder presses Mark answered on the invoice item: the renderer's toast action, as main receives it.
    expect(await markAnswered(invoice)).toBe(true)
    expect(resolved()).toEqual([invoice])
    expect(lines.some(l => l.includes(`[escalate] ${id('invoice')} closed: marked answered by the founder (it was with Big Lead)`))).toBe(true)
    // The lead closes the other after acting (workspace.questions.answer → closeTransferredEscalation).
    expect(toast.closeTransferredEscalation(id('publish'), { who: 'lead', name: 'Big Lead', note: 'Published 42 as the founder said.' })).toBe(true)
    expect(resolved()).toEqual([invoice, publish])
    expect(lines.some(l => l.includes(`[escalate] ${id('publish')} closed: resolved by Big Lead (workspace.questions.answer): Published 42 as the founder said.`))).toBe(true)
  })

  it('the order Opens finish in, or a failed call, cannot close anything (review r4 P1, P2): there is no answer target to get wrong', () => {
    const B = escalate(LEAD, id('infra'), 'Run the unrelated infrastructure change?')
    const A = escalate(YESTERDAY, id('invoice'), 'Retry import A tonight?')
    // Open B first, then A's slow recovery completes late; then he answers B in the lead's pane.
    toast.transferEscalation(A, lead())
    sent.length = 0
    w.typed[LEAD.sessionId] = later(); w.submitted[LEAD.sessionId] = later()
    everyBoundary()
    expect(resolved()).toEqual([B])
    expect(resolved()).not.toContain(A)
    for (const gone of ['setAnswerTarget', 'answerViewChanged', 'selectEscalationAnswer']) expect((toast as Record<string, unknown>)[gone]).toBeUndefined()
  })

  it('Mark answered / the lead\'s close work ONLY on an ask whose asker could not be resumed: a live asker\'s ask is not closed by them', async () => {
    const live = escalate(OTHER, id('live'), 'A live agent asks')
    sent.length = 0
    expect(toast.recoveredEscalation(live)).toBeUndefined()
    expect(toast.closeTransferredEscalation(live, { who: 'founder' })).toBe(false)
    await markAnswered(live)
    expect(toast.closeTransferredEscalation('no-such-key', { who: 'founder' })).toBe(false)
    expect(resolved()).toEqual([])
  })

  it('not an open escalation: nothing is handed over', () => {
    expect(toast.transferEscalation('no-such-key', lead())).toEqual({ ok: false })
  })

  it('nobody can take the answer: the card says so; nothing typed closes it; Mark answered does', async () => {
    const key = escalate(YESTERDAY, id('orphan'), 'An ask with no lead')
    sent.length = 0
    expect(toast.markEscalationUnanswerable(key)).toBe(true)
    expect(updates()).toEqual([expect.objectContaining({ attentionKey: key, agentNotice: expect.objectContaining({ askerRecovery: { state: 'none' } }) })])
    w.typed[YESTERDAY.sessionId] = later()
    resolvePaneQuestion(YESTERDAY.sessionId, 'turn-end')
    expect(resolved()).toEqual([])
    expect(toast.recoveredEscalation(key)).toEqual({ key, ref: id('orphan') })
    await markAnswered(key)
    expect(resolved()).toEqual([key])
    expect(lines.some(l => l.includes(`[escalate] ${id('orphan')} closed: marked answered by the founder`))).toBe(true)
  })
})

describe('375 · a resumed asker keeps its ask', () => {
  it('501: typing in a limit-stopped pane does not settle its recovery choice', () => {
    const key = pushToast({ severity: 'warn', title: 'Fable limit reached', agentNotice: {
      kind: 'question', sessionId: OTHER.sessionId, paneId: OTHER.paneId, incidentId: id('limit'), sourceEvent: 'limit-stop',
      limitStop: { kind: 'model', model: 'Fable', at: 1000 }, humanRequest: { basis: 'explicit-escalation', reason: 'Choose recovery' }, needsYou: { ask: 'escalation', need: 'decision' },
    } })!
    const payload = sent.find(p => p.attentionKey === key)!
    expect(payload.title).toContain('Fable limit reached')
    expect(payload.title).not.toContain('needs your answer')
    sent.length = 0
    w.typed[OTHER.sessionId] = later()
    resolvePaneQuestion(OTHER.sessionId, 'turn-end')
    sweepStaleCards()
    expect(resolved()).not.toContain(key)
  })
  it('rebindEscalations: the answer typed in the woken/resumed pane closes it at that pane\'s boundary, as in the pane that raised it', () => {
    const key = escalate(OTHER, id('approve'), 'Approve?')
    const resumed = `${OTHER.sessionId}-2`
    w.panes = [{ ...OTHER, sessionId: resumed }]
    toast.rebindEscalations(OTHER.sessionId, resumed)
    sent.length = 0
    resolvePaneQuestion(resumed, 'turn-end') // nothing typed yet
    expect(resolved()).toEqual([])
    w.typed[resumed] = later()
    resolvePaneQuestion(resumed, 'turn-end')
    expect(resolved()).toEqual([key])
  })
})
