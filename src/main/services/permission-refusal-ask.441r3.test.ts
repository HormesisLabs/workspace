import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { PERMISSION_DENIED_EVENT, refusalIncident } from '../../shared/permission-refusal'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

/**
 * 441 r3 · the founder, 18 Oct (tmp/next191/441-stale-permissions/founder-refusal-ask.png): "the agent — Marketing Lead
 * asks: The permission check refuse…" sat in Needs-you for 43 min with "Open to answer"; the agent had moved on. Rulings:
 * (a) the ask retires once the agent completes a later tool call, or ends its turn on a final message that does not
 * repeat the refused request; (b) still there after 15 min with the agent idle, it moves to the agent's lead; (c) its
 * title names what was refused in plain words; (d) it is shown once per refused call, never re-raised.
 *
 * Through the REAL ask source: /api/agent-permission-denied (the PermissionDenied hook), /api/agent-tool-done and the
 * Stop branch of /api/toast (sliced out of api-server.ts, as permission-refusal-route.421.test.ts does), the real
 * refusal host and ledger, the real routing and toast store. Only the owner lookup and the owner's inbox are faked.
 */
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], state: 'idle', typedAt: undefined as number | undefined, owner: null as any, routed: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 'uma-live': f.state }), humanKeyAt: () => f.typedAt, hookIsForeign: () => false,
  getSession: (id: string) => id === 'uma-live' ? { kind: 'claude' } : undefined,
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./tab-store', () => {
  const pane = { tabId: 'uma-tab', leaf: { id: 'uma-pane', sessionId: 'uma-live', paneKind: 'claude', agentIdentity: { name: 'Uma D.', role: 'Marketing Lead' } } }
  return { tabStore: {
    findPaneBySessionId: (id: string) => id === 'uma-live' ? pane : undefined,
    findLeafBySession: (id: string) => id === 'uma-live' ? { tabId: 'uma-tab', paneId: pane.leaf.id } : null,
    findPaneById: () => undefined, getTabDomainId: () => 'marketing',
    get: () => ({ domainId: 'marketing' }), getTabDisplayName: () => 'Uma D.',
  } }
})
// The lead: who owns the pane, and its inbox taking the ask (the coordinator's own publication is not under test).
vi.mock('./question-coordinator', async (orig) => {
  const real = await orig<typeof import('./question-coordinator')>()
  return { ...real,
    resolveQuestionOwner: async () => f.owner,
    routeQuestionToOwner: async (payload: unknown, owner: unknown, notice: unknown) => { f.routed.push({ payload, owner, notice }); return true },
  }
})

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'hw441r3-refusal-')); f.sent = []; f.state = 'idle'; f.typedAt = undefined; f.owner = null; f.routed = []
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

const KEY = 'ab12cd34ef56ab12cd34ef56'
const ROTATE = { paneId: 'uma-live', tool: 'mcp__hormesis-workspace__workspace_secrets_rotate', key: KEY, label: 'Secret-Store Writes', sessionId: 'conv-1' }
const DEL = { paneId: 'uma-live', tool: 'Bash', key: 'dddddddddddddddddddddddd', action: 'delete', sessionId: 'conv-1' }
const LEAD = { paneId: 'lena-pane', sessionId: 'lena-live', name: 'Lena T.' }

async function denied(body: Record<string, unknown>) {
  const { handlePermissionDenied } = await import('./permission-refusal-host')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handlePermissionDenied({ body } as any, res as any)
  return res
}

/** Run the production route callback, with transport and state IO substituted. */
async function route(kind: 'toast' | 'tool-done', body: Record<string, unknown>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const toolDone = kind === 'tool-done'
  const start = source.indexOf(toolDone ? "app.post('/api/agent-tool-done'" : "app.post('/api/toast'")
  const end = source.indexOf(toolDone ? '  // ── Toast' : '  // ── Projects', start)
  expect(start).toBeGreaterThan(0)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const host = await import('./permission-refusal-host')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion,
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, clearAgentBlockedOnToolUse: () => {}, setAgentHookState: () => {}, getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => 'uma-live',
    tabStore: (await import('./tab-store')).tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
    stopRefusal: host.stopRefusal, refusalToast: host.refusalToast, refusalToolRan: host.refusalToolRan,
    PERMISSION_DENIED_EVENT, refusalIncident,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body, header: () => undefined }, res)
  return res
}
const stop = (lastMessage: string, extra: Record<string, unknown> = {}) => route('toast', { paneId: 'uma-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage, severity: 'info', ttlMs: 5000, ...extra })
const toolDone = (toolKey = 'eeeeeeeeeeeeeeeeeeeeeeee') => route('tool-done', { paneId: 'uma-live', toolKey })
const cards = () => f.sent.filter(n => !n.resolvedAttentionKey && !n.updateOnly)
const card = () => cards().at(-1)
const resolved = () => f.sent.filter(n => n.resolvedAttentionKey).map(n => n.resolvedAttentionKey)
/** Her turn, still stopped on the refusal. */
const STILL = 'The permission check refused the secrets rotate again, so the new key is not in place. Your go in my pane unblocks it.'
/** Her later turn: on to other work, nothing asked about the rotate. */
const MOVED_ON = 'The launch copy is done: three headlines in COPY.md, the pricing table checked against the plan. DELIVERED: launch copy.'

describe('441 r3 · a refusal ask the agent has moved on from', () => {
  it('(c) the item names what was refused in plain words, and carries them for the Needs-you title', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await stop(STILL)
    expect(cards()).toHaveLength(1)
    expect(card().agentNotice.turnWait).toMatchObject({ rule: 'permission-denied', refused: 'secrets rotate' })
    expect(card().detail).toMatch(/^The permission check refused it/) // the detail is unchanged; the title is no longer it
  })

  it('(a) a later completed tool call retires the ask at once', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await stop(STILL)
    const key = card().attentionKey
    await toolDone()
    expect(resolved()).toContain(key)
  })

  it('(a) a turn that ends on a final message not repeating the refused request retires it', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await stop(STILL)
    const key = card().attentionKey
    const res = await stop(MOVED_ON)
    expect(resolved()).toContain(key)
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toHaveLength(1)
  })

  it('(a) refused and moved on in the same turn: nothing is raised at all', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    expect((await stop(MOVED_ON)).json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toEqual([])
  })

  it('(a) a final message that still asks for it keeps it (the 12 Oct case)', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await stop(STILL)
    const key = card().attentionKey
    await stop('Still blocked: I could not rotate the key; nothing new from my side.')
    expect(resolved()).not.toContain(key)
  })

  it('(d) a retired refused call is never raised again, though a later Stop\'s transcript read still lists it', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await stop(STILL)
    await toolDone()
    await stop(STILL, { turnRefusals: [{ tool: ROTATE.tool, key: KEY, label: ROTATE.label, callIds: ['1111aaaa2222bbbb'] }] })
    expect(cards()).toHaveLength(1)
    // A NEW refusal of the same action is a new call: it is its own ask.
    await denied({ ...ROTATE, callId: '3333cccc4444dddd' })
    await stop(STILL)
    // A new card (not an update of the closed one), under that ask's own incident.
    expect(cards()).toHaveLength(2)
    expect(card().agentNotice.incidentId).toBe(`refusal:${KEY}-1`)
    // And this one too closes when she moves on.
    const key = card().attentionKey
    await toolDone()
    expect(resolved()).toContain(key)
  })

  it('(d) the second refusal raised at once is one item, and a later tool call retires it for good', async () => {
    await denied({ ...ROTATE, callId: '1111aaaa2222bbbb' })
    await denied({ ...ROTATE, callId: '3333cccc4444dddd' })
    expect(cards()).toHaveLength(1)
    const key = card().attentionKey
    await toolDone()
    expect(resolved()).toContain(key)
    await stop(STILL, { turnRefusals: [{ tool: ROTATE.tool, key: KEY, callIds: ['1111aaaa2222bbbb', '3333cccc4444dddd'] }] })
    expect(cards()).toHaveLength(1)
  })
})

describe('441 r3 (b) · still there after 15 min with the agent idle: to the agent\'s lead', () => {
  it('moves the founder\'s card to the lead, without its founder-only mark, and closes the founder\'s card', async () => {
    f.owner = LEAD
    await denied({ ...DEL, callId: '1111aaaa2222bbbb' })
    await stop('I could not delete the old build folder. Run it yourself or give me your go.')
    expect(card().attention).toMatchObject({ to: 'founder', rule: 'refusal:founder-only' })
    const key = card().attentionKey
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1000)
    expect(f.routed).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.routed).toHaveLength(1)
    expect(f.routed[0].owner).toEqual(LEAD)
    expect(f.routed[0].notice).toMatchObject({ kind: 'question', sourceEvent: PERMISSION_DENIED_EVENT, paneId: 'uma-pane', incidentId: `refusal:${DEL.key}`, turnWait: { rule: 'permission-denied', refused: 'delete' } })
    expect(f.routed[0].notice.turnWait.founderOnly).toBeUndefined()
    expect(resolved()).toContain(key)
    // Moved once; never raised a second time.
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(f.routed).toHaveLength(1)
  })

  it('waits while the agent works, and moves once it is idle', async () => {
    f.owner = LEAD
    await denied({ ...DEL, callId: '1111aaaa2222bbbb' })
    await stop('I could not delete the old build folder. Run it yourself or give me your go.')
    f.state = 'working'
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(f.routed).toEqual([])
    f.state = 'awaiting'
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.routed).toHaveLength(1)
  })

  it('an agent with no lead keeps the founder\'s card: nothing moves, nothing is raised again', async () => {
    await denied({ ...DEL, callId: '1111aaaa2222bbbb' })
    await stop('I could not delete the old build folder. Run it yourself or give me your go.')
    const key = card().attentionKey
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(f.routed).toEqual([])
    expect(resolved()).not.toContain(key)
    expect(cards()).toHaveLength(1)
  })

  it('an ask retired before 15 min (the agent moved on) never moves', async () => {
    f.owner = LEAD
    await denied({ ...DEL, callId: '1111aaaa2222bbbb' })
    await stop('I could not delete the old build folder. Run it yourself or give me your go.')
    await toolDone()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(f.routed).toEqual([])
  })
})
