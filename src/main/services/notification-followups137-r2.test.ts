import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { IPC } from '../../shared/ipc-channels'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { AUTO_REVIEW_NOTICE_GRACE_MS as GRACE } from './agent-state-route'

// Round 2 (Owen items 1–2 + the founder.136 presentation amendment). Actual
// producers (Codex observer, /api/toast, /api/agents/queue-input), routing,
// coordinator, toast policy/presentation and native banner construction. Only
// Electron, PTY, tab, database, settings and store IO are substituted.
type Pane = { paneId: string; sessionId: string; kind: string; tabId: string; title?: string; name?: string; role?: string }
const f = vi.hoisted(() => ({
  userData: '', sent: [] as any[], native: [] as any[], navigations: [] as any[], inbox: [] as any[], receipts: [] as any[], runs: [] as any[],
  panes: {} as Record<string, Pane>, states: {} as Record<string, string>, spawned: {} as Record<string, number>, pending: {} as Record<string, string[]>,
  mute: false, approval: 'auto', project: 'Workspace' as string | undefined, history: 'ok' as 'ok' | 'never' | 'reject-late',
  late: [] as { resolve: (v: any) => void; reject: (e: Error) => void }[],
}))
vi.mock('electron', () => {
  const win = { isFocused: () => false, isMinimized: () => false, isDestroyed: () => false, restore() {}, show() {}, focus() {},
    webContents: { send: (channel: string, p: any) => channel === 'toast:push' ? f.sent.push(p) : f.navigations.push({ channel, p }) } }
  return {
    BrowserWindow: { getAllWindows: () => [win] },
    Notification: class { handlers: Record<string, () => void> = {}; constructor(public options: any) {} static isSupported() { return true } on(e: string, h: () => void) { this.handlers[e] = h } close() {} show() { f.native.push(this) } },
    app: { getName: () => 'Workspace', getPath: () => f.userData, focus() {} },
    nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
  }
})
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => f.project ? { name: f.project, icon: null, iconDataUrl: null } : undefined }) }) }) }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => f.runs }))
vi.mock('./memory', () => ({ memoryRequest: async (p: any) => { f.inbox.push(p); return { status: 'available' } }, pruneContextUpdates: async () => 0 }))
vi.mock('./settings', () => ({
  getAgentApprovalSync: () => f.approval,
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: f.mute, agentModes: {}, agentRelationships: {} }),
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({
  list: () => f.history === 'ok' ? Promise.resolve(f.receipts) : new Promise((resolve, reject) => { f.late.push({ resolve, reject }) }),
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
      if (hook?.event === 'PermissionRequest' && hook.toolUseId && !calls.includes(`call:${hook.toolUseId}`)) calls.push(`call:${hook.toolUseId}`)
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
  const leaf = (p: Pane) => ({ tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId, paneKind: p.kind, userTitle: p.title, agentIdentity: p.name ? { name: p.name, role: p.role, source: 'automatic' } : undefined } })
  return { tabStore: {
    findPaneBySessionId: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? leaf(p) : undefined },
    findPaneById: (id: string) => f.panes[id] ? leaf(f.panes[id]) : undefined,
    findLeafBySession: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? { tabId: p.tabId, paneId: p.paneId } : null },
    listActiveAgentPanes: () => Object.values(f.panes).map(p => ({ sessionId: p.sessionId, paneId: p.paneId, tabId: p.tabId, domainId: 'project', title: p.paneId, kind: p.kind })),
    get: () => ({ domainId: f.project ? 'project' : undefined }),
    getTabDisplayName: () => undefined,
    getTabDomainId: () => f.project ? 'project' : undefined,
  } }
})

const WORKER = 'lior-live'
const LONG = 'pnpm vitest run src/renderer/views/HomeActivityMap.test.tsx --reporter=verbose -t "selection-induced scroll"'
const alerts = () => f.sent.filter(n => !n.quiet && !n.resolvedAttentionKey)
const JARGON = /coordinator inbox grace|Coordinator:|Needs your answer|responder unknown/i

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'notif137r2-'))
  Object.assign(f, { sent: [], native: [], navigations: [], inbox: [], runs: [], mute: false, approval: 'auto', project: 'Workspace', history: 'ok', late: [] })
  f.panes = {
    'lior-pane': { paneId: 'lior-pane', sessionId: WORKER, kind: 'codex', tabId: 'lior-tab', name: 'Lior', role: 'Backend' },
    'pm-pane': { paneId: 'pm-pane', sessionId: 'pm-live', kind: 'claude', tabId: 'pm-tab', title: 'Hormesis Workspace PM' },
  }
  f.states = { [WORKER]: 'working', 'pm-live': 'working' }
  f.spawned = { [WORKER]: 1000, 'pm-live': 900 }
  f.pending = { [WORKER]: [] }
  f.receipts = []
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

/** The actual queue-input callback records the Orchestrator → Lior delegation. */
async function delegate(caller = 'pm-live', target = WORKER) {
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
  await handle({ body: { sessionId: target, prompt: 'Verify the reproduced selection-induced scroll', interactionKind: 'delegation' }, header: () => undefined }, res)
  expect(f.receipts.at(-1)).toMatchObject({ kind: 'delegation', status: 'delivered' })
  f.sent = [] // The delivery confirmation toast is not under test.
}
/** The actual Codex observer endpoint, as the PermissionRequest hook reaches it. */
async function codex(event: string, toolUseId?: string, detail = LONG, paneId = WORKER) {
  const { handleAgentState } = await import('./agent-state-route')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handleAgentState({ body: { paneId, state: event === 'PermissionRequest' ? 'blocked' : 'working', event, toolUseId, detail } } as never, res as never)
  expect(res.status).not.toHaveBeenCalled()
}
/** The actual /api/toast callback, as Claude's Notification hook reaches it. */
async function claudeToast(body: Record<string, unknown>, sessionId: string) {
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
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: (id: string) => { f.states[id] = 'blocked' }, setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => sessionId, tabStore: (await import('./tab-store')).tabStore,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body: { paneId: sessionId, ...body }, header: () => undefined }, res)
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
}
/** The ACTUAL installed Codex hook script turns a hook payload into the observer body. */
async function codexHook(payload: Record<string, unknown>, paneId = WORKER) {
  const { codexStateScript } = await import('./codex-hooks')
  const callbacks: Record<string, (data?: string) => void> = {}
  let body: any
  runInNewContext(codexStateScript('/fixture-key', 7020), {
    setTimeout: () => 1, process: { env: { HORMESIS_PANE_ID: paneId }, exit: () => {}, stdin: { setEncoding: () => {}, on: (name: string, cb: any) => { callbacks[name] = cb } } },
    require: (name: string) => name === 'node:crypto' ? crypto : name === 'node:fs' ? { readFileSync: () => 'fixture-key' } : { request: () => ({ on: () => {}, end: (raw: string) => { body = JSON.parse(raw) } }) },
  })
  callbacks.data(JSON.stringify(payload)); callbacks.end()
  const { handleAgentState } = await import('./agent-state-route')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handleAgentState({ body } as never, res as never)
  expect(res.status).not.toHaveBeenCalled()
  return body
}
function expectNoCoordinatorWork() {
  expect(f.inbox).toHaveLength(0)
  expect(existsSync(join(f.userData, 'notifications', 'permission-episodes.json'))).toBe(false)
}

describe('native Codex routing (Owen item 1)', () => {
  it("460 human:native-permission: a delegated manual request keeps its origin headline and navigation", async () => {
    await delegate(); f.approval = 'manual'
    await codex('PermissionRequest', 'call-1')
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    const card = alerts()[0]
    expect(card.title).toBe('Lior (Backend) needs approval: pnpm vitest run src/renderer/views/HomeActivityMap.test.tsx…')
    expect(card.title.startsWith('Lior')).toBe(true); expect(card.title).not.toContain('Hormesis Workspace PM')
    expect(card.detail).toBe(`Requested: ${LONG}`)
    expect(card.presentation).toMatchObject({ kind: 'approval', label: 'Needs approval', action: LONG, coordinator: undefined,
      agent: { name: 'Lior', role: 'Backend', project: 'Workspace', provider: 'codex' }, showAgent: { paneId: 'lior-pane', tabId: 'lior-tab', domainId: 'project' } })
    expect(card.actions).toEqual(expect.arrayContaining([{ label: 'Show agent', action: 'show-agent' }, { label: 'Not a question', action: expect.stringMatching(/^needs-you:not-ask:/) }])) // 341 (5)
    expect(card.intendedResponder).toEqual({ kind: 'human', basis: 'native-permission', reason: 'Only you can approve this request' })
    expect(`${card.title} ${card.detail} ${card.intendedResponder.reason}`).not.toMatch(JARGON)
    // Native banner: the project once, as the prefix (201: the headline no longer carries it); no coordinator-first body.
    const banner = f.native[0].options
    expect(banner.title.startsWith('Workspace · Lior (Backend) needs approval')).toBe(true)
    expect(banner.body.startsWith('Requested: pnpm vitest')).toBe(true); expect(`${banner.title} ${banner.body}`).not.toMatch(JARGON)
    // Clicking the banner drills to the origin pane, never the coordinator.
    f.native[0].handlers.click()
    expect(f.navigations).toEqual([{ channel: IPC.WINDOW_REQUEST_NAVIGATE, p: { tabId: 'lior-tab', domainId: 'project', domainName: 'Workspace', paneId: 'lior-pane' } }])
    await vi.advanceTimersByTimeAsync(120000)
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1); expectNoCoordinatorWork()
    // 341 (3) and r2 (c): the two timers left are the stale-card sweeps (Codex cards, 30 s; every open card, 60 s),
    // never a coordinator deadline.
    expect(vi.getTimerCount()).toBe(2) // No coordinator deadline armed.
  })

  it('eligible auto-approved request inside the grace produces no alert, card or coordinator work', async () => {
    await delegate()
    await codex('PermissionRequest', 'call-1'); await vi.advanceTimersByTimeAsync(GRACE - 500)
    await codex('PostToolUse', 'call-1'); await vi.advanceTimersByTimeAsync(120000)
    expect(f.sent.filter(n => !n.resolvedAttentionKey)).toHaveLength(0) // Only the exact-call resolution notice.; expect(f.native).toHaveLength(0); expectNoCoordinatorWork()
  })

  it.each(['never', 'reject-late'] as const)("460 human:native-permission: a %s history lookup never delays delivery and adds nothing later; the lead stays unnamed, not invented", async mode => {
    f.receipts = [{ id: 'd1', at: Date.now(), kind: 'delegation', status: 'delivered', text: 'brief', truncated: false,
      source: { paneId: 'pm-pane', sessionId: 'pm-live', tabId: 'pm-tab', title: 'PM' }, target: { paneId: 'lior-pane', sessionId: WORKER } }]
    f.history = mode; f.approval = 'manual'
    await codex('PermissionRequest', 'call-1'); await vi.advanceTimersByTimeAsync(GRACE)
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    expect(alerts()[0].detail).toBe(`Requested: ${LONG}`); expect(alerts()[0].presentation.coordinator).toBeUndefined()
    expect(alerts()[0].intendedResponder.reason).toBe('Only you can approve this request')
    for (const lookup of f.late) mode === 'never' ? lookup.resolve(f.receipts) : lookup.reject(new Error('History unavailable'))
    await vi.advanceTimersByTimeAsync(120000)
    expect(f.sent).toHaveLength(1); expect(f.native).toHaveLength(1); expectNoCoordinatorWork()
  })

  it("460 human:native-permission: manual prompts interrupt; automatic ID-less observations do not", async () => {
    await delegate()
    f.approval = 'manual'
    await codex('PermissionRequest', 'manual-1', 'git push origin main')
    expect(alerts()).toHaveLength(1); expect(alerts()[0].title).toBe('Lior (Backend) needs approval: git push origin main')
    f.approval = 'auto'
    await vi.advanceTimersByTimeAsync(21000)
    await codex('PermissionRequest', undefined, 'rm -rf dist')
    expect(alerts()).toHaveLength(1); expect(alerts()[0].intendedResponder.kind).toBe('human'); expect(f.native).toHaveLength(1)
    expectNoCoordinatorWork()
  })

  it("460 human:native-permission: repeated unresolved prompts update one card without another sound/banner; a genuinely new request alerts", async () => {
    await delegate(); f.approval = 'manual'
    await codex('PermissionRequest', 'call-1', 'npm test')
    for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(40000); await codex('PermissionRequest', 'call-1', 'npm test') }
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    expect(f.sent.slice(1).every(n => n.quiet && n.updateOnly && n.attentionKey === alerts()[0].attentionKey)).toBe(true)
    expect(f.sent.at(-1).title).toBe(alerts()[0].title)
    await codex('PostToolUse', 'call-1'); await vi.advanceTimersByTimeAsync(21000)
    await codex('PermissionRequest', 'call-2', 'npm test')
    expect(alerts()).toHaveLength(2); expect(f.native).toHaveLength(2); expectNoCoordinatorWork()
  })

  it("460 admission:no-human-action: unconfirmed permission-kind requests remain board-only", async () => {
    await delegate()
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    await pushAttributedAgentToast({ title: 'May I deploy the preview?', severity: 'warn', ttlMs: 0, source: { tabId: 'lior-tab', domainId: 'project' } }, WORKER, 'permission')
    expect(alerts()).toHaveLength(0); expect(f.sent.at(-1)).toMatchObject({ quiet: true, attention: { admission: 'none' } })
    expect(f.inbox).toHaveLength(0)
  })

  it("460 human:native-permission: a Codex PermissionRequest with empty tool_input shows no invented command (actual hook script → observer → card/banner)", async () => {
    await delegate()
    f.approval = 'manual'
    const body = await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec_command', tool_input: {}, tool_use_id: 'call-empty' })
    expect(body.detail).toBe('Review the native permission prompt in this agent') // The producer's fallback text reaches presentation.
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    const card = alerts()[0]
    expect(card.title).toBe('Lior (Backend) needs approval')
    expect(card.detail).not.toContain('Requested:')
    expect(card.detail).toBe('Open the agent to see what it wants to run') // No history snapshot yet, so no lead is named.
    expect(card.presentation.action).toBeUndefined()
    expect(`${card.title} ${card.detail} ${f.native[0].options.title} ${f.native[0].options.body}`).not.toMatch(/Review the native permission prompt/)
    expectNoCoordinatorWork()
  })

  it('global mute still wins', async () => {
    f.mute = true; f.approval = 'manual'
    await codex('PermissionRequest', 'call-1'); await vi.advanceTimersByTimeAsync(60000)
    expect(f.sent).toHaveLength(0); expect(f.native).toHaveLength(0); expectNoCoordinatorWork()
  })
})

describe('Claude native permission presentation (amendment)', () => {
  it("460 human:native-permission: a graph-delegated Claude permission names the origin and tool, the lead only in details", async () => {
    f.panes['ada-pane'] = { paneId: 'ada-pane', sessionId: 'ada-live', kind: 'claude', tabId: 'ada-tab', name: 'Ada', role: 'Frontend' }
    f.runs = [{ runId: 'run-1', launchedBy: { sessionId: 'pm-live' }, nodes: { ada: { paneId: 'ada-pane', sessionId: 'ada-live' } } }]
    await claudeToast({ agent: 'claude', kind: 'notification', notificationType: 'permission_prompt', title: 'Claude needs your permission', detail: 'Claude needs your permission to use Bash', severity: 'warn', ttlMs: 0 }, 'ada-live')
    expect(alerts()).toHaveLength(1); expect(f.native).toHaveLength(1)
    const card = alerts()[0]
    expect(card.title).toBe('Ada (Frontend) needs approval: use Bash')
    expect(card.detail).toBe("Requested: use Bash · Open the agent to see the exact command · Your agent's lead couldn't approve this (lead: Hormesis Workspace PM)")
    expect(card.presentation.showAgent).toEqual({ paneId: 'ada-pane', tabId: 'ada-tab', domainId: 'project' })
    expect(`${card.title} ${card.detail}`).not.toMatch(JARGON); expectNoCoordinatorWork()
  })

  it("460 human:native-permission: missing agent, role, project, lead and command stay honestly unspecified", async () => {
    f.panes['anon-pane'] = { paneId: 'anon-pane', sessionId: 'anon-live', kind: 'claude', tabId: 'anon-tab' }
    f.project = undefined
    await claudeToast({ agent: 'claude', kind: 'notification', notificationType: 'permission_prompt', title: 'Claude needs your permission', detail: 'Claude needs your permission', severity: 'warn', ttlMs: 0 }, 'anon-live')
    const card = alerts()[0]
    // 282: never nameless: a pane with no name is named by its session.
    expect(card.title).toBe('Session anon-liv (project not recorded) needs approval')
    expect(card.detail).toBe('Open the agent to see what it wants to run')
    expect(card.presentation).toMatchObject({ agent: { name: 'Session anon-liv', role: undefined, project: undefined, provider: 'claude' }, action: undefined, coordinator: undefined, explanation: undefined })
    expect(card.intendedResponder.reason).toBe('Only you can approve this request')
    expect(`${card.title} ${card.detail}`).not.toMatch(/lead|coordinator|unknown/i)
  })
})

describe('other actionable notices never lead with the coordinator (user report)', () => {
  it("460 human:declared-decision: an explicit escalation from a lead-named agent keeps its own request in the headline", async () => {
    f.panes['prod-pane'] = { paneId: 'prod-pane', sessionId: 'prod-live', kind: 'claude', tabId: 'prod-tab', title: 'PROD Lead' }
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    await pushAttributedAgentToast({ title: 'PROD Lead: 3 decisions before the release', detail: 'Choose the rollout window, the flag default and the rollback owner.', severity: 'warn', ttlMs: 0, source: { tabId: 'prod-tab', domainId: 'project' },
      agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: 'Only the human can decide' } } }, 'prod-live')
    const card = alerts()[0]
    expect(card.title).toBe('PROD Lead needs your answer: PROD Lead: 3 decisions before the release')
    expect(card.detail).toBe('Choose the rollout window, the flag default and the rollback owner.')
    expect(`${card.title} ${card.detail}`).not.toMatch(/Coordinator/)
    expect(card.actions).toEqual(expect.arrayContaining([{ label: 'Show agent', action: 'show-agent' }, { label: 'Not a question', action: expect.stringMatching(/^needs-you:not-ask:/) }])) // 341 (5)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
