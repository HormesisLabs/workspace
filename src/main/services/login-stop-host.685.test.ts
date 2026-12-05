import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loginExpiryOf, type AccountProfile } from '../../shared/accounts'

/**
 * 685 item 3, the host: Health's pass records each folder's sign-in, posts ONE notice per account whose agents stopped
 * on an expired folder (move first, else sign in), runs its actions, and hands the stopped panes their waiting messages
 * once the folder works again. The founder's 23 Nov shape: Chief of Staff and the agent on Default Claude (~/.claude,
 * expired), the same account working in "Default Claude (previous account)".
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
const m = vi.hoisted(() => ({
  profiles: [] as AccountProfile[],
  stops: {} as Record<string, { kind: 'usage' | 'model' | 'login'; at: number } | null>,
  pending: {} as Record<string, number>,
  pushToast: vi.fn((..._a: unknown[]) => 'id'),
  resolveAttentionNotice: vi.fn(),
  moveAgentToAccount: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, toId: 'acct_prevaaaa' })),
  restore: vi.fn(),
  queueInput: vi.fn((..._a: unknown[]) => ({ decided: Promise.resolve({ parked: false, waiting: 0 }) as Promise<{ parked: boolean; reason?: string; waiting: number }>, delivery: Promise.resolve({ typed: true, submitted: true }) as Promise<{ typed: boolean; submitted: boolean }> })),
  fp: {} as Record<string, string>,
  launchDir: {} as Record<string, string | null | undefined>,
  dialog: {} as Record<string, { kind: string } | null>,
  retry: vi.fn(),
  printNotice: vi.fn(),
  handlers: new Map<string, (a: string, t: string, e: unknown) => Promise<unknown>>(),
  leafAccount: {} as Record<string, string>,
  leafSession: {} as Record<string, string>,
  movedAt: {} as Record<string, number>,
  activePanes: [] as Array<{ kind: string; accountProfileId: string; sessionId: string }>,
  /** RC353 r3: each PTY's unsettled messages and their outcomes by id (the inbox's `pendingItems` / `outcomeOf`). */
  items: {} as Record<string, Array<{ id: string; source?: string }>>,
  outcomes: {} as Record<string, Record<string, { at: number; delivered: boolean }>>,
}))
const WIN = { webContents: {} as unknown }
const SENDER = { sender: WIN.webContents, senderFrame: 'main' }
;(WIN.webContents as { mainFrame: string }).mainFrame = 'main'
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: (wc: unknown) => (wc === WIN.webContents ? WIN : null) } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: m.pushToast, resolveAttentionNotice: m.resolveAttentionNotice }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: (p: string, fn: (a: string, t: string, e: unknown) => Promise<unknown>) => { m.handlers.set(p, fn); return () => {} } }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: m.leafSession[id] ?? `s-${id}`, paneKind: 'claude', accountProfileId: m.leafAccount[id] ?? DEF, archived: false, accountMovedAt: m.movedAt[id] ?? 0, userTitle: id } }),
  revealPane: () => ({ ok: true, action: 'started' }),
  listActiveAgentPanes: () => m.activePanes,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  capacityStopOf: (s: string) => m.stops[s] ?? null,
  inboxPending: (s: string) => m.pending[s] ?? 0,
  retryFounderInput: m.retry,
  inboxPendingItems: (s: string) => m.items[s] ?? [],
  inboxOutcome: (s: string, ids: Iterable<string>, since: number) => {
    let deliveredAt: number | undefined, pastedAt: number | undefined
    for (const id of ids) {
      const o = m.outcomes[s]?.[id]
      if (!o || o.at < since) continue
      if (o.delivered) deliveredAt = Math.min(deliveredAt ?? Infinity, o.at)
      else pastedAt = Math.min(pastedAt ?? Infinity, o.at)
    }
    return { ...(deliveredAt !== undefined ? { deliveredAt } : {}), ...(pastedAt !== undefined ? { pastedAt } : {}) }
  },
  getMoveSnapshot: () => ({ state: 'idle', draft: false }),
  holdInboxForReplacement: () => m.restore,
  queueInput: m.queueInput,
  printNotice: m.printNotice,
  getAccountConfigDir: (s: string) => m.launchDir[s],
  agentDialog: (s: string) => m.dialog[s] ?? null,
} }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({
  snapshot: () => ({ profiles: m.profiles.map((p) => ({ ...p })), defaultId: PREV }),
  get: (id: string) => m.profiles.find((p) => p.id === id) ?? null,
  noteLogin: (id: string, login: AccountProfile['login']) => { const p = m.profiles.find((x) => x.id === id); if (p) p.login = login },
}) }))
vi.mock('./accounts/account-groups-host', async () => {
  const { accountGroups, workingSiblingOf } = await import('./accounts/account-groups')
  const groups = () => accountGroups(m.profiles.map((p) => ({ ...p })), (p) => ({ state: 'signed-in' as const, fp: m.fp[p.id] ?? 'fp-alexmo', orgFp: null }))
  return { liveAccountGroups: groups, workingSiblingLive: (id: string) => workingSiblingOf(groups(), m.profiles, id) }
})
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: m.moveAgentToAccount }))
vi.mock('./accounts/switch', () => ({ switchRefusal: () => null }))
vi.mock('./accounts/resolve', () => ({ setWorkingSiblingFinder: () => {} }))

import { FEATURES } from '../../shared/feature-flags'
import { observeLoginStops, __resetLoginStops, LOGIN_STOP_MOVE_ACTION, LOGIN_STOP_SIGNIN_ACTION } from './login-stop-host'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

const T = Date.parse('2026-11-23T06:50:57Z')
const pane = (id: string, title: string, transcript?: HealthPane['transcript'], out = 1): HealthPane => ({ paneId: id, sessionId: `s-${id}`, tabId: 't', projectId: 'p', group: null, title, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: out, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...(transcript !== undefined ? { transcript } : {}) })
const stopT = (at = T) => ({ turnEnded: true, lastAt: at, mtime: at, loginStop: { reason: 'time-limit' as const, at } })
const snap = (ps: HealthPane[]): HealthSnapshot => ({ now: T + 120_000, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const cos = (t = stopT()) => pane('cos', 'Chief of Staff', t, 2)
const isaac = (t = stopT(T + 1000)) => pane('isaac', 'Isaac Z. (3) — Builder', t, 5)
const lastToast = () => m.pushToast.mock.calls.at(-1)![0] as { title: string; detail: string; actions: Array<{ label: string; action: string; accent?: boolean }>; attentionKey: string; updateOnly?: true; capacityStop?: true; attentionClass?: string; intendedResponder?: { kind: string } }

/** 726f: the recovery depends on `FEATURES.loginAutoResume`; item 4 pins it per test, restored after each. */
const flags = FEATURES as { loginAutoResume: boolean }
let flagBefore: boolean
beforeEach(() => {
  flagBefore = flags.loginAutoResume
  __resetLoginStops()
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  m.stops = {}; m.pending = {}; m.leafAccount = {}; m.fp = {}; m.launchDir = {}; m.dialog = {}; m.leafSession = {}; m.movedAt = {}; m.activePanes = []; m.items = {}; m.outcomes = {}
  for (const f of [m.pushToast, m.resolveAttentionNotice, m.moveAgentToAccount, m.restore, m.queueInput, m.retry, m.printNotice]) f.mockClear()
})
afterEach(() => { flags.loginAutoResume = flagBefore })

describe('685: one notice per account whose agents stopped on an expired folder', () => {
  it('records the folder, then ONE notice for both panes: "Move all 2 to <working folder>" first; not re-posted unchanged', () => {
    m.leafAccount['lead'] = PREV // a pane working in the OTHER folder proves nothing about ~/.claude
    observeLoginStops(snap([cos(), isaac(), pane('lead', 'PM', { turnEnded: true, lastAt: T, mtime: T, loginOkAt: T + 5000 })]))
    expect(m.profiles[0].login).toEqual({ dir: null, stopAt: T + 1000, reason: 'time-limit' })
    expect(m.pushToast).toHaveBeenCalledTimes(1)
    const t = lastToast()
    expect(t.title).toBe('Sign-in ran out on Default Claude · 2 agents stopped')
    expect(t.actions.map((a) => a.label)).toEqual(['Move all 2 to Default Claude (previous account)', 'Sign in Default Claude', 'Dismiss'])
    expect(t.actions[0].accent).toBe(true)
    expect(t).toMatchObject({ attentionKey: 'login-stop:fp-alexmo', attentionClass: 'capacity', capacityStop: true, intendedResponder: { kind: 'human' } })
    observeLoginStops(snap([cos(), isaac()]))
    expect(m.pushToast).toHaveBeenCalledTimes(1)
  })

  it('the agent\'s own sign-in block counts too (OSC 7501 blocked/auth), without a transcript read', () => {
    m.stops['s-cos'] = { kind: 'login', at: T }
    observeLoginStops(snap([pane('cos', 'Chief of Staff')]))
    expect(m.profiles[0].login).toEqual({ dir: null, stopAt: T })
    expect(lastToast().title).toBe('Sign-in ran out on Default Claude · 1 agent stopped')
  })

  it('"Move all" moves each stopped pane to the working folder with its waiting messages; only from the app window', async () => {
    observeLoginStops(snap([cos(), isaac()]))
    const move = lastToast().actions[0].action
    expect(move.startsWith(LOGIN_STOP_MOVE_ACTION)).toBe(true)
    const run = m.handlers.get(LOGIN_STOP_MOVE_ACTION)!
    expect(await run(move, 'id', {})).toMatchObject({ ok: false })
    expect(m.moveAgentToAccount).not.toHaveBeenCalled()
    expect(await run(move, 'id', SENDER)).toEqual({ ok: true })
    expect(m.moveAgentToAccount.mock.calls.map((c) => c[0])).toEqual([
      // 724b r3: the click is the human's, so each moved agent waits for its slot at his tier.
      { paneId: 'cos', callerHoldsInbox: true, account: PREV, stillWanted: expect.any(Function), human: true },
      { paneId: 'isaac', callerHoldsInbox: true, account: PREV, stillWanted: expect.any(Function), human: true },
    ])
    expect(m.restore).toHaveBeenCalledWith('s-cos')
  })

  it('the login notice Move button carries the open stop to a notice on the replacement pane', async () => {
    observeLoginStops(snap([cos()]))
    const action = lastToast().actions[0]
    expect(action.label).toBe('Move it to Default Claude (previous account)')
    m.moveAgentToAccount.mockImplementationOnce(async () => {
      m.leafAccount.cos = PREV
      m.leafSession.cos = 'new-cos'
      m.movedAt.cos = T + 5000
      return { ok: true, toId: PREV }
    })
    expect(await m.handlers.get(LOGIN_STOP_MOVE_ACTION)!(action.action, 'id', SENDER)).toEqual({ ok: true })
    observeLoginStops(snap([{ ...cos(), sessionId: 'new-cos' }]))
    expect(lastToast()).toMatchObject({ attentionKey: 'login-moved:cos', source: { tabId: 't', paneId: 'cos' } })
    expect(m.queueInput).not.toHaveBeenCalled()
  })

  it('no working folder: "Sign in Default Claude" types /login into the most recently active stopped pane', async () => {
    m.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: T - 1, reason: 'expired' }
    m.leafAccount['other'] = PREV
    observeLoginStops(snap([cos(), isaac()]))
    const t = lastToast()
    expect(t.actions.map((a) => [a.label, !!a.accent])).toEqual([['Sign in Default Claude', true], ['Dismiss', false]])
    expect(await m.handlers.get(LOGIN_STOP_SIGNIN_ACTION)!(t.actions[0].action, 'id', SENDER)).toEqual({ ok: true })
    expect(m.queueInput.mock.calls[0].slice(0, 2)).toEqual(['s-isaac', '/login'])
    expect(m.queueInput.mock.calls[0][2]).toMatchObject({ source: 'account-login', neverPark: true })
  })

  it('when a pane shows "Login successful", the folder works again: stopped panes get their waiting messages, the notice goes', () => {
    observeLoginStops(snap([cos(), isaac()]))
    m.pending['s-cos'] = 3
    observeLoginStops(snap([pane('isaac', 'Isaac Z. (3) — Builder', { turnEnded: true, lastAt: T + 60_000, mtime: T + 60_000, loginOkAt: T + 60_000 }), cos()]))
    expect(m.profiles[0].login).toEqual({ dir: null, stopAt: T + 1000, okAt: T + 60_000 })
    expect(m.retry).toHaveBeenCalledWith('s-cos')
    expect(m.retry).toHaveBeenCalledTimes(1)
    expect(m.resolveAttentionNotice).toHaveBeenCalledWith('login-stop:fp-alexmo')
  })

  describe('review r1', () => {
    const okT = (at: number) => ({ turnEnded: true, lastAt: at, mtime: at, loginOkAt: at })

    it('item 2: a proof read BEFORE an older stop still wins (order-independent), and is saved so a restart agrees', () => {
      observeLoginStops(snap([pane('isaac', 'Isaac Z. (3) — Builder', okT(T + 60_000))]))
      expect(m.profiles[0].login).toEqual({ dir: null, okAt: T + 60_000 }) // r3: the newest proof is saved at once
      observeLoginStops(snap([cos()]))
      expect(m.profiles[0].login).toEqual({ dir: null, okAt: T + 60_000 })
      expect(m.pushToast).not.toHaveBeenCalled()
    })

    it('item 2: a newer agent sign-in block beats an older transcript stop after a sign-in', () => {
      m.profiles[0].login = { dir: null, okAt: T + 1000 }
      m.stops['s-cos'] = { kind: 'login', at: T + 2000 }
      observeLoginStops(snap([cos()]))
      expect(m.profiles[0].login).toMatchObject({ stopAt: T + 2000, okAt: T + 1000 })
    })

    it('item 3: a process launched in the old folder never expires the folder a re-sign adopted', () => {
      m.profiles[0] = { ...m.profiles[0], configDir: '/second', login: { dir: '/second', since: T - 5000, okAt: T - 5000 } }
      m.launchDir['s-cos'] = '/first'
      observeLoginStops(snap([cos(stopT(T + 2000))]))
      expect(m.profiles[0].login).toEqual({ dir: '/second', since: T - 5000, okAt: T - 5000 })
      // Without the launch folder: a process that started before the adoption is the old folder's too.
      m.launchDir = {}
      observeLoginStops(snap([{ ...cos(stopT(T + 2000)), agentStartedAt: T - 60_000 }]))
      expect(m.profiles[0].login).toEqual({ dir: '/second', since: T - 5000, okAt: T - 5000 })
      // A process started in it counts.
      observeLoginStops(snap([{ ...cos(stopT(T + 2000)), agentStartedAt: T }]))
      expect(m.profiles[0].login).toMatchObject({ stopAt: T + 2000 })
    })

    it('item 4: a recovery the store recorded itself (accepted login) still retries the waiting messages', () => {
      // 685's contract, which 726f keeps while `FEATURES.loginAutoResume` is off (the shipping value): ONE retry at the
      // recovery edge, none on later passes (d19071f62; 352's test at 9dd944604 l.179-188; `resumeStoppedOn`, called
      // only at the `lastExpired` edge in login-stop-host.ts).
      flags.loginAutoResume = false
      observeLoginStops(snap([cos()]))
      m.pending['s-cos'] = 3
      m.profiles[0].login = { dir: null, stopAt: T, okAt: T + 1000 } // acceptFingerprint, between passes
      observeLoginStops(snap([cos()]))
      expect(m.retry).toHaveBeenCalledWith('s-cos')
      expect(m.retry).toHaveBeenCalledTimes(1)
      observeLoginStops(snap([cos()]))
      expect(m.retry).toHaveBeenCalledTimes(1)
    })

    it('item 4 with loginAutoResume on (726 RC353 item 1): the retry is repeated until the inbox delivers one', () => {
      flags.loginAutoResume = true
      observeLoginStops(snap([cos()]))
      m.pending['s-cos'] = 3
      m.items['s-cos'] = [{ id: 'm1', source: 'The user' }]
      m.profiles[0].login = { dir: null, stopAt: T, okAt: T + 1000 } // acceptFingerprint, between passes
      observeLoginStops(snap([cos()]))
      expect(m.retry).toHaveBeenCalledWith('s-cos')
      expect(m.retry).toHaveBeenCalledTimes(1)
      // RC353 item 1: a retry is not a delivery. One that released nothing is tried again while the messages wait...
      observeLoginStops(snap([cos()]))
      expect(m.retry).toHaveBeenCalledTimes(2)
      // ...and once the inbox delivered one, never again.
      m.outcomes['s-cos'] = { m1: { at: Date.now() + 60_000, delivered: true } }
      observeLoginStops(snap([cos()]))
      observeLoginStops(snap([cos()]))
      expect(m.retry).toHaveBeenCalledTimes(2)
    })

    it('item 5: Move is refused when the destination folder is now another account; nobody moves', async () => {
      observeLoginStops(snap([cos(), isaac()]))
      const move = lastToast().actions[0].action
      m.fp[PREV] = 'fp-someone-else'
      const r = await m.handlers.get(LOGIN_STOP_MOVE_ACTION)!(move, 'id', SENDER)
      expect(r).toMatchObject({ ok: false })
      expect(String((r as { reason: string }).reason)).toMatch(/no longer signed in to the same account/)
      expect(m.moveAgentToAccount).not.toHaveBeenCalled()
    })

    it('item 5: Sign in is refused once the pane left that folder; nothing is typed', async () => {
      m.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: T - 1, reason: 'expired' }
      observeLoginStops(snap([cos(), isaac()]))
      const signIn = lastToast().actions[0].action
      m.leafAccount['isaac'] = PREV
      m.profiles[1].login = undefined
      expect(await m.handlers.get(LOGIN_STOP_SIGNIN_ACTION)!(signIn, 'id', SENDER)).toMatchObject({ ok: false })
      expect(m.queueInput).not.toHaveBeenCalled()
    })

    it('item 6: a /login that fails, is withdrawn, or meets the open sign-in screen is reported as not started', async () => {
      m.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: T - 1, reason: 'expired' }
      observeLoginStops(snap([cos(), isaac()]))
      const signIn = lastToast().actions[0].action
      const run = m.handlers.get(LOGIN_STOP_SIGNIN_ACTION)!
      m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.reject(new Error('pane closed before typing')) }))
      expect(await run(signIn, 'id', SENDER)).toEqual({ ok: false, reason: '/login could not be typed in isaac: pane closed before typing' })
      m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: true, reason: 'the human is typing', waiting: 1 }), delivery: Promise.resolve({ typed: false, submitted: false }) }))
      expect(await run(signIn, 'id', SENDER)).toEqual({ ok: false, reason: '/login was not typed in isaac: the human is typing' })
      m.dialog['s-isaac'] = { kind: 'login' }
      const calls = m.queueInput.mock.calls.length
      expect(await run(signIn, 'id', SENDER)).toMatchObject({ ok: false })
      expect(m.queueInput.mock.calls.length).toBe(calls)
      expect(m.printNotice).not.toHaveBeenCalled()
    })
  })

  describe('review r2 (Yara\'s health-races replay, ported)', () => {
    const okT = (at: number) => ({ turnEnded: true, lastAt: at, mtime: at, loginOkAt: at })

    it('item 1: the notice\'s move asks the switch to stop once it is no longer a recovery to the same account', async () => {
      observeLoginStops(snap([cos(), isaac()]))
      expect(await m.handlers.get(LOGIN_STOP_MOVE_ACTION)!(lastToast().actions[0].action, 'id', SENDER)).toEqual({ ok: true })
      const stillWanted = (m.moveAgentToAccount.mock.calls[0][0] as { stillWanted: () => string | null }).stillWanted
      expect(m.moveAgentToAccount.mock.calls[0][0]).toMatchObject({ paneId: 'cos', account: PREV, callerHoldsInbox: true })
      expect(stillWanted()).toBeNull()
      m.fp[PREV] = 'fp-someone-else' // the destination signed into another account (during hook preparation or the release)
      expect(stillWanted()).toBe('Default Claude (previous account) is no longer signed in to the same account')
      m.fp = {}
      m.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: T + 5000 } // the destination ran out
      expect(stillWanted()).toBe("Default Claude (previous account)'s sign-in ran out too")
      m.profiles[1].login = undefined
      m.profiles[0].login = { dir: null, stopAt: T + 1000, okAt: T + 9000 } // the source works again
      expect(stillWanted()).toBe('cos runs again where it is')
    })

    it('item 3: a sample from a replaced session, or from before the pane came to this folder, never expires it', () => {
      m.leafAccount['cos'] = PREV; m.movedAt['cos'] = T + 1000
      m.leafSession['cos'] = 's-cos-next' // moved: Health sampled s-cos, which ran in Default Claude
      observeLoginStops(snap([cos(stopT(T + 2000))]))
      expect(m.profiles[1].login).toBeUndefined()
      m.leafSession['cos'] = 's-cos' // same session, but its stop predates the move here
      observeLoginStops(snap([cos(stopT(T + 500))]))
      expect(m.profiles[1].login).toBeUndefined()
      observeLoginStops(snap([cos(stopT(T + 2000))])) // control: this session's stop after the move counts
      expect(loginExpiryOf(m.profiles[1])).toMatchObject({ at: T + 2000 })
    })

    it('item 4: a proof seen before a restart still beats an older stop read after it', () => {
      observeLoginStops(snap([pane('isaac', 'Isaac Z. (3) — Builder', okT(T + 60_000))]))
      __resetLoginStops() // a restart: the process forgets, the saved profiles stay
      observeLoginStops(snap([cos()]))
      expect(loginExpiryOf(m.profiles[0])).toBeNull()
      expect(m.pushToast).not.toHaveBeenCalled()
    })

    it('item 5: a /login refused before it was queued leaves the next click free to try again', async () => {
      m.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: T - 1, reason: 'expired' }
      observeLoginStops(snap([cos(), isaac()]))
      const signIn = lastToast().actions[0].action
      const run = m.handlers.get(LOGIN_STOP_SIGNIN_ACTION)!
      m.queueInput.mockImplementationOnce(() => { throw new Error('no PTY session s-isaac') })
      expect(await run(signIn, 'id', SENDER)).toEqual({ ok: false, reason: '/login could not be typed in isaac: no PTY session s-isaac; click Sign in again to retry' })
      expect(await run(signIn, 'id', SENDER)).toEqual({ ok: true })
      expect(m.queueInput).toHaveBeenCalledTimes(2)
    })
  })

  describe('review r3 (Yara\'s move-boundaries replay, ported)', () => {
    const wanted = () => (m.moveAgentToAccount.mock.calls.at(-1)![0] as { stillWanted: () => string | null }).stillWanted

    it('item 1: Move is held to the clicked notice\'s account: folders that now match each other under another login refuse, before and after the release', async () => {
      observeLoginStops(snap([cos(), isaac()]))
      const run = m.handlers.get(LOGIN_STOP_MOVE_ACTION)!
      const move = lastToast().actions[0].action
      m.fp[DEF] = m.fp[PREV] = 'fp-someone-else'
      expect(await run(move, 'id', SENDER)).toEqual({ ok: false, reason: 'Default Claude (previous account) is no longer signed in to the same account; nothing moved' })
      expect(m.moveAgentToAccount).not.toHaveBeenCalled()
      m.fp = {}
      expect(await run(move, 'id', SENDER)).toEqual({ ok: true })
      expect(wanted()()).toBeNull()
      m.fp[DEF] = m.fp[PREV] = 'fp-someone-else' // the switch asks again after the PTY release, before the copy
      expect(wanted()()).toBe('Default Claude (previous account) is no longer signed in to the same account')
    })

    it('item 2: a destination at Claude\'s sign-in screen refuses, before Health records its expiry and again after the release', async () => {
      observeLoginStops(snap([cos(), isaac()]))
      const run = m.handlers.get(LOGIN_STOP_MOVE_ACTION)!
      const move = lastToast().actions[0].action
      m.activePanes = [{ kind: 'claude', accountProfileId: PREV, sessionId: 's-lead' }]
      m.dialog['s-lead'] = { kind: 'login' }
      expect(await run(move, 'id', SENDER)).toEqual({ ok: false, reason: "Default Claude (previous account) is at Claude's sign-in screen; nothing moved" })
      expect(m.moveAgentToAccount).not.toHaveBeenCalled()
      m.dialog = {}
      expect(await run(move, 'id', SENDER)).toEqual({ ok: true })
      expect(wanted()()).toBeNull()
      m.dialog['s-lead'] = { kind: 'login' }
      expect(wanted()()).toBe("Default Claude (previous account) is at Claude's sign-in screen")
      // A sign-in screen in the EXPIRED source folder is no reason to keep them there.
      m.dialog = { 's-cos-screen': { kind: 'login' } }
      m.activePanes = [{ kind: 'claude', accountProfileId: DEF, sessionId: 's-cos-screen' }]
      expect(wanted()()).toBeNull()
    })
  })
})
