import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Round 2, Owen item 3: boot wiring and pruning end to end. The ACTUAL memory
// module and ContextDeliveryStore file, the actual journal, coordinator and toast
// policy. Only Electron, tab and PTY state are substituted. No routing event is
// sent: this is an idle restarted app.
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], native: [] as any[], panes: {} as Record<string, any>, states: {} as Record<string, string>, spawned: {} as Record<string, number> }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} close() {} show() { f.native.push(this) } },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ ...f.states }), getSpawnedAt: (id: string) => f.spawned[id] ?? null, getCodexPendingRequests: () => [],
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => { const p = Object.values(f.panes).find((x: any) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: id, paneKind: 'codex', agentIdentity: { name: 'Lior' } } } : undefined },
  findPaneById: () => undefined, getTabDisplayName: () => undefined,
} }))

const AUTHOR = 'Workspace notification router'
const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR
const NOW = Date.UTC(2026, 8, 15, 12)
const episodeId = (n: number) => `${n.toString(16).padStart(64, 'a')}:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const storeFile = () => join(f.userData, 'memory', 'context-updates.json')
const journalFile = () => join(f.userData, 'notifications', 'permission-episodes.json')
const store = () => JSON.parse(readFileSync(storeFile(), 'utf8')).updates as any[]
const record = (requestKey: string, availableAt: number, author = AUTHOR, recipientId = 'pane:pm-pane') => ({
  id: `${recipientId}|${requestKey}`, recipientId, requestKey, version: '1', author, content: JSON.stringify({ status: 'fixture' }), status: 'available', availableAt })
const seedStore = (updates: any[]) => { mkdirSync(join(f.userData, 'memory'), { recursive: true }); writeFileSync(storeFile(), JSON.stringify({ schema: 1, updates })) }
function episode(n: number, state: string, extra: Record<string, unknown> = {}) {
  return { id: episodeId(n), key: episodeId(n).slice(0, 64), provider: 'codex', origin: { paneId: 'lior-pane', sessionId: 'lior-live', spawnedAt: 1000 },
    lead: { paneId: 'pm-pane', sessionId: 'pm-live', name: 'Hormesis Workspace PM' },
    payload: { title: 'Approval requested', detail: 'May I deploy the preview?', severity: 'warn', ttlMs: 0, agentNotice: { kind: 'permission', sessionId: 'lior-live', paneId: 'lior-pane', sourceEvent: 'authored-toast' } },
    createdAt: NOW - 10_000, deadlineAt: NOW + 20_000, updatedAt: NOW - 10_000, state, ...extra }
}
const seedJournal = (episodes: any[]) => { mkdirSync(join(f.userData, 'notifications'), { recursive: true }); writeFileSync(journalFile(), JSON.stringify({ schema: 1, episodes })) }
async function boot() {
  const coordinator = await import('./permission-coordinator')
  await coordinator.startCoordinatorPermissionMaintenance()
  return coordinator
}

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }); vi.setSystemTime(NOW)
  f.userData = mkdtempSync(join(tmpdir(), 'notif-maint-'))
  Object.assign(f, { sent: [], native: [], panes: {}, states: {}, spawned: {} })
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

describe('boot recovery with no routing event (idle restart)', () => {
  it('a waiting episode whose PTY died with the old process becomes unverified in the journal and the real inbox', async () => {
    seedJournal([episode(1, 'waiting')]); seedStore([record(`permission:${episodeId(1)}`, NOW - 10_000)])
    await boot()
    expect(JSON.parse(readFileSync(journalFile(), 'utf8')).episodes[0].state).toBe('unverified')
    await vi.waitFor(() => expect(store().map(u => u.requestKey)).toEqual([`permission:${episodeId(1)}`, `permission:${episodeId(1)}:unverified`]))
    expect(JSON.parse(store()[1].content)).toMatchObject({ status: 'unverified', originPaneId: 'lior-pane' })
    expect(f.sent.filter(n => !n.quiet)).toHaveLength(0); expect(f.native).toHaveLength(0)
  })

  it("460 admission:no-human-action: a waiting episode whose obligation is still current resumes at its original deadline, once", async () => {
    f.panes = { lior: { paneId: 'lior-pane', sessionId: 'lior-live', tabId: 'lior-tab' } }; f.states = { 'lior-live': 'blocked' }; f.spawned = { 'lior-live': 1000 }
    seedJournal([episode(2, 'waiting')])
    await boot()
    expect(f.sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(19_900); expect(f.native).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    const alerts = f.sent.filter(n => !n.quiet)
    expect(alerts).toHaveLength(0); expect(f.native).toHaveLength(0)
    expect(f.sent.at(-1)).toMatchObject({ quiet: true, attention: { admission: 'none' } })
  })

  it('an escalated episode never re-emits at boot', async () => {
    seedJournal([episode(3, 'escalated', { escalatedAt: NOW - 5000 })])
    await boot(); await vi.advanceTimersByTimeAsync(120_000)
    expect(f.sent).toHaveLength(0); expect(f.native).toHaveLength(0)
  })
})

describe('pruning the actual shared context store', () => {
  it('boot prunes only expired notification-owned terminal evidence; everything else is kept byte for byte', async () => {
    const old = NOW - DAY - HOUR, recent = NOW - HOUR
    const seeded = [
      record(`permission:${episodeId(10)}`, old), record(`permission:${episodeId(10)}:resolved`, old), // 136-shaped: resolved long ago
      record(`permission:${episodeId(11)}`, old), record(`permission:${episodeId(11)}:escalated-to-human`, old), record(`permission:${episodeId(11)}:resolved`, old),
      record(`permission:${episodeId(12)}`, recent), record(`permission:${episodeId(12)}:resolved`, recent), // within the dedupe window
      record(`permission:${episodeId(13)}`, old), // waiting only: no terminal evidence
      record(`permission:${episodeId(14)}:escalated-to-human`, old), // human-owned, no terminal evidence
      record('direction:run-1', old, 'Graph runner'),
      record(`permission:${episodeId(15)}:resolved`, old, 'Some agent'), // foreign author, same key shape
      record('obligation-stall:x', old, 'Workspace supervision watchdog', 'human:supervision'),
    ]
    seedStore(seeded)
    await boot()
    const kept = store()
    expect(kept.map(u => u.requestKey)).toEqual([
      `permission:${episodeId(12)}`, `permission:${episodeId(12)}:resolved`, `permission:${episodeId(13)}`, `permission:${episodeId(14)}:escalated-to-human`,
      'direction:run-1', `permission:${episodeId(15)}:resolved`, 'obligation-stall:x'])
    for (const u of kept) expect(u).toEqual(seeded.find(s => s.requestKey === u.requestKey && s.recipientId === u.recipientId))
    // The hourly maintenance picks up records as they age past the window.
    await vi.advanceTimersByTimeAsync(DAY)
    await vi.waitFor(() => expect(store().map(u => u.requestKey)).not.toContain(`permission:${episodeId(12)}`))
    expect(store()).toHaveLength(5)
  })

  it('a journal-known terminal episode is pruned by its journal time; an unresolved journal episode is never pruned', async () => {
    seedJournal([episode(20, 'resolved', { terminalAt: NOW - DAY - 1 }), episode(21, 'waiting')])
    f.panes = { lior: { paneId: 'lior-pane', sessionId: 'lior-live', tabId: 'lior-tab' } }; f.states = { 'lior-live': 'blocked' }; f.spawned = { 'lior-live': 1000 }
    seedStore([record(`permission:${episodeId(20)}`, NOW - HOUR), record(`permission:${episodeId(20)}:resolved`, NOW - HOUR), record(`permission:${episodeId(21)}`, NOW - 2 * DAY)])
    await boot()
    expect(store().map(u => u.requestKey)).toEqual([`permission:${episodeId(21)}`])
  })

  it('prune is serialized with concurrent publication, and is not reachable as a memory API action', async () => {
    seedStore([record(`permission:${episodeId(30)}`, NOW - 2 * DAY), record(`permission:${episodeId(30)}:resolved`, NOW - 2 * DAY)])
    const memory = await import('./memory')
    const { pruneCoordinatorInbox } = await import('./permission-coordinator')
    const [removed] = await Promise.all([
      pruneCoordinatorInbox(),
      memory.memoryRequest({ action: 'publishUpdate', params: { recipientId: 'pane:pm-pane', requestKey: 'direction:run-2', version: '1', author: 'Graph runner', content: 'x' } } as never),
    ])
    expect(removed).toBe(2); expect(store().map(u => u.requestKey)).toEqual(['direction:run-2'])
    await expect(memory.memoryRequest({ action: 'pruneUpdates', params: { recipientId: 'pane:pm-pane' } } as never)).rejects.toThrow()
    expect(store()).toHaveLength(1)
  })

  it('an unreadable store deletes nothing and keeps publication failing visibly as before', async () => {
    mkdirSync(join(f.userData, 'memory'), { recursive: true }); writeFileSync(storeFile(), '{not json')
    const { pruneCoordinatorInbox } = await import('./permission-coordinator')
    expect(await pruneCoordinatorInbox()).toBe(0)
    expect(readFileSync(storeFile(), 'utf8')).toBe('{not json')
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
