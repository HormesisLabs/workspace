import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * N1 (founder, 3 Dec: "this remains and I can't close it … I've already done it, it should be some sort of generic
 * discard … or not a question in this case"). Through the real pushToast, toast-action dispatch and pane boundaries.
 * The founder's Discard closes ONE ask he holds, whatever its asker is doing: nothing is typed into any pane, no
 * "not a question" rule is learned, nothing refers to it afterwards, and an ask that had come back to him from a lead
 * is settled (so a restart does not show it again). Secret cards, decision cards, permission prompts and limit stops
 * are refused: each keeps its own way out.
 */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const lines = vi.hoisted(() => [] as string[])
type Pane = { paneId: string; sessionId: string; title: string; archived?: boolean; graph?: { name: string; nodeId: string } }
const w = vi.hoisted(() => ({ panes: [] as Pane[], typed: {} as Record<string, number>, submitted: {} as Record<string, number>, queued: [] as unknown[][], learned: [] as unknown[] }))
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
  addNeedsYouLearned: async (r: unknown) => { w.learned.push(r) },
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
  queueInput: (...a: unknown[]) => { w.queued.push(a); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() } },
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
const { dispatchToastAction, runToastAction } = await import('./toast-actions')
const { needsYouDiscardAction } = await import('../../shared/needs-you-class')
const { pushToast, sweepStaleCards, resolvePaneQuestion } = toast

let ASKER: Pane, OTHER: Pane, t = 0
const resolved = () => sent.filter(p => p.resolvedAttentionKey).map(p => p.resolvedAttentionKey as string)
const escalate = (pane: Pane, incidentId: string, ask: string, extra: Record<string, unknown> = {}) => pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: pane.sessionId, paneId: pane.paneId, incidentId, needsYou: { ask: 'escalation', need: 'payment' }, humanRequest: { basis: 'explicit-escalation', reason: ask }, ...extra } as any })!
const id = (s: string) => `${s}-${t}`
const later = () => Date.now() + 60_000
/** The id of the card main last broadcast for this key (what the row holds and sends). */
const cardId = (key: string) => seen.filter(p => p.attentionKey === key && !p.resolvedAttentionKey).at(-1)!.id as string
const discard = (key: string) => dispatchToastAction(needsYouDiscardAction(key), cardId(key))
const settled: string[] = []
/** Every payload main broadcast in this test (`sent` is emptied by the tests to read what follows). */
const seen: Array<Record<string, any>> = []
const sentPush = sent.push.bind(sent)
sent.push = (...p) => { seen.push(...p); return sentPush(...p) }

beforeEach(() => {
  t++
  ASKER = { paneId: `builder-${t}`, sessionId: `builder-s-${t}`, title: 'Rig Builder' }
  OTHER = { paneId: `other-${t}`, sessionId: `other-s-${t}`, title: 'Rig Other' }
  w.panes = [ASKER, OTHER]; w.typed = {}; w.submitted = {}; w.queued = []; w.learned = []; sent.length = 0; seen.length = 0; lines.length = 0; settled.length = 0
  toast.setFounderAskSettledListener((key) => { settled.push(key) })
})

describe('N1 · Discard closes one ask of the founder\'s and nothing else', () => {
  it('a LIVE asker\'s escalation: closed, journalled as discarded by the founder; nothing typed into any pane; no rule learned', async () => {
    const key = escalate(ASKER, id('credits'), 'The shared credits ran out: top up?')
    const other = escalate(OTHER, id('other'), 'Something else')
    sent.length = 0
    expect(await discard(key)).toBe(true)
    expect(resolved()).toEqual([key])
    expect(lines.some(l => l.includes(`[escalate] ${id('credits')} closed: discarded by the founder`))).toBe(true)
    expect(w.queued).toEqual([])
    expect(w.learned).toEqual([])
    expect(toast.escalationOpen(id('credits'))).toBe(false)
    // The asker's other asks, and other agents', are untouched.
    expect(toast.escalationOpen(id('other'))).toBe(true)
    expect(resolved()).not.toContain(other)
  })

  it('it is over for good: his later typing in that pane closes nothing a second time, and no hand-over finds it', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    await discard(key)
    sent.length = 0; lines.length = 0
    w.typed[ASKER.sessionId] = later()
    resolvePaneQuestion(ASKER.sessionId, 'tool')
    resolvePaneQuestion(ASKER.sessionId, 'turn-end')
    sweepStaleCards()
    expect(resolved()).toEqual([])
    expect(lines.filter(l => l.includes(id('credits')))).toEqual([])
    expect(toast.founderAsks().some(a => a.key === key)).toBe(false)
  })

  it('an asleep asker, and one woken under a new PTY id: Discard closes the ask the same way', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    w.panes = [{ ...ASKER, archived: true }, OTHER]
    sweepStaleCards()
    w.panes = [{ ...ASKER, sessionId: `${ASKER.sessionId}-woken` }, OTHER]
    sent.length = 0
    expect(await discard(key)).toBe(true)
    expect(resolved()).toEqual([key])
    w.typed[`${ASKER.sessionId}-woken`] = later()
    sent.length = 0
    resolvePaneQuestion(`${ASKER.sessionId}-woken`, 'turn-end')
    expect(resolved()).toEqual([])
  })

  it('a question the turn ended on (not an escalation): closed too, and the pane\'s next boundary does not close it again', async () => {
    const key = pushToast({ severity: 'warn', title: 'Rig Builder needs your answer', detail: 'Which of the two?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: ASKER.sessionId, paneId: ASKER.paneId, turnWait: { rule: 'question', tail: 'Which of the two?' }, humanRequest: { basis: 'native-permission', reason: 'Which of the two?' } } as any })!
    expect(toast.founderAsks().some(a => a.key === key && a.kind === 'question')).toBe(true)
    sent.length = 0
    expect(await discard(key)).toBe(true)
    expect(resolved()).toEqual([key])
    expect(w.queued).toEqual([]); expect(w.learned).toEqual([])
    sent.length = 0
    w.typed[ASKER.sessionId] = later()
    resolvePaneQuestion(ASKER.sessionId, 'turn-end')
    expect(resolved()).toEqual([])
  })

  it('his own act settles it (the listener archived-asks keeps a returned ask by): once, with its key', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    await discard(key)
    expect(settled).toEqual([key])
  })

  it('the answer is the real result: an unreadable item is refused and nothing closes', async () => {
    escalate(ASKER, id('credits'), 'Top up?')
    sent.length = 0
    expect(await runToastAction('needs-you-discard:%E0%A4%A', 'toast-1')).toEqual({ ok: false, reason: 'the item could not be read' })
    expect(await runToastAction('needs-you-discard:', 'toast-1')).toEqual({ ok: false, reason: 'the item could not be read' })
    expect(resolved()).toEqual([])
  })
})

describe('N1 r2 (Codex review) · Discard closes exactly the ask he pressed it on', () => {
  const question = (text: string) => pushToast({ severity: 'warn', title: 'Rig Builder needs your answer', detail: text, ttlMs: 0,
    agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: ASKER.sessionId, paneId: ASKER.paneId, turnWait: { rule: 'question', tail: text }, humanRequest: { basis: 'native-permission', reason: text } } as any })!

  it('a delayed click from a question that a NEWER question replaced (same pane, no incident id, one key): refused; the newer one stays', async () => {
    const key = question('Which of the two layouts?')
    const first = cardId(key)
    expect(question('Different: may I delete the old export?')).toBe(key)
    const second = cardId(key)
    expect(second).not.toBe(first)
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), first)).toEqual({ ok: false, reason: 'a newer ask took its place: this one is already gone' })
    expect(resolved()).toEqual([])
    expect(toast.founderAsks().some(a => a.key === key)).toBe(true)
    // The click on the newer item itself closes it.
    expect(await runToastAction(needsYouDiscardAction(key), second)).toEqual({ ok: true })
    expect(resolved()).toEqual([key])
  })

  it('r3 (review probe 2): a click from a question that already CLOSED never closes the next question under the reused key', async () => {
    const key = question('Which of the two layouts?')
    const first = cardId(key)
    w.typed[ASKER.sessionId] = later()
    resolvePaneQuestion(ASKER.sessionId, 'turn-end') // he answered it in the pane
    expect(toast.founderAsks().some(a => a.key === key)).toBe(false)
    // Closed, nothing under the key: the late click is refused and closes nothing.
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), first)).toEqual({ ok: false, reason: 'this item is already closed' })
    expect(resolved()).toEqual([])
    await new Promise(r => setTimeout(r, 5))
    expect(question('Different: may I delete the old export?')).toBe(key)
    const second = cardId(key)
    expect(second).not.toBe(first)
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), first)).toEqual({ ok: false, reason: 'a newer ask took its place: this one is already gone' })
    expect(resolved()).toEqual([])
    expect(toast.founderAsks().some(a => a.key === key)).toBe(true)
    expect(await runToastAction(needsYouDiscardAction(key), second)).toEqual({ ok: true })
  })

  it('r3: an id main never issued for this key, or no id at all, closes nothing', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    sent.length = 0
    for (const bad of ['toast-unknown', '']) expect(await runToastAction(needsYouDiscardAction(key), bad)).toEqual({ ok: false, reason: 'a newer ask took its place: this one is already gone' })
    expect(resolved()).toEqual([])
    expect(toast.escalationOpen(id('credits'))).toBe(true)
  })

  it('r3: the in-place update main sends when an ask is transferred carries an id that is still that ask (the row keeps the newest id)', async () => {
    const ref = id('moved')
    const key = escalate(ASKER, ref, 'Rename the March folder?', { needsYou: { ask: 'escalation', need: 'decision' }, questionCoordinator: { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' } })
    const raised = cardId(key)
    w.panes = [OTHER]
    expect(toast.markEscalationUnanswerable(key)).toBe(true)
    const update = seen.filter(p => p.attentionKey === key && p.updateOnly).at(-1)!.id as string
    expect(update).not.toBe(raised)
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), update)).toEqual({ ok: true })
    expect(resolved()).toEqual([key])
  })

  it('the same escalation raised again (one incident) is the same ask: a click from either card closes it', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    const first = cardId(key)
    expect(escalate(ASKER, id('credits'), 'Top up?')).toBe(key)
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), first)).toEqual({ ok: true })
    expect(resolved()).toEqual([key])
  })

  it('whoever else can still answer the ask is told first (the question coordinator retires its handed-over episode)', async () => {
    const told: string[] = []
    const off = toast.onFounderDiscarded((k) => { told.push(`${k} open=${toast.escalationOpen(id('credits'))}`) })
    const key = escalate(ASKER, id('credits'), 'Top up?')
    await discard(key)
    off()
    expect(told).toEqual([`${key} open=true`])
  })

  it('an ask whose asker could not be resumed (nobody can take the answer; or its lead took it): Discard closes it, journalled as discarded, not as answered', async () => {
    for (const how of ['nobody', 'lead'] as const) {
      const ref = id(`orphan-${how}`)
      const key = escalate(ASKER, ref, 'Rename the March folder?', { needsYou: { ask: 'escalation', need: 'decision' }, questionCoordinator: { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' } })
      w.panes = [OTHER]
      if (how === 'nobody') expect(toast.markEscalationUnanswerable(key)).toBe(true)
      else expect(toast.transferEscalation(key, { sessionId: OTHER.sessionId, paneId: OTHER.paneId, name: 'Rig Other' })).toMatchObject({ ok: true })
      expect(toast.recoveredEscalation(key)).toBeDefined()
      sent.length = 0; lines.length = 0
      expect(await discard(key)).toBe(true)
      expect(resolved()).toEqual([key])
      expect(lines.some(l => l.includes(`[escalate] ${ref} closed: discarded by the founder`))).toBe(true)
      expect(lines.some(l => /marked answered/.test(l))).toBe(false)
      expect(toast.recoveredEscalation(key)).toBeUndefined()
      expect(w.queued).toEqual([])
      w.panes = [ASKER, OTHER]
    }
  })

  it('a durable step that fails (the gate archived-asks registers): not acknowledged, the item stays; when it succeeds the item closes', async () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    let writes = true
    toast.setFounderDiscardGate((k) => k === key ? Promise.resolve(writes ? { ok: true as const } : { ok: false as const, reason: 'it could not be recorded as closed, so it is still open: try again' }) : undefined)
    try {
      writes = false; sent.length = 0
      expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: false, reason: 'it could not be recorded as closed, so it is still open: try again' })
      expect(resolved()).toEqual([])
      expect(toast.escalationOpen(id('credits'))).toBe(true)
      // …and his typing in the pane still closes it the ordinary way: nothing was dropped.
      writes = true
      expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: true })
      expect(resolved()).toEqual([key])
    } finally { toast.setFounderDiscardGate(null) }
  })
})

describe('N1 · Discard is not a way around the items that have their own way out', () => {
  it('a secret card: refused (Decline closes it); it stays', async () => {
    const key = escalate(ASKER, `secret:${id('STRIPE_KEY')}`, 'Enter STRIPE_KEY', { sourceEvent: 'secret-request', needsYou: { ask: 'escalation', need: 'secret' } })
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: false, reason: 'a secret request is closed with Decline' })
    expect(resolved()).toEqual([])
    expect(toast.escalationOpen(`secret:${id('STRIPE_KEY')}`)).toBe(true)
  })

  it('a decision card: refused (it is decided on its card)', async () => {
    const key = escalate(ASKER, `judge:${id('card')}`, 'Approve the render?')
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: false, reason: 'a decision card is decided on its card' })
    expect(resolved()).toEqual([])
  })

  it('a permission prompt: refused (Allow / Deny)', async () => {
    const key = pushToast({ severity: 'warn', title: 'Codex needs approval', detail: 'Requested: rm -rf build', ttlMs: 0,
      agentNotice: { kind: 'permission', sourceEvent: 'codex-hook:PermissionRequest', sessionId: ASKER.sessionId, paneId: ASKER.paneId, incidentId: `call:${id('p')}`, humanRequest: { basis: 'native-permission', reason: 'Native Codex permission request' } } as any })!
    expect(toast.permissionCardOpen(ASKER.sessionId)).toBe(true)
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: false, reason: 'a permission prompt is answered with Allow or Deny' })
    expect(resolved()).toEqual([])
    expect(toast.permissionCardOpen(ASKER.sessionId)).toBe(true)
  })

  it('a limit stop: refused (its own choices)', async () => {
    const key = pushToast({ severity: 'warn', title: 'Fable limit reached', agentNotice: {
      kind: 'question', sessionId: ASKER.sessionId, paneId: ASKER.paneId, incidentId: id('limit'), sourceEvent: 'limit-stop',
      limitStop: { kind: 'model', model: 'Fable', at: 1000 }, humanRequest: { basis: 'explicit-escalation', reason: 'Choose recovery' }, needsYou: { ask: 'escalation', need: 'decision' } } as any })!
    sent.length = 0
    expect(await runToastAction(needsYouDiscardAction(key), cardId(key))).toEqual({ ok: false, reason: 'a limit stop has its own choices' })
    expect(resolved()).toEqual([])
  })
})
