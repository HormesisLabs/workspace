/**
 * C1 (357), judge-card probe finding: the wired `raiseRow` through the REAL pushToast (the 689 harness). r1 sent a
 * `failure` notice with no declared need: pushToast made it a quiet `updateOnly` info update with no responder, so no
 * Needs-you item ever appeared, and `raiseRow` still answered true (the pane was then marked told). Now it is a declared
 * decision ask, counted as raised only when a window shows a NEW ask (or his attention policy placed it), and taken
 * down with the pane.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const prefs = vi.hoisted(() => ({ muteAll: false }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_c: string, p: Record<string, any>) => { sent.push(p) } } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: prefs.muteAll, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined), getNeedsYouLearnedSync: () => [], addNeedsYouLearned: vi.fn(async () => undefined),
}))
const lead = vi.hoisted(() => ({ state: 'live' as 'live' | 'archived' | 'closed', stop: null as null | { kind: 'usage' | 'model' | 'login'; at: number }, unbriefed: false, held: false, items: [] as Array<{ reason: string }> }))
const LEAD = { paneId: 'lead-pane', sessionId: 'lead-s', tabId: 'orchard-tab', kind: 'claude', displayName: 'Orchard Lead', title: 'Orchard Lead', domainId: 'orchard', group: 'Lead', tabTitle: 'Orchard', lastActivityMs: 1 }
const ADA = { paneId: 'ada-pane', sessionId: 'ada-s', tabId: 'orchard-tab', kind: 'claude', displayName: 'Ada K. — Builder', title: 'Ada K. — Builder', domainId: 'orchard', group: 'Frontend', tabTitle: 'Orchard', lastActivityMs: 1 }
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => s === 'ada-s' ? { tabId: 'orchard-tab', leaf: { id: 'ada-pane', paneKind: 'claude', userTitle: ADA.title } } : null,
  findPaneById: (p: string) => p === 'ada-pane' ? { tabId: 'orchard-tab', leaf: { id: 'ada-pane', paneKind: 'claude', spawnedByPaneId: 'lead-pane' } }
    : p === 'lead-pane' && lead.state !== 'closed' ? { tabId: 'orchard-tab', leaf: { id: 'lead-pane', paneKind: 'claude', sessionId: 'lead-s', userTitle: 'Orchard Lead', ...(lead.state === 'archived' ? { archived: { at: 1 } } : {}) } } : null,
  getTabDisplayName: () => 'Orchard', getTabDomainId: () => 'orchard', listActiveAgentPanes: () => (lead.state === 'live' ? [ADA, LEAD] : [ADA]),
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  queueInput: vi.fn(), humanKeyAt: () => undefined, listSessions: () => [], setNoHookAlertListener: () => {},
  capacityStopOf: (id: string) => (id === 'lead-s' ? lead.stop : null), unbriefedSince: (id: string) => (id === 'lead-s' && lead.unbriefed ? 1 : null),
  budgetHold: (id: string) => (id === 'lead-s' && lead.held ? { since: 1 } : null), getInboxItems: (id: string) => (id === 'lead-s' ? lead.items : []),
} }))
const ledger = vi.hoisted(() => ({ store: null as null | { list: (q: unknown) => Promise<unknown[]> } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ledger.store ?? { list: async () => [] } }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'Orchard' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))

const { founderAsks } = await import('./toast')
const { noteToastListener } = await import('./toast-listener')
const { neverBriefedHost } = await import('./never-briefed-wiring')
const { neverBriefedRow } = await import('./never-briefed')
const { describeSlotHolds } = await import('./slot-holds')
const { ptyManager } = await import('./pty-manager')
const { DraftInbox, HOOK_REASON } = await import('./draft-inbox')
const { mkdtempSync, rmSync } = await import('node:fs')
const { tmpdir } = await import('node:os')
const { join } = await import('node:path')

const page = { isDestroyed: () => false, on: () => page, once: () => page }
const ports = () => (neverBriefedHost(() => undefined) as unknown as { ports: Record<string, (...a: any[]) => any> }).ports
const now = Date.UTC(2026, 11, 3, 9, 12)
const about = (run: number) => ({ paneId: ADA.paneId, tabId: ADA.tabId, name: ADA.displayName, upMs: now - run })
const raise = (run: number) => ports().raiseRow({ ...about(run), sessionId: ADA.sessionId, run }, neverBriefedRow(about(run), 'Orchard Lead', 'limit'))
const LEAD_SPAWNER = { sessionId: 'lead-s', paneId: 'lead-pane', name: 'Orchard Lead', reach: 'wake' as const }
const asks = () => founderAsks().filter((a) => a.payload.agentNotice?.sourceEvent === 'never-briefed')

beforeEach(() => { sent.length = 0; prefs.muteAll = false; noteToastListener(page as never, true); Object.assign(lead, { state: 'live', stop: null, unbriefed: false, held: false, items: [] }) })

describe('C1 r2 (founder, card 802123df: "Orchard lead should be awakened"): the wired spawner port', () => {
  it('an awake, asleep or archived lead is woken and told by its own PTY id; one at a limit, a sign-in, unbriefed or closed is not', () => {
    const spawner = (paneId: string) => ports().spawner(paneId)
    // Awake or asleep in place: listed with its PTY; queueInput's wakeSuspended wakes an asleep one.
    expect(spawner('lead-pane')).toEqual({ sessionId: 'lead-s', paneId: 'lead-pane', name: 'Orchard Lead', reach: 'wake', slotQueued: false, resumeFailed: false })
    // Archived: not listed; queueInput's archivedWaker (tab-store wakeArchivedSession) wakes it by its last PTY id.
    lead.state = 'archived'
    expect(spawner('lead-pane')).toEqual({ sessionId: 'lead-s', paneId: 'lead-pane', name: 'Orchard Lead', reach: 'wake', slotQueued: false, resumeFailed: false })
    lead.state = 'live'
    lead.stop = { kind: 'usage', at: 1 }
    expect(spawner('lead-pane')?.reach).toBe('limit')
    lead.stop = { kind: 'login', at: 1 }
    expect(spawner('lead-pane')?.reach).toBe('sign-in')
    lead.stop = null
    lead.unbriefed = true
    expect(spawner('lead-pane')?.reach).toBe('unbriefed')
    lead.state = 'closed'
    expect(spawner('lead-pane')).toBeNull()
  })
})

describe('C1: the human\'s row is a real Needs-you ask', () => {
  it('raised once as a new decision ask the founder holds, named by the card; taken down with the pane', () => {
    const run = now - 12 * 60_000
    expect(raise(run)).toBe(true)
    expect(asks()).toHaveLength(1)
    const p = asks()[0].payload as Record<string, any>
    expect(p).toMatchObject({
      // One plain sentence, as 689's item (`agent-notice-presentation.ts`).
      title: 'Ada K. — Builder has had no brief for 12 min',
      detail: 'It was started by Orchard Lead, which is stopped at its usage limit, so it cannot be told. It no longer holds a live-agent slot. Open it and give it its task, or close it.',
      intendedResponder: { kind: 'human', basis: 'explicit-escalation' }, attention: { class: 'escalation' }, quiet: false,
    })
    expect(p.updateOnly).toBeFalsy()
    expect(p.agentNotice).toMatchObject({ incidentId: `never-briefed:ada-pane:${run}`, needsYou: { ask: 'escalation', need: 'decision' } })
    ports().resolveRow(ADA.paneId, run)
    expect(asks()).toHaveLength(0)
  })

  it('muted: not raised (the host tries again next sweep); unmuted: raised', () => {
    const run = now - 15 * 60_000
    prefs.muteAll = true
    expect(raise(run)).toBe(false)
    expect(asks()).toHaveLength(0)
    prefs.muteAll = false
    expect(raise(run)).toBe(true)
    expect(asks()).toHaveLength(1)
    ports().resolveRow(ADA.paneId, run)
    expect(asks()).toHaveLength(0)
  })
})

describe('C1: the queued panel\'s line is true whoever was told', () => {
  it('a never-briefed pane is listed as stopped, holding no slot', () => {
    const holds = describeSlotHolds([
      { sessionId: 'ada-s', paneId: 'ada-pane', tabId: 'orchard-tab', projectId: 'orchard', name: 'Ada K. — Builder', group: null, state: 'idle', visible: false, suspended: false, idleMs: 12 * 60_000, unbriefedSince: Date.UTC(2026, 11, 3, 9, 10) },
    ], new Map(), { budget: 3, idleSuspendMinutes: 30, queued: 1, now })
    expect(holds.held).toEqual([])
    expect(holds.stopped).toMatchObject([{ name: 'Ada K. — Builder', reason: 'stopped', why: 'never briefed: no slot since 09:10Z; open it to brief it, or close it' }])
  })
})

describe('C1 r2 (review r1): the ledger is searched whole', () => {
  it('a delivered brief behind 50 failed records still counts as addressed (the real InteractionStore)', async () => {
    const { InteractionStore } = await vi.importActual<typeof import('./agent-interactions')>('./agent-interactions')
    const dir = mkdtempSync(join(tmpdir(), 'c1-ledger-'))
    const store = new InteractionStore(join(dir, 'history.json'))
    ledger.store = store as never
    const send = async (status: 'delivered' | 'failed') => {
      const item = await store.begin({ source: { sessionId: 'lead-s', paneId: 'lead-pane', title: 'Orchard Lead' }, target: { sessionId: 'ada-s', paneId: 'ada-pane', title: 'Ada K.' }, kind: 'message', text: 'Lane 12: the brief' })
      await store.finish(item.id, status)
    }
    try {
      for (let i = 0; i < 3; i++) await send('failed')
      expect(await ports().addressed('ada-pane', ['ada-s'])).toBe(false)
      await send('delivered')
      for (let i = 0; i < 50; i++) await send('failed')
      expect(await ports().addressed('ada-pane', ['ada-s'])).toBe(true)
    } finally {
      ledger.store = null
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('C1 r2 (review r1): the spawner\'s line, through the real DraftInbox', () => {
  it('a delivery that fails after the inbox took it calls back undelivered; a delivered one does not', async () => {
    let fail = true
    const inbox = new DraftInbox({
      exists: () => true,
      quickHold: () => ({ hold: false }) as never,
      deliver: async () => { if (fail) throw new Error('agent exited before typing'); return { typed: true, submitted: true, method: 'raw' } },
    })
    vi.mocked(ptyManager.queueInput).mockImplementation(((id: string, text: string, meta: never) => inbox.submit(id, text, meta)) as never)
    try {
      let undelivered = 0, delivered = 0
      const on = { delivered: () => { delivered++ }, undelivered: () => { undelivered++ } }
      ledger.store = { begin: async () => ({ id: 'line-1' }), finish: async () => {} } as never
      await ports().tellSpawner(LEAD_SPAWNER, { paneId: 'ada-pane', text: 'the line' }, on)
      await vi.waitFor(() => expect(undelivered).toBe(1))
      expect(inbox.pending('lead-s')).toBe(0)
      fail = false
      await ports().tellSpawner(LEAD_SPAWNER, { paneId: 'ada-pane', text: 'the line again' }, on)
      await vi.waitFor(() => expect(delivered).toBe(1))
      expect(undelivered).toBe(1)
    } finally {
      inbox.dispose()
      vi.mocked(ptyManager.queueInput).mockReset()
    }
  })
})

describe('C1 r2 (Fable EVALUATION.md §3.1–3.3): the wired follow-up reads, and the ledger across a restart', () => {
  it('the spawner port reads a wake waiting for a slot, and a resume whose hook never armed', () => {
    lead.held = true
    expect(ports().spawner('lead-pane')).toMatchObject({ reach: 'wake', slotQueued: true, resumeFailed: false })
    lead.held = false
    lead.items = [{ reason: HOOK_REASON.resumeNoHook }]
    expect(ports().spawner('lead-pane')).toMatchObject({ reach: 'wake', slotQueued: false, resumeFailed: true })
  })

  it('the line is recorded in the ledger and found again after a restart, behind 50 newer messages to the lead; another pane\'s is not', async () => {
    const { InteractionStore } = await vi.importActual<typeof import('./agent-interactions')>('./agent-interactions')
    const dir = mkdtempSync(join(tmpdir(), 'c1-ledger-told-'))
    const store = new InteractionStore(join(dir, 'history.json'))
    ledger.store = store as never
    const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }) as never, deliver: async () => ({ typed: true, submitted: true, method: 'raw' }) })
    vi.mocked(ptyManager.queueInput).mockImplementation(((id: string, text: string, meta: never) => inbox.submit(id, text, meta)) as never)
    try {
      expect(await ports().priorLine('lead-pane', 'ada-pane')).toBe(false)
      let deliveredAt = 0
      const LINE = '[workspace] Ada K. (pane ada-pane; Builder; started 09:00Z), which you started, …'
      await ports().tellSpawner(LEAD_SPAWNER, { paneId: 'ada-pane', text: LINE }, { delivered: (at: number) => { deliveredAt = at }, undelivered: () => {} })
      await vi.waitFor(() => expect(deliveredAt).toBeGreaterThan(0))
      await vi.waitFor(async () => expect((await store.list({ target: 'lead-pane', status: 'delivered' })).length).toBe(1))
      // r3 (review r2 item 2): 50 later messages to the lead, each quoting the same line about the same pane, from
      // another sender: none hides it, none is taken for it.
      for (let i = 0; i < 50; i++) {
        const item = await store.begin({ source: { sessionId: 'x-s', paneId: 'x-pane', title: 'Someone' }, target: { sessionId: 'lead-s', paneId: 'lead-pane', title: 'Orchard Lead' }, kind: 'message', text: LINE })
        await store.finish(item.id, 'delivered')
      }
      // A NEW host (an app restart) reads it from the ledger: not told again.
      const found = await ports().priorLine('lead-pane', 'ada-pane')
      expect(found).toEqual({ at: expect.any(Number), deliveredAt: expect.any(Number) })
      expect(await ports().priorLine('lead-pane', 'other-pane')).toBe(false)
      // The exact pane id: `(pane ada-pane;` does not name a pane `ada`.
      expect(await ports().priorLine('lead-pane', 'ada')).toBe(false)
      // An agent quoting the line is not Workspace's line.
      const quote = await store.begin({ source: { sessionId: 'x-s', paneId: 'x-pane', title: 'Someone' }, target: { sessionId: 'lead-s', paneId: 'lead-pane', title: 'Orchard Lead' }, kind: 'message', text: 'fwd: (pane quoted-pane) …' })
      await store.finish(quote.id, 'delivered')
      expect(await ports().priorLine('lead-pane', 'quoted-pane')).toBe(false)
      // The newest failed message to the pane, for the line.
      const failed = await store.begin({ source: { sessionId: 'lead-s', paneId: 'lead-pane', title: 'Orchard Lead' }, target: { sessionId: 'ada-s', paneId: 'ada-pane', title: 'Ada K.' }, kind: 'message', text: 'Lane 12: the brief' })
      await store.finish(failed.id, 'failed', 'agent is queued — not delivered')
      expect(await ports().failedAttempt('ada-pane', ['ada-s'])).toEqual({ at: expect.any(Number), error: 'agent is queued — not delivered' })
      // Workspace's earlier line that failed: found as failed (the row, not a second wake).
      vi.mocked(ptyManager.queueInput).mockImplementation((() => { throw new Error('asleep pane lead-pane could not be woken') }) as never)
      await expect(ports().tellSpawner(LEAD_SPAWNER, { paneId: 'bo-pane', text: '[workspace] Bo R. (pane bo-pane; started 09:10Z), which you started, …' }, { delivered: () => {}, undelivered: () => {} })).rejects.toThrow('could not be woken')
      await vi.waitFor(async () => expect(await ports().priorLine('lead-pane', 'bo-pane')).toEqual({ at: expect.any(Number), failed: true }))
      // r3 (review r2 item 2): the record cannot be written → nothing is queued (nobody is woken), LineNotRecorded.
      const { LineNotRecorded } = await import('./never-briefed-host')
      vi.mocked(ptyManager.queueInput).mockClear()
      ledger.store = { begin: async () => { throw new Error('journal unavailable') }, list: async () => [] } as never
      const err = await ports().tellSpawner(LEAD_SPAWNER, { paneId: 'cy-pane', text: 'the line' }, { delivered: () => {}, undelivered: () => {} }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(LineNotRecorded)
      expect(ptyManager.queueInput).not.toHaveBeenCalled()
      // The ledger unreadable: null (proves nothing), never false.
      ledger.store = { list: async () => { throw new Error('SQLITE_BUSY') } } as never
      expect(await ports().priorLine('lead-pane', 'ada-pane')).toBeNull()
    } finally {
      ledger.store = null
      inbox.dispose()
      vi.mocked(ptyManager.queueInput).mockReset()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
