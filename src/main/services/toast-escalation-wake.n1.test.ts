import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * N1 (founder, 3 Dec: "I've already responded to him btw and the notification stayed"). Through the real pushToast and
 * pane boundaries. An agent escalated, was archived (its PTY released), and woke under a NEW PTY id by a path that is
 * not Needs you's Open (a budget wake, a click on the pane, a message, a restart). The founder typed his answer in the
 * pane; the item stayed for good, because its entry sat under the dead PTY id and only Open moved it.
 * The ask belongs to the PANE: whichever PTY the pane has now, his typing there after the ask closes it at that
 * pane's next boundary.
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
const { pushToast, sweepStaleCards, resolvePaneQuestion } = toast

let ASKER: Pane, OTHER: Pane, t = 0
const resolved = () => sent.filter(p => p.resolvedAttentionKey).map(p => p.resolvedAttentionKey as string)
const escalate = (pane: Pane, incidentId: string, ask: string) => pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: pane.sessionId, paneId: pane.paneId, incidentId, needsYou: { ask: 'escalation', need: 'payment' }, humanRequest: { basis: 'explicit-escalation', reason: ask } } as any })!
const id = (s: string) => `${s}-${t}`
const later = () => Date.now() + 60_000
/** Archived (PTY released), then woken under a new PTY id. Nothing calls rebindEscalations: this is not Open. */
const sleepAndWake = (pane: Pane): Pane => {
  w.panes = w.panes.map(p => p === pane ? { ...pane, archived: true } : p)
  sweepStaleCards()
  const woken = { ...pane, sessionId: `${pane.sessionId}-woken` }
  w.panes = w.panes.map(p => p.paneId === pane.paneId ? woken : p)
  return woken
}

beforeEach(() => {
  t++
  ASKER = { paneId: `builder-${t}`, sessionId: `builder-s-${t}`, title: 'Rig Builder' }
  OTHER = { paneId: `other-${t}`, sessionId: `other-s-${t}`, title: 'Rig Other' }
  w.panes = [ASKER, OTHER]; w.typed = {}; w.submitted = {}; w.queued = []; w.learned = []; sent.length = 0; lines.length = 0
})

describe('N1 · an escalation follows its pane across a sleep and wake', () => {
  it('escalate, archive, wake under a new PTY id, the founder types in the pane: it closes at that pane\'s next boundary', () => {
    const key = escalate(ASKER, id('credits'), 'The shared credits ran out: top up?')
    const woken = sleepAndWake(ASKER)
    sent.length = 0
    w.typed[woken.sessionId] = later()
    resolvePaneQuestion(woken.sessionId, 'tool')
    expect(resolved()).toEqual([key])
    expect(lines.some(l => l.includes(`[escalate] ${id('credits')} closed: you typed in that pane after it was raised`))).toBe(true)
    expect(toast.escalationOpen(id('credits'))).toBe(false)
  })

  it('raised twice (the same incident again) before the sleep: still one item, still closed by his typing after the wake', () => {
    const key = escalate(ASKER, id('credits'), 'The shared credits ran out: top up?')
    expect(escalate(ASKER, id('credits'), 'The shared credits ran out: top up?')).toBe(key)
    const woken = sleepAndWake(ASKER)
    sent.length = 0
    w.typed[woken.sessionId] = later()
    resolvePaneQuestion(woken.sessionId, 'turn-end')
    expect(resolved()).toEqual([key])
  })

  it('woken and working, but he has typed nothing there: the ask stays', () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    const woken = sleepAndWake(ASKER)
    sent.length = 0
    resolvePaneQuestion(woken.sessionId, 'tool')
    resolvePaneQuestion(woken.sessionId, 'turn-end')
    expect(resolved()).toEqual([])
    expect(toast.escalationOpen(id('credits'))).toBe(true)
    // …and typing from BEFORE the ask under the new PTY (none possible) or in another pane closes nothing.
    w.typed[OTHER.sessionId] = later()
    resolvePaneQuestion(OTHER.sessionId, 'turn-end')
    expect(resolved()).not.toContain(key)
  })

  it('a late boundary from the dead PTY acts on nothing: only the pane\'s current terminal is evidence', () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    sleepAndWake(ASKER)
    sent.length = 0
    w.typed[ASKER.sessionId] = later()
    resolvePaneQuestion(ASKER.sessionId, 'turn-end')
    expect(resolved()).not.toContain(key)
  })

  it('the woken asker may still supersede its own earlier ask', () => {
    const old = escalate(ASKER, id('v1'), 'Top up 50?')
    const woken = sleepAndWake(ASKER)
    escalate(woken, id('v2'), 'Top up 20 (corrected)?')
    sent.length = 0
    expect(toast.supersedeEscalation(id('v1'), { ref: id('v2'), sessionId: woken.sessionId })).toMatchObject({ ok: true, reason: 'declared by its asker' })
    expect(resolved()).toEqual([old])
  })

  it('another pane cannot supersede it, awake or woken', () => {
    const key = escalate(ASKER, id('v1'), 'Top up 50?')
    sleepAndWake(ASKER)
    escalate(OTHER, id('mine'), 'Something of mine')
    sent.length = 0
    expect(toast.supersedeEscalation(id('v1'), { ref: id('mine'), sessionId: OTHER.sessionId }).ok).toBe(false)
    expect(resolved()).not.toContain(key)
  })

  it('raised while its pane could not be read (the entry sits under the PTY itself): his typing in that terminal still closes it', () => {
    w.panes = [OTHER]
    const key = escalate(ASKER, id('credits'), 'Top up?')
    w.panes = [ASKER, OTHER]
    escalate(ASKER, id('second'), 'And the second thing?')
    sent.length = 0
    w.typed[ASKER.sessionId] = later()
    resolvePaneQuestion(ASKER.sessionId, 'turn-end')
    expect(resolved()).toContain(key)
    expect(resolved()).toHaveLength(2)
  })

  it('rebindEscalations (Open on a closed asker, reopened in a pane with another id): the ask moves to that pane', () => {
    const key = escalate(ASKER, id('credits'), 'Top up?')
    const reopened: Pane = { paneId: `${ASKER.paneId}-reopened`, sessionId: `${ASKER.sessionId}-reopened`, title: ASKER.title }
    w.panes = [reopened, OTHER]
    toast.rebindEscalations(ASKER.sessionId, reopened.sessionId)
    sent.length = 0
    w.typed[reopened.sessionId] = later()
    resolvePaneQuestion(reopened.sessionId, 'turn-end')
    expect(resolved()).toEqual([key])
  })
})
