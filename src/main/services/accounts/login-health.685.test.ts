import { describe, it, expect, afterEach } from 'vitest'
import { loginStopOf, isLoginSuccess } from '../../../shared/login-stop'
import { accountSignInView, loginExpiryOf, type AccountProfile } from '../../../shared/accounts'
import { extractClaudeLastMessage } from '../agent-last-message'
import { adoptedNow, nextFolderLogin, signedInNow } from './login-health'
import { loginNoticeActions, planLoginNotice } from './login-notice'
import { resolveSpawnAccount, setWorkingSiblingFinder, type ResolveDeps } from './resolve'

/** 685: the pure rules. Records copied from the founder's transcripts on 23 Nov (text, type, flags; no other content). */
const T = Date.parse('2026-11-23T07:18:03.405Z')
const iso = (ms: number) => new Date(ms).toISOString()
const apiError = (text: string, at: number) => ({ type: 'assistant', isApiErrorMessage: true, error: 'authentication_failed', timestamp: iso(at), message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text }] } })
const reply = (at: number) => ({ type: 'assistant', timestamp: iso(at), message: { id: `m${at}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } })
const prompt = (at: number) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'continue' } })
const loginCmd = (at: number) => [
  { type: 'user', timestamp: iso(at), message: { role: 'user', content: '<command-name>/login</command-name>\n            <command-message>login</command-message>\n            <command-args></command-args>' } },
  { type: 'user', timestamp: iso(at), message: { role: 'user', content: '<local-command-stdout>Login successful</local-command-stdout>' } },
]

describe('685: Claude\'s words for a folder sign-in that stopped working', () => {
  it('names the CLI\'s fixed messages, never a Cloudflare 403 filed under authentication_failed', () => {
    expect(loginStopOf('Login reached its time limit · Please run /login', T)).toEqual({ reason: 'time-limit', at: T })
    expect(loginStopOf('Login expired · Please run /login', T)?.reason).toBe('expired')
    expect(loginStopOf('OAuth token revoked · Please run /login', T)?.reason).toBe('revoked')
    expect(loginStopOf('Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again', T)?.reason).toBe('time-limit')
    expect(loginStopOf('Please run /login · API Error: 403 Attention Required! | Cloudflare', T)).toBeUndefined()
    expect(loginStopOf("You've hit your weekly limit", T)).toBeUndefined()
    expect(loginStopOf('Login expired · Please run /login', null)).toBeUndefined()
    expect(isLoginSuccess('<local-command-stdout>Login successful. Remote Control disconnected.</local-command-stdout>')).toBe(true)
    expect(isLoginSuccess('Login successful')).toBe(false)
  })

  it('the transcript reader reports the stop and the newest proof the folder worked', () => {
    const stopped = extractClaudeLastMessage([], [prompt(T - 120_000), reply(T - 60_000), prompt(T - 1000), apiError('Login reached its time limit · Please run /login', T)])
    expect(stopped.loginStop).toEqual({ reason: 'time-limit', at: T })
    expect(stopped.loginOkAt).toBe(T - 60_000) // the synthetic error is no proof
    const signed = extractClaudeLastMessage([], [prompt(T - 1000), apiError('Login reached its time limit · Please run /login', T), ...loginCmd(T + 60_000)])
    expect(signed.loginStop).toBeUndefined()
    expect(signed.loginOkAt).toBe(T + 60_000)
    const cloudflare = extractClaudeLastMessage([], [prompt(T - 1000), apiError('Please run /login · API Error: 403 Attention Required! | Cloudflare', T)])
    expect(cloudflare.loginStop).toBeUndefined()
  })
})

describe('685: a folder\'s sign-in from its panes\' evidence (nextFolderLogin)', () => {
  const ROOT = { configDir: null as string | null }
  it('a stop on ~/.claude expires it; a /login in ANOTHER folder of the account changes nothing here', () => {
    const next = nextFolderLogin(ROOT, [{ profileId: 'd', dir: null, paneId: 'cos', stop: { at: T, reason: 'time-limit' } }, { profileId: 'd', dir: null, paneId: 'isaac', okAt: T - 3600_000 }])
    expect(next).toEqual({ dir: null, stopAt: T, okAt: T - 3600_000, reason: 'time-limit' })
    expect(loginExpiryOf({ ...ROOT, login: next! })).toEqual({ at: T, reason: 'time-limit' })
    // BigLead's "Login successful" was in acct_ndv5k5nc's folder: evidence for that folder only.
    expect(nextFolderLogin({ ...ROOT, login: next! }, [{ profileId: 'm', dir: '/acct_ndv5k5nc', paneId: 'big', okAt: T + 60_000 }])).toBeNull()
  })

  it('a later proof in a pane on the folder ends it; an older stop seen in a later round never brings it back', () => {
    const expired = { ...ROOT, login: { dir: null, stopAt: T, reason: 'time-limit' as const } }
    const healed = nextFolderLogin(expired, [{ profileId: 'd', dir: null, paneId: 'cos', okAt: T + 60_000 }])
    expect(healed).toEqual({ dir: null, stopAt: T, okAt: T + 60_000 })
    expect(loginExpiryOf({ ...ROOT, login: healed! })).toBeNull()
    expect(nextFolderLogin({ ...ROOT, login: healed! }, [{ profileId: 'd', dir: null, paneId: 'isaac', stop: { at: T - 5000 } }])).toBeNull()
    // A newer stop after the proof expires it again.
    expect(loginExpiryOf({ ...ROOT, login: nextFolderLogin({ ...ROOT, login: healed! }, [{ profileId: 'd', dir: null, paneId: 'isaac', stop: { at: T + 120_000, reason: 'expired' } }])! })?.reason).toBe('expired')
  })

  it('685 r3: a working folder saves its newest proof when it moves forward, never again for the same one; a record for another folder starts clean', () => {
    const saved = nextFolderLogin(ROOT, [{ profileId: 'd', dir: null, paneId: 'p', okAt: T }])
    expect(saved).toEqual({ dir: null, okAt: T })
    expect(nextFolderLogin({ ...ROOT, login: saved! }, [{ profileId: 'd', dir: null, paneId: 'p', okAt: T }])).toBeNull()
    expect(nextFolderLogin({ ...ROOT, login: saved! }, [{ profileId: 'd', dir: null, paneId: 'p', okAt: T - 1 }], T)).toBeNull()
    // After a restart (no seenOkAt) the saved proof still beats an older stop read first.
    expect(nextFolderLogin({ ...ROOT, login: saved! }, [{ profileId: 'd', dir: null, paneId: 'q', stop: { at: T - 1 } }])).toBeNull()
    const other = { configDir: '/new', login: { dir: '/old', stopAt: T } }
    expect(loginExpiryOf(other)).toBeNull()
    expect(nextFolderLogin(other, [{ profileId: 'd', dir: '/new', paneId: 'p', okAt: T + 1 }])).toEqual({ dir: '/new', okAt: T + 1 })
  })

  it('accounts.list says signedIn false with the reason while it is expired', () => {
    expect(accountSignInView({ configDir: null, login: { dir: null, stopAt: T, reason: 'time-limit' } }, true)).toEqual({ signedIn: false, loginExpired: { at: iso(T), reason: 'time-limit' } })
    expect(accountSignInView({ configDir: null }, true)).toEqual({ signedIn: true })
  })
})

describe('685 item 3: one notice per account, the move first', () => {
  const stopped = [
    { paneId: 'cos', sessionId: 's-cos', title: 'Chief of Staff', profileId: 'acct_default_claude', lastActivityMs: 2 },
    { paneId: 'isaac', sessionId: 's-isaac', title: 'Isaac Z. (3) — Builder', profileId: 'acct_default_claude', lastActivityMs: 5 },
  ]
  const expired = [{ profileId: 'acct_default_claude', label: 'Default Claude', at: T, reason: 'time-limit' as const }]
  const enc = { move: (t: string) => `move:${t}`, signIn: (p: string) => `signin:${p}`, dismiss: 'dismiss' }

  it('with a working folder of the same account: "Move all 2 to …" (accent), then "Sign in …", then Dismiss', () => {
    const n = planLoginNotice({ expired, stopped, working: { profileId: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' } })!
    expect(n.title).toBe('Sign-in ran out on Default Claude · 2 agents stopped')
    expect(n.detail).toBe('Chief of Staff, Isaac Z. (3) — Builder. Its sign-in reached its time limit. Default Claude (previous account) is the same account and still works.')
    expect(loginNoticeActions(n, enc)).toEqual([
      { label: 'Move all 2 to Default Claude (previous account)', action: 'move:acct_q7m2k9xz', accent: true },
      { label: 'Sign in Default Claude', action: 'signin:isaac' },
      { label: 'Dismiss', action: 'dismiss' },
    ])
  })

  it('without one: "Sign in …" is the action, typed into the most recently active stopped pane', () => {
    const n = planLoginNotice({ expired, stopped, working: null })!
    expect(n.detail).toContain('One /login in Isaac Z. (3) — Builder signs Default Claude in again for all of them.')
    expect(loginNoticeActions(n, enc).map((a) => [a.label, !!a.accent])).toEqual([['Sign in Default Claude', true], ['Dismiss', false]])
  })

  it('no stopped pane, no notice', () => {
    expect(planLoginNotice({ expired, stopped: [], working: null })).toBeNull()
  })
})

describe('685: a new agent follows the working folder (resolve)', () => {
  afterEach(() => setWorkingSiblingFinder(null))
  const profile = (id: string): AccountProfile => ({ id, label: id, provider: 'claude', configDir: id === 'acct_default_claude' ? null : `/${id}`, createdAt: 0 })
  const deps: ResolveDeps = { resolve: (r) => (r ? profile(r) : null), profileForClaudeSession: () => null, defaultId: () => 'acct_default_claude', unusable: () => null }
  it('default and lineage go to the sibling; an explicit account and a resume stay', () => {
    setWorkingSiblingFinder((id) => (id === 'acct_default_claude' ? 'acct_prevaaaa' : null))
    expect(resolveSpawnAccount({}, deps)).toMatchObject({ ok: true, id: 'acct_prevaaaa', via: 'default' })
    expect(resolveSpawnAccount({ callerAccountId: 'acct_default_claude' }, deps)).toMatchObject({ ok: true, id: 'acct_prevaaaa', via: 'lineage' })
    expect(resolveSpawnAccount({ account: 'acct_default_claude' }, deps)).toMatchObject({ ok: true, id: 'acct_default_claude', via: 'explicit' })
  })
})

describe('685 review r1: the rules no longer depend on what was read first', () => {
  const ROOT = { configDir: null as string | null }
  it('a stop stays a stop across a cancelled /login, other local commands and an unanswered prompt', () => {
    const cancelled = extractClaudeLastMessage([], [reply(T - 60_000), apiError('Login expired · Please run /login', T), ...loginCmd(T + 500).slice(0, 1), { type: 'user', timestamp: iso(T + 1000), message: { role: 'user', content: '<local-command-stdout>Login cancelled</local-command-stdout>' } }, prompt(T + 2000)])
    expect(cancelled.loginStop).toEqual({ reason: 'expired', at: T })
    expect(cancelled.loginOkAt).toBe(T - 60_000)
  })

  it('a proof seen in an earlier round decides an older stop, and is saved so a restart reads it the same way', () => {
    expect(nextFolderLogin(ROOT, [{ profileId: 'd', dir: null, paneId: 'cos', stop: { at: T } }], T + 60_000)).toEqual({ dir: null, stopAt: T, okAt: T + 60_000 })
    // Once saved, the same pair is no change.
    expect(nextFolderLogin({ ...ROOT, login: { dir: null, stopAt: T, okAt: T + 60_000 } }, [{ profileId: 'd', dir: null, paneId: 'cos', stop: { at: T } }], T + 60_000)).toBeNull()
  })

  it('an accepted login keeps the stop it ends on record; an adopted folder records since when', () => {
    expect(signedInNow(null, T + 5, { dir: null, stopAt: T, reason: 'time-limit' })).toEqual({ dir: null, stopAt: T, okAt: T + 5 })
    expect(signedInNow('/new', T + 5, { dir: '/old', stopAt: T })).toEqual({ dir: '/new', okAt: T + 5 })
    expect(adoptedNow('/new', T)).toEqual({ dir: '/new', since: T, okAt: T })
    expect(loginExpiryOf({ configDir: '/new', login: adoptedNow('/new', T) })).toBeNull()
  })
})
