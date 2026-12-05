import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

/**
 * 362 (founder, 7 Oct): no notifications from the agent you are looking at. Measured on his log: a keystroke into BirdBite
 * BigLead's pane (window focused) at 12:13:47, then a judge escalation from that same pane at 12:13:50 emitted as a sticky
 * alert — the renderer's "already looking at it" drop exempts escalations, and is tab-wide only. The choke point is
 * pushToast: a notice about the pane on screen (window focused) is muted (recorded, no card, no sound, no OS banner); an ask
 * still open when he looks away alerts once after the grace.
 */
const f = vi.hoisted(() => ({ focused: true, sent: [] as any[], native: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => f.focused, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } closed = false; constructor(public o: any) {} on() {} show() { f.native.push(this) } close() { this.closed = true } },
  app: { getName: () => 'Workspace', focus: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
vi.mock('./attention-metrics', async (original) => { const m = await original<typeof import('./attention-metrics')>(); const metrics = new m.AttentionMetrics(); return { ...m, attentionMetrics: () => metrics } })
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), humanKeyAt: () => undefined } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionPolicySync: () => ({ mode: 'normal', rules: [{ id: 'human-decision-now', match: { class: 'escalation' }, channel: 'now', hits: 0, createdAt: 1 }], offHours: { enabled: false }, digestTimes: [] }), setAttentionPolicy: vi.fn(async () => {}) }))
const PANES: Record<string, { tabId: string; leaf: any }> = {
  'lead-session': { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: 'lead-session', paneKind: 'claude', agentIdentity: { name: 'BirdBite BigLead' } } },
  'other-session': { tabId: 'other-tab', leaf: { id: 'other-pane', sessionId: 'other-session', paneKind: 'claude', agentIdentity: { name: 'Jules' } } },
}
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => PANES[id],
  getTabDomainId: () => 'project', getTabDisplayName: (id: string) => id === 'lead-tab' ? 'BigLead' : 'Jules', get: () => ({ domainId: 'project' }),
} }))

/** The measured shape: a judge card raised as an explicit escalation from the agent's pane. */
const escalation = (session = 'lead-session', incident = 'judge:1c846c9f') => ({
  title: 'needs a decision: Allow BirdBite BigLead to edit settings.local.json?', severity: 'warn' as const, ttlMs: 0,
  source: { tabId: PANES[session].tabId },
  agentNotice: { kind: 'question' as const, needsYou: { ask: 'escalation' as const, need: 'decision' as const }, sessionId: session, incidentId: incident, humanRequest: { basis: 'explicit-escalation' as const, reason: 'Escalated to you' } },
})
const alerts = () => f.sent.filter(t => t.title && !t.quiet && !t.muted && !t.updateOnly)
const records = () => f.sent.filter(t => t.title)

let toast: typeof import('./toast')
beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  f.focused = true; f.sent = []; f.native = []
  toast = await import('./toast')
  toast.founderView.setView({ paneId: 'lead-pane', tabId: 'lead-tab' })
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('362 pushToast: the agent on the founder\'s screen', () => {
  it('suppressed while focused and visible: an escalation from the viewed pane is recorded muted, no card, no OS banner', () => {
    toast.pushToast(escalation())
    expect(records()).toHaveLength(1)
    expect(records()[0]).toMatchObject({ muted: true, ttlMs: 0, intendedResponder: { kind: 'human' } })
    expect(alerts()).toHaveLength(0)
    expect(f.native).toHaveLength(0)
  })

  it('delivered when the window is unfocused: an alert and an OS notification', () => {
    f.focused = false
    toast.pushToast(escalation())
    expect(alerts()).toHaveLength(1)
    expect(f.native).toHaveLength(1)
  })

  it('delivered when the screen is locked, whatever the window focus says', () => {
    toast.founderView.setLocked(true)
    toast.pushToast(escalation())
    expect(alerts()).toHaveLength(1)
    expect(f.native).toHaveLength(1)
  })

  it('delivered for a different agent while he looks at this one', () => {
    toast.pushToast(escalation('other-session', 'judge:other'))
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].muted).toBeUndefined()
  })

  /**
   * r4: main sends one `{lookAwayPane}` per look-away; the renderer derives the alerts from Needs you as it is then and
   * reports them back (lookAwayNative) for the OS banner. `renderer()` plays that half over what main actually sent: the
   * muted sticky records, the resolutions, and the look-away messages, in order.
   */
  const seen = { n: 0, pending: new Map<string, { pane: string; alerted: boolean; t: any }>(), alerted: [] as string[] }
  const renderer = () => {
    for (; seen.n < f.sent.length; seen.n++) {
      const t = f.sent[seen.n]
      if (t.resolvedAttentionKey) seen.pending.delete(t.resolvedAttentionKey)
      else if (t.muted && t.ttlMs === 0 && t.attentionKey) seen.pending.set(t.attentionKey, { pane: t.agentNotice.paneId, alerted: false, t })
      else if (t.lookAwayPane) {
        const open = [...seen.pending.entries()].filter(([, p]) => p.pane === t.lookAwayPane && !p.alerted)
        for (const [k, p] of open) { p.alerted = true; seen.alerted.push(k) }
        toast.lookAwayNative({ paneId: t.lookAwayPane, requestId: t.id, asks: open.map(([k, p]) => ({ attentionKey: k, title: p.t.title, detail: p.t.detail, source: p.t.source })) })
      }
    }
  }
  beforeEach(() => { seen.n = 0; seen.pending.clear(); seen.alerted = [] })
  const lookAways = () => f.sent.filter(t => t.lookAwayPane)

  it('notified once on look-away if still pending (after the 3 s grace), from Needs you', async () => {
    toast.pushToast(escalation())
    const muted = records()[0]
    toast.founderView.setView({ paneId: 'other-pane', tabId: 'other-tab' })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(lookAways()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookAways()).toEqual([expect.objectContaining({ lookAwayPane: 'lead-pane', quiet: true, title: '' })])
    renderer()
    expect(seen.alerted).toEqual([muted.attentionKey])
    expect(f.native).toHaveLength(0) // window still focused: the in-app card + sound carries it
    toast.founderView.setView({ paneId: 'lead-pane' }); toast.founderView.setView({ paneId: 'other-pane' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lookAways()).toHaveLength(1)
  })

  it('look-away by unfocusing the window: once, as an OS notification for the open ask', async () => {
    toast.pushToast(escalation())
    f.focused = false; toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(3_000)
    renderer()
    expect(f.native).toHaveLength(1)
    expect(f.native[0].o.title).toMatch(/BirdBite BigLead|settings\.local\.json|decision/i)
  })

  it('answered before he looks away: no in-app alert and no OS banner', async () => {
    toast.pushToast(escalation())
    toast.resolveIncidentNotice('lead-pane', 'judge:1c846c9f')
    f.focused = false; toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(10_000)
    renderer()
    expect(seen.alerted).toEqual([])
    expect(f.native).toHaveLength(0)
  })

  it('a muted notice does not count as an alert in Health\'s noise stat', () => {
    toast.pushToast(escalation())
    expect(toast.notificationStats(60 * 60_000).alerts).toBe(0)
  })

  it('r4: 501 asks while viewed: nothing; on look-away each open ask exactly once, one OS banner; state is one pane', async () => {
    for (let i = 0; i < 501; i++) toast.pushToast(escalation('lead-session', `judge:${i}`))
    expect(toast.founderView.watchedPanes()).toEqual(['lead-pane'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(alerts()).toHaveLength(0)
    expect(lookAways()).toHaveLength(0)
    expect(f.native).toHaveLength(0)
    f.focused = false; toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(2_999)
    expect(lookAways()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    renderer()
    expect(seen.alerted).toHaveLength(501)
    expect(new Set(seen.alerted).size).toBe(501)
    expect(f.native).toHaveLength(1)
    expect(f.native[0].o.body ?? '').toMatch(/501 open asks/)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lookAways()).toHaveLength(1)
  })

  // the agent's r3 overflow-resolved-extra.txt, adapted to r4 (no held map: the open state is Needs you).
  it('resolved asks cannot produce a stale native notification on look-away', async () => {
    for (let i = 0; i < 501; i++) toast.pushToast(escalation('lead-session', `judge:${i}`))
    for (let i = 0; i < 501; i++) toast.resolveIncidentNotice('lead-pane', `judge:${i}`)
    f.focused = false
    toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(3000)
    renderer()
    expect(f.native).toHaveLength(0)
  })

  it('partly answered: the OS banner names an ask still open, never the answered one', async () => {
    toast.pushToast(escalation('lead-session', 'judge:open'))
    toast.pushToast(escalation('lead-session', 'judge:answered'))
    toast.resolveIncidentNotice('lead-pane', 'judge:answered')
    f.focused = false; toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(3000)
    renderer()
    expect(seen.alerted).toEqual([JSON.stringify(['pane:lead-pane', 'judge:open'])])
    expect(f.native).toHaveLength(1)
  })

  // r5: the agent's r4 native-report-race-extra.txt, verbatim.
  it('a delayed renderer report cannot recreate a native banner after main resolved the ask', async () => {
    toast.pushToast(escalation('lead-session', 'judge:race'))
    const t = records()[0]
    f.focused = false
    toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.sent.some(n => n.lookAwayPane === 'lead-pane')).toBe(true)
    // Renderer observes the still-open ask and sends this report. While it is in
    // flight, main processes the answer and sends the resolution to the renderer.
    const report = { paneId: 'lead-pane', requestId: f.sent.filter(n => n.lookAwayPane).at(-1).id, asks: [{
      attentionKey: t.attentionKey, title: t.title, detail: t.detail,
      severity: t.severity, source: t.source,
    }] }
    toast.resolveIncidentNotice('lead-pane', 'judge:race')
    expect(f.sent.some(n => n.resolvedAttentionKey === t.attentionKey)).toBe(true)
    toast.lookAwayNative(report)
    expect(f.native).toHaveLength(0)
  })

  // r6: a report echoes the id of the latest look-away request sent at the time it is taken.
  const reportOf = (ts: any[]) => ({ paneId: 'lead-pane', requestId: f.sent.filter(n => n.lookAwayPane).at(-1)?.id, asks: ts.map(t => ({ attentionKey: t.attentionKey, title: t.title, detail: t.detail, severity: t.severity, source: t.source })) })
  const awayFromLead = async () => { f.focused = false; toast.founderView.windowChanged(); await vi.advanceTimersByTimeAsync(3000) }

  it('r5: the newest ask of a report resolves in flight: the banner names only the ask still open', async () => {
    toast.pushToast(escalation('lead-session', 'judge:stays-open'))
    toast.pushToast({ ...escalation('lead-session', 'judge:answered-in-flight'), title: 'NEWEST ask' })
    const [open, newest] = records()
    await awayFromLead()
    const report = reportOf([open, newest])
    toast.resolveIncidentNotice('lead-pane', 'judge:answered-in-flight')
    toast.lookAwayNative(report)
    expect(f.native).toHaveLength(1)
    expect(f.native[0].o.title).toContain('BirdBite BigLead')
    expect(f.native[0].o.title).not.toContain('NEWEST')
    toast.resolveIncidentNotice('lead-pane', 'judge:stays-open')
    expect(f.native[0].closed).toBe(true) // r6: bound to the open ask
    expect(f.native[0].o.body ?? '').not.toMatch(/open asks/)
  })

  it('r5: a report main did not ask for, a second report of one look-away (two windows), or a late one: no banner', async () => {
    toast.pushToast(escalation('lead-session', 'judge:solo'))
    const [t] = records()
    f.focused = false
    toast.lookAwayNative(reportOf([t])) // no look-away sent yet
    expect(f.native).toHaveLength(0)
    toast.founderView.windowChanged(); await vi.advanceTimersByTimeAsync(3000)
    toast.lookAwayNative(reportOf([t]))
    toast.lookAwayNative(reportOf([t]))
    expect(f.native).toHaveLength(1)
    // A later look-away whose report arrives after LOOK_AWAY_REPORT_MS: dropped (main can no longer vouch for it).
    f.focused = true; toast.founderView.windowChanged()
    toast.pushToast(escalation('lead-session', 'judge:late2'))
    const late = records().at(-1)
    f.focused = false; toast.founderView.windowChanged(); await vi.advanceTimersByTimeAsync(3000)
    await vi.advanceTimersByTimeAsync(toast.LOOK_AWAY_REPORT_MS + 1)
    toast.lookAwayNative(reportOf([late]))
    expect(f.native).toHaveLength(1)
  })

  // r6: the agent's r5 native-generation-extra.txt; its report construction echoes request ids via reportOf, assertions kept.
  it('a delayed report from an earlier look-away cannot consume the newer look-away or resurrect its resolved ask', async () => {
    toast.pushToast(escalation('lead-session', 'judge:old'))
    const oldAsk = records().at(-1)
    await awayFromLead()
    const oldReport = reportOf([oldAsk]) // delay this renderer-to-main report
    toast.resolveIncidentNotice('lead-pane', 'judge:old')

    f.focused = true
    toast.founderView.windowChanged()
    toast.pushToast({ ...escalation('lead-session', 'judge:new'), title: 'NEW OPEN QUESTION' })
    const newAsk = records().at(-1)
    await awayFromLead() // second look-away replaces the entry for this pane

    toast.lookAwayNative(oldReport)
    expect(f.native).toHaveLength(0)
    toast.lookAwayNative(reportOf([newAsk]))
    expect(f.native).toHaveLength(1)
    // r6 adaptation: the OS title cap (OS_NOTIFICATION_TITLE_CHARS, pre-362) cuts this agent's headline before the question,
    // so the banner is identified by its ask instead: it is bound to B's attentionKey (answering B closes it), not A's.
    toast.resolveIncidentNotice('lead-pane', 'judge:old')
    expect(f.native[0].closed).toBe(false)
    toast.resolveIncidentNotice('lead-pane', 'judge:new')
    expect(f.native[0].closed).toBe(true)
  })

  it('r6: a duplicate report of either look-away, before or after the other\'s, fires nothing more and keeps the other\'s entry', async () => {
    toast.pushToast(escalation('lead-session', 'judge:a'))
    const a = records().at(-1)
    await awayFromLead()
    const reportA = reportOf([a])
    f.focused = true; toast.founderView.windowChanged()
    toast.pushToast({ ...escalation('lead-session', 'judge:b'), title: 'B STILL OPEN' })
    const b = records().at(-1)
    await awayFromLead()
    const reportB = reportOf([b])
    expect(reportB.requestId).not.toBe(reportA.requestId)
    toast.lookAwayNative({ ...reportB, requestId: 'forged' }) // unknown id, or B's id for another pane: no banner, B's entry kept
    toast.lookAwayNative({ ...reportB, paneId: 'other-pane' })
    expect(f.native).toHaveLength(0)
    toast.lookAwayNative(reportB)
    toast.lookAwayNative(reportB)
    expect(f.native).toHaveLength(1)
    toast.lookAwayNative(reportA) // older, still open: its own entry, its own banner, once
    toast.lookAwayNative(reportA)
    expect(f.native).toHaveLength(2)
    toast.resolveIncidentNotice('lead-pane', 'judge:b')
    expect(f.native.map(n => n.closed)).toEqual([true, false]) // the first banner is B's, the second A's
  })

  it('lookAwayNative ignores an empty or malformed report', () => {
    f.focused = false
    toast.lookAwayNative(null); toast.lookAwayNative({ paneId: 'x', asks: [] }); toast.lookAwayNative({ paneId: 'x', asks: [{ title: 42 }] })
    expect(f.native).toHaveLength(0)
  })
})
