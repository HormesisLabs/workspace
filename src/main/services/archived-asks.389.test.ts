import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 389: asks from archived (or closed) agents leave the founder's Needs you and go to the agent's lead. Through the real
 * pushToast, the real hand-over service with its live host, and the real question routes; the tab store, PTYs, inbox
 * and judge store are controlled. On the 285 base the service does not exist: every case then fails on behaviour (the
 * founder's item is still his, nothing reached the lead), not on a missing export.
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
/** 713: only a LEAD-OWNED ask is handed over: one a lead held first and let lapse (that owner's pane is not open here, so the project's lead takes it). */
const LEAD_HELD = { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' }
function escalate(p: Pane, ask: string, incidentId = `inc-${p.paneId}`) {
  return toast.pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0, source: { domainId: p.projectId ?? 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: p.sessionId, incidentId, needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: ask }, questionCoordinator: LEAD_HELD } as any })!
}
function question(p: Pane, ask: string) {
  return toast.pushToast({ severity: 'warn', title: 'asks a question', detail: ask, ttlMs: 0, source: { domainId: 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: p.sessionId, humanRequest: { basis: 'founder-route', reason: ask }, questionCoordinator: LEAD_HELD } as any })!
}
const resolved = () => w.events.filter((e) => e.resolvedAttentionKey).map((e) => e.resolvedAttentionKey as string)
const shown = () => w.events.filter((e) => !e.resolvedAttentionKey && !e.updateOnly && !e.quiet && e.title)
const toLead = () => w.typed.filter((t) => t.to === LEAD.sessionId)
const heldId = () => /\(id (held-[0-9a-f]+)\)/.exec(toLead().at(-1)?.text ?? '')?.[1] ?? 'none'
const journal = (re: RegExp) => w.logs.some((l) => re.test(l))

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

describe('389 · an archived agent\'s ask leaves the founder for its lead', () => {
  it('escalation: archived → retired from Needs you, recorded in the lead\'s inbox, the lead is told (hook-only), journalled', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = escalate(felix, 'Vanja (922) exported 22 months unsorted: write to them?')
    await pass()
    expect(resolved(), 'a live agent\'s ask is never moved').toEqual([])
    felix.archived = true
    await pass()
    expect(resolved()).toEqual([key])
    expect(w.inbox.filter((r) => r.recipientId === 'pane:lead-pane' && /^needs-you-held:held-[0-9a-f]+:[^:]+$/.test(r.requestKey))).toHaveLength(1)
    expect(toLead()).toHaveLength(1)
    expect(toLead()[0].meta).toMatchObject({ hookOnly: true })
    expect(toLead()[0].text).toContain(`${felix.title} is asleep (archived) with an open escalation for the founder`)
    expect(toLead()[0].text).toContain('"Vanja (922) exported 22 months unsorted: write to them?"')
    expect(toLead()[0].text).toMatch(/workspace\.questions\.answer\(\{ id: "held-[0-9a-f]+"/)
    expect(toLead()[0].text).toMatch(/workspace\.questions\.toHuman\(\{ id: "held-[0-9a-f]+"/)
    expect(journal(/\[archived-ask\] inc-.* handed to its lead Ada Z\. as held-.*left the founder's Needs you/)).toBe(true)
    // A second pass moves nothing twice.
    await pass()
    expect(toLead()).toHaveLength(1)
    expect(resolved()).toEqual([key])
  })

  it('a closed pane\'s escalation goes to the lead too; the lead\'s list shows it', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = escalate(felix, 'Restart the worker?')
    w.panes = [LEAD]
    await pass()
    expect(resolved()).toEqual([key])
    expect(toLead()[0]?.text).toContain('has finished (its pane is closed)')
    const list = await endpoint('lead-pane').list()
    expect(list.body.transferred).toEqual([expect.objectContaining({ id: heldId(), kind: 'escalation', from: felix.title, askerState: 'closed', question: 'Restart the worker?' })])
    expect((await endpoint('other-pane').list()).body.transferred).toEqual([])
  })

  it('a question card: an archived asker\'s goes to the lead, and so does a CLOSED pane\'s (r2); the stale-card sweep retires neither', async () => {
    const mila = worker(), tom = worker(); w.panes.push(mila, tom)
    const a = question(mila, 'Which bucket do the exports go to?')
    const b = question(tom, 'Keep the old index?')
    mila.archived = true
    w.panes = w.panes.filter((p) => p !== tom)
    // The sweep first, as the 60 s timer may: a closed pane's unanswered question is not retired.
    expect(toast.sweepStaleCards()).toBe(0)
    expect(resolved()).toEqual([])
    await pass()
    expect(resolved().sort()).toEqual([a, b].sort())
    expect(toLead()).toHaveLength(2)
    expect(toLead()[0].text).toContain('with an open question for the founder')
    expect(toLead()[1].text).toContain(`${tom.title} has finished (its pane is closed) with an open question for the founder`)
    expect((await endpoint('lead-pane').list()).body.transferred.map((t: any) => t.question)).toEqual(['Which bucket do the exports go to?', 'Keep the old index?'])
  })

  it('r2: a closed pane\'s question with NO lead stays with the founder, sweep after sweep; a permission prompt from a closed pane is still retired', async () => {
    const tom = worker(); w.panes = [tom]
    const q = question(tom, 'Keep the old index?')
    const perm = toast.pushToast({ severity: 'warn', title: 'needs approval', detail: 'Requested: rm -rf build', ttlMs: 0,
      agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:permission', sessionId: tom.sessionId, incidentId: 'approval:t1', humanRequest: { basis: 'native-permission', reason: 'rm -rf build' } } as any })!
    w.panes = []
    await pass()
    expect(toast.sweepStaleCards()).toBe(1)
    toast.sweepStaleCards(); await pass()
    expect(resolved()).toEqual([perm])
    expect(resolved()).not.toContain(q)
    expect(journal(/stays with the founder: its agent has no lead that is open/)).toBe(true)
  })

  it('the lead answers: closed, journalled with who and what; the sleeping agent gets the answer typed (it wakes on it)', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    const id = heldId()
    expect((await endpoint('other-pane').answer(id, 'Done')).status).toBe(403)
    expect((await endpoint(null).answer(id, 'Done')).status).toBe(403)
    for (const bad of ['', '  ', null, 7]) expect((await endpoint('lead-pane').answer(id, bad)).status).toBe(400)
    const r = await endpoint('lead-pane').answer(id, 'Yes: wrote to Vanja, ticket 4411')
    expect(r).toEqual({ status: 200, body: { ok: true, closed: 'transferred-ask', id } })
    expect(w.typed.filter((t) => t.to === felix.sessionId).map((t) => t.text)).toEqual(['[answer from Ada Z.] Yes: wrote to Vanja, ticket 4411'])
    expect(journal(/closed by its lead Ada Z\. \(workspace\.questions\.answer\): Yes: wrote to Vanja, ticket 4411/)).toBe(true)
    expect(w.inbox.some((x) => new RegExp(`^needs-you-held:${id}:[^:]+:closed$`).test(x.requestKey))).toBe(true)
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect((await endpoint('lead-pane').answer(id, 'again')).status).toBe(404)
    expect(shown(), 'the founder never saw it again').toHaveLength(1)
  })

  it('a closed asker: the lead\'s answer closes it and types nothing anywhere', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    w.panes = [LEAD]
    await pass()
    const id = heldId()
    w.typed.length = 0
    expect((await endpoint('lead-pane').answer(id, 'Handled it myself')).status).toBe(200)
    expect(w.typed).toEqual([])
  })

  it('the lead re-raises: a NEW ask from the lead reaches the founder, naming the agent, its question and the reason', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = escalate(felix, 'Rebuild the March index?')
    felix.archived = true
    await pass()
    const id = heldId()
    w.events.length = 0
    for (const bad of ['', null]) expect((await endpoint('lead-pane').toHuman(id, bad)).status).toBe(400)
    expect((await endpoint('other-pane').toHuman(id, 'x')).status).toBe(403)
    const r = await endpoint('lead-pane').toHuman(id, 'Only you can approve a refund; I recommend yes.')
    expect(r).toEqual({ status: 200, body: { ok: true, reRaised: 'transferred-ask', id } })
    const card = shown()
    expect(card).toHaveLength(1)
    expect(card[0].agentNotice).toMatchObject({ paneId: 'lead-pane', sessionId: 'lead-s', humanRequest: { basis: 'explicit-escalation' } })
    expect(card[0].attentionKey).not.toBe(key)
    expect(`${card[0].title} ${card[0].detail}`).toContain(`${felix.title} asked before it was archived: "Rebuild the March index?". Only you can approve a refund; I recommend yes.`)
    expect(card[0].source).toMatchObject({ tabId: 'lead-pane-tab' })
    expect(journal(/re-raised to the founder by its lead Ada Z\./)).toBe(true)
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    // The re-raised ask is the lead's own: if the lead is archived later it stays with the founder.
    LEAD.archived = true
    await pass()
    LEAD.archived = false
    expect(resolved()).toEqual([])
  })

  it('nothing typed, no boundary and no later ask closes a held ask', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    for (const s of [felix.sessionId, LEAD.sessionId]) { toast.resolvePaneQuestion(s, 'tool'); toast.resolvePaneQuestion(s, 'turn-end') }
    toast.sweepStaleCards()
    await pass(); await pass()
    expect(resolved()).toEqual([key])
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
  })
})

describe('389 · never dropped: the ask stays with the founder when there is nobody to take it', () => {
  const stays = async (setup: (felix: Pane) => void, why: RegExp) => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    setup(felix)
    felix.archived = true
    await pass(); await pass()
    expect(resolved()).toEqual([])
    expect(toLead()).toEqual([])
    expect(w.logs.filter((l) => why.test(l)), 'journalled once, not at every pass').toHaveLength(1)
  }
  it('no lead in its project', () => stays(() => { w.panes = w.panes.filter((p) => p !== LEAD) }, /stays with the founder: its agent has no lead that is open/))
  it('the lead is itself archived', () => stays(() => { w.panes = w.panes.map((p) => p === LEAD ? { ...LEAD, archived: true } : p) }, /has no lead that is open/))
  it('the lead was restored asleep (no agent to read it)', () => stays(() => { w.panes = w.panes.map((p) => p === LEAD ? { ...LEAD, asleep: true } : p) }, /has no lead that is open/))
  it('the only lead is in another project', () => stays((f) => { f.projectId = 'other' }, /has no lead that is open/))
  it('the hand-over cannot be recorded', () => stays(() => { w.inboxDown = true }, /could not be recorded \(inbox offline\)/))
  it('the lead cannot be told', () => stays(() => { w.typeDown = true }, /Ada Z\. could not be told \(no terminal\)/))
  it('he talks to that agent directly', () => stays((f) => { w.direct = { [`pane:${f.paneId}`]: 'user' } }, /he talks to this agent directly/))

  it('the asker IS the lead: its own ask stays', async () => {
    const key = escalate(LEAD, 'Ship release286?')
    w.panes = [{ ...LEAD, archived: true }]
    await pass()
    expect(resolved()).not.toContain(key)
  })

  const handedOver = (felix: Pane, incidentId: string, handedBy: 'owner' | 'workspace' | undefined, owner = { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.' }) =>
    toast.pushToast({ severity: 'warn', title: 'Needs you', detail: 'Run the migration?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: felix.sessionId, incidentId, humanRequest: { basis: 'explicit-escalation', reason: 'Run the migration?' },
        questionCoordinator: { ...owner, via: 'project-lead', stage: 'handed-to-human', ...(handedBy ? { handedBy } : {}) } } as any })!

  it('its lead SENT it to him (questions.toHuman): it stays with the founder after the agent is archived', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = handedOver(felix, 'sent-1', 'owner')
    const old = handedOver(felix, 'sent-2', undefined) // a card from before 389 (no marker): treated as sent, it stays
    felix.archived = true
    await pass()
    expect(resolved()).not.toContain(key)
    expect(resolved()).not.toContain(old)
    expect(toLead()).toEqual([])
    expect(journal(/stays with the founder: its lead sent it to him/)).toBe(true)
  })

  it('PM ruling 9 Oct: the owner\'s WINDOW LAPSED (nobody decided): it goes back to that owner, held with no window; only a re-raise returns it', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = handedOver(felix, 'lapsed-1', 'workspace')
    await pass()
    expect(resolved(), 'while the agent is live it is the founder\'s').toEqual([])
    felix.archived = true
    await pass()
    expect(resolved()).toEqual([key])
    expect(toLead()).toHaveLength(1)
    expect(toLead()[0].text).toContain('"Run the migration?"')
    const id = heldId()
    // No window: passes and time change nothing.
    vi.useFakeTimers()
    try { vi.advanceTimersByTime(3 * 60 * 60 * 1000) } finally { vi.useRealTimers() }
    await pass(); await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([expect.objectContaining({ id })])
    w.events.length = 0
    expect((await endpoint('lead-pane').toHuman(id, 'I cannot approve payments.')).status).toBe(200)
    expect(shown()).toHaveLength(1)
    // Now its lead HAS sent it: it stays.
    await pass()
    expect(resolved()).toEqual([])
  })

  it('a window-lapsed ask goes back to the OWNER that held it (not another lead of the project) when that pane is open', async () => {
    const owner: Pane = { paneId: 'spawner-pane', sessionId: 'spawner-s', title: 'Nora Z.', group: 'Ops' }
    const felix = worker(); w.panes.push(owner, felix)
    handedOver(felix, 'lapsed-2', 'workspace', { paneId: owner.paneId, sessionId: owner.sessionId, name: 'Nora Z.' })
    felix.archived = true
    await pass()
    expect(w.typed.filter((t) => t.to === 'spawner-s')).toHaveLength(1)
    expect(toLead()).toEqual([])
    expect((await endpoint('spawner-pane').list()).body.transferred).toHaveLength(1)
  })

  it('a window-lapsed ask whose owner is gone goes to the project lead; with no lead it stays with the founder', async () => {
    const felix = worker(), tom = worker(); w.panes.push(felix, tom)
    const a = handedOver(felix, 'lapsed-3', 'workspace', { paneId: 'gone-pane', sessionId: 'gone-s', name: 'Gone G.' })
    felix.archived = true
    await pass()
    expect(resolved()).toEqual([a])
    expect(toLead()).toHaveLength(1)
    const b = handedOver(tom, 'lapsed-4', 'workspace', { paneId: 'gone-pane', sessionId: 'gone-s', name: 'Gone G.' })
    tom.archived = true
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(resolved()).not.toContain(b)
  })

  it('r2: a plain question its lead held when the asking pane CLOSED (the coordinator passed it up unsent) goes back to that lead to hold', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = toast.pushToast({ severity: 'warn', title: `${felix.title} asked a question`, detail: 'A or B? · its pane closed before Ada Z. answered', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: felix.sessionId, paneId: felix.paneId, humanRequest: { basis: 'founder-route', reason: 'A or B?' },
        questionCoordinator: { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.', via: 'project-lead', stage: 'handed-to-human', handedBy: 'workspace' } } as any })!
    w.panes = [LEAD]
    toast.sweepStaleCards()
    await pass()
    expect(resolved()).toEqual([key])
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([expect.objectContaining({ kind: 'question', askerState: 'closed' })])
  })

  it('the lead goes away while holding it: the founder gets the same ask back, journalled', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    w.events.length = 0
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    const back = shown()
    expect(back).toHaveLength(1)
    expect(back[0].agentNotice).toMatchObject({ sessionId: felix.sessionId, humanRequest: { basis: 'explicit-escalation', reason: 'Write to Vanja?' } })
    expect(back[0].detail).toContain('Ada Z., who held it, is no longer open')
    expect(journal(/is the founder's again: Ada Z\., who held it, is no longer open/)).toBe(true)
    await pass()
    expect(shown(), 'given back once').toHaveLength(1)
  })
})

describe('389 · judge cards from an archived agent', () => {
  const card = (p: Pane, id: string): Card => ({ id, state: 'pending', title: 'Export menu', question: 'Approve the new export menu?', provenance: { paneId: p.paneId, sessionId: p.sessionId, agentName: p.title, projectId: 'birdbite' } })
  it('713: a decision card never goes to a lead: it stays on his Needs you after its asker is archived', async () => {
    const felix = worker({ archived: true }); w.panes.push(felix)
    w.cards.set('c1', card(felix, 'c1'))
    await pass(); await pass()
    expect(w.cards.get('c1')!.heldBy).toBeUndefined()
    expect(toLead()).toEqual([])
    expect(journal(/c1 from .* stays with the founder: a decision card is yours/)).toBe(true)
  })
})

describe('389 · start-up', () => {
  it('asks leads held before the restart are theirs again; a held one whose lead is gone returns to the founder', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    const id = heldId()
    const records = [...w.inbox]
    core?.__resetArchivedAsksForTest() // the process restarted: memory is empty, the inbox is not
    w.inbox.length = 0; w.inbox.push(...records)
    expect(await core?.recoverHeldAsks(host!.liveArchivedAsksHost)).toBe(1)
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([expect.objectContaining({ id, question: 'Write to Vanja?' })])
    expect(journal(/start-up: 1 ask held by leads restored/)).toBe(true)
    w.events.length = 0
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(shown()).toHaveLength(1)
  })

  it('a closed record is not restored', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    await endpoint('lead-pane').answer(heldId(), 'done')
    const records = [...w.inbox]
    core?.__resetArchivedAsksForTest()
    w.inbox.length = 0; w.inbox.push(...records)
    expect(await core?.recoverHeldAsks(host!.liveArchivedAsksHost)).toBe(0)
  })
})

/** The process restarted: memory is empty (held asks, and every toast the founder had), the inbox is not. */
function restart() {
  const records = [...w.inbox]
  core?.__resetArchivedAsksForTest()
  for (const a of (toast as any).founderAsks?.() ?? []) toast.resolveAttentionNotice(a.key)
  w.inbox.length = 0; w.inbox.push(...records)
  w.events.length = 0; w.typed.length = 0
}
/** r2 exports, absent on r1: a missing one reads as a wrong value, so a case fails on what happened, not on a TypeError. */
const unwritten = () => core?.unwrittenCount?.() ?? -1
const marks = (mark: string) => w.inbox.filter((x) => new RegExp(`^needs-you-held:held-[0-9a-f]+:[^:]+:${mark}$`).test(x.requestKey))

describe('389 r2 · delivery: a returned handle is not a delivery (review fix 3, 4)', () => {
  it('a line refused at once (an already-rejected handle: the lead\'s inbox is full) keeps the ask with the founder; when delivery recovers the SAME ask transfers', async () => {
    const felix = worker(); w.panes.push(felix)
    const key = escalate(felix, 'Choose the storage class?')
    felix.archived = true
    w.deliveryRefused = 'pane inbox full'
    await pass(); await pass()
    expect(resolved(), 'failed delivery leaves the founder\'s ask open').toEqual([])
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect(journal(/stays with the founder: Ada Z\. could not be told \(pane inbox full\)/)).toBe(true)
    expect(marks('withdrawn').length, 'each failed attempt is withdrawn under its own key').toBeGreaterThanOrEqual(1)
    // The inbox keeps every attempt's record (immutable keys): the retry is a new attempt, not a rewrite.
    w.deliveryRefused = ''
    await pass()
    expect(resolved()).toEqual([key])
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    // Across a restart the withdrawn attempts do not end the one that was handed.
    restart()
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
  })

  it('a line accepted and dropped later (the lead\'s terminal was replaced) brings the ask back to the founder, recorded; the app quitting does not', async () => {
    const felix = worker(), mila = worker(); w.panes.push(felix, mila)
    w.holdDelivery = true
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    w.events.length = 0
    w.late.shift()!(new Error("the pane's terminal closed or was replaced before delivery; resend it if still needed"))
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(shown()[0].detail).toContain('Ada Z. could not be told')
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    await vi.waitFor(() => expect(marks('returned')).toHaveLength(1))
    // It came back from a lead: it is his, and is not handed over again.
    await pass()
    expect(resolved()).toEqual([])
    // Quit: the record stays the lead's (restored at the next start), nothing is pushed at the founder on the way down.
    escalate(mila, 'Keep the old index?')
    mila.archived = true
    await pass()
    w.events.length = 0
    w.late.shift()!(new Error('the app quit before this message could be delivered; resend it'))
    await new Promise((r) => setTimeout(r, 5))
    expect(shown()).toEqual([])
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
  })
})

describe('389 r2 · a terminal state is recorded before it is acknowledged (review fix 5)', () => {
  it('the closure cannot be written: the lead is told so (503), the ask is still its own, nothing is typed; closing again succeeds and survives a restart', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Retry the import?')
    felix.archived = true
    await pass()
    const id = heldId()
    w.writeDown = /:closed$/
    const failed = await endpoint('lead-pane').answer(id, 'Retried it')
    expect(failed.status).toBe(503)
    expect(failed.body.error).toMatch(/could not be recorded.*still yours/)
    expect(w.typed.filter((t) => t.to === felix.sessionId)).toEqual([])
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    restart()
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred, 'not acknowledged, so not lost: still the lead\'s after a restart').toHaveLength(1)
    w.writeDown = null
    expect((await endpoint('lead-pane').answer(id, 'Retried it')).status).toBe(200)
    restart()
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred, 'acknowledged, so closed for good').toEqual([])
    expect(shown()).toEqual([])
  })

  it('r3: a re-raise whose record cannot be written does not happen: 503, the founder is shown nothing, the lead still holds it, also after a restart; recorded, it is his across a restart', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Rebuild the March index?')
    felix.archived = true
    await pass()
    const id = heldId()
    w.writeDown = /:re-raised$/
    w.events.length = 0
    const failed = await endpoint('lead-pane').toHuman(id, 'Only you can approve a refund.')
    expect(failed.status).toBe(503)
    expect(failed.body.error).toMatch(/could not be recorded.*still yours/)
    expect(shown(), 'no ownership change without its record').toEqual([])
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    expect(journal(/NOT re-raised, its record could not be written .* still Ada Z\.'s/)).toBe(true)
    // The crash window: restart before any retry. The earlier owner (the lead) has it; nothing was acknowledged.
    restart()
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred.map((t: any) => t.id)).toEqual([id])
    expect(shown()).toEqual([])
    // Storage back: the lead re-raises again; now it is acknowledged, and a restart at once keeps it the founder's.
    w.writeDown = null
    expect((await endpoint('lead-pane').toHuman(id, 'Only you can approve a refund.')).status).toBe(200)
    expect(shown()).toHaveLength(1)
    expect(marks('re-raised')).toHaveLength(1)
    restart()
    await pass()
    expect(shown(), 'acknowledged, so his after the restart').toHaveLength(1)
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
  })

  it('r3: a failed re-raise is retried with the reason it was first given (its record key is immutable)', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Rebuild the March index?')
    felix.archived = true
    await pass()
    const id = heldId()
    w.writeDown = /:re-raised$/
    expect((await endpoint('lead-pane').toHuman(id, 'Reason one.')).status).toBe(503)
    w.writeDown = null
    expect((await endpoint('lead-pane').toHuman(id, 'Another reason.')).status).toBe(409)
    expect((await endpoint('lead-pane').toHuman(id, 'Reason one.')).status).toBe(200)
  })

  it('r3: a return (the lead went away) whose record cannot be written does not happen yet: nothing shown, still the lead\'s record across a restart; it happens when the record can be written', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    w.writeDown = /:returned$/
    w.events.length = 0
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass(); await pass()
    expect(shown()).toEqual([])
    expect(journal(/NOT returned, its record could not be written/)).toBe(true)
    restart()
    await pass()
    expect(shown(), 'restart before the retry: still not shown, and not lost (the lead\'s record stands)').toEqual([])
    expect(w.inbox.filter((x) => /^needs-you-held:held-[0-9a-f]+:[^:]+$/.test(x.requestKey))).toHaveLength(1)
    w.writeDown = null
    await pass()
    expect(shown()).toHaveLength(1)
    expect(shown()[0].detail).toContain('is no longer open')
    expect(marks('returned')).toHaveLength(1)
    restart()
    await pass()
    expect(shown(), 'recorded: his after a restart').toHaveLength(1)
  })

  it('r3: records whose loss is safe are kept and retried: a "settled" that cannot be written leaves the ask his after a restart (shown again), never a lead\'s', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    w.events.length = 0
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    w.writeDown = /:settled$/
    toast.resolveAttentionNotice(shown()[0].attentionKey as string)
    await vi.waitFor(() => expect(unwritten()).toBe(1))
    restart()
    w.writeDown = null
    w.panes = [LEAD, felix]
    await pass()
    expect(shown(), 'the settle was lost with the process: he has it again').toHaveLength(1)
    expect(toLead()).toEqual([])
  })
})

describe('389 r2 · start-up recovery retries (review fix 6)', () => {
  it('the inbox cannot be read at start: nothing moves and it says so; the next pass restores the held ask', async () => {
    const felix = worker(), mila = worker(); w.panes.push(felix, mila)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    const id = heldId()
    restart()
    w.readDown = true
    expect(await core!.recoverHeldAsks(host!.liveArchivedAsksHost)).toBe(0)
    expect((core?.heldAsksRecovered?.() ?? null)).toBe(false)
    // Unrestored: no hand-over is made (an ask already held would be handed twice).
    const waiting = escalate(mila, 'Keep the old index?')
    mila.archived = true
    await host!.archivedAsksPass('start-up pass')
    expect(resolved()).toEqual([])
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect(journal(/held asks not restored yet: the inbox is unavailable \(inbox unreadable\); retried at the next pass/)).toBe(true)
    expect(journal(/start-up pass: nothing moved, the held asks could not be restored yet/)).toBe(true)
    w.readDown = false
    await pass()
    expect((core?.heldAsksRecovered?.() ?? null)).toBe(true)
    expect((await endpoint('lead-pane').list()).body.transferred.map((t: any) => t.id)).toContain(id)
    expect(resolved()).toEqual([waiting])
  })
})

describe('389 r2 · an ask that came back to the founder is his across restarts (review fix 7)', () => {
  it('returned (its lead went away): shown again after each of two restarts, once each, never handed back; his settling it ends it', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(marks('returned')).toHaveLength(1)
    for (const round of [1, 2]) {
      restart()
      w.panes = round === 1 ? [felix] : [LEAD, felix] // the second time a lead is open again: still not handed back
      await pass()
      expect(shown(), `restart ${round}: the founder has it again`).toHaveLength(1)
      expect(shown()[0].agentNotice).toMatchObject({ sessionId: felix.sessionId, humanRequest: { reason: 'Write to Vanja?' } })
      await pass(); await pass()
      expect(shown(), `restart ${round}: once, not at every pass`).toHaveLength(1)
      expect(resolved()).toEqual([])
      expect(toLead()).toEqual([])
      expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    }
    // He answers it (any way his card closes): settled for good.
    const his = shown()[0].attentionKey as string
    toast.resolveAttentionNotice(his)
    await vi.waitFor(() => expect(marks('settled')).toHaveLength(1))
    expect(journal(/settled by the founder/)).toBe(true)
    restart()
    await pass()
    expect(shown()).toEqual([])
    expect((core?.founderOwnedIds?.() ?? null)).toEqual([])
  })

  it('N1: the founder\'s Discard on an ask that came back to him settles it: nothing typed to anyone, and no restart shows it again', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja again?')
    felix.archived = true
    await pass()
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(marks('returned')).toHaveLength(1)
    restart()
    w.panes = [felix]
    await pass()
    expect(shown()).toHaveLength(1)
    const his = shown()[0].attentionKey as string
    const typedBefore = w.typed.length
    const { runToastAction } = await import('./toast-actions')
    const { needsYouDiscardAction } = await import('../../shared/needs-you-class')
    expect(await runToastAction(needsYouDiscardAction(his), shown()[0].id)).toEqual({ ok: true })
    expect(resolved()).toEqual([his])
    // r2: acknowledged means recorded: no waiting for a write that may never land.
    expect(marks('settled')).toHaveLength(1)
    expect(journal(/closed: discarded by the founder/)).toBe(true)
    expect(w.typed.length).toBe(typedBefore)
    for (const _round of [1, 2]) {
      restart()
      w.panes = [LEAD, felix]
      await pass(); await pass()
      expect(shown()).toEqual([])
      expect(toLead()).toEqual([])
      expect((core?.founderOwnedIds?.() ?? null)).toEqual([])
    }
  })

  it('N1 r2: a Discard whose settlement cannot be written is NOT acknowledged: the item stays open, says why, and is back after a restart; once it can be written it is gone for good', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja a third time?')
    felix.archived = true
    await pass()
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(marks('returned')).toHaveLength(1)
    restart()
    w.panes = [felix]
    await pass()
    const { runToastAction } = await import('./toast-actions')
    const { needsYouDiscardAction } = await import('../../shared/needs-you-class')
    const card = shown()[0]
    w.writeDown = /:settled$/
    expect(await runToastAction(needsYouDiscardAction(card.attentionKey), card.id)).toEqual({ ok: false, reason: 'it could not be recorded as closed, so it is still open: try again' })
    expect(resolved()).toEqual([])
    expect(marks('settled')).toEqual([])
    expect(journal(/NOT settled, its record could not be written/)).toBe(true)
    expect(journal(/closed: discarded by the founder/)).toBe(false)
    // The process stops with the write still failing: he has it again, as an open item.
    restart()
    w.panes = [felix]
    await pass()
    expect(shown()).toHaveLength(1)
    const again = shown()[0]
    w.writeDown = null
    expect(await runToastAction(needsYouDiscardAction(again.attentionKey), again.id)).toEqual({ ok: true })
    expect(resolved()).toEqual([again.attentionKey])
    // Acknowledged means recorded: the record is there the moment the click answers.
    expect(marks('settled')).toHaveLength(1)
    restart()
    w.panes = [felix]
    await pass(); await pass()
    expect(shown()).toEqual([])
    expect((core?.founderOwnedIds?.() ?? null)).toEqual([])
  })

  it('re-raised by its lead: after a restart it is the lead\'s ask again, with its reason; with the lead gone it is still shown, saying who re-raised it', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Rebuild the March index?')
    felix.archived = true
    await pass()
    expect((await endpoint('lead-pane').toHuman(heldId(), 'Only you can approve a refund.')).status).toBe(200)
    restart()
    await pass()
    expect(shown()).toHaveLength(1)
    expect(shown()[0].agentNotice).toMatchObject({ paneId: 'lead-pane' })
    expect(shown()[0].detail).toContain(`${felix.title} asked before it was archived: "Rebuild the March index?". Only you can approve a refund.`)
    restart()
    w.panes = [felix]
    await pass(); await pass()
    expect(shown()).toHaveLength(1)
    expect(shown()[0].detail).toContain('re-raised by Ada Z.: Only you can approve a refund.')
    expect(resolved()).toEqual([])
  })

  it('moving to a lead is not "settled": only the founder\'s own act is', async () => {
    const felix = worker(); w.panes.push(felix)
    escalate(felix, 'Write to Vanja?')
    felix.archived = true
    await pass()
    await new Promise((r) => setTimeout(r, 5))
    expect(marks('settled')).toEqual([])
  })
})

/**
 * Review fix 2: the Needs-you rows that are not toasts or judge cards. The real obligation ledger and the real lane
 * service (memory store), the real source adapters, and the renderer's own row and count rules over what they hold.
 */
const sources = await optional<typeof import('./archived-asks-sources')>('archived-asks-sources')
const { ObligationLedger } = await import('./agent-graph/review-return/obligations')
const { LaneService } = await import('./lanes/service')
const { MemoryLaneStore } = await import('./lanes/store')
const { buildStatusBoard } = await import('./lanes/board')
// The renderer's own Needs-you rules for these two sources, restated (a main test cannot import renderer modules):
// `obligationNeedsYou` (home-work-model.ts) and `laneNeedsYou` (home/lane-rows.ts). The renderer test
// views/home/ask-held.389.test.ts checks the real rows and the real count over the same record shapes.
const obligationNeedsYou = (r: { state: string; blocker?: { resolver: unknown } }) => (r.state === 'active' || r.state === 'paused') && r.blocker?.resolver === 'human'
const laneNeedsYou = (l: { state: string; ask?: { heldBy?: unknown } | null }) => l.state === 'escalated' && !l.ask?.heldBy

describe('389 r2 · a human-blocked assignment whose worker is gone (review fix 2)', () => {
  const person = (p: Pane) => ({ paneId: p.paneId, ptyId: p.sessionId, provider: 'claude' as const, providerSessionId: `${p.paneId}-conversation` })
  // As the shipped host reports: a gone PTY is dead; a live one has no native wake, so the ledger asks the human.
  const probe = (o: { paneId: string }) => w.panes.some((p) => p.paneId === o.paneId)
    ? { state: 'unavailable' as const, wakeAckProven: false, reason: 'Native wake adapter not enabled/accepted; durable monitoring is active' }
    : { state: 'dead' as const, wakeAckProven: false, reason: 'Recorded worker PTY no longer exists' }
  async function blocked(run: (x: { ledger: InstanceType<typeof ObligationLedger>; felix: Pane; needsYou: () => any[]; count: () => number; row: () => any }) => Promise<void>) {
    const dir = mkdtempSync(join(tmpdir(), 'hw-389-obligation-'))
    try {
      const felix = worker(), producer = worker()
      const ledger = new ObligationLedger(join(dir, 'obligations.json'))
      ledger.register(person(LEAD), { id: `review-${felix.paneId}`, lead: person(LEAD), producer: person(producer), reviewer: person(felix), parentRunId: 'scheduled-report', parentNodeId: 'report', candidate: 'sha-1', attempt: '1', ackTimeoutMs: 1000, checkpointTimeoutMs: 5000 })
      ledger.tick(probe) // the agent's pane is not open: "Worker stopped", resolver human
      if (sources) host!.setAskSources([sources.obligationAskSource(() => ledger, host!.askerNameOf)])
      await run({ ledger, felix, needsYou: () => ledger.view().filter(obligationNeedsYou), row: () => ledger.view()[0], count: () => ledger.view().filter(obligationNeedsYou).length })
    } finally { rmSync(dir, { recursive: true }) }
  }

  it('leaves the founder\'s Needs you (row and count together) for the assignment\'s lead, durably: the ledger names the holder and keeps it across ticks', () => blocked(async ({ ledger, needsYou, count, row }) => {
    expect(needsYou()).toHaveLength(1)
    expect(count()).toBe(1)
    await pass()
    expect(needsYou(), 'the row left Needs you').toEqual([])
    expect(count(), 'and the chip counts what the list shows').toBe(0)
    expect(row().blocker!.ask!.heldBy).toEqual({ paneId: 'lead-pane', name: 'Ada Z.' })
    expect(ledger.view()[0].blocker).toMatchObject({ reason: 'Worker stopped', resolver: { paneId: 'lead-pane' }, ask: { heldBy: { paneId: 'lead-pane', name: 'Ada Z.' } } })
    expect(toLead()).toHaveLength(1)
    expect(toLead()[0].text).toContain('has finished (its pane is closed) with an open blocked assignment for the founder')
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([expect.objectContaining({ id: heldId(), kind: 'obligation', question: expect.stringContaining('Worker stopped (review of sha-1, attempt 1)') })])
    ledger.tick(probe); ledger.tick(probe)
    await pass()
    expect(ledger.view()[0].blocker!.ask!.heldBy, 'the watchdog tick does not hand it back to the human').toBeDefined()
    expect(count()).toBe(0)
    expect(toLead(), 'handed once').toHaveLength(1)
  }))

  it('the lead re-raises: the human resolves it again, with the reason on its row; it is not handed over a second time', () => blocked(async ({ ledger, needsYou, count }) => {
    await pass()
    expect((await endpoint('lead-pane').toHuman(heldId(), 'Only you know which reviewer to bring in.')).status).toBe(200)
    expect(ledger.view()[0].blocker).toMatchObject({ resolver: 'human', ask: { sentUp: 're-raised by Ada Z.: Only you know which reviewer to bring in.' } })
    expect(needsYou()).toHaveLength(1)
    expect(count()).toBe(1)
    ledger.tick(probe)
    await pass(); await pass()
    expect(count(), 'it stays his').toBe(1)
    expect(toLead()).toHaveLength(1)
    expect(journal(/stays with the founder: its lead sent it to him/)).toBe(true)
  }))

  it('the lead closes it: it stays out of the founder\'s Needs you, across a restart, and is not taken for a lost hold', () => blocked(async ({ ledger, count }) => {
    await pass()
    expect((await endpoint('lead-pane').answer(heldId(), 'Reassigned the review to Mila.')).status).toBe(200)
    expect(ledger.view()[0].blocker!.ask).toMatchObject({ heldBy: { paneId: 'lead-pane' }, closed: true })
    restart()
    await pass(); await pass()
    expect(count()).toBe(0)
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect(ledger.view()[0].blocker!.resolver).not.toBe('human')
  }))

  it('held across a restart; the lead goes away: the human has it again; no lead at all: it never leaves him', () => blocked(async ({ ledger, count }) => {
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(count(), 'no open lead: stays with the founder').toBe(1)
    w.panes.push(LEAD)
    await pass()
    expect(count()).toBe(0)
    restart()
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    expect(count()).toBe(0)
    w.panes = w.panes.filter((p) => p !== LEAD)
    await pass()
    expect(count()).toBe(1)
    expect(ledger.view()[0].blocker).toMatchObject({ resolver: 'human', ask: { sentUp: 'Ada Z., who held it, is no longer open' } })
  }))

  it('the assignment is no longer blocked (the lead recovered it): the hold closes by itself; a hold whose record was lost returns to the human', () => blocked(async ({ ledger, felix, count }) => {
    await pass()
    ledger.manualRecovery(`review-${felix.paneId}`, ledger.view()[0].obligationId, 'Reviewer replaced by hand')
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect(journal(/closed: its blocked assignment is no longer open/)).toBe(true)
    // Blocked again, handed again, then the inbox record is lost: never hidden for good.
    await new Promise((r) => setTimeout(r, 1100))
    ledger.tick(probe)
    await pass()
    expect(count()).toBe(0)
    core!.__resetArchivedAsksForTest(); w.inbox.length = 0
    await pass()
    expect(count()).toBe(1)
    expect(journal(/was marked held but no lead holds it: it is the founder's again/)).toBe(true)
  }))
})

describe('389 r2 · an escalated lane whose owner is gone (review fix 2)', () => {
  function lane(felix: Pane, id = '401/report', required = ['the totals are still wrong']) {
    const store = new MemoryLaneStore(), sent: any[] = []
    const svc = new LaneService({ store, now: () => Date.now(), changed: (r: any) => sent.push(r), log: { info: () => {}, warn: () => {} }, inbox: () => {}, board: async () => {},
      pane: (paneId: string) => { const p = w.panes.find((x) => x.paneId === paneId); return p ? { paneId, sessionId: p.sessionId, name: p.title, projectId: 'birdbite', lastOutputAt: null } : null } } as any)
    store.put({ id, project: 'birdbite', release: null, title: 'Choose repair direction', owner: { paneId: felix.paneId, sessionId: felix.sessionId, name: felix.title },
      reviewer: { paneId: 'rev-pane', sessionId: null, name: 'Rev R.' }, integrator: null, lead: { paneId: 'lead-pane', sessionId: 'lead-s', name: 'Ada Z.' }, base: '/x', baseSha: null, brief: 'tmp/brief.md',
      state: 'escalated', round: 3, maxRounds: 3, artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null, stalled: null, required,
      events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: 1, updatedAt: 1, stateSince: 1 } as any)
    if (sources) host!.setAskSources([sources.laneAskSource(() => svc, host!.askerNameOf)])
    return { svc, sent, get: () => svc.get(id)!, needsYou: () => svc.list().filter(laneNeedsYou), count: () => svc.list().filter(laneNeedsYou).length }
  }


  it('713 independent: a payment decision in the second required line stays with the founder', async () => {
    const f=worker(); w.panes.push(f)
    const l=lane(f,'401/report',['the totals are still wrong','Pay the 49 EUR invoice for the hosting plan?'])
    const key=escalate(f,'Required: the totals are still wrong · Pay the 49 EUR invoice for the hosting plan?', 'lane:401/report:escalated')
    w.panes=[LEAD]
    await pass()
    expect([l.count(),resolved().includes(key),toLead().length]).toEqual([1,false,0])
  })
  it('713: a held lane that gains a requirement of his comes back; its lead cannot close it', async () => {
    const felix = worker()
    const l = lane(felix)
    await pass()
    expect(l.count()).toBe(0)
    const id = heldId()
    ;(l.svc as any).p.store.put({ ...l.get(), required: ['the totals are still wrong', 'Pay the 49 EUR invoice for the hosting plan?'] })
    expect((await endpoint('lead-pane').answer(id, 'Handled')).status).toBe(409)
    await pass()
    expect(l.count()).toBe(1)
  })

  it('row, count and the lane\'s own notice leave the founder together; the lead is told once; the lane record names the holder', async () => {
    const felix = worker(); w.panes.push(felix)
    const l = lane(felix)
    const notice = escalate(felix, 'Lane 401/report: round 3 of 3 failed', 'lane:401/report:escalated')
    await pass()
    expect(l.count(), 'its owner is open: his').toBe(1)
    w.panes = [LEAD]
    await pass()
    expect(l.needsYou()).toEqual([])
    expect(l.count()).toBe(0)
    expect(resolved(), 'the notice is the same ask: it goes with the row').toEqual([notice])
    expect(toLead(), 'one ask, one line').toHaveLength(1)
    expect(toLead()[0].text).toContain('with an open escalated lane for the founder')
    expect(toLead()[0].text).toContain('Lane 401/report "Choose repair direction" escalated after round 3 of 3: the totals are still wrong')
    expect(l.get().ask).toEqual({ heldBy: { paneId: 'lead-pane', name: 'Ada Z.' } })
    // r3: the lead's status board no longer says the held lane waits on the human.
    const board = buildStatusBoard({ lanes: l.svc.list(), lead: { paneId: 'lead-pane', name: 'Ada Z.' }, project: 'birdbite', release: null } as any)
    expect(board.decisions.filter((d) => d.kind === 'escalated')).toEqual([])
    expect(board.header?.needYou).toBe(0)
    expect(board.rows[0]).toMatchObject({ waitingOn: null, label: 'with lead' })
    expect(l.sent.at(-1), 'the renderer is told (lanes:updated)').toMatchObject({ id: '401/report', ask: { heldBy: { paneId: 'lead-pane' } } })
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([expect.objectContaining({ kind: 'lane', from: felix.title })])
  })

  it('the lead re-raises: the row is the founder\'s again with the reason, and is not handed over a second time; a restart keeps both facts', async () => {
    const felix = worker()
    const l = lane(felix)
    await pass()
    expect((await endpoint('lead-pane').toHuman(heldId(), 'Drop it or fund a fourth round: your call.')).status).toBe(200)
    expect(l.get().ask).toEqual({ sentUp: 're-raised by Ada Z.: Drop it or fund a fourth round: your call.' })
    expect(l.needsYou()).toHaveLength(1)
    expect(l.count()).toBe(1)
    restart()
    await pass(); await pass()
    expect(l.count()).toBe(1)
    expect(toLead()).toEqual([])
  })

  it('the lead closes it: out of Needs you for good (also after a restart); a held lane that is dropped closes its hold', async () => {
    const felix = worker(), mila = worker()
    const l = lane(felix)
    await pass()
    expect((await endpoint('lead-pane').answer(heldId(), 'Reassigned to Mila with a narrower brief.')).status).toBe(200)
    expect(l.get().ask).toMatchObject({ heldBy: { paneId: 'lead-pane' }, closed: true })
    restart()
    await pass(); await pass()
    expect(l.count()).toBe(0)
    const m = lane(mila, '402/export')
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toHaveLength(1)
    expect((await m.svc.drop('402/export', 'lead-pane', 'not worth a fourth round')).ok).toBe(true)
    await pass()
    expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
    expect(journal(/closed: its escalated lane is no longer open/)).toBe(true)
  })

  it('no open lead: it never leaves him; the lead goes away while holding it: his again, saying why; a hold with no record returns', async () => {
    const felix = worker()
    w.panes = []
    const l = lane(felix)
    await pass()
    expect(l.count()).toBe(1)
    w.panes = [LEAD]
    await pass()
    expect(l.count()).toBe(0)
    w.panes = []
    await pass()
    expect(l.count()).toBe(1)
    expect(l.get().ask).toEqual({ sentUp: 'Ada Z., who held it, is no longer open' })
    // A lane marked held whose inbox record is gone (lost store): the founder's again.
    ;(l.svc as any).setAsk?.('401/report', { heldBy: { paneId: 'lead-pane', name: 'Ada Z.' } })
    core!.__resetArchivedAsksForTest(); w.inbox.length = 0
    w.panes = [LEAD]
    await pass()
    expect(l.count()).toBe(1)
    expect(l.get().ask).toEqual({ sentUp: 'its lead no longer holds it' })
  })
})


it('570: startup retires persisted legacy limit asks; current stops are rebuilt by Health', async () => {
  const felix = worker(); w.panes.push(felix)
  escalate(felix, 'Usage limit reached')
  felix.archived = true
  await pass()
  w.inbox = w.inbox.map(r => {
    const p = JSON.parse(r.content)
    if (p.status === 'held') p.payload = { agentNotice: { sourceEvent: 'limit-stop', limitStop: { at: 1000, kind: 'usage' } } }
    return { ...r, content: JSON.stringify(p) }
  })
  core?.__resetArchivedAsksForTest()
  expect(await core?.recoverHeldAsks(host!.liveArchivedAsksHost)).toBe(0)
  expect((await endpoint('lead-pane').list()).body.transferred).toEqual([])
})
