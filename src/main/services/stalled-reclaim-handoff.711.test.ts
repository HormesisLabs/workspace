/** 711 r3 (the agent, waiver decision T-JP401G): a failed start put to sleep keeps its hand-off OPEN through the close
 *  sweep and the wake, and gets its brief exactly once. Real tab store, draft inbox, journal, ledger and close host. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTempDir } from '../test-support/temp-dirs'
import { openTasks } from '../../shared/delegation-close'
import { leaves } from '../../shared/splitTree'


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
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => w.root } }))

const w = vi.hoisted(() => ({
  live: new Set<string>(),
  stopped: new Set<string>(),
  walled: true,
  draft: new Set<string>(),
  delivered: [] as Array<{ sessionId: string; text: string }>,
  counter: 0, root: '', paneId: '', ledger: null as unknown as import('./agent-interactions').InteractionStore,
  inbox: null as unknown as import('./draft-inbox').DraftInbox,
}))
vi.mock('./pty-manager', async () => {
  const { DraftInbox } = await import('./draft-inbox')
  // The account wall (PLAN-CAPACITY-ALERTS `wall`) holds every delivery to a pane on it, as context-caps' gate does.
  w.inbox = new DraftInbox({
    exists: (id) => w.live.has(id),
    quickHold: () => (w.walled ? { hold: true, reason: 'new turns paused: the account is at its limit', paused: true } : { hold: false }),
    serial: {
      enabled: () => true,
      save: (sid, item) => w.ledger.saveCodexBrief(w.paneId, sid, item),
      remove: id => w.ledger.removeCodexBrief(id),
    },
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
    inboxArchiveHistory: (id: string) => w.inbox.archiveHistory(id),
    inboxPending: (id: string) => w.inbox.pending(id),
    holdInboxForReplacement: (id: string) => w.inbox.holdForReplacement(id),
    capacityStopOf: (id: string) => (w.stopped.has(id) ? { kind: 'usage' as const, at: 1 } : null),
    getMoveSnapshot: (id: string) => ({ state: 'idle', draft: w.draft.has(id), suspended: false }),
    monitoringActive: () => false,
  } }
})

let tabStore: typeof import('./tab-store').tabStore
beforeEach(async () => {
  w.root = trackTempDir(mkdtempSync(join(tmpdir(), '711-handoff-')))
  vi.resetModules()
  w.live.clear(); w.stopped.clear(); w.draft.clear(); w.delivered.length = 0; w.walled = true
  tabStore = (await import('./tab-store')).tabStore
  tabStore.init()
})


it.each([false, true])('delegation survives failed-start sleep and wakes exactly once (close sweep while asleep: %s)', async sweepWhileAsleep => {
  const { InteractionStore } = await import('./agent-interactions')
  const { DelegationCloseHost } = await import('./delegation-close-host')
  const { default: Database } = await import('better-sqlite3')
  const db = new Database(join(w.root, 'interactions.sqlite'))
  const ledger = new InteractionStore(join(w.root, 'interactions.json'), Date.now, () => db)
  try {
    // The production adapter, from the same module graph as the tab store.
    const { delegationPanes } = await import('./delegation-close-wiring')
    const old = 'old-codex-' + (++w.counter)
    w.live.add(old)
    const tab = tabStore.addTab({ sessionId: old, domainId: 'bb', cwd: '/proj', title: 'Worker', paneKind: 'codex' })
    const paneId = leaves(tab.tree)[0].id
    w.ledger = ledger; w.paneId = paneId
    const lead = tabStore.addTab({ sessionId: 'lead', domainId: 'bb', cwd: '/proj', title: 'Lead', paneKind: 'claude' })
    const source = { paneId: leaves(lead.tree)[0].id, sessionId: 'lead', title: 'Lead' }
    const text = 'Review the deploy log.\n' + 'αβ '.repeat(300) + 'end.'
    const item = await ledger.begin({ source, target: { paneId, sessionId: old, title: 'Worker' }, kind: 'delegation', text })
    const { withTaskLine } = await import('../../shared/task-id')
    const wire = withTaskLine(text, item.taskId!)
    const handle = w.inbox.submit(old, wire, { interactionId: item.id, source: 'Lead' })
    const settled = handle.delivery.then(async r => { expect(r.submitted).toBe(true); await ledger.finish(item.id, 'delivered') })
    expect((await handle.decided).parked).toBe(true)
    expect(w.delivered).toEqual([])
    const close = new DelegationCloseHost({
      list: () => ledger.list(), close: d => ledger.close(d),
      panes: delegationPanes,
      paneOf: id => tabStore.findLeafBySession(id)?.paneId,
    })
    expect(openTasks(await ledger.list()).map(i => i.id)).toEqual([item.id])
    expect(tabStore.releaseFailedStart(paneId)).toEqual({ ok: true })
    expect(leaves(tabStore.get(tab.id)!.tree)[0].archived?.failedStart).toBe(true)
    expect(w.live.has(old)).toBe(false)
    expect(w.delivered).toEqual([])
    const archived = JSON.parse(readFileSync(join(w.root, 'pane-archive', 'undelivered.jsonl'), 'utf8').trim())
    expect(archived).toMatchObject({ paneId, messages: [{ id: handle.itemId, interactionId: item.id, text: wire }] })
    if (sweepWhileAsleep) await close.sweep()
    const asleep = await ledger.get(item.id)
    expect(asleep?.status).toBe('pending')
    expect.soft(asleep?.closed, 'pending hand-off must stay open throughout sleep').toBeUndefined()
    const wake = tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })
    expect(wake.ok).toBe(true)
    expect(wake.sessionId).not.toBe(old)
    expect(tabStore.unarchiveLeaf(tab.id, paneId, { fire: true }).already).toBe(true)
    w.walled = false
    await (w.inbox as any).pump(wake.sessionId)
    await settled
    await (w.inbox as any).pump(wake.sessionId)
    expect(w.delivered).toEqual([{ sessionId: wake.sessionId, text: wire }])
    expect(w.inbox.pending(wake.sessionId!)).toBe(0)
    expect(await ledger.get(item.id)).toMatchObject({ status: 'delivered', taskId: item.taskId, target: { paneId } })
    await close.sweep()
    expect.soft(openTasks(await ledger.list()).map(i => i.id), 'delivered, unanswered delegation must be visible to its sender').toEqual([item.id])
    if (!sweepWhileAsleep) {
      const reply = await ledger.begin({ source: { paneId, sessionId: wake.sessionId!, title: 'Worker' }, target: source, kind: 'reply', text: 'Reviewed', replyTo: item.id })
      await ledger.finish(reply.id, 'delivered')
      expect(openTasks(await ledger.list())).toEqual([])
    }
  } finally { w.inbox.dispose(); await ledger.dispose(); db.close() }
})

describe('711: which sleeping panes the close sweep still treats as archived', () => {
  const add = (sessionId: string, paneKind: 'claude' | 'codex') => {
    const tab = tabStore.addTab({ sessionId, domainId: 'bb', cwd: '/proj', title: 'W', paneKind, ...(paneKind === 'claude' ? { claudeSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } : {}) })
    w.live.add(sessionId)
    return { tab, paneId: leaves(tab.tree)[0].id }
  }
  it('an ordinary archive still closes; a failed start does not, until it is moved to the Archived tier or closed', async () => {
    const { delegationPanes } = await import('./delegation-close-wiring')
    const ordinary = add('pty-ordinary', 'claude')
    expect(tabStore.archiveLeaf(ordinary.tab.id, ordinary.paneId, 'manual').ok).toBe(true)
    expect(delegationPanes().get(ordinary.paneId)).toEqual({ archived: true })
    const failed = add('pty-failed', 'codex')
    expect(tabStore.releaseFailedStart(failed.paneId).ok).toBe(true)
    expect(delegationPanes().get(failed.paneId)).toEqual({ archived: false })
    expect(tabStore.setArchiveTier(failed.paneId, 123)).toBe(true)
    expect(delegationPanes().get(failed.paneId)).toEqual({ archived: true })
  })
})
