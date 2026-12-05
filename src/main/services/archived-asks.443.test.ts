import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 443 r1 (PM rule 1), on the 389 harness (copied as is): a SECRET card never leaves the founder. 389: asks from archived (or closed) agents leave the founder's Needs you and go to the agent's lead. Through the real
 * pushToast, the real hand-over service with its live host, and the real question routes; the tab store, PTYs, inbox
 * and judge store are controlled. On the 285 base the service does not exist: every case then fails on behaviour (the
 * founder's item is still his, nothing reached the lead), not on a missing export.
 */
type Pane = { paneId: string; sessionId: string; title: string; group?: string; archived?: boolean; projectId?: string; asleep?: boolean }
type Card = { id: string; state: string; audit?: Array<{ event: string }>; question: string; title: string; heldBy?: { paneId: string; name: string }; answerChannel?: string; decision?: any; provenance: { paneId: string | null; sessionId: string | null; agentName: string | null; projectId: string | null } }
const w = vi.hoisted(() => ({
  humanAt: undefined as number | undefined, panes: [] as Pane[], events: [] as any[], logs: [] as string[], typed: [] as Array<{ to: string; text: string; meta: any }>,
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
  humanKeyAt: () => w.humanAt, listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1,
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
// Absent on the 285 base: the cases below then fail on what the founder and the lead see.
// Run-time specifiers: a module that is not there must not fail the file at transform time.
const optional = <T,>(name: string): Promise<T | null> => import(/* @vite-ignore */ `./${name}`).then((m) => m as T, () => null)
const host = await optional<typeof import('./archived-asks-host')>('archived-asks-host')
const core = await optional<typeof import('./archived-asks')>('archived-asks')
const pass = async () => { await host?.archivedAsksPass() }


let n = 0
const LEAD: Pane = { paneId: 'lead-pane', sessionId: 'lead-s', title: 'Ada Z.', group: 'Lead' }
function worker(over: Partial<Pane> = {}): Pane { n++; return { paneId: `w${n}-pane`, sessionId: `w${n}-s`, title: `Felix U${n}.`, group: 'Ops', ...over } }
/** 713: only a LEAD-OWNED ask is handed over: one a lead held first and let lapse (that owner's pane is not open here, so the project's lead takes it). */
const LEAD_HELD = { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' }
function escalate(p: Pane, ask: string, incidentId = `inc-${p.paneId}`) {
  return toast.pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0, source: { domainId: p.projectId ?? 'birdbite', tabId: `${p.paneId}-tab` },
    agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: p.sessionId, incidentId, needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: ask }, questionCoordinator: LEAD_HELD } as any })!
}
const resolved = () => w.events.filter((e) => e.resolvedAttentionKey).map((e) => e.resolvedAttentionKey as string)
const toLead = () => w.typed.filter((t) => t.to === LEAD.sessionId)
const journal = (re: RegExp) => w.logs.some((l) => re.test(l))

beforeEach(() => {
  // Each case starts with an empty Needs you (asks an earlier case left open are closed).
  for (const a of (toast as any).founderAsks?.() ?? []) toast.resolveAttentionNotice(a.key)
  LEAD.archived = false; w.humanAt = undefined
  w.panes = [LEAD]; w.events.length = 0; w.logs.length = 0; w.typed.length = 0; w.inbox.length = 0; w.inboxDown = false; w.typeDown = false
  w.direct = {}; w.cards.clear(); w.renotified.length = 0
  w.writeDown = null; w.readDown = false; w.deliveryRefused = ''; w.late.length = 0; w.holdDelivery = false
  host?.setAskSources?.([])
  core?.__resetArchivedAsksForTest()
})

/** As `secrets/host.ts` raiseSecretCard pushes it (the 433 contract: its Enter action and its title). */
function secretCard(p: Pane, requestId: string, name = 'META_ADS_TOKEN') {
  return toast.pushToast({ severity: 'warn', title: `Secret for ${name} · Roboshop`, detail: `${p.title}: post the ads report`, ttlMs: 0, source: { domainId: p.projectId ?? 'birdbite' },
    actions: [{ label: 'Enter secret…', action: `secrets:enter:${requestId}`, accent: true }, { label: 'Decline', action: `secrets:decline:${requestId}` }],
    agentNotice: { kind: 'question', incidentId: `secret:${requestId}`, paneId: p.paneId, sessionId: p.sessionId, sourceEvent: 'secrets-request', needsYou: { ask: 'escalation', need: 'secret' },
      humanRequest: { basis: 'explicit-escalation', reason: `${p.title} asks for the secret ${name}`, context: 'post the ads report' } } as any })!
}

describe('443 r1 · a secret card is the founder\'s alone (the 17 Oct META_ADS_TOKEN repro)', () => {
  it('its asker archived: the card stays on his Needs you, nothing reaches the lead; an ordinary escalation from the same agent still goes', async () => {
    const asker = worker(); w.panes.push(asker)
    const card = secretCard(asker, '566033d3-67f3-49db-bcb5-1747a53c4684')
    const other = escalate(asker, 'Which ad account?')
    const told: string[] = []
    const stop = toast.onAttentionResolved((k) => told.push(k))
    asker.archived = true
    await pass()
    stop()
    expect(told, 'toast.onAttentionResolved hears every retirement (a hand-over included)').toEqual([other])
    expect(resolved(), 'the secret card is not retired').not.toContain(card)
    expect(resolved(), 'the harness still moves an ordinary ask').toContain(other)
    expect(toLead().some((t) => /META_ADS_TOKEN/.test(t.text)), 'nothing about the secret reaches the lead').toBe(false)
    expect(w.inbox.some((r) => /META_ADS_TOKEN/.test(r.content))).toBe(false)
    expect((toast as any).founderAsks().map((a: any) => a.key)).toContain(card)
    expect(journal(/secret:566033d3.* stays with the founder: only the founder can answer it \(a secret\)/)).toBe(true)
    await pass()
    expect(resolved()).not.toContain(card)
  })

  it('its asker\'s pane closed (gone from the tab store): the card still stays', async () => {
    const asker = worker(); w.panes.push(asker)
    const card = secretCard(asker, 'd774b624-0000-4000-8000-000000000000', 'FB_PAGE_ACCESS_TOKEN')
    w.panes = w.panes.filter((p) => p !== asker)
    await pass()
    expect(resolved()).not.toContain(card)
    expect(toLead()).toEqual([])
  })
})

describe('443 r2 · a secret card settles only on set, decline or expiry (PM ruling 1, Hana\'s REJECT #1)', () => {
  it('the founder typing in the asker\'s pane closes an ordinary escalation there, never the secret card', () => {
    const asker = worker(); w.panes.push(asker)
    const card = secretCard(asker, '0d3c1f5e-0000-4000-8000-000000000443')
    const other = escalate(asker, 'Which ad account?')
    w.humanAt = Date.now() + 1000
    toast.resolvePaneQuestion(asker.sessionId, 'tool')
    toast.resolvePaneQuestion(asker.sessionId, 'turn-end')
    expect(resolved(), 'typing answers an ordinary escalation (the harness is live)').toContain(other)
    expect(resolved(), 'typing is not a set, decline or expiry').not.toContain(card)
    expect((toast as any).founderAsks().map((a: any) => a.key)).toContain(card)
  })

  it('its own asker declaring it superseded does not close it either', () => {
    const asker = worker(); w.panes.push(asker)
    const card = secretCard(asker, '7a9e2b10-0000-4000-8000-000000000443')
    expect(toast.supersedeEscalation('secret:7a9e2b10-0000-4000-8000-000000000443', { ref: 'inc-later', sessionId: asker.sessionId }))
      .toEqual({ ok: false, reason: 'a secret request settles only when the secret is set, declined or expires' })
    expect(resolved()).not.toContain(card)
    expect(journal(/secret:7a9e2b10.* NOT closed: .* a secret request settles only when it is set, declined or expires/)).toBe(true)
  })
})
