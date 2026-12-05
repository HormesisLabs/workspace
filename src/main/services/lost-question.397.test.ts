import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification, isResumeIdleNudge } from '../../shared/agent-busy'


/**
 * 397 (a): a lead's open question to the founder was lost when Workspace woke that lead with another agent's ask (393
 * item 6, real agents on 287: "Which shop is it for?" was in Needs you; a worker's escalation was routed to the lead; the
 * lead took a turn to say it could not answer; its row was gone, unanswered). The rule that retired it: a turn that ends
 * without asking closes the pane's question (api-server's Stop → resolvePaneQuestion 'turn-end'). 297 r2 (F4) had already
 * stopped a TOOL boundary from closing an ask the turn ended on; the turn END still did.
 *
 * Now an ask a turn ended on is closed only on evidence: the human typed in that pane after it (or sent it a message
 * from a Workspace control), a newer ask from the pane replaces it, or the founder closes the card. A turn Workspace
 * started (a routed ask, a hook-delivered message, a typed delivery from another agent) proves nothing.
 * Harness: founder-alerts.297.test.ts (the real /api/toast route and toast.ts).
 */
const f = vi.hoisted(() => ({ sent: [] as Array<Record<string, any>>, natives: [] as string[], focused: false, typedAt: undefined as number | undefined }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => f.focused, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: Record<string, any>) => f.sent.push(p) } }] },
  Notification: class { title: string; constructor(o: { title: string }) { this.title = o.title } static isSupported() { return true } on() {} show() { f.natives.push(this.title) } close() {} },
  app: { getName: () => 'Workspace', getPath: () => '/tmp', focus: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'HormesisWorkspace', icon: null, iconDataUrl: null }) }), all: () => [] }) }) }),
  domains: {},
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ listContextUpdatesByAuthor: async () => [], memoryRequest: async () => ({}) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({}), humanKeyAt: () => f.typedAt, listSessions: () => [], getSpawnedAt: () => 0,
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() }),
} }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }),
  getAttentionMutesSync: () => [], setAttentionMutes: async () => undefined,
}))
vi.mock('./attention-policy-host', async (orig) => {
  const m = await orig<typeof import('./attention-policy-host')>()
  const { ATTENTION_DEFAULTS } = await import('../../shared/attention-policy')
  const host = new m.AttentionPolicyHost({ policy: () => structuredClone(ATTENTION_DEFAULTS), save: async () => undefined, audit: () => {}, now: () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() }, emitDigest: () => {} })
  return { ...m, attentionPolicyHost: () => host }
})
vi.mock('./permission-approvals-host', () => ({ approvals: () => ({ absorbNotice: async () => false }) }))
vi.mock('./pending-tool-call', () => ({ UNNAMEABLE: Symbol('unnameable'), lookupPendingToolCall: async () => undefined }))

// The panes of 2 Oct 07:45-07:59 (fixture labels), leads as the founder's sidebar has them.
const PANES = [
  { sessionId: 'pane-1', name: 'Elena U.', group: null, domainId: 'proj-elena' },
  { sessionId: 'pane-2', name: 'PM Roboshop Claude', group: 'Lead', domainId: 'proj-roboshop' },
  { sessionId: 'pane-4', name: 'BirdBite BigLead', group: 'Lead', domainId: 'proj-birdbite' },
  // Uma is a worker in the agent's project: Lena is her lead.
  { sessionId: 'pane-5', name: 'Uma I.', group: null, domainId: 'proj-hw' },
  { sessionId: 'pane-9', name: 'Lena T.', group: 'Lead', domainId: 'proj-hw' },
].map(p => ({ ...p, paneId: `leaf-${p.sessionId}`, tabId: `tab-${p.sessionId}` }))
const byPty = (id: string) => PANES.find(p => p.sessionId === id)
const leafOf = (p: typeof PANES[number]) => ({ id: p.paneId, sessionId: p.sessionId, paneKind: 'claude', claudeSessionId: `conv-${p.sessionId}`, agentIdentity: { name: p.name } })
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => { const p = byPty(id); return p ? { tabId: p.tabId, leaf: leafOf(p) } : null },
  findLeafBySession: (id: string) => { const p = byPty(id); return p ? { tabId: p.tabId, paneId: p.paneId } : null },
  findPaneById: (id: string) => { const p = PANES.find(x => x.paneId === id); return p ? { tabId: p.tabId, leaf: leafOf(p) } : null },
  getTabDisplayName: (id: string) => PANES.find(p => p.tabId === id)?.name, getTabDomainId: (id: string) => PANES.find(p => p.tabId === id)?.domainId, get: () => undefined,
  findClaudeTabByCwd: () => undefined,
  listActiveAgentPanes: () => PANES.map(p => ({ tabId: p.tabId, paneId: p.paneId, sessionId: p.sessionId, claudeSessionId: `conv-${p.sessionId}`, codexSessionId: null, kind: 'claude', displayName: p.name, group: p.group, domainId: p.domainId, cwd: '/x', title: p.name, tabTitle: p.name, tabColorId: null, lastActivityMs: 0 })),
} }))

type Hook = Record<string, unknown>
async function handler() {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const end = source.indexOf('  // ── Projects', start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const toast = await import('./toast')
  const { notificationContext } = await import('../../shared/agent-notification-policy')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot: toast.clearNativePermissionSlot, resolvePaneQuestion: toast.resolvePaneQuestion, settleCoordinatorPermission: () => {},
    pushToast: toast.pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge, applyCodexLifecycle: () => {},
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: () => {}, setCodexLifecycle: () => {}, getSpawnedAt: () => 0, getSession: (id: string) => byPty(id) ? {} : undefined },
    resolveAgentPane: () => undefined, callerSession: () => undefined, hookCaller: () => undefined, tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ all: () => [] }) }) }), domains: {}, basename: (p: string) => p.split('/').pop(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return async (body: Hook) => {
    const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
    await handle({ body: { cwd: '/Users/x/HW', agent: 'claude', ...body }, header: () => undefined }, res)
    // A route that threw answers 500 and emits nothing, which would pass every "nothing reached him" check for the wrong reason.
    expect(res.status).not.toHaveBeenCalled()
    return res
  }
}
const stop = (pane: string, lastMessage: string, extra: Hook = {}): Hook => ({ paneId: pane, claudeSessionId: `conv-${pane}`,
  kind: 'stop', title: 'Claude done', severity: 'info', ttlMs: 5000, lastMessage, ...extra })
const perm = (pane: string): Hook => ({ paneId: pane, claudeSessionId: `conv-${pane}`, kind: 'notification', notificationType: 'permission_prompt',
  title: 'Claude needs you', detail: 'Claude needs your permission to use Bash', severity: 'warn', ttlMs: 0 })

/** What reaches the founder at all (the renderer's one rule: not quiet, no `waitingFor`). */
const founderItems = () => f.sent.filter(p => p.title && !p.quiet && !p.waitingFor)
/** What FLASHES: a founder item that is not an in-place update and is not held to the record by the flash window. */
const flashes = () => founderItems().filter(p => !p.updateOnly && !p.noFlash)
  .map(p => ({ name: p.presentation?.agent?.name as string, kind: p.agentNotice?.kind as string, who: p.intendedResponder?.kind as string }))

beforeEach(() => {
  f.sent.length = 0; f.natives.length = 0; f.focused = false; f.typedAt = undefined
  vi.resetModules(); vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => { vi.useRealTimers() })

const ASK = 'The slogan is done.\n\nWhich shop is it for?'
const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-10T${hms}`))
const retired = (key: string) => f.sent.some(p => p.resolvedAttentionKey === key)

describe('397 (a): a turn Workspace started never retires the lead\'s own open ask to the founder', () => {
  it('the measured case: woken with a worker\'s routed escalation, the lead runs a tool and ends "I cannot answer": its row stays', async () => {
    const post = await handler()
    const { resolvePaneQuestion } = await import('./toast')
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    expect(card).toMatchObject({ intendedResponder: { kind: 'human' } })
    at('09:03:00'); resolvePaneQuestion('pane-4') // PostToolUse of the woken turn
    at('09:03:20'); await post(stop('pane-4', 'I cannot answer Ada\'s question about the staging password; that one is the founder\'s.'))
    expect(retired(card.attentionKey)).toBe(false)
  })

  it('several such turns in a row, none asking: still open', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    at('09:03:00'); await post(stop('pane-4', 'Noted Uma\'s delivery. Nothing else to do.'))
    at('09:09:00'); await post(stop('pane-4', 'Relayed the verdict to Uma.'))
    at('09:30:00'); await post(stop('pane-4', 'Lane 12 is closed. DELIVERED.'))
    expect(retired(card.attentionKey)).toBe(false)
  })

  it('keys he pressed BEFORE the ask are not an answer to it', async () => {
    const post = await handler()
    f.typedAt = Date.parse('2026-10-10T08:59:00')
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    at('09:03:00'); await post(stop('pane-4', 'I cannot answer that one.'))
    expect(retired(card.attentionKey)).toBe(false)
  })

  it('the woken lead re-ends on the same ask: no second flash, the card he sees is the one kept', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    at('09:03:00'); await post(stop('pane-4', 'I cannot answer that one.'))
    at('09:04:00'); await post(stop('pane-4', ASK))
    expect(retired(card.attentionKey)).toBe(false)
    expect(flashes()).toHaveLength(1)
  })
})

describe('397 (a): what does close it', () => {
  it('his answer: he typed in the pane after the ask, and the turn that followed ended without asking', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    f.typedAt = Date.parse('2026-10-10T09:01:00')
    at('09:01:30'); await post(stop('pane-4', 'For the bakery, then. Slogan adjusted. DELIVERED.'))
    expect(retired(card.attentionKey)).toBe(true)
    at('09:05:00'); await post(stop('pane-4', ASK))
    expect(flashes()).toHaveLength(2)
  })

  it('a newer ask from the pane replaces it (one row per pane, newest wins)', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', ASK, { incidentId: 'turn-1' }))
    const card = founderItems()[0]
    at('09:03:00'); await post(stop('pane-4', 'I cannot answer that one.', { incidentId: 'turn-2' }))
    at('09:06:00'); await post(stop('pane-4', 'Which shop is it for, and in which language?', { incidentId: 'turn-3' }))
    expect(retired(card.attentionKey)).toBe(true)
    expect(retired(founderItems()[1].attentionKey)).toBe(false)
  })

  it('the founder dismissing the card (unchanged)', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', ASK))
    const card = founderItems()[0]
    const { dispatchToastAction } = await import('./toast-actions')
    expect(dispatchToastAction(`founder-alert:dismissed:${card.attentionKey}`, card.id)).toBe(true)
  })

  it('an AskUserQuestion (it blocks the turn) is still closed by the end of that turn', async () => {
    const post = await handler()
    at('09:00:00'); await post({ ...perm('pane-4'), detail: 'Claude needs your permission to use AskUserQuestion' })
    const card = founderItems()[0]
    at('09:02:00'); await post(stop('pane-4', 'Done with the bakery slogan. DELIVERED.'))
    expect(retired(card.attentionKey)).toBe(true)
  })
})
