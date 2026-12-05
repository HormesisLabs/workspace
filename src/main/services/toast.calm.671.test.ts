import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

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

describe('671 pushToast: a calm ask is in Needs you and alerts nobody', () => {
  it('reported done: recorded muted with its text and its rule; no card, no OS banner; counted calm, not shown', () => {
    toast.pushToast(leadAsk({ state: 'done' }))
    expect(records()).toHaveLength(1)
    expect(records()[0]).toMatchObject({ muted: true, calm: 'osc7501:done', askSource: 'last-message', ttlMs: 0, detail: expect.stringMatching(/say go/), intendedResponder: { kind: 'human' } })
    expect(records()[0].actions?.some((a: any) => a.label === 'Not a question')).toBe(true)
    expect(alerts()).toHaveLength(0)
    expect(f.native).toHaveLength(0)
    expect(m.metrics.stats().interrupts).toBe(0)
    expect(m.metrics.stats().outcomes.calm).toBe(1)
  })

  it('never reported: the same ask alerts as before (card and OS banner)', () => {
    toast.pushToast(leadAsk())
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].calm).toBeUndefined()
    expect(f.native).toHaveLength(1)
  })

  it('blocked on a question: the report itself asks, so it alerts', () => {
    toast.pushToast(leadAsk({ state: 'blocked', kind: 'question' }))
    expect(alerts()).toHaveLength(1)
    expect(f.native).toHaveLength(1)
  })

  it('while he looks at that pane, then away: no look-away alert for a calm ask', async () => {
    f.focused = true
    toast.founderView.setView({ paneId: 'cos-pane', tabId: 'cos-tab' })
    toast.pushToast(leadAsk({ state: 'done' }))
    expect(records()[0]).toMatchObject({ muted: true, calm: 'osc7501:done' })
    expect(toast.founderView.watchedPanes()).toEqual([])
    toast.founderView.setView({ paneId: 'other-pane', tabId: 'other-tab' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.sent.filter(t => t.lookAwayPane)).toHaveLength(0)
    expect(f.native).toHaveLength(0)
  })

  // 671 r2 (review r2): the same ask turning loud again after a calm copy alerts, inside the 20 s dedupe window and 297's
  // founder-alert fold alike.
  it.each([2000, 30_000])('done, blocked, done, blocked (%i ms apart): both blocked copies alert', (gap) => {
    for (const state of ['done', 'blocked', 'done', 'blocked'] as const) {
      toast.pushToast(leadAsk(state === 'blocked' ? { state, kind: 'question' } : { state }))
      vi.setSystemTime(Date.now() + gap)
    }
    expect(alerts()).toHaveLength(2)
  })

  it('blocked while he watches, calm, he looks away, blocked again: the last one alerts, unmuted and not folded', async () => {
    f.focused = true
    toast.founderView.setView({ paneId: 'cos-pane', tabId: 'cos-tab' })
    toast.pushToast(leadAsk({ state: 'blocked', kind: 'question' }))
    await vi.advanceTimersByTimeAsync(30_000)
    toast.pushToast(leadAsk({ state: 'done' }))
    toast.founderView.setView({ paneId: 'other-pane', tabId: 'other-tab' })
    await vi.advanceTimersByTimeAsync(30_000)
    toast.pushToast(leadAsk({ state: 'blocked', kind: 'question' }))
    const last = records().at(-1)
    expect(last?.calm).toBeUndefined()
    expect(last?.updateOnly ?? false).toBe(false)
    expect(last?.noFlash ?? false).toBe(false)
    expect(alerts()).toHaveLength(1)
  })

  // 671 r3 (review r3): calm again inside the 20 s window re-marks the row; a renewed alert is recorded, so its identical
  // repeat banners nothing.
  it('2 s apart: the second done is calm again (not a dropped duplicate)', () => {
    for (const state of ['done', 'blocked', 'done'] as const) {
      toast.pushToast(leadAsk(state === 'blocked' ? { state, kind: 'question' } : { state }))
      vi.setSystemTime(Date.now() + 2000)
    }
    const last = records().at(-1)
    expect(last?.calm).toBe('osc7501:done')
    expect(last?.updateOnly ?? false).toBe(false)
  })
  it('30 s apart: done, blocked, done, blocked, blocked: two banners, the identical last one adds none', () => {
    for (const state of ['done', 'blocked', 'done', 'blocked', 'blocked'] as const) {
      toast.pushToast(leadAsk(state === 'blocked' ? { state, kind: 'question' } : { state }))
      vi.setSystemTime(Date.now() + 30_000)
    }
    expect(f.native).toHaveLength(2)
  })
})

