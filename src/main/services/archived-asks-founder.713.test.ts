import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 713 (Codex reviewer of 712): archiving or closing the asking pane moved FOUNDER-owned asks to a lead (payment,
 * publishing, legal, real-world escalations, judge cards). The reviewer's founder-ownership replay, through the same
 * harness as 389: real pushToast, real hand-over service with its live host, real question routes.
 */
type Pane = { paneId: string; sessionId: string; title: string; group?: string; archived?: boolean; projectId?: string; asleep?: boolean }
type Card = { id: string; state: string; audit?: Array<{ event: string }>; question: string; title: string; heldBy?: { paneId: string; name: string }; answerChannel?: string; decision?: any; provenance: { paneId: string | null; sessionId: string | null; agentName: string | null; projectId: string | null } }
const w = vi.hoisted(() => ({
  panes: [] as Pane[], events: [] as any[], logs: [] as string[], typed: [] as Array<{ to: string; text: string; meta: any }>,
  inbox: [] as Array<{ recipientId: string; requestKey: string; content: string }>, inboxDown: false, typeDown: false,
  // r2: the inbox refuses a write whose key matches (a mark, or everything), a read can fail, and a queued line can be
  // refused at once (an already-rejected handle, as DraftInbox.submit returns for a full inbox) or dropped later.
  writeDown: null as RegExp | null, readDown: false, deliveryRefused: '', late: [] as Array<(e: Error) => void>, holdDelivery: false,
  direct: {} as Record<string, string>, cards: new Map<string, Card>(), renotified: [] as Array<{ id: string; why: string }>,
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, e: any) => w.events.push(e) } }] },
  Notification: class { static isSupported() { return false } }, app: { getName: () => 'Rig', getPath: () => '/tmp', focus: vi.fn() },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (x: string) => w.logs.push(String(x)), warn: (x: string) => w.logs.push(String(x)), debug: vi.fn() }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: w.direct }), getNeedsYouLearnedSync: () => [], addNeedsYouLearned: vi.fn() }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (payload: any) => ({ payload, item: {}, decision: {} }) }) }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: vi.fn() }))
const leaf = (p: Pane) => ({ tabId: `${p.paneId}-tab`, leaf: { id: p.paneId, sessionId: p.sessionId, paneKind: 'claude', userTitle: p.title, ...(p.archived ? { archived: { at: 1, reason: 'suspend' } } : {}) } })
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => { const p = w.panes.find((x) => x.sessionId === id); return p ? leaf(p) : null },
  findPaneById: (id: string) => { const p = w.panes.find((x) => x.paneId === id); return p ? leaf(p) : null },
  get: (tabId: string) => ({ id: tabId, domainId: w.panes.find((p) => `${p.paneId}-tab` === tabId)?.projectId ?? 'birdbite' }),
  getTabDisplayName: (tabId: string) => w.panes.find((p) => `${p.paneId}-tab` === tabId)?.title,
  getTabDomainId: (tabId: string) => w.panes.find((p) => `${p.paneId}-tab` === tabId)?.projectId ?? 'birdbite',
  listActiveAgentPanes: () => w.panes.filter((p) => !p.archived).map((p, i) => ({ tabId: `${p.paneId}-tab`, paneId: p.paneId, sessionId: p.sessionId, kind: 'claude', domainId: p.projectId ?? 'birdbite',
    group: p.group ?? null, title: p.title, displayName: p.title, tabTitle: p.title, lastActivityMs: 1000 - i, ...(p.asleep ? { restoringAsleep: true } : {}) })),
  setPaneGoneListener: () => {},
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  humanKeyAt: () => undefined, listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1,
  queueInput: (to: string, text: string, meta: any) => {
    if (w.typeDown) throw new Error('no terminal')
    if (w.deliveryRefused) { const err = new Error(w.deliveryRefused); const decided = Promise.reject(err); decided.catch(() => {}); const delivery = Promise.reject(err); delivery.catch(() => {}); return { itemId: '', decided, delivery } }
    w.typed.push({ to, text, meta })
    if (w.holdDelivery) { const delivery = new Promise((_r, reject) => { w.late.push(reject) }); delivery.catch(() => {}); return { decided: Promise.resolve({ parked: true }), delivery } }
    return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() }
  },
} }))
vi.mock('./memory', () => ({
  // As the real store (memory/context-delivery.ts): a key is immutable; the same content again is the same record.
  memoryRequest: async (r: any) => {
    if (w.inboxDown || w.writeDown?.test(r.params.requestKey)) throw new Error('inbox offline')
    const had = w.inbox.find((x) => x.recipientId === r.params.recipientId && x.requestKey === r.params.requestKey)
    if (had) { if (had.content !== r.params.content) throw new Error('requestKey already exists with a different update payload'); return }
    w.inbox.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content })
  },
  listContextUpdatesByAuthor: async () => { if (w.readDown) throw new Error('inbox unreadable'); return [...w.inbox] },
}))
vi.mock('./question-coordinator', () => ({ openQuestion: () => undefined, answerQuestion: vi.fn(), handToHuman: vi.fn(), questionsForOwner: () => [], setGoneAskerPass: vi.fn() }))
vi.mock('./judge-service', () => ({
  listJudge: () => [...w.cards.values()].filter((c) => c.state === 'pending'),
  getJudge: (id: string) => w.cards.get(id) ?? null,
  holdJudge: (id: string, lead: { paneId: string; name: string }) => { const c = w.cards.get(id); if (!c || c.state !== 'pending') return null; c.heldBy = lead; return c },
  releaseJudge: (id: string, why: string) => { const c = w.cards.get(id); if (!c || c.state !== 'pending') return null; delete c.heldBy; (c.audit ??= []).push({ event: 'returned-to-founder' }); w.renotified.push({ id, why }); return c },
  decideJudge: async (id: string, input: any) => { const c = w.cards.get(id); if (!c || c.state !== 'pending') return { ok: false, error: 'not pending', status: 409 }; c.state = 'answered'; c.decision = input; return { ok: true, card: c } },
}))

const toast = await import('./toast')
const routes = await import('./question-routes')
// Absent on the 285 base: the cases below then fail on what the founder and the lead see.
// Run-time specifiers: a module that is not there must not fail the file at transform time.
const optional = <T,>(name: string): Promise<T | null> => import(/* @vite-ignore */ `./${name}`).then((m) => m as T, () => null)
const host = await optional<typeof import('./archived-asks-host')>('archived-asks-host')
const core = await optional<typeof import('./archived-asks')>('archived-asks')
const pass = async () => { await host?.archivedAsksPass() }

function endpoint(caller: string | null) {
  const r = new Map<string, any>()
  routes.installQuestionApi({ get: (p: string, _a: any, fn: any) => r.set(`GET ${p}`, fn), post: (p: string, _a: any, fn: any) => r.set(`POST ${p}`, fn) } as any, (() => {}) as any, { callerPaneId: () => caller })
  const call = async (key: string, params: any, body: any) => {
    const out = { status: 200, body: undefined as any }
    const res = { status: (n: number) => { out.status = n; return res }, json: (b: any) => { out.body = b; return res } }
    await r.get(key)({ params, body }, res)
    return out
  }
  return { list: () => call('GET /api/questions', {}, {}), answer: (id: string, answer: any) => call('POST /api/questions/:id/answer', { id }, { answer }), toHuman: (id: string, reason: any) => call('POST /api/questions/:id/to-human', { id }, { reason }) }
}

let n = 0
const LEAD: Pane = { paneId: 'lead-pane', sessionId: 'lead-s', title: 'Ada Z.', group: 'Lead' }
function worker(over: Partial<Pane> = {}): Pane { n++; return { paneId: `w${n}-pane`, sessionId: `w${n}-s`, title: `Felix U${n}.`, group: 'Ops', ...over } }
function question(p: Pane, ask: string) {
  return toast.pushToast({ severity: 'warn', title: 'asks a question', detail: ask, ttlMs: 0, source: { domainId: 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: p.sessionId, humanRequest: { basis: 'founder-route', reason: ask } } as any })!
}
const resolved = () => w.events.filter((e) => e.resolvedAttentionKey).map((e) => e.resolvedAttentionKey as string)
const shown = () => w.events.filter((e) => !e.resolvedAttentionKey && !e.updateOnly && !e.quiet && e.title)
const toLead = () => w.typed.filter((t) => t.to === LEAD.sessionId)

beforeEach(() => {
  // Each case starts with an empty Needs you (asks an earlier case left open are closed).
  for (const a of (toast as any).founderAsks?.() ?? []) toast.resolveAttentionNotice(a.key)
  LEAD.archived = false
  w.panes = [LEAD]; w.events.length = 0; w.logs.length = 0; w.typed.length = 0; w.inbox.length = 0; w.inboxDown = false; w.typeDown = false
  w.direct = {}; w.cards.clear(); w.renotified.length = 0
  w.writeDown = null; w.readDown = false; w.deliveryRefused = ''; w.late.length = 0; w.holdDelivery = false
  host?.setAskSources?.([])
  core?.__resetArchivedAsksForTest()
})

const card = (p: Pane, id: string, over: Partial<Card> = {}): Card => ({ id, state: 'pending', title: 'Choose', question: 'Approve this change?', provenance: { paneId: p.paneId, sessionId: p.sessionId, agentName: p.title, projectId: 'birdbite' }, ...over })
function raise(p: Pane, ask: string, opts: { need?: string; context?: string; coordinator?: boolean; title?: string } = {}) {
  return toast.pushToast({ severity: 'warn', title: opts.title ?? 'Needs you · BirdBite', detail: ask, ttlMs: 0, source: { domainId: 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: p.sessionId, incidentId: `inc-713-${p.paneId}`,
      ...(opts.need ? { needsYou: { ask: 'escalation', need: opts.need } } : {}),
      humanRequest: { basis: 'explicit-escalation', reason: ask, ...(opts.context ? { context: opts.context } : {}) },
      ...(opts.coordinator ? { questionCoordinator: { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.', via: 'project-lead', stage: 'handed-to-human', handedBy: 'workspace' } } : {}) } as any })!
}
const STATES = ['live', 'archived', 'closed'] as const
function go(p: Pane, state: typeof STATES[number]) {
  if (state === 'archived') p.archived = true
  if (state === 'closed') w.panes = w.panes.filter((x) => x !== p)
}
/** What he still has, and what reached the lead. */
async function after() { await pass(); await pass(); return { gone: resolved(), toLead: toLead().length } }

describe('713 · founder-ownership replay: his asks never move when the pane is archived or closed', () => {
  for (const state of STATES) {
    it.each(['payment', 'secret', 'publish', 'legal', 'real-world', 'review'])(`${state}: a declared %s escalation stays his`, async (need) => {
      const f = worker(); w.panes.push(f)
      expect(raise(f, 'Your decision is needed.', { need })).toBeTruthy()
      go(f, state)
      expect(await after()).toEqual({ gone: [], toLead: 0 })
    })
    // The same, for an ask its lead held first and let lapse: the one shape that may otherwise go back to the lead.
    it.each(['payment', 'publish', 'legal', 'real-world', 'review'])(`${state}: a lapsed %s escalation its lead held stays his`, async (need) => {
      const f = worker(); w.panes.push(f)
      raise(f, 'Your decision is needed.', { need, coordinator: true })
      go(f, state)
      expect(await after()).toEqual({ gone: [], toLead: 0 })
    })
    it.each(['normal', 'permission-hook'])(`${state}: a pending %s judge card stays his`, async (channel) => {
      const f = worker(); w.panes.push(f)
      w.cards.set('j', card(f, 'j', channel === 'permission-hook' ? { answerChannel: channel } : {}))
      go(f, state)
      toast.resolvePaneQuestion(f.sessionId, 'turn-end')
      expect(await after()).toEqual({ gone: [], toLead: 0 })
      expect([w.cards.get('j')!.state, w.cards.get('j')!.heldBy ?? null]).toEqual(['pending', null])
    })
  }
})

describe('713 · the full ask text decides, not only the declared need', () => {
  it.each([
    ['money', 'Which option?', 'Option B means we refund the March invoices.'],
    ['publish', 'Ready for the next step?', 'If yes I deploy it to production tonight.'],
    ['legal', 'Can I continue?', 'It needs you to accept the new developer program agreement.'],
    ['real-world', 'One step is left.', 'Please test it on your iPhone.'],
    ['secret', 'The sync is blocked.', 'I need the API key for the mail provider.'],
    ['review', 'The draft is finished.', 'Please review it before I go on.'],
  ])('%s evidence only in the description (declared decision, lead-held then lapsed): stays his', async (_kind, ask, context) => {
    const f = worker(); w.panes.push(f)
    raise(f, ask, { need: 'decision', context, coordinator: true })
    f.archived = true
    expect(await after()).toEqual({ gone: [], toLead: 0 })
  })

  it('evidence only in the title: stays his', async () => {
    const f = worker(); w.panes.push(f)
    raise(f, 'See the notes.', { need: 'decision', title: 'Refund approval', coordinator: true })
    f.archived = true
    expect(await after()).toEqual({ gone: [], toLead: 0 })
  })

  it('an inferred publishing question from a closed pane stays his', async () => {
    const f = worker(); w.panes.push(f)
    question(f, 'Should I publish the release to the public feed?')
    w.panes = [LEAD]
    expect(await after()).toEqual({ gone: [], toLead: 0 })
  })

  it.each(['archived', 'closed'] as const)('%s: a decision asked of him directly (no lead ever held it) stays his', async (state) => {
    const f = worker(); w.panes.push(f)
    raise(f, 'Keep the old index?', { need: 'decision' })
    go(f, state)
    expect(await after()).toEqual({ gone: [], toLead: 0 })
  })

  it('control: a question the worker asked its lead (window lapsed) still goes back to that lead', async () => {
    const f = worker(); w.panes.push(f)
    const key = raise(f, 'Keep the old index?', { need: 'decision', coordinator: true })
    f.archived = true
    expect(await after()).toEqual({ gone: [key], toLead: 1 })
  })
})

describe('713 · no other way out of his list', () => {
  it.each([['payment', 'Keep the old index?', false], ['decision', 'Keep the old index?', false], ['decision', 'Pay the invoice?', true]] as const)('Open on an agent that cannot be resumed never gives his ask to a lead (%s: %s, lead-held %s)', async (need, ask, coordinator) => {
    const f = worker(); w.panes.push(f)
    const key = raise(f, ask, { need, coordinator })
    w.panes = [LEAD]
    const moved = toast.transferEscalation(key, { paneId: LEAD.paneId, sessionId: LEAD.sessionId, name: 'Ada Z.' })
    expect(moved.ok).toBe(false)
    expect(toast.recoveredEscalation(key)).toBeUndefined()
    expect(resolved()).toEqual([])
  })

  /** A hold written by the build before this fix: the founder's ask is with a lead. */
  const held = (f: Pane, over: Record<string, unknown>) => w.inbox.push({ recipientId: 'pane:lead-pane', requestKey: 'needs-you-held:held-0123456789:a-1',
    content: JSON.stringify({ status: 'held', id: 'held-0123456789', attempt: 'a-1', key: 'old', question: 'Refund the March invoices?', asker: { paneId: f.paneId, sessionId: f.sessionId, name: f.title, state: 'archived' }, lead: { paneId: 'lead-pane', name: 'Ada Z.' }, at: 1, ...over }) })

  it('an escalation already with a lead comes back to him at the first pass', async () => {
    const f = worker({ archived: true }); w.panes.push(f)
    held(f, { kind: 'escalation', payload: { severity: 'warn', title: 'Needs you · BirdBite', detail: 'Refund the March invoices?', ttlMs: 0, agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: f.sessionId, incidentId: 'old-1', needsYou: { ask: 'escalation', need: 'payment' }, humanRequest: { basis: 'explicit-escalation', reason: 'Refund the March invoices?' } } } })
    await pass(); await pass()
    expect(shown().map((c) => c.agentNotice.humanRequest.reason)).toEqual(['Refund the March invoices?'])
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
  })

  it('a judge card already with a lead comes back to him', async () => {
    const f = worker({ archived: true }); w.panes.push(f)
    w.cards.set('j', card(f, 'j', { heldBy: { paneId: 'lead-pane', name: 'Ada Z.' } }))
    held(f, { kind: 'judge', ref: 'j', judgeCardId: 'j' })
    await pass(); await pass()
    expect(w.cards.get('j')!.heldBy).toBeUndefined()
    expect(w.renotified).toHaveLength(1)
  })

  it('before that pass, the lead cannot close or decide it', async () => {
    const f = worker({ archived: true }); w.panes.push(f)
    w.cards.set('j', card(f, 'j', { heldBy: { paneId: 'lead-pane', name: 'Ada Z.' } }))
    held(f, { kind: 'judge', ref: 'j', judgeCardId: 'j' })
    await core!.recoverHeldAsks(host!.liveArchivedAsksHost)
    expect((await endpoint('lead-pane').answer('held-0123456789', 'Approved by me')).status).toBe(409)
    expect(w.cards.get('j')!.state).toBe('pending')
  })
})

it('713 independent: an incomplete decision description remains with the founder', async () => {
  const f=worker(); w.panes.push(f)
  const full='Context about the submitted options. '.repeat(65)+'Pay the 49 EUR invoice?'
  const key=raise(f,'Which option should we use?', {need:'decision',coordinator:true,context:full.slice(0,2000)})
  f.archived=true
  await pass()
  expect([resolved().includes(key),toLead().length]).toEqual([false,0])
})

describe('713 r2 · incomplete wording stays his', () => {
  const lapsed = (p: Pane, notice: Record<string, unknown>, detail = 'Which option?') => toast.pushToast({ severity: 'warn', title: 'asked a question', detail, ttlMs: 0,
    agentNotice: { kind: 'question', sessionId: p.sessionId, paneId: p.paneId, incidentId: `cut-${p.paneId}`, questionCoordinator: { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.', via: 'project-lead', stage: 'handed-to-human', handedBy: 'workspace' }, ...notice } as any })
  it.each([
    ['a question rebuilt after a restart (its description and need did not survive)', { sourceEvent: 'question-recovery', humanRequest: { basis: 'explicit-escalation', reason: 'Which option?' } }, 'Which option?'],
    ['a turn-end paragraph cut at its cap', { sourceEvent: 'claude-hook:stop', humanRequest: { basis: 'founder-route', reason: 'Which option?' }, turnWait: { kind: 'question', rule: 'asks', summary: 'Which option?', ask: 'x'.repeat(600) } }, 'Which option?'],
    ['a detail cut at its cap', { sourceEvent: 'claude-hook:stop', humanRequest: { basis: 'founder-route', reason: 'Which option?' } }, 'Which option do you prefer for the index? '.repeat(13).slice(0, 500)],
  ])('%s', async (_what, notice, detail) => {
    const f = worker(); w.panes.push(f)
    expect(lapsed(f, notice, detail)).toBeTruthy()
    f.archived = true
    expect(await after()).toEqual({ gone: [], toLead: 0 })
  })
})

describe('T-4N8KFY ownership controls', () => {
  it.each(['archived','closed'] as const)('a benign lead decision reaches the recorded lead once after %s', async state => {
    const decoy=worker({group:'Lead',title:'Other project lead'})
    const f=worker()
    w.panes=[decoy,LEAD,f]
    const key=raise(f,'Which local test shard should I run first?',{need:'decision',coordinator:true})
    go(f,state)
    await pass(); await pass()
    expect(resolved()).toContain(key)
    expect(toLead()).toHaveLength(1)
    expect(w.typed.filter(t=>t.to===decoy.sessionId)).toHaveLength(0)
    const list=(await endpoint(LEAD.paneId).list()).body.transferred
    expect(list).toHaveLength(1)
    expect((await endpoint(LEAD.paneId).answer(list[0].id,'Run shard 2.')).status).toBe(200)
  })
  it('a lead-owned scheduling question explicitly stating no review is needed still reaches its lead', async () => {
    const f=worker(); w.panes.push(f)
    const key=raise(f,'This does not need a review. Which local test shard should I run first?',{need:'decision',coordinator:true})
    go(f,'archived')
    await pass(); await pass()
    expect([resolved().includes(key),toLead().length]).toEqual([true,1])
  })
  it.each(['payment','secret','publish','legal','real-world','review'])('a sleeping asker keeps a %s decision with the founder',async need=>{
    const f=worker(); w.panes.push(f)
    const key=raise(f,'Choose the next step.',{need,coordinator:true})
    f.asleep=true
    await pass(); await pass()
    expect([toast.founderAsks().some(a=>a.key===key),toLead().length]).toEqual([true,0])
  })
})

// 701b: a pane whose turn reported done may now SLEEP with the question its last words raised still open. 713 must keep that ask.
describe('701b · the question a done turn ended on survives its pane sleeping', () => {
  const stopAsk = (p: Pane, over: Record<string, unknown> = {}) => toast.pushToast({ severity: 'warn', title: 'Claude asked you something', detail: 'Shall I go ahead with the next step?', ttlMs: 0,
    source: { domainId: 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: p.sessionId, turnWait: { kind: 'question', rule: 'question', summary: 'Shall I go ahead with the next step?', ask: 'Shall I go ahead with the next step?' },
      humanRequest: { basis: 'founder-route', reason: 'Shall I go ahead with the next step?' }, programStatus: { state: 'done', kind: null, at: Date.now() }, ...over } as any })!

  const open = () => toast.founderAsks().map((x) => x.sessionId)
  it.each(['archived', 'closed'] as const)('%s: asked of him, it is in his list before and after, and goes to no one else', async (state) => {
    const f = worker(); w.panes.push(f)
    expect(stopAsk(f)).toBeTruthy()
    expect(open()).toContain(f.sessionId)
    go(f, state)
    expect(await after()).toEqual({ gone: [], toLead: 0 })
    expect(open()).toContain(f.sessionId)
  })

  it('archived: one its lead held first goes back to that lead, once', async () => {
    const f = worker(); w.panes.push(f)
    stopAsk(f, { questionCoordinator: { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.', via: 'project-lead', stage: 'handed-to-human', handedBy: 'workspace' } })
    expect(open()).toContain(f.sessionId)
    go(f, 'archived')
    expect((await after()).toLead).toBe(1)
  })
})
