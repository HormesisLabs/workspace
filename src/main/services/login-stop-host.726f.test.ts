import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AccountProfile } from '../../shared/accounts'

/**
 * 726f (PM, 30 Nov): 726's typed resume failed the 353 RC review, so 354 ships it behind `FEATURES.loginAutoResume`, OFF.
 * Off, the recovery is 685's as it was in 352 (9dd944604): at the edge (folder expired → works) each pane on the folder
 * gets its own waiting messages retried, and nothing else: no line is typed, and the resume ledger is never read or written.
 * The founder's 30 Nov shape again: Priya and Ravi stopped mid-turn with nothing queued, one /login elsewhere renews it.
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
const m = vi.hoisted(() => ({
  profiles: [] as AccountProfile[],
  stops: {} as Record<string, { kind: 'usage' | 'model' | 'login'; at: number } | null>,
  pending: {} as Record<string, number>,
  queueInput: vi.fn((..._a: unknown[]) => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true }) })),
  retry: vi.fn(),
  /** Every fs call the host makes on a path under the test's folder. */
  fsCalls: [] as string[],
  root: '',
}))
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  const track = <A extends unknown[], R>(name: string, f: (...a: A) => R) => (...a: A): R => {
    if (m.root && String(a[0]).startsWith(m.root)) m.fsCalls.push(`${name} ${String(a[0])}`)
    return f(...a)
  }
  const wrapped = { ...real, readFileSync: track('read', real.readFileSync), writeFileSync: track('write', real.writeFileSync), renameSync: track('rename', real.renameSync), unlinkSync: track('unlink', real.unlinkSync) }
  return { ...wrapped, default: wrapped }
})
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: vi.fn(() => 'id'), resolveAttentionNotice: vi.fn() }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => () => {} }))
// The leaf is in the conversation Health samples (`pane()`'s conversationId 'c'): 726 RC353 r2 item 3 binds a typed resume
// to it (login-stop-host.ts, `leafNow.claudeSessionId` vs the sampled one), so a leaf without it gets no resume when on.
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: `s-${id}`, claudeSessionId: 'c', paneKind: 'claude', accountProfileId: DEF, archived: false, accountMovedAt: 0, userTitle: id } }),
  revealPane: () => ({ ok: true }),
  listActiveAgentPanes: () => [],
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  capacityStopOf: (s: string) => m.stops[s] ?? null,
  inboxPending: (s: string) => m.pending[s] ?? 0,
  retryFounderInput: m.retry,
  queueInput: m.queueInput,
  printNotice: vi.fn(),
  getAccountConfigDir: () => undefined,
  agentDialog: () => null,
} }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({
  snapshot: () => ({ profiles: m.profiles.map((p) => ({ ...p })), defaultId: PREV }),
  get: (id: string) => m.profiles.find((p) => p.id === id) ?? null,
  noteLogin: (id: string, login: AccountProfile['login']) => { const p = m.profiles.find((x) => x.id === id); if (p) p.login = login },
}) }))
vi.mock('./accounts/account-groups-host', async () => {
  const { accountGroups, workingSiblingOf } = await import('./accounts/account-groups')
  const groups = () => accountGroups(m.profiles.map((p) => ({ ...p })), () => ({ state: 'signed-in' as const, fp: 'fp-alexmo', orgFp: null }))
  return { liveAccountGroups: groups, workingSiblingLive: (id: string) => workingSiblingOf(groups(), m.profiles, id) }
})
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: vi.fn() }))
vi.mock('./accounts/switch', () => ({ switchRefusal: () => null }))
vi.mock('./accounts/resolve', () => ({ setWorkingSiblingFinder: () => {} }))

import { FEATURES } from '../../shared/feature-flags'
import { observeLoginStops, startLoginStops, __resetLoginStops } from './login-stop-host'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

const T = Date.parse('2026-11-30T08:05:00Z')
const MIN = 60_000
type Tr = NonNullable<HealthPane['transcript']>
const pane = (id: string, transcript?: Tr, extra: Partial<HealthPane> = {}): HealthPane => ({ paneId: id, sessionId: `s-${id}`, tabId: 't', projectId: 'p', group: null, title: id, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...(transcript !== undefined ? { transcript } : {}), ...extra })
/** The pane's turn ended on "Login reached its time limit · Please run /login" at `at`; its last real reply was before. */
const stopped = (at: number, replyAt = at - 5 * MIN): Tr => ({ turnEnded: true, lastAt: at, mtime: at, loginStop: { reason: 'time-limit', at }, loginError: { reason: 'time-limit', at }, replyAt, loginOkAt: replyAt })
/** The pane where the founder typed /login: "Login successful" at `okAt` after its own stop at `at`; no reply since. */
const signedHere = (at: number, okAt: number): Tr => ({ turnEnded: true, lastAt: okAt, mtime: okAt, loginError: { reason: 'time-limit', at }, replyAt: at - 5 * MIN, loginOkAt: okAt })
const snap = (now: number, ps: HealthPane[]): HealthSnapshot => ({ now, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const flags = FEATURES as { loginAutoResume: boolean }

/** 08:05 the folder's sign-in runs out under four panes (Ravi: only his agent's own sign-in block); 08:10 the founder's
 *  /login in `signer` renews it. `queued` has two messages waiting. */
const expiredPanes = () => [pane('priya', stopped(T)), pane('ravi'), pane('signer', stopped(T + 2000)), pane('queued', stopped(T + 3000))]
const recoveredPanes = () => [pane('priya', stopped(T)), pane('ravi'), pane('signer', signedHere(T + 2000, T + 5 * MIN)), pane('queued', stopped(T + 3000))]
function stopThenSignIn(): void {
  m.stops['s-ravi'] = { kind: 'login', at: T + 1000 }
  m.pending['s-queued'] = 2
  observeLoginStops(snap(T + MIN, expiredPanes()))
  expect(m.profiles[0].login).toMatchObject({ stopAt: T + 3000 })
  observeLoginStops(snap(T + 6 * MIN, recoveredPanes()))
  expect(m.profiles[0].login).toMatchObject({ okAt: T + 5 * MIN })
}

let dir: string
let before: boolean
beforeEach(() => {
  before = flags.loginAutoResume
  flags.loginAutoResume = false
  __resetLoginStops()
  dir = mkdtempSync(join(tmpdir(), 'hw-726f-'))
  m.root = dir; m.fsCalls = []
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  m.stops = {}; m.pending = {}
  m.queueInput.mockClear(); m.retry.mockClear()
})
afterEach(() => { flags.loginAutoResume = before; m.root = ''; rmSync(dir, { recursive: true, force: true }) })

describe('726f: with loginAutoResume off, a sign-in recovery is 685\'s and nothing is typed', () => {
  it('the flag ships ON from 355 (PM, 1 Dec; 354 shipped it off): the off path below stays 685\'s recovery', () => {
    // 730 r3 (PM): 3348ba06e turned it on for release355 and left this asserting 354's value. The cases below force it off.
    flags.loginAutoResume = before
    expect(FEATURES.loginAutoResume).toBe(true)
  })

  it('a mid-turn stop with no waiting messages gets NOTHING typed; a pane with waiting messages gets one retry at the edge', () => {
    stopThenSignIn()
    expect(m.queueInput).not.toHaveBeenCalled()
    expect(m.retry.mock.calls).toEqual([['s-queued']])
    // Later passes are not the edge: nothing more, whatever is still waiting.
    observeLoginStops(snap(T + 7 * MIN, recoveredPanes()))
    observeLoginStops(snap(T + 8 * MIN, [pane('priya', stopped(T)), pane('ravi')]))
    expect(m.queueInput).not.toHaveBeenCalled()
    expect(m.retry.mock.calls).toEqual([['s-queued']])
  })

  it('a recovery the store recorded itself (an accepted login) is an edge too; still nothing typed', () => {
    m.pending['s-queued'] = 1
    observeLoginStops(snap(T + MIN, [pane('priya', stopped(T)), pane('queued', stopped(T + 1000))]))
    m.profiles[0].login = { dir: null, stopAt: T + 1000, okAt: T + 2 * MIN } // acceptFingerprint, between passes
    observeLoginStops(snap(T + 3 * MIN, [pane('priya', stopped(T)), pane('queued', stopped(T + 1000))]))
    expect(m.retry.mock.calls).toEqual([['s-queued']])
    expect(m.queueInput).not.toHaveBeenCalled()
  })

  it('no resume ledger is read or written: no login-resume-v1.json, not even where one already exists', () => {
    const file = join(dir, 'login-resume-v1.json')
    startLoginStops({ resumeFile: file })
    stopThenSignIn()
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir)).toEqual([])
    // One from an earlier build that ran 726 stays as it was, unread.
    __resetLoginStops()
    writeFileSync(file, JSON.stringify({ version: 1, panes: { priya: { stopAt: T - MIN, at: T, delivered: true, attempts: 1 } } }))
    m.fsCalls = []
    startLoginStops({ resumeFile: file })
    stopThenSignIn()
    expect(m.fsCalls).toEqual([])
    expect(m.queueInput).not.toHaveBeenCalled()
  })

  it('an unreadable ledger path does not hold back the waiting retry (726 would: it waits for the records)', () => {
    const notAFolder = join(dir, 'file')
    writeFileSync(notAFolder, '')
    m.fsCalls = []
    startLoginStops({ resumeFile: join(notAFolder, 'login-resume-v1.json') })
    stopThenSignIn()
    expect(m.retry.mock.calls).toEqual([['s-queued']])
    expect(m.fsCalls).toEqual([])
  })

  it('the same recovery with the flag forced on runs 726: one typed resume per stopped pane (the flag is the only switch)', () => {
    flags.loginAutoResume = true
    __resetLoginStops()
    stopThenSignIn()
    const typed = m.queueInput.mock.calls.filter((c) => (c[2] as { source?: string })?.source === 'login-resume').map((c) => c[0])
    expect(typed.sort()).toEqual(['s-priya', 's-ravi', 's-signer'])
    expect(m.retry.mock.calls).toEqual([['s-queued']])
  })
})
