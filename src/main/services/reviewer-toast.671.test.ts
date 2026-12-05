import { beforeEach, afterEach, expect, it, vi } from 'vitest'

/**
 * 671 (PM ruling D1, condition 1: "not lost"): a calm ask (an inferred ask whose agent's own OSC 7501 report says it is
 * not blocked) is recorded in Needs you with its text, muted: no card, no sound, no OS banner, and no look-away alert later.
 * It is counted as `calm`, never as `shown`. The 362 harness: the real pushToast with the window and the OS stubbed.
 */
const f = vi.hoisted(() => ({ focused: false, sent: [] as any[], native: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => f.focused, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } closed = false; constructor(public o: any) {} on() {} show() { f.native.push(this) } close() { this.closed = true } },
  app: { getName: () => 'Workspace', focus: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
const m = vi.hoisted(() => ({ metrics: undefined as any }))
vi.mock('./attention-metrics', async (original) => { const mod = await original<typeof import('./attention-metrics')>(); m.metrics = new mod.AttentionMetrics(); return { ...mod, attentionMetrics: () => m.metrics } })
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), humanKeyAt: () => undefined } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionPolicySync: () => ({ mode: 'normal', rules: [{ id: 'q-now', match: { class: 'question' }, channel: 'now', hits: 0, createdAt: 1 }], offHours: { enabled: false }, digestTimes: [] }), setAttentionPolicy: vi.fn(async () => {}), getNeedsYouLearnedSync: () => [] }))
const PANES: Record<string, { tabId: string; leaf: any }> = {
  'cos-session': { tabId: 'cos-tab', leaf: { id: 'cos-pane', sessionId: 'cos-session', paneKind: 'claude', agentIdentity: { name: 'Chief of Staff' } } },
}
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => PANES[id],
  getTabDomainId: () => 'project', getTabDisplayName: () => 'Chief of Staff', get: () => ({ domainId: 'project' }),
} }))

/** A lead's turn-end go-ahead on the founder path (what agent-toast-routing hands pushToast), with or without its report. */
const leadAsk = (agentReport?: { state: 'done' | 'idle' | 'blocked'; kind?: 'question' }) => ({
  title: 'Chief of Staff · Needs your answer', detail: 'By 14:00 I will give you one page. Nothing gets deleted until you say go.',
  severity: 'warn' as const, ttlMs: 0, source: { tabId: 'cos-tab' },
  agentNotice: {
    kind: 'question' as const, sourceEvent: 'claude-hook:stop', sessionId: 'cos-session',
    turnWait: { kind: 'go-ahead' as const, summary: 'Nothing gets deleted until you say go.', rule: 'go-ahead', ask: 'Nothing gets deleted until you say go.', tail: 'say go' },
    humanRequest: { basis: 'founder-route' as const, reason: 'a lead question' },
    ...(agentReport ? { agentReport } : {}),
  },
})
const records = () => f.sent.filter(t => t.title)
const alerts = () => records().filter(t => !t.quiet && !t.muted && !t.updateOnly)

let toast: typeof import('./toast')
beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  f.focused = false; f.sent = []; f.native = []
  toast = await import('./toast')
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })


it('a blocked:question report on a repeated inferred ask alerts even if its earlier copy was calm', () => {
  toast.pushToast(leadAsk({ state:'done' }))
  vi.setSystemTime(Date.now()+2000)
  toast.pushToast(leadAsk({ state:'blocked', kind:'question' }))
  const rows = records().map(r=>({quiet:!!r.quiet, updateOnly:!!r.updateOnly, calm:r.calm??null}))
  expect({rows, alerts:alerts().length, native:f.native.length}).toMatchObject({alerts:1, native:1})
})
