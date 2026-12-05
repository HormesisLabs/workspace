import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 689 through the real pushToast (the 341 harness): the inbox's "mail waits, no wake hook listens" report becomes ONE
 * Needs-you ask for the founder, naming the pane and the count, never relayed to an agent lead (only a person at the
 * keyboard can reach that pane), and it clears itself. r3 (the agent's r2 review): it counts as raised only once a window
 * showed it; with no window (or none listening yet) the inbox asks again and exactly one item appears when one is.
 * r4 (the agent's r3 review): a first window send that throws leaves no item; the retry sends a NEW one, never an update.
 */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const relays = vi.hoisted(() => [] as Array<{ sessionId: string; text: string; meta: Record<string, unknown> }>)
const panes = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }))
const windows = vi.hoisted(() => ({ open: true, throwNext: false }))
const prefs = vi.hoisted(() => ({ muteAll: false }))
const listener = vi.hoisted(() => ({ fn: null as null | ((id: string, alert: { waiting: number; since: number } | null) => boolean) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => windows.open ? [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_c: string, p: Record<string, any>) => {
    // r4: a frame disposed mid-publication: this send throws before the page records anything.
    if (windows.throwNext) { windows.throwNext = false; throw new Error('Render frame was disposed before WebFrameMain could be accessed') }
    sent.push(p)
  } } }] : [] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: prefs.muteAll, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined),
  getNeedsYouLearnedSync: () => [],
  addNeedsYouLearned: vi.fn(async () => undefined),
}))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => {
    const p = panes.list.find(x => x.sessionId === s) as any
    return p ? { tabId: `${p.paneId}-tab`, leaf: { id: p.paneId, paneKind: 'claude', userTitle: p.title } } : null
  },
  findPaneById: () => null,
  getTabDisplayName: (tabId: string) => (panes.list.find(p => `${p.paneId}-tab` === tabId) as any)?.title,
  getTabDomainId: () => 'fable',
  listActiveAgentPanes: () => panes.list,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  queueInput: (sessionId: string, text: string, meta: Record<string, unknown>) => { relays.push({ sessionId, text, meta }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() } },
  humanKeyAt: () => undefined,
  listSessions: () => [],
  setNoHookAlertListener: (fn: typeof listener.fn) => { listener.fn = fn },
} }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'quest-game' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))

const { founderAsks, onAttentionResolved } = await import('./toast')
const { DraftInbox } = await import('./draft-inbox')
const { noteToastListener } = await import('./toast-listener')
const { startWakeHookNotice, stopWakeHookNotice, noWakeHookText, raiseNoWakeHook, resolveNoWakeHook, NO_WAKE_HOOK_RETRY_MS } = await import('./wake-hook-notice')

const BOSS = { paneId: 'boss-pane', sessionId: 'boss-s', domainId: 'fable', title: 'Fable PM', group: 'Lead', tabTitle: 'Fable PM', lastActivityMs: 1 }
const lena = { paneId: 'lena-pane', sessionId: 'lena-s', domainId: 'fable', title: 'Lena U. (2) — Lead', group: null, tabTitle: 'Lena U. (2) — Lead', lastActivityMs: 1 }
/** The window's page, as the preload reports it (TOAST_LISTENING, 373). */
const page = { isDestroyed: () => false, on: () => page, once: () => page }
const titled = () => sent.filter(p => p.title)
const items = (session: string) => titled().filter(x => /can't be woken/.test(x.title) && x.agentNotice?.sessionId === session && !x.updateOnly)
const askFor = (session: string) => founderAsks().filter(a => a.key.includes(`no-wake-hook:${session}`))

beforeEach(() => {
  sent.length = 0; relays.length = 0; panes.list = [BOSS, lena]
  windows.open = true; windows.throwNext = false; prefs.muteAll = false
  noteToastListener(page as never, true)
})

describe('689: no wake hook listening, mail waiting', () => {
  it('raises ONE founder ask naming the pane and the count, skips the lead, and clears itself', () => {
    startWakeHookNotice()
    expect(listener.fn).toBeTypeOf('function')
    const resolved: string[] = []
    const off = onAttentionResolved(k => resolved.push(k))
    try {
      const since = Date.now() - 11 * 60_000
      expect(listener.fn!('lena-s', { waiting: 9, since })).toBe(true)
      const p = titled().at(-1)
      expect(p).toBeDefined()
      expect(p!.intendedResponder?.kind).toBe('human')
      expect(p!.quiet).toBeFalsy()
      // The PM's wording (23 Nov), one plain sentence, never "needs your answer: …".
      expect(p!.title).toBe("Lena U. (2) — Lead has 9 messages waiting and can't be woken")
      expect(p!.detail).toBe('Open it and press Deliver now.')
      expect(relays).toEqual([]) // never relayed to an agent lead
      expect(askFor('lena-s')).toHaveLength(1)

      listener.fn!('lena-s', { waiting: 10, since }) // a later report while it is up: still one item
      expect(items('lena-s')).toHaveLength(1)

      listener.fn!('lena-s', null)
      expect(resolved.some(k => k.includes('no-wake-hook:lena-s'))).toBe(true)
      expect(askFor('lena-s')).toEqual([])
    } finally { off(); stopWakeHookNotice() }
    expect(listener.fn).toBeNull()
  })

  it('r2: says false while the pane cannot be found (the inbox asks again), then raises ONE item once it can', () => {
    startWakeHookNotice()
    try {
      panes.list = [BOSS] // the session-to-pane lookup fails (the agent's replay)
      const since = Date.now() - 10 * 60_000
      expect(listener.fn!('lena-s', { waiting: 1, since })).toBe(false)
      expect(items('lena-s')).toHaveLength(0)
      panes.list = [BOSS, lena] // the next sweep finds it
      expect(listener.fn!('lena-s', { waiting: 1, since })).toBe(true)
      expect(listener.fn!('lena-s', { waiting: 1, since })).toBe(true) // already up: still true, no second item
      expect(items('lena-s')).toHaveLength(1)
      expect(listener.fn!('lena-s', null)).toBe(true)
    } finally { stopWakeHookNotice() }
  })

  it('r3: with no window at ten minutes it says false and shows nothing; the window back, the next sweep raises exactly ONE item', () => {
    startWakeHookNotice()
    try {
      windows.open = false; noteToastListener(page as never, false) // the agent's replay: no Electron window
      const since = Date.now() - 10 * 60_000
      expect(listener.fn!('lena-s', { waiting: 2, since })).toBe(false)
      expect(listener.fn!('lena-s', { waiting: 2, since })).toBe(false) // a sweep later: still none
      expect(items('lena-s')).toHaveLength(0)
      expect(askFor('lena-s')).toEqual([])
      windows.open = true // the window is restored, but its page is still loading
      expect(listener.fn!('lena-s', { waiting: 2, since })).toBe(false)
      expect(items('lena-s')).toHaveLength(0)
      noteToastListener(page as never, true) // its page listens (the preload's TOAST_LISTENING)
      expect(listener.fn!('lena-s', { waiting: 2, since })).toBe(true)
      expect(listener.fn!('lena-s', { waiting: 2, since })).toBe(true)
      expect(items('lena-s')).toHaveLength(1)
      expect(askFor('lena-s')).toHaveLength(1)
      expect(listener.fn!('lena-s', null)).toBe(true)
      expect(askFor('lena-s')).toEqual([])
    } finally { stopWakeHookNotice() }
  })

  it('r3: a push he would not see (all notifications muted) is not raised; it is pushed again at most once a minute, then ONE item', () => {
    const since = Date.now() - 10 * 60_000
    const t0 = Date.now()
    prefs.muteAll = true
    expect(raiseNoWakeHook('lena-s', { waiting: 1, since }, t0)).toBeUndefined()
    prefs.muteAll = false
    expect(raiseNoWakeHook('lena-s', { waiting: 1, since }, t0 + 1_000)).toBeUndefined() // inside the minute: not pushed
    expect(items('lena-s')).toHaveLength(0)
    expect(raiseNoWakeHook('lena-s', { waiting: 1, since }, t0 + NO_WAKE_HOOK_RETRY_MS)).toBeDefined()
    expect(items('lena-s')).toHaveLength(1)
    resolveNoWakeHook('lena-s')
    expect(askFor('lena-s')).toEqual([])
  })

  it('r3: a second outage of the same session (or the same one after Keep parked) gets its own item, not one folded into the closed card', () => {
    const since = Date.now() - 10 * 60_000
    expect(raiseNoWakeHook('lena-s', { waiting: 1, since }, Date.now())).toBeDefined()
    resolveNoWakeHook('lena-s')
    expect(raiseNoWakeHook('lena-s', { waiting: 3, since: Date.now() }, Date.now() + 1)).toBeDefined()
    expect(items('lena-s')).toHaveLength(2)
    expect(askFor('lena-s')).toHaveLength(1)
    expect(askFor('lena-s')[0].payload.title).toBe("Lena U. (2) — Lead has 3 messages waiting and can't be woken")
    resolveNoWakeHook('lena-s')
  })

  it('r4: the first window send throws: the report stays pending, and the next sweep creates exactly ONE new item (never an update)', async () => {
    startWakeHookNotice()
    let now = Date.now()
    // The real inbox, as in the agent's replay: one parked message, a pane no wake hook listens to, ten minutes on.
    const inbox = new DraftInbox({
      exists: () => true, quickHold: () => ({ hold: false }), hookRoute: () => 'nohook',
      deliver: vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const })), wake: vi.fn(),
      clickMayType: () => ({ ok: false, why: 'a draft' }),
      noHookAlert: (id: string, alert: { waiting: number; since: number } | null) => listener.fn!(id, alert),
    } as any, () => now)
    const sweep = async (ms: number): Promise<void> => { now += ms; inbox.rearm('lena-s'); for (let i = 0; i < 40; i++) await Promise.resolve() }
    const received = () => sent.filter(x => /can't be woken/.test(x.title ?? '') && x.agentNotice?.sessionId === 'lena-s')
    try {
      noteToastListener(page as never, false) // no window page listening at ten minutes
      const m = inbox.submit('lena-s', 'From the founder: are you there?'); await m.decided
      await sweep(10 * 60_000)
      expect(received()).toEqual([])
      noteToastListener(page as never, true); windows.throwNext = true // it listens, and its first send throws
      await sweep(1_000)
      expect(received()).toEqual([]) // the window recorded nothing
      expect.soft(askFor('lena-s')).toEqual([]) // and no ask is left that no window has (soft: the next checks still run)
      await sweep(1_000) // the next sweep
      expect(received()).toHaveLength(1)
      expect(received()[0].updateOnly).toBeFalsy() // r3 sent `updateOnly: true` here: a row the window never had
      expect(askFor('lena-s')).toHaveLength(1)
      await sweep(5 * 60_000)
      expect(received()).toHaveLength(1) // ONE item, not one per sweep
      expect(inbox.waiting('lena-s')).toHaveLength(1) // the mail is still parked for a hook or a click, never typed
      // The hook takes it: the item comes down.
      inbox.takeForHook('lena-s', 'Stop', 'h1'); inbox.settleHook('lena-s', 'h1', true)
      await m.delivery
      ;(inbox as any).sweep()
      expect(askFor('lena-s')).toEqual([])
    } finally { inbox.dispose(); stopWakeHookNotice() }
  })

  it('says it in plain words, singular and plural', () => {
    expect(noWakeHookText(1)).toEqual({ title: "has 1 message waiting and can't be woken", detail: 'Open it and press Deliver now.' })
    expect(noWakeHookText(9).title).toBe("has 9 messages waiting and can't be woken")
  })
})
