import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSilentWindows, isSilentMode } from './silent-mode'

/**
 * 553 (the agent, 31 Oct: "your rig launches are beeping on the founder's Mac"): a rig/test instance started with
 * HW_SILENT=1 posts no native notification (each plays the system sound, toast.ts `silent: false`) and mutes its
 * windows (the in-app chime is an AudioContext); the in-app toast still arrives.
 */
const f = vi.hoisted(() => ({ sent: [] as any[], native: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } constructor(public o: any) { f.native.push(this) } on() {} show() {} close() {} },
  app: { getName: () => 'Workspace', focus: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
vi.mock('./attention-metrics', async (original) => { const m = await original<typeof import('./attention-metrics')>(); const metrics = new m.AttentionMetrics(); return { ...m, attentionMetrics: () => metrics } })
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), humanKeyAt: () => undefined } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionPolicySync: () => ({ mode: 'normal', rules: [{ id: 'human-decision-now', match: { class: 'escalation' }, channel: 'now', hits: 0, createdAt: 1 }], offHours: { enabled: false }, digestTimes: [] }), setAttentionPolicy: vi.fn(async () => {}) }))
const PANE = { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: 'lead-session', paneKind: 'claude', agentIdentity: { name: 'Rig Lead' } } }
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: (id: string) => (id === 'lead-session' ? PANE : undefined), getTabDomainId: () => 'project', getTabDisplayName: () => 'Lead', get: () => ({ domainId: 'project' }) } }))

/** The 362 shape that alerts at once (window unfocused): an explicit escalation from an agent pane. */
const warning = {
  title: 'needs a decision: allow the rig lead to edit settings?', severity: 'warn' as const, ttlMs: 0, source: { tabId: 'lead-tab' },
  agentNotice: { kind: 'question' as const, needsYou: { ask: 'escalation' as const, need: 'decision' as const }, sessionId: 'lead-session', incidentId: 'judge:553', humanRequest: { basis: 'explicit-escalation' as const, reason: 'Escalated to you' } },
}
const cards = () => f.sent.filter((t) => t.title && !t.quiet && !t.updateOnly)

describe('553 silent mode (HW_SILENT=1)', () => {
  const saved = process.env.HW_SILENT
  beforeEach(() => { vi.resetModules(); f.sent = []; f.native = [] })
  afterEach(() => { if (saved === undefined) delete process.env.HW_SILENT; else process.env.HW_SILENT = saved })

  it('reads the flag from the environment: only "1" is silent', () => {
    expect(isSilentMode({ HW_SILENT: '1' })).toBe(true)
    expect(isSilentMode({ HW_SILENT: '0' })).toBe(false)
    expect(isSilentMode({})).toBe(false)
  })

  it('a silent instance posts no native notification but still shows the in-app toast', async () => {
    process.env.HW_SILENT = '1'
    const toast = await import('./toast')
    toast.pushToast(warning)
    expect(cards()).toHaveLength(1)
    expect(f.native).toHaveLength(0)
  })

  it('without the flag the same toast posts its native notification (the control)', async () => {
    delete process.env.HW_SILENT
    const toast = await import('./toast')
    toast.pushToast(warning)
    expect(cards()).toHaveLength(1)
    expect(f.native).toHaveLength(1)
  })

  it('mutes every window created while silent, and installs nothing otherwise', () => {
    const handlers: Array<(e: unknown, w: any) => void> = []
    const app = { on: (_: 'browser-window-created', fn: (e: unknown, w: any) => void) => { handlers.push(fn); return app } }
    expect(installSilentWindows(app, {})).toBe(false)
    expect(handlers).toHaveLength(0)
    expect(installSilentWindows(app, { HW_SILENT: '1' })).toBe(true)
    const win = { webContents: { setAudioMuted: vi.fn() } }
    handlers[0]({}, win)
    expect(win.webContents.setAudioMuted).toHaveBeenCalledWith(true)
  })
})
