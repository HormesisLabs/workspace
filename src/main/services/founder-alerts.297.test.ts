import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification, isResumeIdleNudge } from '../../shared/agent-busy'

interface ReplayRoute { at: number; time: string; title: string | null; originalTitle: string | null; sourceEvent: string | null; kind: string | null
  decision: string | null; idScope: string | null; recipient: string | null; quiet: boolean; pane: string | null; dedupeKey: string }
const replay: { source: string; routes: ReplayRoute[] } = JSON.parse(readFileSync(resolve('src/main/services/__fixtures__/founder-alerts-1002.json'), 'utf8'))

/**
 * 297: what FLASHES for the founder (a card over the terminal, a sound, an OS banner), driven through the real
 * /api/toast route slice, agent-toast-routing, attention routing, toast.ts and the attention policy. Only the
 * window, Electron and storage are faked.
 *
 * O3: a LEAD that ends its turn "I need your decision on X before I continue. Waiting for you." was classified as a
 * go-ahead and routed to the founder (`lead-question`), and then addressed to nobody: no `humanRequest`, no lead, so
 * `intendedResponder` said `unknown`, `waitingFor: 'unknown'`, and the renderer recorded it silently (the 178 rule).
 * The 2 Oct log shows exactly that for BirdBite BigLead: `recipient: 'unknown'` on both go-ahead routes.
 *
 * O1: one pane's asks flash once per window (FOUNDER_ALERT_WINDOW_MS) while the first is still open; a later one
 * updates the founder's record without a second flash unless what he must DO changes (a refusal after a go-ahead).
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

describe('297 O3: a lead that ends its turn waiting on the founder reaches him', () => {
  it.each([
    ['one paragraph (the 294 verifier V6 text)', 'I need your decision on the Roboshop pricing change before I continue. Waiting for you.'],
    ['the wait as its own closing paragraph', 'I need your decision on whether to ship the migration before I continue.\n\nWaiting for you.'],
    ['a decision asked "from you"', 'Branch is rebased and green.\n\nI need a decision from you on the schema before I continue.'],
  ])('%s: one named founder card addressed to him, in Needs you', async (_label, text) => {
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    const post = await handler()
    await post(stop('pane-4', text))
    expect(flashes()).toEqual([{ name: 'BirdBite BigLead', kind: 'question', who: 'human' }])
    expect(founderItems()[0].ttlMs).toBe(0)
    expect(f.natives).toHaveLength(1)
  })

  it.each([
    'I am waiting for the build.',
    'Waiting for the build to finish, then I will post the numbers.',
    'I need to wait for CI before I continue.',
    'Nothing is waiting for you; the lane is closed.',
    'Lane 273 r2 verified. DELIVERED.',
  ])('ordinary text never pages him: %s', async (text) => {
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    const post = await handler()
    await post(stop('pane-4', text))
    expect(founderItems()).toEqual([])
    expect(f.natives).toEqual([])
  })

  it('a WORKER\'s go-ahead still goes to its lead, never to the founder', async () => {
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    const post = await handler()
    await post(stop('pane-5', 'I need your decision on the retry budget before I continue. Waiting for you.'))
    expect(flashes()).toEqual([])
  })
})

describe('297 O1: one pending ask per pane is one founder alert', () => {
  it('a lead re-ending its turn on the SAME go-ahead 5 min later does not flash again; the visible card is updated in place', async () => {
    const post = await handler()
    vi.setSystemTime(new Date('2026-10-02T07:50:15'))
    await post(stop('pane-4', 'The release notes are ready. Reply "go" and I will publish them.'))
    vi.setSystemTime(new Date('2026-10-02T07:55:04'))
    await post(stop('pane-4', 'The release notes are ready. Reply  "go" and I will publish them.'))
    expect(flashes()).toHaveLength(1)
    expect(f.natives).toHaveLength(1)
    const [shown, held] = founderItems()
    expect(held).toMatchObject({ noFlash: true, updateOnly: true, attentionKey: shown.attentionKey })
  })

  it('after the window the same open ask flashes again (a reminder, not a duplicate)', async () => {
    const post = await handler()
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    await post(stop('pane-4', 'Reply "go" and I will publish the release notes.'))
    vi.setSystemTime(new Date('2026-10-02T08:01:00'))
    await post(stop('pane-4', 'Reply "go" and I will publish the release notes.'))
    expect(flashes()).toHaveLength(2)
  })

  it('a material change flashes at once: the go-ahead became a refusal hand-off', async () => {
    const post = await handler()
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    vi.setSystemTime(new Date('2026-10-02T07:51:00'))
    await post(stop('pane-4', 'The deploy was blocked by the permission classifier. Run it yourself: ! npm run deploy', { turnDenial: 'Permission to use Bash has been denied. [Interfere With Workloads]' }))
    expect(flashes()).toHaveLength(2)
  })

  it('an ask he answered frees the slot: the next ask from that pane flashes', async () => {
    const post = await handler()
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    f.typedAt = Date.parse('2026-10-02T07:50:30') // 397: his answer is his typing there, not the turn merely ending
    vi.setSystemTime(new Date('2026-10-02T07:51:00'))
    await post(stop('pane-4', 'Deployed. DELIVERED.')) // he answered; the turn that followed finished
    vi.setSystemTime(new Date('2026-10-02T07:52:00'))
    await post(stop('pane-4', 'Reply "go" and I will tag the release.'))
    expect(flashes()).toHaveLength(2)
  })

  it('the superseded turn-ask is retired, so Needs you holds one row for the pane (newest wins)', async () => {
    const post = await handler()
    vi.setSystemTime(new Date('2026-10-02T07:50:00'))
    await post(stop('pane-4', 'Reply "go" and I will deploy.', { incidentId: 'turn-1' }))
    vi.setSystemTime(new Date('2026-10-02T07:52:00'))
    await post(stop('pane-4', 'Reply "go" and I will deploy and tag.', { incidentId: 'turn-2' }))
    const [first, second] = founderItems()
    expect(first.attentionKey).not.toBe(second.attentionKey)
    expect(f.sent.some(p => p.resolvedAttentionKey === first.attentionKey)).toBe(true)
    expect(f.sent.some(p => p.resolvedAttentionKey === second.attentionKey)).toBe(false)
  })
})

/**
 * The founder's 2 Oct 07:45-07:59 window, replayed from its `agent-notification-route` lines (fixture built by
 * tmp/next191/297-alert-dedupe/evidence/extract-routes.py from main.old.log). Each non-quiet line is re-driven through its
 * producer at its logged time: judge-service's card (pushToast, `needs a decision: …`), an authored escalation, the Stop
 * hook (the log keeps no turn text, so a go-ahead stands in for "Claude is waiting for a go-ahead") and the native
 * permission prompt. The 33 quiet lines are the raw routine hooks 294 made card-state only; they are driven as such.
 */
/**
 * 297 r2: the 297v verifier's findings, each RED on r1. The rule: the window may only suppress an EXACT repeat of an ask
 * the founder can still see; a new ask, or one he dismissed, always alerts, and something always stays on screen.
 */
describe('297 r2: dedupe never hides a new or still-unanswered ask', () => {
  const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-02T${hms}`))
  const authored = async (pane: string, title: string, incidentId: string, basis?: 'explicit-escalation') => {
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    await pushAttributedAgentToast({ severity: 'warn', title, detail: title, ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'authored-toast', ...(basis ? { humanRequest: { basis, reason: title }, needsYou: { ask: 'escalation' as const, need: 'decision' as const } } : {}) } }, pane, 'question', incidentId)
  }
  const judge = async (pane: string, card: string, q: string) => {
    const { pushToast } = await import('./toast')
    const p = byPty(pane)!
    pushToast({ severity: 'warn', title: `needs a decision: ${q}`, detail: 'v1 · Yes · No', ttlMs: 0, source: { tabId: p.tabId },
      agentNotice: { kind: 'question', incidentId: `judge:${card}`, paneId: p.paneId, sessionId: pane, humanRequest: { basis: 'explicit-escalation', reason: q } },
      judge: { cardId: card, version: 1, choices: ['Yes', 'No'] } })
  }
  /** Every card that left the founder's screen was replaced by a later one he can see (F3). */
  const nothingVanished = () => {
    const items = founderItems()
    for (const r of f.sent.filter(p => p.resolvedAttentionKey)) {
      const i = f.sent.indexOf(r)
      const gone = items.find(p => p.attentionKey === r.resolvedAttentionKey && f.sent.indexOf(p) < i)
      if (!gone) continue
      const shown = items.filter(p => !p.updateOnly && !p.noFlash && p.agentNotice?.sessionId === gone.agentNotice?.sessionId)
      const replacement = shown.find(p => p.attentionKey !== r.resolvedAttentionKey && !f.sent.some(q => q.resolvedAttentionKey === p.attentionKey))
      if (!replacement) return false
    }
    return true
  }

  it('F1 (A4) the same kind of ask with different content alerts: deploy the docs, then drop the users table', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy the docs site.'))
    at('09:02:00'); await post(stop('pane-4', 'Reply "go" and I will drop the production users table.'))
    expect(flashes()).toHaveLength(2)
    expect(f.natives).toHaveLength(2)
  })

  it('F1 (B4) two different judge cards from one pane 2 min apart both alert', async () => {
    await handler()
    at('09:00:00'); await judge('pane-2', 'c1', 'Ship pricing v2?')
    at('09:02:00'); await judge('pane-2', 'c2', 'Delete the old Stripe products?')
    expect(flashes()).toHaveLength(2)
  })

  it("460 human:declared-decision: F1 (B5) two different escalations from one pane 3 min apart both alert", async () => {
    await handler()
    at('09:00:00'); await authored('pane-4', 'Need the Stripe live key', 'escalation:e1', 'explicit-escalation')
    at('09:03:00'); await authored('pane-4', 'Approve the DNS cut-over', 'escalation:e2', 'explicit-escalation')
    expect(flashes()).toHaveLength(2)
  })

  it('F2 (A7) the founder dismissed the card: the same ask 2 min later alerts again', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    const card = founderItems()[0]
    // What ToastContainer sends when he dismisses or clears it (notificationCenter.onDismissed → TOAST_ACTION).
    const { dispatchToastAction } = await import('./toast-actions')
    expect(dispatchToastAction(`founder-alert:dismissed:${card.attentionKey}`, card.id)).toBe(true)
    await Promise.resolve(); await Promise.resolve()
    at('09:02:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    expect(flashes()).toHaveLength(2)
    expect(f.natives).toHaveLength(2)
  })

  it('F3 a repeat held inside the window never retires the card it repeats (one new turn id each time)', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Should I target staging or prod?', { incidentId: 'turn-1' }))
    const first = founderItems()[0]
    at('09:02:00'); await post(stop('pane-4', 'Should I target staging or prod?', { incidentId: 'turn-2' }))
    expect(f.sent.some(p => p.resolvedAttentionKey === first.attentionKey)).toBe(false)
    expect(founderItems()[1]).toMatchObject({ noFlash: true, updateOnly: true, attentionKey: first.attentionKey })
    expect(nothingVanished()).toBe(true)
  })

  it('F3 (B6) a turn-end ask then a different authored question from the pane: both alert, and a card stays on screen', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Should I target staging or prod?'))
    at('09:01:00'); await authored('pane-4', 'Which region for the new bucket?', 'q-region')
    expect(flashes()).toHaveLength(2)
    expect(nothingVanished()).toBe(true)
  })

  it('F4 (A5) a lead woken by another agent runs a tool and re-ends on the same go-ahead: one alert, the card stays up', async () => {
    const post = await handler()
    const { resolvePaneQuestion } = await import('./toast')
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    const card = founderItems()[0]
    at('09:03:00'); resolvePaneQuestion('pane-4') // PostToolUse: it read a file for another agent; the founder typed nothing
    expect(f.sent.some(p => p.resolvedAttentionKey === card.attentionKey)).toBe(false)
    at('09:03:30'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    expect(flashes()).toHaveLength(1)
    expect(f.natives).toHaveLength(1)
  })

  it('F4 the founder TYPED in the pane, then a tool ran: that is his answer, the card retires and the next ask alerts', async () => {
    const post = await handler()
    const { resolvePaneQuestion } = await import('./toast')
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    const card = founderItems()[0]
    f.typedAt = Date.parse('2026-10-02T09:01:00')
    at('09:01:05'); resolvePaneQuestion('pane-4')
    expect(f.sent.some(p => p.resolvedAttentionKey === card.attentionKey)).toBe(true)
    at('09:02:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    expect(flashes()).toHaveLength(2)
  })

  it('F4 an AskUserQuestion is still retired by the next tool (it blocks the turn: a tool means it was answered)', async () => {
    const post = await handler()
    const { resolvePaneQuestion } = await import('./toast')
    at('09:00:00'); await post({ ...perm('pane-4'), detail: 'Claude needs your permission to use AskUserQuestion' })
    const card = founderItems()[0]
    at('09:00:30'); resolvePaneQuestion('pane-4')
    expect(f.sent.some(p => p.resolvedAttentionKey === card.attentionKey)).toBe(true)
  })

  it.each([
    'Status: judge card a4cb: waiting for you.',
    'Open items:\n\n- Judge card 297: waiting for you.',
    'We need approval from the founder before the deploy, which the PM already has.',
    'I am waiting for your CI run to finish.',
  ])('F5 a lead report never pages him: %j', async (text) => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', text))
    expect(founderItems()).toEqual([])
  })
})

/** 297 r3 (297v r2, N1): a turn-end ask is the whole final message, not its closing paragraph. */
describe('297 r3 N1: the same closer under a different ask is a new ask', () => {
  const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-02T${hms}`))

  it('R8 "…deploy the docs site…" then "…drop the production users table…", each closing "Waiting for you.": both alert', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'I need your decision on whether to deploy the docs site before I continue.\n\nWaiting for you.'))
    at('09:02:00'); await post(stop('pane-4', 'I need your decision on whether to drop the production users table before I continue.\n\nWaiting for you.'))
    expect(flashes()).toHaveLength(2)
    expect(f.natives).toHaveLength(2)
  })

  it('R9 "Plan: deploy the docs site" then "Plan: drop the production users table", each closing "Should I proceed?": both alert', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Plan: deploy the docs site to prod.\n\nShould I proceed?'))
    at('09:02:00'); await post(stop('pane-4', 'Plan: drop the production users table.\n\nShould I proceed?'))
    expect(flashes()).toHaveLength(2)
    expect(f.natives).toHaveLength(2)
  })

  // r4 (297v r3, N2): the fingerprint is the WHOLE message, so a difference more than 1000 chars from its end still counts.
  const LONG = Array.from({ length: 14 }, (_, i) => `Item ${i + 1}: the status of check number ${i + 1} is green and nothing else changed.`).join('\n')
  it('R24 two asks differing only in the opening line, then an identical tail of > 1000 chars: both alert', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', `Deploy the docs site.\n\n${LONG}\n\nWaiting for you.`))
    at('09:03:00'); await post(stop('pane-4', `Drop the production users table.\n\n${LONG}\n\nWaiting for you.`))
    expect(LONG.length).toBeGreaterThan(1000)
    expect(flashes()).toHaveLength(2)
    expect(f.natives).toHaveLength(2)
  })

  it('R22 a verbatim re-end with whitespace, case and emphasis noise in its body still folds', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Plan: drop the production users table.\n\nI need your decision on this before I continue.\n\nWaiting for you.'))
    at('09:03:00'); await post(stop('pane-4', 'Plan:  drop the **production** users table.\n\nI need your decision on this before  I CONTINUE.\n\nWaiting for you.'))
    expect(flashes()).toHaveLength(1)
    expect(founderItems()[1]).toMatchObject({ noFlash: true, updateOnly: true, attentionKey: founderItems()[0].attentionKey })
  })

  it('a verbatim multi-paragraph re-end (BigLead, 2 Oct, 4 min 49 s) still folds into the card he can see', async () => {
    const msg = (sp: string) => `Release notes for 1.4 are drafted in docs/RELEASE.md:${sp}- sync fix\n- zoom fix\n\nI have not published them.\n\nReply **"go"** and I will publish them.`
    const post = await handler()
    at('07:50:15'); await post(stop('pane-4', msg('\n\n')))
    at('07:55:04'); await post(stop('pane-4', msg('\n\n\n')))
    expect(flashes()).toHaveLength(1)
    expect(f.natives).toHaveLength(1)
    const [shown, held] = founderItems()
    expect(held).toMatchObject({ noFlash: true, updateOnly: true, attentionKey: shown.attentionKey })
  })
})

/** The 297v verifier's passing probes (founder-alerts.297v.test.ts), kept as regressions for r2. */
describe('297 r2: the verifier\'s probes that held on r1 still hold', () => {
  const at = (hms: string) => vi.setSystemTime(new Date(`2026-10-02T${hms}`))
  const judge = async (pane: string, card: string, q: string) => {
    const { pushToast } = await import('./toast')
    const p = byPty(pane)!
    pushToast({ severity: 'warn', title: `needs a decision: ${q}`, detail: 'v1 · Yes · No', ttlMs: 0, source: { tabId: p.tabId },
      agentNotice: { kind: 'question', incidentId: `judge:${card}`, paneId: p.paneId, sessionId: pane, humanRequest: { basis: 'explicit-escalation', reason: q } },
      judge: { cardId: card, version: 1, choices: ['Yes', 'No'] } })
  }
  it('A2 two panes asking at once both flash', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    await post(stop('pane-2', 'Reply "go" and I will publish.'))
    expect(flashes().map(s => s.name)).toEqual(['BirdBite BigLead', 'PM Roboshop Claude'])
  })
  it('A3 a different kind (go-ahead -> question) flashes', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    at('09:01:00'); await post(stop('pane-4', 'Should the deploy target staging or prod?'))
    expect(flashes()).toHaveLength(2)
  })
  it('B1 a native permission prompt after a go-ahead: one flash each, never held', async () => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', 'Reply "go" and I will deploy.'))
    at('09:00:30'); await post(perm('pane-4'))
    at('09:00:31'); await post(perm('pane-4'))
    expect(flashes().map(s => s.kind)).toEqual(['question', 'permission'])
  })
  it('B2 an AskUserQuestion notification: once', async () => {
    const post = await handler()
    const askUser = { ...perm('pane-4'), detail: 'Claude needs your permission to use AskUserQuestion' }
    at('09:00:00'); await post(askUser)
    at('09:00:01'); await post(askUser)
    expect(flashes()).toHaveLength(1)
  })
  it('B3 a judge card re-pushed is an update, not a second alert', async () => {
    await handler()
    at('09:00:00'); await judge('pane-2', 'c1', 'Ship pricing v2?')
    at('09:00:05'); await judge('pane-2', 'c1', 'Ship pricing v2?')
    expect(flashes()).toHaveLength(1)
  })
  it.each([
    'I need your decision on the pricing change before I continue.',
    'Summary of what changed.\n\nWhich of the two should ship?\n\nWaiting for you.',
    'Reply "go" and I will publish it.',
  ])('C reaches the founder named: %j', async (text) => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', text))
    expect(flashes()).toEqual([{ name: 'BirdBite BigLead', kind: 'question', who: 'human' }])
  })
  // 380 r2/r3 (founder's pick on judge card 380-lead-waits, 9 Oct, "Quiet"): a lead's message that only STATES its
  // wait and asks nothing anywhere is a badge on its card, not a card for him. These two were in the list above until
  // then (297 paged for both). R24 below is unchanged: an instruction above the closer is a real ask.
  it.each([
    'Summary of what changed.\n\nWaiting for you.',
    'Waiting for you',
  ])('C, 380 r2: a stated wait that asks nothing does not page: %j', async (text) => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', text))
    expect(founderItems()).toEqual([])
  })
  it.each([
    'Waiting for CI.', 'waiting for CI', 'I will wait for the tests.', 'I will wait for the tests, then report.', 'Still waiting for the build.',
    'Pushed. Waiting for the verifier.', 'Blocked on CI.', 'No longer waiting for you.', 'Nothing is blocked on you.',
  ])('C does not page: %j', async (text) => {
    const post = await handler()
    at('09:00:00'); await post(stop('pane-4', text))
    expect(founderItems()).toEqual([])
  })
})

describe('297 replay: 2 Oct 07:45-07:59', () => {
  type Route = ReplayRoute
  async function drive(post: Awaited<ReturnType<typeof handler>>, r: Route) {
    vi.setSystemTime(r.at)
    const { pushToast } = await import('./toast')
    const { pushAttributedAgentToast } = await import('./agent-toast-routing')
    const pane = r.pane!
    if (r.quiet) {
      if (r.sourceEvent === 'claude-hook:stop' && byPty(pane)) await post(stop(pane, 'Done. DELIVERED.'))
      return
    }
    if (r.sourceEvent === 'unspecified-agent-event') {
      // judge-service.notifyNeedsYou's payload, one card per line (the log's dedupe keys differ: two cards).
      const card = `card-${r.dedupeKey}`
      pushToast({ severity: 'warn', title: r.originalTitle!, detail: 'v1 · Yes · No', ttlMs: 0, source: { tabId: byPty(pane)!.tabId },
        agentNotice: { kind: 'question', incidentId: `judge:${card}`, paneId: byPty(pane)!.paneId, sessionId: pane, humanRequest: { basis: 'explicit-escalation', reason: r.originalTitle! } },
        judge: { cardId: card, version: 1, choices: ['Yes', 'No'] } })
    } else if (r.sourceEvent === 'authored-toast') {
      await pushAttributedAgentToast({ severity: 'warn', title: r.originalTitle!, detail: 'Roboshop needs a pricing answer', ttlMs: 0,
        agentNotice: { kind: 'question', sourceEvent: 'authored-toast', needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: 'Roboshop needs a pricing answer' } } }, pane, 'question', `escalation:${r.dedupeKey}`)
    } else if (r.sourceEvent === 'claude-hook:stop') {
      await post(stop(pane, 'The batch is staged. Reply "go" and I will send it.'))
    } else if (r.sourceEvent === 'claude-hook:notification') {
      await post(perm(pane))
    }
  }

  it('the fixture is the measured window: 40 routes, 7 not quiet, PM Roboshop twice in 104 ms, BigLead twice to nobody', () => {
    expect(replay.routes).toHaveLength(40)
    const loud = replay.routes.filter(r => !r.quiet)
    expect(loud.map(r => r.pane)).toEqual(['pane-1', 'pane-2', 'pane-2', 'pane-5', 'pane-4', 'pane-4', 'pane-1'])
    expect(loud[2].at - loud[1].at).toBe(104)
    expect(loud.filter(r => r.pane === 'pane-4').map(r => r.recipient)).toEqual(['unknown', 'unknown'])
  })

  it("460 human:declared-decision / founder-directed-question: exactly one flash per real ask, and every ask reaches him", async () => {
    const post = await handler()
    for (const r of replay.routes) await drive(post, r)
    const shown = flashes()
    // One per real ask. PM Roboshop's two cards are two different decisions (r2, F1): both alert. BigLead's re-end on the same
    // go-ahead is the one exact repeat, held into the card he can see. the agent's decision and later her native prompt are two asks.
    expect(shown.map(s => `${s.name}:${s.kind}`)).toEqual([
      'Elena U.:question', 'PM Roboshop Claude:question', 'PM Roboshop Claude:question', 'Uma I.:question', 'BirdBite BigLead:question', 'Elena U.:permission',
    ])
    expect(shown.every(s => s.who === 'human')).toBe(true)
    // Nothing lost: BigLead's second go-ahead updates the card he can see, without a second flash.
    const held = founderItems().filter(p => p.noFlash).map(p => p.presentation?.agent?.name)
    expect(held).toEqual(['BirdBite BigLead'])
    // OS banners: one per flashed ask, except judge cards and declared decisions, which the attention policy keeps in-app (`next-sitting`).
    expect(f.natives.map(t => t.split(' · ')[1].split(' needs')[0])).toEqual(['BirdBite BigLead', 'Elena U.'])
  })
})
