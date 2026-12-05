/**
 * 640 r2 (review r1, the agent): an agent stopped at its usage limit holds no live slot, but its process still holds memory,
 * and its waiting messages kept every automatic pass from archiving it, so red memory pressure could not reclaim it.
 * At red memory it is now PARKED: its inbox held for its next session, the pane archived (the process goes), and the
 * held messages go to the session that wakes it, ahead of anything newer. Nothing is lost.
 *
 * The REAL tab-store and a REAL DraftInbox; the PTY layer is a stub whose release() tears the inbox down as a released
 * PTY does (draft-inbox `dropPane`), the case that used to cost the messages. Harness shape of tab-store-archive.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { leaves } from '../../shared/splitTree'

vi.mock('./pane-archive-log', () => ({ preserveArchiveInbox: vi.fn(() => '/fixture/undelivered.jsonl') }))
vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [] }) }))
vi.mock('./database', () => {
  const fakeDb: Record<string, unknown> = {}
  for (const m of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete', 'set', 'values']) fakeDb[m] = () => fakeDb
  fakeDb.all = () => []
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => fn(fakeDb)
  return { getDb: () => fakeDb, terminalTabs: {}, tasks: {}, domains: {} }
})
vi.mock('./accounts/resume', () => ({ ensureAccountSessionResumable: () => true }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  resolveSessionIdForPid: vi.fn(async () => null),
  claudeSessionFileExists: () => true,
  ensureSessionResumableFromCwd: () => true,
  readSessionCwdForId: () => null,
  isSameProjectTree: (a: string, b: string) => a === b,
}))
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => null, resolveCodexRolloutPath: () => null, codexSessionsRootExists: () => true,
  readCodexSessionTitle: async () => null, readCodexTitleHead: async () => null,
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const w = vi.hoisted(() => ({
  live: new Set<string>(),
  stopped: new Set<string>(),
  walled: true,
  draft: new Set<string>(),
  delivered: [] as Array<{ sessionId: string; text: string }>,
  counter: 0,
  inbox: null as unknown as import('./draft-inbox').DraftInbox,
}))
vi.mock('./pty-manager', async () => {
  const { DraftInbox } = await import('./draft-inbox')
  // The account wall (PLAN-CAPACITY-ALERTS `wall`) holds every delivery to a pane on it, as context-caps' gate does.
  w.inbox = new DraftInbox({
    exists: (id) => w.live.has(id),
    quickHold: () => (w.walled ? { hold: true, reason: 'new turns paused: the account is at its limit', paused: true } : { hold: false }),
    deliver: async (sessionId, text) => { w.delivered.push({ sessionId, text }); return { typed: true, submitted: true, method: 'bracketed-paste' as const } },
  })
  return { ptyManager: {
    refreshAgentResidents: vi.fn(async () => {}),
    create: () => { const id = `pty-new-${++w.counter}`; w.live.add(id); return id },
    kill: (id: string) => { w.live.delete(id); void w.inbox.dropPane(id, 'pane closed') },
    // A released PTY takes its inbox with it, exactly the loss archiving used to risk.
    release: (id: string) => { w.live.delete(id); void w.inbox.dropPane(id, 'terminal released') },
    getPid: vi.fn(() => null), getSpawnedAt: () => null, listSessions: vi.fn(() => [...w.live].map((id) => ({ id, lastOutputAt: 0 }))), getAssignedClaudeSessionId: () => null,
    attachJournal: () => {}, hasAgentPainted: () => true, triggerDeferredAutoCommand: () => true, humanReveal: () => 'queued',
    getPtyUsage: () => ({ used: 0, max: null, level: 'ok' }), setAgentBudgetReclaimer: () => {}, setArchivedWaker: () => {}, markSuspended: () => {},
    exemptFromMemoryGate: () => {},
    inboxPending: (id: string) => w.inbox.pending(id),
    holdInboxForReplacement: (id: string) => w.inbox.holdForReplacement(id),
    capacityStopOf: (id: string) => (w.stopped.has(id) ? { kind: 'usage' as const, at: 1 } : null),
    getMoveSnapshot: (id: string) => ({ state: 'idle', draft: w.draft.has(id), suspended: false }),
    monitoringActive: () => false,
  } }
})

let tabStore: typeof import('./tab-store').tabStore
beforeEach(async () => {
  vi.resetModules()
  w.live.clear(); w.stopped.clear(); w.draft.clear(); w.delivered.length = 0; w.walled = true; w.counter = 0
  tabStore = (await import('./tab-store')).tabStore
  tabStore.init()
})

const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
function stoppedPane(sessionId: string, title = 'Nora N. (2) — Builder') {
  w.live.add(sessionId)
  w.stopped.add(sessionId)
  const tab = tabStore.addTab({ sessionId, domainId: 'bb', cwd: '/proj', title, paneKind: 'claude', claudeSessionId: CONV })
  return { tabId: tab.id, paneId: (tab.tree as { id: string }).id }
}
const leafOf = (tabId: string) => leaves(tabStore.get(tabId)!.tree)[0]
function queue(sessionId: string, n: number) {
  return Array.from({ length: n }, (_, i) => {
    const h = w.inbox.submit(sessionId, `message ${i + 1}`, { source: 'test' })
    const outcome = { settled: 'pending' as 'pending' | 'delivered' | 'failed' }
    void h.delivery.then(() => { outcome.settled = 'delivered' }, () => { outcome.settled = 'failed' })
    return outcome
  })
}
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('640 r2: red memory parks a stopped agent without losing its messages', () => {
  it('Nora (4 messages waiting, account walled) is archived; her messages wait for her next session and go there first', async () => {
    const { tabId, paneId } = stoppedPane('pty-nora')
    const sent = queue('pty-nora', 4)
    await flush()
    expect(w.inbox.pending('pty-nora')).toBe(4)
    // Before 640 r2 nothing could archive her: the automatic archive refuses a pane with mail.
    expect(tabStore.archiveLeaf(tabId, paneId, 'suspend').ok).toBe(false)

    const out = tabStore.parkStoppedAgents()
    expect(out).toEqual([{ paneId, parked: true, held: 4 }])
    expect(leafOf(tabId).archived).toMatchObject({ reason: 'suspend' })
    expect(w.live.has('pty-nora')).toBe(false) // her process is gone: the memory is back
    await flush()
    expect(sent.map((s) => s.settled)).toEqual(['pending', 'pending', 'pending', 'pending']) // none failed, none lost
    expect(tabStore.parkedInboxOf(paneId)).toBe(4)

    // A newer message wakes her (the archived waker's path is unarchive) ...
    const woke = tabStore.unarchiveLeaf(tabId, paneId, { fire: true })
    expect(woke.ok).toBe(true)
    const next = woke.sessionId!
    const later = queue(next, 1)
    expect(w.inbox.pending(next)).toBe(5)
    // ... and once her account has room again, all of them go, the held four first.
    w.walled = false
    await (w.inbox as unknown as { pump(id: string): Promise<void> }).pump(next)
    await flush(); await flush()
    expect(w.delivered.filter((d) => d.sessionId === next).map((d) => d.text)).toEqual(['message 1', 'message 2', 'message 3', 'message 4', 'message 1'])
    expect([...sent, ...later].map((s) => s.settled)).toEqual(['delivered', 'delivered', 'delivered', 'delivered', 'delivered'])
  })

  it('a stopped pane with a draft in its composer, or not stopped at all, is not parked; nothing is held', async () => {
    const drafted = stoppedPane('pty-draft', 'Elina Z. (2)')
    w.draft.add('pty-draft')
    w.live.add('pty-busy')
    const busy = tabStore.addTab({ sessionId: 'pty-busy', domainId: 'bb', cwd: '/proj', title: 'Worker', paneKind: 'claude', claudeSessionId: CONV })
    queue('pty-draft', 2)
    await flush()
    const out = tabStore.parkStoppedAgents()
    expect(out).toEqual([{ paneId: drafted.paneId, parked: false, held: 0, reason: 'unsent text in its composer' }])
    expect(leafOf(drafted.tabId).archived).toBeUndefined()
    expect(leafOf(busy.id).archived).toBeUndefined()
    expect(w.inbox.pending('pty-draft')).toBe(2)
  })

  it('724b: a lead stopped at its limit is not parked at red memory', () => {
    const { tabId } = stoppedPane('pty-lead', 'Lena T. — PM')
    tabStore.setTabGroup(tabId, 'Lead', { byHuman: true })
    expect(tabStore.parkStoppedAgents()).toEqual([])
    expect(leafOf(tabId).archived).toBeUndefined()
  })

  it('closing a parked pane settles its held messages as undelivered (their senders are told), never silently', async () => {
    const { tabId, paneId } = stoppedPane('pty-gone')
    const sent = queue('pty-gone', 2)
    await flush()
    expect(tabStore.parkStoppedAgents()[0]).toMatchObject({ parked: true, held: 2 })
    tabStore.closePane(tabId, paneId)
    await flush(); await flush()
    expect(sent.map((s) => s.settled)).toEqual(['failed', 'failed'])
  })
})
