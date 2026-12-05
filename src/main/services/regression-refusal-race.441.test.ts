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
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], state: 'idle', typedAt: undefined as number | undefined, owner: null as any, routed: [] as any[], blockPublish: false, releasePublish: null as null | (()=>void) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async (req:any) => { if(f.blockPublish && req.action==='publishUpdate') { f.blockPublish=false; await new Promise<void>(resolve=>{f.releasePublish=resolve}) }; return {status:'available'} } }))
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

  }
})

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'hw441r3-refusal-')); f.sent = []; f.state = 'idle'; f.typedAt = undefined; f.owner = null; f.routed = []; f.blockPublish=false; f.releasePublish=null
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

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


describe('Hana: real coordinator publication vs refusal retirement',()=>{
 it.each(['before','during','none'])('moving on %s publication must not resurrect a refusal',async(when)=>{
  f.owner=LEAD;
  await denied({...DEL,callId:'1111aaaa2222bbbb'});
  await stop('I could not delete the old build folder. Run it yourself or give me your go.');
  const key=card().attentionKey;
  if(when==='before') await toolDone();
  f.blockPublish=when==='during';
  await vi.advanceTimersByTimeAsync(15*60_000);
  if(when==='during'){
   expect(f.releasePublish,'actual coordinator has reached its durable publication await').not.toBeNull();
   await toolDone();
   expect(resolved()).toContain(key);
   expect((await import('./permission-refusals')).openRefusals('uma-live')).toEqual([]);
   f.releasePublish!();
   await vi.advanceTimersByTimeAsync(0);
  }
  const held=(await import('./question-coordinator')).questionsForOwner(LEAD.paneId);
  expect(held.length,'a refusal retired during publication must not return as an open lead question').toBe(when==='none'?1:0);
 });
});
