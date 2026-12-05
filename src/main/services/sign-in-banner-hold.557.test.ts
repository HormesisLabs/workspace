import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 557: no macOS "allow notifications?" prompt in the middle of a stranger's sign-in. On the 526 walk the sign-in item
 * posted an OS banner (the window was not focused); on a real Mac the first banner of an install brings up macOS's
 * prompt, and Claude's sign-in sends the human to the browser, so the window is not focused exactly then. The real
 * sign-in item (agent-dialog-notice) goes through the real pushToast and look-away path (toast.ts); Electron, the
 * settings file and the panes are faked. the agent is the pane the human opened with "Start Claude".
 */
const f = vi.hoisted(() => ({
  focused: false, sent: [] as any[], native: [] as any[], shownBefore: false, marked: [] as number[], signingIn: false,
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => f.focused, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } constructor(public o: any) {} on() {} show() { f.native.push(this.o) } close() {} },
  app: { getName: () => 'Workspace', focus: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
// Test instances run with HW_SILENT=1, which never makes a banner at all; this suite is about the hold behind it.
vi.mock('./silent-mode', () => ({ isSilentMode: () => false }))
vi.mock('./attention-metrics', async (original) => { const m = await original<typeof import('./attention-metrics')>(); const metrics = new m.AttentionMetrics(); return { ...m, attentionMetrics: () => metrics } })
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
// pty-manager as the dialog watch sees it: the agent's sign-in screen is up while `signingIn`, and setDialogListener replays
// it synchronously, as pty-manager.ts does for every screen already up.
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({}), humanKeyAt: () => undefined,
  sessionsOnDialog: (kind: string) => (kind === 'login' && f.signingIn ? ['pty-nora'] : []),
  setDialogListener: (l: any) => { if (l && f.signingIn) l({ id: 'pty-nora', opened: { kind: 'login', label: 'sign in', since: 1 } }) },
  setUnexpectedExitListener: () => {},
} }))
// The rest of agent-liveness-wiring's imports, for the startup test.
vi.mock('./agent-liveness-host', () => ({ AgentLivenessHost: class {} }))
vi.mock('./agent-stopped', () => ({ raiseAgentStopped: vi.fn() }))
vi.mock('./resume-hook-check-host', () => ({ startResumeHookCheck: vi.fn(), stopResumeHookCheck: vi.fn() }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '' }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }),
  getAttentionPolicySync: () => undefined, setAttentionPolicy: vi.fn(async () => {}),
  getOsNotificationShownSync: () => f.shownBefore,
  markOsNotificationShown: async (at: number) => { f.marked.push(at); f.shownBefore = true },
}))
// The app's attention policy as shipped (defaults, at noon): the sign-in item is an explicit escalation, shown now.
vi.mock('./attention-policy-host', async (orig) => {
  const m = await orig<typeof import('./attention-policy-host')>()
  const { ATTENTION_DEFAULTS } = await import('../../shared/attention-policy')
  const host = new m.AttentionPolicyHost({ policy: () => structuredClone(ATTENTION_DEFAULTS), save: async () => undefined, audit: () => {}, now: () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() }, emitDigest: () => {} })
  return { ...m, attentionPolicyHost: () => host }
})
const PANES: Record<string, { tabId: string; leaf: any }> = {
  'pty-nora': { tabId: 'tab-nora', leaf: { id: 'pane-nora', sessionId: 'pty-nora', paneKind: 'claude', cwd: '/Users/new/Projects/My First Project', agentIdentity: { name: 'Nora C.' } } },
  'pty-jules': { tabId: 'tab-jules', leaf: { id: 'pane-jules', sessionId: 'pty-jules', paneKind: 'claude', agentIdentity: { name: 'Jules' } } },
}
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => PANES[id], findPaneById: () => null,
  getTabDomainId: () => 'first-project', getTabDisplayName: () => 'My First Project', get: () => ({ domainId: 'first-project' }),
} }))

const LOGIN = { kind: 'login' as const, label: 'sign in', since: 1 }
const TRUST = { kind: 'trust' as const, label: 'trust this folder', since: 2 }
const THEME = { kind: 'theme' as const, label: 'pick a text style', since: 3 }
const cards = () => f.sent.filter((t) => t.title && !t.quiet && !t.updateOnly)
let toast: typeof import('./toast')
let notice: typeof import('./agent-dialog-notice')
let hold: typeof import('./sign-in-banner-hold')
beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  Object.assign(f, { focused: false, sent: [], native: [], shownBefore: false, marked: [], signingIn: false })
  toast = await import('./toast')
  notice = await import('./agent-dialog-notice')
  hold = await import('./sign-in-banner-hold')
  hold.setHumanSignInProbe(() => f.signingIn)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('557: a fresh install posts no OS banner while the human signs in', () => {
  it('the sign-in item: the in-app card, no OS banner (it would bring up macOS\'s prompt mid-sign-in)', () => {
    f.signingIn = true
    notice.raiseAgentDialog('pty-nora', LOGIN)
    expect(cards()).toHaveLength(1)
    expect(cards()[0].title).toMatch(/sign in/)
    expect(f.native).toEqual([])
    expect(f.marked).toEqual([])
  })

  it('any other banner is held too while that screen is up (the prompt comes with the FIRST banner, whatever it is)', () => {
    f.signingIn = true
    notice.raiseAgentDialog('pty-jules', TRUST)
    expect(cards()).toHaveLength(1)
    expect(f.native).toEqual([])
  })

  it('the look-away banner for the sign-in item (window left for the browser) is held as well', async () => {
    f.focused = true
    toast.founderView.setView({ paneId: 'pane-nora', tabId: 'tab-nora' })
    f.signingIn = true
    notice.raiseAgentDialog('pty-nora', LOGIN)
    const muted = f.sent.find((t) => t.muted && t.attentionKey)
    expect(muted, 'raised while its pane is on screen: recorded muted').toBeTruthy()
    // Claude opens the browser: the window loses focus; after the grace main asks the renderer for the open asks.
    f.focused = false; toast.founderView.windowChanged()
    await vi.advanceTimersByTimeAsync(3_000)
    const ask = f.sent.find((t) => t.lookAwayPane === 'pane-nora')
    expect(ask).toBeTruthy()
    toast.lookAwayNative({ paneId: 'pane-nora', requestId: ask.id, asks: [{ attentionKey: muted.attentionKey, title: muted.title, detail: muted.detail, source: muted.source }] })
    expect(f.native).toEqual([])
  })

  it('once the sign-in screen is gone, banners post again, and the first one is recorded once', () => {
    f.signingIn = false
    notice.raiseAgentDialog('pty-jules', TRUST)
    notice.raiseAgentDialog('pty-nora', THEME)
    expect(f.native).toHaveLength(2)
    expect(f.marked).toHaveLength(1)
  })
})

describe('557: nothing is held once macOS has asked (the founder\'s banners)', () => {
  it('an install that posted a banner before: the sign-in item still posts one', () => {
    f.shownBefore = true; f.signingIn = true
    notice.raiseAgentDialog('pty-nora', LOGIN)
    expect(f.native).toHaveLength(1)
    expect(f.marked, 'nothing new to record').toEqual([])
  })

  it('a banner posted earlier in this process lifts the hold even before the settings write lands', () => {
    notice.raiseAgentDialog('pty-jules', TRUST)
    f.shownBefore = false // the write has not landed yet
    f.signingIn = true
    notice.raiseAgentDialog('pty-nora', LOGIN)
    expect(f.native).toHaveLength(2)
  })

  it('a probe that throws never holds a banner', () => {
    hold.setHumanSignInProbe(() => { throw new Error('tab store not ready') })
    notice.raiseAgentDialog('pty-nora', LOGIN)
    expect(f.native).toHaveLength(1)
  })
})

/**
 * r2 (Codex review r1 of a4238b97): the watch starts when the first window subscribes, and setDialogListener replays a
 * sign-in screen that is already up, synchronously. The hold must be in place at that instant: the real
 * whenToastListener → startAgentDialogWatch → raiseAgentDialog → pushToast → shouldFireNative path, no hold preinstalled.
 */
describe('557 r2: a sign-in screen already up when the first window subscribes', () => {
  it('the startup replay shows the card and posts no OS banner', async () => {
    hold.resetOsBannerHoldForTests()
    f.signingIn = true
    const wiring = await import('./agent-liveness-wiring')
    const listener = await import('./toast-listener')
    listener.whenToastListener(() => wiring.startAgentDialogWatch())
    expect(cards(), 'nothing before a window listens').toHaveLength(0)
    listener.noteToastListener({ isDestroyed: () => false, on: () => undefined, once: () => undefined } as never, true)
    expect(cards()).toHaveLength(1)
    expect(cards()[0].title).toMatch(/sign in/)
    expect(f.native, 'the replayed sign-in must not post the first OS banner').toHaveLength(0)
    expect(f.marked).toEqual([])
    wiring.stopAgentLiveness()
  })

  it('a held banner does not use up the next notice\'s banner (the per-pane throttle is untouched)', () => {
    f.signingIn = true
    notice.raiseAgentDialog('pty-nora', LOGIN)
    expect(f.native).toHaveLength(0)
    f.signingIn = false
    notice.resolveAgentDialog('pty-nora', LOGIN)
    notice.raiseAgentDialog('pty-nora', TRUST)
    expect(f.native).toHaveLength(1)
  })
})
