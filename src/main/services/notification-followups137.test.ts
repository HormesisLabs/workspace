import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, stat, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { AUTO_REVIEW_NOTICE_GRACE_MS as GRACE } from './agent-state-route'

// Post-136 follow-ups: restart persistence, bounded episode records, coordinator
// authority and human-request ordering. Real routing, coordinator, journal,
// toast policy and Express callbacks; only Electron, PTY, tab and store IO are fakes.
type Pane = { paneId: string; sessionId: string; kind: string; tabId: string }
const f = vi.hoisted(() => ({
  userData: '', sent: [] as any[], native: [] as any[], inbox: [] as any[], receipts: [] as any[], runs: [] as any[],
  panes: {} as Record<string, Pane>, groups: {} as Record<string, string>, states: {} as Record<string, string>,
  spawned: {} as Record<string, number>, pending: {} as Record<string, string[]>, mute: false, relation: {} as Record<string, string>,
  approval: 'auto', inboxFail: false, inboxGate: undefined as undefined | Promise<void>, inboxCalls: 0, history: 'ok' as 'ok' | 'never' | 'reject-late',
  late: undefined as undefined | { resolve: (v: any) => void; reject: (e: Error) => void },
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} close() {} show() { f.native.push(this) } },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => f.runs }))
vi.mock('./memory', () => ({ memoryRequest: async (p: any) => { f.inboxCalls++; await f.inboxGate; if (f.inboxFail) throw Error('disk unavailable'); f.inbox.push(p); return { status: 'available' } } }))
vi.mock('./settings', () => ({
  getAgentApprovalSync: () => f.approval,
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: f.mute, agentModes: {}, agentRelationships: f.relation }),
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({
  list: () => f.history === 'ok' ? Promise.resolve(f.receipts) : new Promise((resolve, reject) => { f.late = { resolve, reject } }),
  begin: async (input: any) => { const item = { ...input, id: `receipt-${f.receipts.length + 1}`, at: Date.now(), updatedAt: Date.now(), status: 'pending', truncated: false }; f.receipts.push(item); return item },
  finish: async (id: string, status: string) => { f.receipts.find(r => r.id === id).status = status },
}) }))
vi.mock('./pty-manager', () => ({
  AgentNotReadyError: class extends Error {},
  sanitizePasteBody: (s: string) => s,
  ptyManager: {
    getAgentStates: () => ({ ...f.states }),
    getSpawnedAt: (id: string) => f.spawned[id] ?? null,
    getCodexPendingRequests: (id: string) => f.pending[id] ? [...f.pending[id]] : undefined,
    setCodexLifecycle: (id: string, state: string, hook?: { event?: string; toolUseId?: string }) => {
      const calls = f.pending[id] ??= []
      if (hook?.event === 'PermissionRequest' && hook.toolUseId) calls.push(`call:${hook.toolUseId}`)
      if (hook?.event === 'PostToolUse' && hook.toolUseId) f.pending[id] = calls.filter(c => c !== `call:${hook.toolUseId}`)
      f.states[id] = state
      return true
    },
    typeSubmitWithResult: async () => ({ typed: true, submitted: true, method: 'fixture' }),
    // WS-027 draft-safe route: queue-input submits through the pane inbox. This
    // fixture has no human at the pane, so it is delivered at once.
    queueInput: () => ({ itemId: 'inbox-fixture', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'fixture' }) }),
    getAssignedClaudeSessionId: () => null,
  },
}))
vi.mock('./tab-store', () => {
  const leaf = (p: Pane) => ({ tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId, paneKind: p.kind, agentIdentity: { name: p.paneId === 'lead-pane' ? 'Atlas' : p.paneId } } })
  return { tabStore: {
    findPaneBySessionId: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? leaf(p) : undefined },
    findPaneById: (id: string) => f.panes[id] ? leaf(f.panes[id]) : undefined,
    findLeafBySession: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? { tabId: p.tabId, paneId: p.paneId } : null },
    listActiveAgentPanes: () => Object.values(f.panes).map(p => ({ sessionId: p.sessionId, paneId: p.paneId, tabId: p.tabId, domainId: 'project', title: p.paneId, kind: p.kind })),
    get: (id: string) => ({ group: f.groups[id], domainId: 'project' }),
    getTabDisplayName: (id: string) => id === 'worker-tab' ? 'Lior' : id,
    getTabDomainId: () => undefined,
  } }
})

const WORKER = 'worker-live'
const journalFile = () => join(f.userData, 'notifications', 'permission-episodes.json')
const journal = () => JSON.parse(readFileSync(journalFile(), 'utf8')).episodes as any[]
const alerts = () => f.sent.filter(n => !n.quiet && !n.resolvedAttentionKey)
const statuses = () => f.inbox.map(u => JSON.parse(u.params.content).status)

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'notif137-'))
  Object.assign(f, { sent: [], native: [], inbox: [], runs: [], mute: false, relation: {}, approval: 'auto', inboxFail: false, inboxGate: undefined, inboxCalls: 0, history: 'ok', late: undefined })
  f.panes = {
    'worker-pane': { paneId: 'worker-pane', sessionId: WORKER, kind: 'codex', tabId: 'worker-tab' },
    'lead-pane': { paneId: 'lead-pane', sessionId: 'lead-live', kind: 'claude', tabId: 'lead-tab' },
    'rogue-pane': { paneId: 'rogue-pane', sessionId: 'rogue-live', kind: 'codex', tabId: 'rogue-tab' },
  }
  f.groups = { 'worker-tab': 'Backend', 'lead-tab': 'Backend', 'rogue-tab': 'Lead' }
  f.states = { [WORKER]: 'blocked', 'lead-live': 'working', 'rogue-live': 'working' }
  f.spawned = { [WORKER]: 1000, 'lead-live': 900, 'rogue-live': 950 }
  f.pending = { [WORKER]: ['call:call-1', 'call:call-2', 'call:call-3'] }
  f.receipts = [delegation('lead-pane', 'lead-live')]
})
afterEach(() => {
  vi.clearAllTimers(); vi.useRealTimers()
  try { chmodSync(join(f.userData, 'notifications'), 0o700) } catch { /* not created */ }
  rmSync(f.userData, { recursive: true, force: true })
})

function delegation(paneId: string, sessionId: string, extra: Record<string, unknown> = {}) {
  return { id: `delegation-${paneId}-${Math.random()}`, at: Date.now(), kind: 'delegation', status: 'delivered', text: 'brief', truncated: false,
    source: { paneId, sessionId, tabId: f.panes[paneId]?.tabId, title: paneId }, target: { paneId: 'worker-pane', sessionId: WORKER }, ...extra }
}
/** An UNCONFIRMED permission-kind request: no native PermissionRequest/permission_prompt
 * evidence (humanRequest). Round 2: this is the only permission class still
 * coordinator-routable; confirmed native permissions are human-first (see -r2 tests). */
async function emit(id = 'call-1', detail = 'Approve the test command', extra: Record<string, unknown> = {}) {
  const { pushAttributedAgentToast } = await import('./agent-toast-routing')
  await pushAttributedAgentToast({ title: 'Codex needs approval', detail, severity: 'warn', ttlMs: 0, source: { tabId: 'worker-tab', domainName: 'Workspace' },
    agentNotice: { kind: 'permission', incidentId: id ? `${WORKER}:${id}` : undefined, legacyCodexPermission: !id, ...extra } },
  WORKER, undefined, undefined, () => f.states[WORKER] === 'blocked' && (!id || f.pending[WORKER]?.includes(`call:${id}`) !== false))
}
/** Wait for queued journal writes of the current module instance. */
async function flush() {
  await vi.advanceTimersByTimeAsync(0)
  await (await import('./permission-episodes')).permissionEpisodes().list().catch(() => {})
}
/** Process death: timers die, module state is gone, the journal file remains. */
async function kill() { await flush(); const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); vi.resetModules() }
/** Yield real IO turns (fake timers do not cover fs) until a condition holds. */
async function until(condition: () => boolean) { for (let i = 0; i < 500 && !condition(); i++) await new Promise(r => stat(f.userData, r)) }
async function recover() {
  const coordinator = await import('./permission-coordinator')
  await coordinator.recoverCoordinatorPermissions()
  await flush()
  return coordinator
}

describe('1. restart deadline persistence', () => {
  it("460 admission:no-human-action: persists identity, provenance and the original deadline without granting interrupt authority", async () => {
    await emit(); await flush()
    const [episode] = journal()
    expect(episode).toMatchObject({ state: 'waiting', origin: { paneId: 'worker-pane', sessionId: WORKER, spawnedAt: 1000, incidentId: `${WORKER}:call-1` },
      lead: { paneId: 'lead-pane', sessionId: 'lead-live' }, provenance: { kind: 'interaction' }, provider: 'codex' })
    expect(episode.deadlineAt - episode.createdAt).toBe(30000)
    await vi.advanceTimersByTimeAsync(10000)
    await kill(); const sentBefore = f.sent.length
    await recover()
    expect(f.sent.length).toBe(sentBefore) // No restored card is re-presented as a new notification.
    expect(statuses()).toEqual(['waiting-for-coordinator'])
    await vi.advanceTimersByTimeAsync(19900); expect(alerts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200); expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
    expect(statuses()).toEqual(['waiting-for-coordinator', 'escalated-to-human'])
    await flush(); expect(journal()[0].state).toBe('escalated')
  })

  it("460 admission:no-human-action: records the elapsed deadline on restore without human admission", async () => {
    await emit(); await vi.advanceTimersByTimeAsync(10000)
    await kill(); await vi.advanceTimersByTimeAsync(50000)
    await recover()
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(120000); expect(alerts()).toHaveLength(0)
  })

  it("460 admission:no-human-action: a recorded handoff stays quiet across restore and coalesces repeats", async () => {
    await emit(); await vi.advanceTimersByTimeAsync(30001)
    expect(alerts()).toHaveLength(0)
    await kill(); const inboxBefore = f.inbox.length
    await recover(); await vi.advanceTimersByTimeAsync(120000)
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0); expect(f.inbox).toHaveLength(inboxBefore)
    await emit(); expect(f.sent.at(-1)).toMatchObject({ quiet: true, updateOnly: true })
    expect(f.native).toHaveLength(0); expect(journal()).toHaveLength(1)
  })

  it('a matching resolution after restart retires the restored episode without alerting', async () => {
    await emit(); await vi.advanceTimersByTimeAsync(5000)
    await kill()
    f.pending[WORKER] = []; f.states[WORKER] = 'working'
    const { settleCoordinatorPermission } = await import('./permission-coordinator')
    settleCoordinatorPermission(WORKER, 'call-1') // Arrives before recovery finished.
    await recover(); await vi.advanceTimersByTimeAsync(60000); await flush()
    expect(alerts()).toHaveLength(0); expect(statuses()).toEqual(['waiting-for-coordinator', 'resolved'])
    expect(journal()[0].state).toBe('resolved')
  })

  it('a resolution persisted before the restart is not replayed', async () => {
    await emit(); (await import('./permission-coordinator')).settleCoordinatorPermission(WORKER, 'call-1')
    await kill(); const sentBefore = f.sent.length
    await recover(); await vi.advanceTimersByTimeAsync(60000)
    expect(f.sent.length).toBe(sentBefore); expect(statuses()).toEqual(['waiting-for-coordinator', 'resolved'])
  })

  it.each([
    ['reused PTY identity (respawned session)', () => { f.spawned[WORKER] = 2000 }],
    ['origin pane gone', () => { delete f.panes['worker-pane'] }],
    ['no longer blocked (lifecycle unobserved while down)', () => { f.states[WORKER] = 'working' }],
  ])('%s restores as visibly unverified, never resolved or human-owned', async (_label, change) => {
    await emit(); await vi.advanceTimersByTimeAsync(5000)
    await kill(); change()
    await recover(); await vi.advanceTimersByTimeAsync(60000)
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
    expect(statuses()).toEqual(['waiting-for-coordinator', 'unverified'])
    expect(JSON.parse(f.inbox[1].params.content).instruction).toContain('not resolved')
    const record = f.sent.at(-1)
    expect(record).toMatchObject({ quiet: true }); expect(record.intendedResponder.kind).not.toBe('human')
    expect(record.detail).toContain('Status unknown after restart')
    expect(journal()[0].state).toBe('unverified')
  })

  it('a stale escalated episode becomes unverified silently', async () => {
    await emit(); await vi.advanceTimersByTimeAsync(30001)
    await kill(); f.spawned[WORKER] = 2000; const sentBefore = f.sent.length, inboxBefore = f.inbox.length
    await recover()
    expect(f.sent.length).toBe(sentBefore); expect(f.inbox.length).toBe(inboxBefore); expect(journal()[0].state).toBe('unverified')
  })

  it("460 admission:no-human-action: journal failure cannot turn an unconfirmed request into a human interrupt", async () => {
    writeFileSync(join(f.userData, 'not-a-dir'), ''); f.userData = join(f.userData, 'not-a-dir')
    await emit()
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
    f.userData = resolve(f.userData, '..')
  })

  it("460 admission:no-human-action: partial persistence failure can replay a quiet receipt but cannot cause an interrupt", async () => {
    await emit(); await flush()
    chmodSync(join(f.userData, 'notifications'), 0o500) // Later state writes fail.
    await vi.advanceTimersByTimeAsync(30001); await flush()
    expect(alerts()).toHaveLength(0)
    expect(journal()[0].state).toBe('waiting') // Durable escalated mark was lost.
    await kill(); await recover(); await vi.advanceTimersByTimeAsync(60000)
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0) // At-least-once: a new process has no native cap memory.
  })
})

describe('2. bounded, coalesced episode records', () => {
  it("460 human:native-permission: repeated updates coalesce into one journal record and at most one waiting plus one terminal inbox record", async () => {
    for (let i = 0; i < 8; i++) { await emit('', 'Same prompt'); await vi.advanceTimersByTimeAsync(3000) }
    await flush(); expect(journal()).toHaveLength(1); expect(f.inbox).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10000); await flush()
    expect(journal()).toHaveLength(1); expect(journal()[0].state).toBe('escalated'); expect(statuses()).toEqual(['waiting-for-coordinator', 'escalated-to-human'])
    ;(await import('./permission-coordinator')).settleCoordinatorPermission(WORKER); await flush()
    expect(journal()).toHaveLength(1); expect(journal()[0].state).toBe('resolved')
    expect(alerts()).toHaveLength(1)
  })

  it('a completion during publication is published after, never before, the waiting record', async () => {
    let release!: () => void
    f.inboxGate = new Promise(r => { release = r })
    const routed = emit()
    await until(() => f.inboxCalls > 0)
    ;(await import('./permission-coordinator')).settleCoordinatorPermission(WORKER, 'call-1')
    release(); await routed; await vi.advanceTimersByTimeAsync(60000); await flush()
    expect(statuses()).toEqual(['waiting-for-coordinator', 'resolved']); expect(alerts()).toHaveLength(0)
    expect(journal()[0].state).toBe('resolved')
  })

  it('terminal records are kept for the dedupe window and pruned after it', async () => {
    const { settleCoordinatorPermission } = await import('./permission-coordinator')
    const { EPISODE_TERMINAL_RETENTION_MS } = await import('./permission-episodes')
    await emit('call-1'); settleCoordinatorPermission(WORKER, 'call-1')
    await vi.advanceTimersByTimeAsync(EPISODE_TERMINAL_RETENTION_MS - 1000)
    await emit('call-2'); settleCoordinatorPermission(WORKER, 'call-2'); await flush()
    expect(journal().map(e => e.origin.incidentId)).toEqual([`${WORKER}:call-1`, `${WORKER}:call-2`])
    await vi.advanceTimersByTimeAsync(2000)
    await emit('call-3'); await flush()
    expect(journal().map(e => [e.origin.incidentId, e.state])).toEqual([[`${WORKER}:call-2`, 'resolved'], [`${WORKER}:call-3`, 'waiting']])
  })

  it('journal capacity: unresolved and live terminal identity are kept; admission fails instead', async () => {
    const { PermissionEpisodeJournal, EPISODE_CAPACITY } = await import('./permission-episodes')
    const file = join(f.userData, 'capacity.json')
    const episode = (i: number, state: string, sessionId = 'origin-live') => ({ id: `e${i}`, key: `k${i}`, origin: { paneId: 'p', sessionId }, lead: { paneId: 'l', sessionId: 'ls', name: 'L' },
      payload: { title: 't', severity: 'warn', agentNotice: { kind: 'permission' } }, createdAt: 1, deadlineAt: 2, updatedAt: Date.now(), state, ...(state === 'resolved' ? { terminalAt: Date.now() } : {}) })
    const live = (e: { origin: { sessionId: string } }) => e.origin.sessionId !== 'dead'
    const full = Array.from({ length: EPISODE_CAPACITY }, (_, i) => episode(i, i % 2 ? 'waiting' : 'escalated'))
    writeFileSync(file, JSON.stringify({ schema: 1, episodes: full }))
    await expect(new PermissionEpisodeJournal(() => file).admit(episode(9999, 'waiting') as any, live)).rejects.toThrow(/capacity/)
    expect(JSON.parse(readFileSync(file, 'utf8')).episodes).toHaveLength(EPISODE_CAPACITY)
    writeFileSync(file, JSON.stringify({ schema: 1, episodes: [...full.slice(1), episode(7000, 'resolved')] }))
    await expect(new PermissionEpisodeJournal(() => file).admit(episode(9999, 'waiting') as any, live)).rejects.toThrow(/capacity/)
    writeFileSync(file, JSON.stringify({ schema: 1, episodes: [...full.slice(1), episode(7000, 'resolved', 'dead')] }))
    await new PermissionEpisodeJournal(() => file).admit(episode(9999, 'waiting') as any, live)
    const kept = JSON.parse(readFileSync(file, 'utf8')).episodes
    expect(kept).toHaveLength(EPISODE_CAPACITY); expect(kept.some((e: any) => e.id === 'e7000')).toBe(false)
    expect(kept.filter((e: any) => e.state !== 'resolved')).toHaveLength(EPISODE_CAPACITY)
  })

  it("460 admission:no-human-action: capacity pressure cannot grant an unconfirmed request human-action authority", async () => {
    const { EPISODE_CAPACITY } = await import('./permission-episodes')
    f.panes['other-pane'] = { paneId: 'other-pane', sessionId: 'other-live', kind: 'codex', tabId: 'other-tab' }
    f.states['other-live'] = 'blocked'; f.spawned['other-live'] = 500
    f.pending['other-live'] = Array.from({ length: EPISODE_CAPACITY }, (_, i) => `call:c${i}`)
    mkdirSync(join(f.userData, 'notifications'), { recursive: true })
    writeFileSync(journalFile(), JSON.stringify({ schema: 1, episodes: Array.from({ length: EPISODE_CAPACITY }, (_, i) => ({
      id: `${'a'.repeat(64)}:00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, key: `key-${i}`,
      origin: { paneId: 'other-pane', sessionId: 'other-live', spawnedAt: 500, incidentId: `other-live:c${i}` }, lead: { paneId: 'lead-pane', sessionId: 'lead-live', name: 'Atlas' },
      payload: { title: 'Codex needs approval', severity: 'warn', ttlMs: 0, agentNotice: { kind: 'permission', sessionId: 'other-live', paneId: 'other-pane', incidentId: `other-live:c${i}` } },
      createdAt: 1, deadlineAt: 2, updatedAt: 3, escalatedAt: 3, state: 'escalated' })) }))
    await emit()
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0)
    expect(journal()).toHaveLength(EPISODE_CAPACITY); expect(journal().every(e => e.state === 'escalated')).toBe(true)
  })

  it('inbox prune selection never touches unrelated records or unresolved obligations', async () => {
    const { prunablePermissionUpdates, COORDINATOR_UPDATE_AUTHOR: author, EPISODE_TERMINAL_RETENTION_MS: window } = await import('./permission-episodes')
    const id = (n: number) => `${String(n).repeat(64)}:00000000-0000-0000-0000-00000000000${n}`
    const now = 10 * window, old = now - window - 1, recent = now - 1000
    const updates = [
      { recipientId: 'pane:lead', requestKey: 'direction:run-1', author: 'Graph runner', availableAt: old },
      { recipientId: 'pane:lead', requestKey: `permission:${id(1)}:resolved`, author: 'Some agent', availableAt: old },
      { recipientId: 'pane:lead', requestKey: 'review-return:x', author, availableAt: old },
      { recipientId: 'pane:lead', requestKey: `permission:${id(2)}`, author, availableAt: old }, // waiting in journal
      { recipientId: 'pane:lead', requestKey: `permission:${id(3)}`, author, availableAt: old }, // terminal, expired
      { recipientId: 'pane:lead', requestKey: `permission:${id(3)}:resolved`, author, availableAt: old },
      { recipientId: 'pane:lead', requestKey: `permission:${id(4)}:unverified`, author, availableAt: old }, // terminal, within window
      { recipientId: 'pane:lead', requestKey: `permission:${id(5)}`, author, availableAt: old }, // journal pruned, expired terminal evidence
      { recipientId: 'pane:lead', requestKey: `permission:${id(5)}:resolved`, author, availableAt: old },
      { recipientId: 'pane:lead', requestKey: `permission:${id(6)}`, author, availableAt: old }, // journal lost, no terminal evidence
      { recipientId: 'pane:lead', requestKey: `permission:${id(7)}:escalated-to-human`, author, availableAt: old }, // journal lost, human-owned, kept
    ]
    const episodes = [{ id: id(2), state: 'waiting' as const, updatedAt: old }, { id: id(3), state: 'resolved' as const, terminalAt: old, updatedAt: old },
      { id: id(4), state: 'unverified' as const, terminalAt: recent, updatedAt: recent }]
    expect(prunablePermissionUpdates(updates, episodes, now).map(u => u.requestKey)).toEqual([
      `permission:${id(3)}`, `permission:${id(3)}:resolved`, `permission:${id(5)}`, `permission:${id(5)}:resolved`])
  })
})

/** The actual queue-input callback records the receipt that routing consumes. */
async function queueInput(caller: string, body: Record<string, unknown>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const script = ts.transpileModule(source.slice(start, source.indexOf("  app.get('/api/agents/interactions'", start)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const pty = await import('./pty-manager')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {}, callerSession: () => caller,
    tabStore: (await import('./tab-store')).tabStore, interactions: (await import('./agent-interactions')).interactions,
    ptyManager: pty.ptyManager, AgentNotReadyError: pty.AgentNotReadyError, sanitizePasteBody: pty.sanitizePasteBody,
    transcriptTargetForPane: (await import('./agent-receipt')).transcriptTargetForPane, watchAgentTranscript: async () => null, queueInputOutcome: (await import('./queue-input-confirm')).queueInputOutcome, parkedResponse: (await import('./queue-input-confirm')).parkedResponse, hookSender: (await import('./hook-envelope')).hookSender, pushToast: (await import('./toast')).pushToast,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), writableEnded: false }
  await handle({ body: { sessionId: WORKER, prompt: 'Do the task', ...body }, header: () => undefined }, res)
  expect(res.status).toHaveBeenCalledWith(200)
  return f.receipts.at(-1)
}

describe('3. coordinator authority', () => {
  beforeEach(() => { f.receipts = [] })
  it('a legitimate delegation from the exact live caller routes inbox-first, with no group needed', async () => {
    const receipt = await queueInput('lead-live', { interactionKind: 'delegation' })
    expect(receipt).toMatchObject({ kind: 'delegation', status: 'delivered', source: { paneId: 'lead-pane', sessionId: 'lead-live' }, target: { paneId: 'worker-pane', sessionId: WORKER } })
    expect(receipt.source).not.toHaveProperty('coordinator')
    await emit('')
    expect(f.inbox.map(u => u.params.recipientId)).toEqual(['pane:lead-pane']); expect(alerts()).toHaveLength(0)
  })
  it("460 admission:no-human-action: forged coordinator metadata in the request or a stored flag confers nothing", async () => {
    const receipt = await queueInput('rogue-live', { interactionKind: 'message', coordinator: true, source: { paneId: 'lead-pane', sessionId: 'lead-live', coordinator: true } })
    expect(receipt.source).toMatchObject({ paneId: 'rogue-pane', sessionId: 'rogue-live' }); expect(receipt.source).not.toHaveProperty('coordinator')
    f.receipts.push({ ...delegation('lead-pane', 'lead-live'), kind: 'message', source: { paneId: 'lead-pane', sessionId: 'lead-live', tabId: 'lead-tab', title: 'Atlas', coordinator: true } })
    await emit('')
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
  })
  it.each(['Lead', 'Orchestrator'])("460 admission:no-human-action: group-only impersonation (%s) confers nothing", async group => {
    f.groups['rogue-tab'] = group
    await queueInput('rogue-live', { interactionKind: 'message' })
    await emit('')
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0)
  })
  it.each([
    ['source PTY respawned', () => { f.panes['lead-pane'].sessionId = 'lead-new' }],
    ['target PTY stale', () => { f.receipts[0].target.sessionId = 'worker-old' }],
    ['newest delegation stale; an older one is not substituted', () => { f.receipts.push(delegation('rogue-pane', 'rogue-old', { at: Date.now() + 1 })) }],
    ['unresolved caller (names/cwd only)', () => { f.receipts[0].source = { sessionId: 'external', title: 'Atlas', cwd: '/same/project' } }],
    ['self-delegation', () => { f.receipts[0].source = { paneId: 'worker-pane', sessionId: WORKER, title: 'Lior' } }],
  ])("460 admission:no-human-action: %s preserves the unconfirmed request without interrupting the human", async (_label, change) => {
    await queueInput('lead-live', { interactionKind: 'delegation' })
    change()
    await emit('')
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
  })
  it('routine notices from a group-only sender stay quiet', async () => {
    await queueInput('rogue-live', { interactionKind: 'message' })
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    await pushAttributedAgentToast({ title: 'Progress', severity: 'info', ttlMs: 0 }, WORKER, 'routine')
    expect(f.sent.at(-1).quiet).toBe(true); expect(f.native).toHaveLength(0)
  })
  it("460 admission:no-human-action: current nested graph ownership routes to the nearest live lead, not a forged receipt", async () => {
    f.panes['owner-pane'] = { paneId: 'owner-pane', sessionId: 'owner-live', kind: 'claude', tabId: 'owner-tab' }
    f.runs = [
      { runId: 'root', nodes: { owner: { paneId: 'owner-pane', sessionId: 'owner-live' } } },
      { runId: 'middle', parentRunId: 'root', parentNodeId: 'owner', nodes: { lead: { paneId: 'lead-pane', sessionId: 'lead-live' } } },
      { runId: 'child', parentRunId: 'middle', parentNodeId: 'lead', nodes: { worker: { paneId: 'worker-pane', sessionId: WORKER } } },
    ]
    await queueInput('rogue-live', { interactionKind: 'message' })
    await emit('')
    expect(f.inbox.map(u => u.params.recipientId)).toEqual(['pane:lead-pane']); expect(alerts()).toHaveLength(0)
    f.runs[1].interrupted = true
    await emit('', 'A different prompt')
    expect(f.inbox).toHaveLength(1); expect(alerts()).toHaveLength(0)
  })
})

/** The actual /api/toast callback, as Claude's Notification hook reaches it. */
async function toastRequest(body: Record<string, unknown>, sessionId = WORKER) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const script = ts.transpileModule(source.slice(start, source.indexOf('  // ── Projects', start)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion, settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    applyCodexLifecycle: (await import('./agent-state-route')).applyCodexLifecycle,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => f.runs, graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: vi.fn(), setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => sessionId, tabStore: (await import('./tab-store')).tabStore,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body, header: () => undefined }, res)
  return res
}
const claudePermission = { title: 'Claude needs your permission', detail: 'Claude needs your permission to use Bash', kind: 'notification', paneId: WORKER, agent: 'claude', notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0 }
async function codexObserver(event: string, toolUseId?: string) {
  const { handleAgentState } = await import('./agent-state-route')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handleAgentState({ body: { paneId: WORKER, state: event === 'PermissionRequest' ? 'blocked' : 'working', event, toolUseId, detail: 'Run the tests' } } as never, res as never)
  expect(res.status).not.toHaveBeenCalled()
}

describe('4. human-request ordering', () => {
  it.each(['never', 'reject-late'] as const)("460 human:native-permission: Claude native permission is delivered at once with a %s history lookup; late completion adds nothing", async mode => {
    f.panes['worker-pane'].kind = 'claude'; f.history = mode
    const res = await toastRequest(claudePermission)
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    expect(alerts()[0].intendedResponder.kind).toBe('human'); expect(f.late).toBeDefined() // Delivered while the lookup is still pending.
    const sent = f.sent.length
    if (mode === 'never') f.late?.resolve([delegation('lead-pane', 'lead-live')]); else f.late?.reject(new Error('History unavailable'))
    await vi.advanceTimersByTimeAsync(120000); await flush()
    expect(f.sent.length).toBe(sent); expect(f.native).toHaveLength(1); expect(f.inbox).toHaveLength(0)
  })
  it("460 admission:no-human-action: explicit escalation and direct-user requests never wait on history", async () => {
    f.history = 'never'
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    await pushAttributedAgentToast({ title: 'Needs a decision', severity: 'warn', ttlMs: 0, agentNotice: { kind: 'permission', incidentId: 'decision', humanRequest: { basis: 'explicit-escalation', reason: 'Only the human can decide' } } }, WORKER)
    expect(alerts()).toHaveLength(0)
    f.relation = { 'pane:worker-pane': 'user' }
    await pushAttributedAgentToast({ title: 'Which option?', severity: 'warn', ttlMs: 0, agentNotice: { kind: 'question', incidentId: 'direct', needsYou: { ask: 'question' } } }, WORKER) // 341: a declared question
    await pushAttributedAgentToast({ title: 'Codex needs approval', detail: 'Direct pane', severity: 'warn', ttlMs: 0, agentNotice: { kind: 'permission', incidentId: `${WORKER}:call-2` } }, WORKER)
    expect(alerts()).toHaveLength(1); expect(alerts().map(a => a.intendedResponder.kind)).toEqual(['human'])
    f.late?.reject(new Error('late')); await vi.advanceTimersByTimeAsync(60000)
    expect(alerts()).toHaveLength(1); expect(f.inbox).toHaveLength(0)
  })
  it('global mute still wins', async () => {
    f.panes['worker-pane'].kind = 'claude'; f.history = 'never'; f.mute = true
    await toastRequest(claudePermission)
    f.late?.resolve([]); await vi.advanceTimersByTimeAsync(60000)
    expect(f.sent).toHaveLength(0); expect(f.native).toHaveLength(0); expect(f.inbox).toHaveLength(0)
  })
  it.each(['never', 'reject-late'] as const)("460 admission:no-human-action: an unconfirmed request with a %s lookup remains quiet after the attribution bound", async mode => {
    const { HISTORY_LOOKUP_TIMEOUT_MS } = await import('./agent-toast-routing')
    f.history = mode
    const pending = emit('')
    await vi.advanceTimersByTimeAsync(HISTORY_LOOKUP_TIMEOUT_MS - 1); expect(f.sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1); await pending
    expect(alerts()).toHaveLength(0); expect(f.sent.at(-1).attention.admission).toBe('none')
    if (mode === 'never') f.late!.resolve([delegation('lead-pane', 'lead-live')]); else f.late!.reject(new Error('History unavailable'))
    await vi.advanceTimersByTimeAsync(60000); await flush()
    expect(alerts()).toHaveLength(0); expect(f.inbox).toHaveLength(0)
  })
  it("460 human:native-permission: manual native Codex permission is human-first even with a current delegation", async () => {
    f.approval = 'manual'; f.pending[WORKER] = []
    await codexObserver('PermissionRequest', 'manual-1')
    expect(alerts()).toHaveLength(1); expect(alerts()[0].intendedResponder.kind).toBe('human'); expect(f.inbox).toHaveLength(0)
  })
  it("460 admission:no-human-action: an unresolved automatic observation stays quiet after the approval grace", async () => {
    f.pending[WORKER] = []
    await codexObserver('PermissionRequest', 'auto-1'); await vi.advanceTimersByTimeAsync(GRACE - 500)
    await codexObserver('PostToolUse', 'auto-1'); await vi.advanceTimersByTimeAsync(60000)
    expect(alerts()).toHaveLength(0); expect(f.inbox).toHaveLength(0)
    f.states[WORKER] = 'blocked'
    await codexObserver('PermissionRequest', 'auto-2'); await vi.advanceTimersByTimeAsync(GRACE - 1)
    expect(alerts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60000); await flush()
    expect(f.inbox).toHaveLength(0); expect(alerts()).toHaveLength(0)
  })
})

describe('regression floor', () => {
  it("460 admission:no-human-action: two undeclared escalations in one tab stay quiet without native banners", async () => {
    await emit('call-1', 'First'); await emit('call-2', 'Second')
    await vi.advanceTimersByTimeAsync(30001)
    expect(alerts()).toHaveLength(0); expect(f.native).toHaveLength(0)
  })
  it("460 human:native-permission: lead gone mid-grace still escalates at 30 s", async () => {
    await emit(''); delete f.panes['lead-pane']
    await vi.advanceTimersByTimeAsync(29000); expect(alerts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1001); expect(alerts()).toHaveLength(1)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
