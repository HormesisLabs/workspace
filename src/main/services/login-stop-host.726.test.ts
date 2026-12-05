import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AccountProfile } from '../../shared/accounts'

/**
 * 726, the host: after the founder signs a folder in again, EVERY pane its sign-in stopped carries on by itself, not only
 * the ones with messages waiting (685 retried only those). The founder's 30 Nov shape: the agent and the agent stopped
 * mid-task on Default Claude (~/.claude) with nothing queued; one /login in another pane on the folder renews it.
 * Measured first (DELIVERY.md): the stopped Claude needs only a new prompt, so the resume is one labelled line typed
 * through the draft-safe inbox (queueInput), once per stop.
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
type Decided = { parked: boolean; reason?: string; waiting: number }
const m = vi.hoisted(() => ({
  profiles: [] as AccountProfile[],
  stops: {} as Record<string, { kind: 'usage' | 'model' | 'login'; at: number } | null>,
  pending: {} as Record<string, number>,
  queueInput: vi.fn((..._a: unknown[]) => ({ decided: Promise.resolve({ parked: false, waiting: 0 }) as Promise<{ parked: boolean; reason?: string; waiting: number }>, delivery: Promise.resolve({ typed: true, submitted: true }) as Promise<{ typed: boolean; submitted: boolean }> })),
  retry: vi.fn(),
  leafAccount: {} as Record<string, string>,
  archived: {} as Record<string, boolean>,
  /** RC353: the leaf's PTY session and conversation (default `s-<pane>` and `c`, as Health samples them), each PTY's
   *  inbox settles, and its last hook-stamped turn (never evidence of a delivery: r2). */
  session: {} as Record<string, string>,
  conversation: {} as Record<string, string>,
  /** RC353 r3: each PTY's unsettled messages and their outcomes by id (the inbox's `pendingItems` / `outcomeOf`). */
  items: {} as Record<string, Array<{ id: string; source?: string }>>,
  outcomes: {} as Record<string, Record<string, { at: number; delivered: boolean }>>,
  lastHook: undefined as number | undefined,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: vi.fn(() => 'id'), resolveAttentionNotice: vi.fn() }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: m.session[id] ?? `s-${id}`, claudeSessionId: m.conversation[id] ?? 'c', paneKind: 'claude', accountProfileId: m.leafAccount[id] ?? DEF, archived: m.archived[id] ?? false, accountMovedAt: 0, userTitle: id } }),
  revealPane: () => ({ ok: true }),
  listActiveAgentPanes: () => [],
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  capacityStopOf: (s: string) => m.stops[s] ?? null,
  inboxPending: (s: string) => m.pending[s] ?? 0,
  retryFounderInput: m.retry,
  queueInput: m.queueInput,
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
  agentTurnSeenAt: () => m.lastHook,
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
/** Carried on: a real reply at `at`. */
const replied = (at: number): Tr => ({ turnEnded: true, lastAt: at, mtime: at, replyAt: at, loginOkAt: at })
const snap = (now: number, ps: HealthPane[]): HealthSnapshot => ({ now, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const resumes = () => m.queueInput.mock.calls.filter((c) => (c[2] as { source?: string })?.source === 'login-resume')
const resumedSessions = () => resumes().map((c) => c[0])
/** Lets queued resumes settle (their delivery promises). */
const settle = () => new Promise((r) => setTimeout(r, 0))

let dir: string
// 726f: the typed resume ships behind `FEATURES.loginAutoResume` (off in 354); these are its tests, run with it on.
const flags = FEATURES as { loginAutoResume: boolean }
let flagBefore: boolean
beforeEach(() => {
  flagBefore = flags.loginAutoResume
  flags.loginAutoResume = true
  __resetLoginStops()
  dir = mkdtempSync(join(tmpdir(), 'hw-726-'))
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  m.stops = {}; m.pending = {}; m.leafAccount = {}; m.archived = {}; m.session = {}; m.conversation = {}; m.items = {}; m.outcomes = {}; m.lastHook = undefined
  m.queueInput.mockClear(); m.retry.mockReset()
  m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true }) }))
})
afterEach(() => { flags.loginAutoResume = flagBefore; rmSync(dir, { recursive: true, force: true }) })

/** 08:05 the folder's sign-in runs out under four panes; 08:10 the founder's /login in `signer` renews it. */
function stopThenSignIn(): void {
  m.stops['s-ravi'] = { kind: 'login', at: T + 1000 } // Ravi: only his agent's own sign-in block, no transcript read yet
  observeLoginStops(snap(T + MIN, [pane('priya', stopped(T)), pane('ravi'), pane('signer', stopped(T + 2000)), pane('queued', stopped(T + 3000))]))
  expect(m.profiles[0].login).toMatchObject({ stopAt: T + 3000 })
  expect(resumes()).toHaveLength(0) // still expired: nothing is typed
}

describe('726: every pane stopped by the sign-in carries on once the folder works again', () => {
  it('a pane stopped mid-turn with nothing queued gets ONE labelled resume, typed through the draft-safe inbox', () => {
    stopThenSignIn()
    m.pending['s-queued'] = 2
    observeLoginStops(snap(T + 6 * MIN, [pane('priya', stopped(T)), pane('ravi'), pane('signer', signedHere(T + 2000, T + 5 * MIN)), pane('queued', stopped(T + 3000))]))
    expect(m.profiles[0].login).toMatchObject({ okAt: T + 5 * MIN })
    // Priya (transcript stop), Ravi (agent block only) and the pane /login ran in (its task still waits) each get one resume.
    expect(resumedSessions().sort()).toEqual(['s-priya', 's-ravi', 's-signer'])
    const [, text, opts] = resumes().find((c) => c[0] === 's-priya')!
    expect(text).toMatch(/^\[Workspace\] The Claude sign-in for "Default Claude" works again \(you stopped at "Please run \/login" at \d\d:\d\d\); carry on with what you were doing\.$/)
    expect(opts).toMatchObject({ source: 'login-resume', replaceKey: 'login-resume:priya', stillWanted: expect.any(Function) })
    // The queued pane's waiting messages are its resume (685's retry); no extra line on top of them.
    expect(m.retry).toHaveBeenCalledWith('s-queued')
    expect(resumedSessions()).not.toContain('s-queued')
  })

  it('once per stop: later Health passes, and a restart that reads the saved records back, type nothing more', async () => {
    const file = join(dir, 'login-resume-v1.json')
    startLoginStops({ resumeFile: file })
    stopThenSignIn()
    const signed = [pane('priya', stopped(T)), pane('ravi'), pane('signer', signedHere(T + 2000, T + 5 * MIN))]
    observeLoginStops(snap(T + 6 * MIN, signed))
    expect(resumes()).toHaveLength(3)
    observeLoginStops(snap(T + 7 * MIN, signed)) // still on its way: not queued twice
    await settle()
    observeLoginStops(snap(T + 8 * MIN, signed)) // handed to the agent: answered
    expect(resumes()).toHaveLength(3)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, panes: { priya: { stopAt: T, at: T + 6 * MIN, delivered: true, attempts: 1 } } })
    // Workspace restarts: memory is gone, the saved records come back; the same stops are not resumed again.
    __resetLoginStops()
    startLoginStops({ resumeFile: file })
    observeLoginStops(snap(T + 9 * MIN, signed))
    expect(resumes()).toHaveLength(3)
  })

  it('until the saved records are read back nothing is resumed (a resume could go twice); an unreadable file keeps it so', () => {
    const notAFolder = join(dir, 'file')
    writeFileSync(notAFolder, '')
    startLoginStops({ resumeFile: join(notAFolder, 'login-resume-v1.json') }) // ENOTDIR: there, but unreadable
    stopThenSignIn()
    observeLoginStops(snap(T + 6 * MIN, [pane('priya', stopped(T)), pane('signer', signedHere(T + 2000, T + 5 * MIN))]))
    expect(resumes()).toHaveLength(0)
  })

  it('a pane the human stopped (an interrupt, a pane put to sleep) or one working is never resumed', () => {
    stopThenSignIn()
    observeLoginStops(snap(T + 6 * MIN, [
      pane('signer', signedHere(T + 2000, T + 5 * MIN)),
      pane('interrupted', { turnEnded: true, lastAt: T + 4 * MIN, mtime: T + 4 * MIN, replyAt: T - MIN, loginOkAt: T - MIN }), // idle, no sign-in stop
      pane('asleep', stopped(T), { suspended: true }),
      pane('busy', stopped(T), { state: 'working' }),
    ]))
    expect(resumedSessions()).toEqual(['s-signer'])
    // Once awake again, the asleep pane qualifies: its stop is still unanswered.
    observeLoginStops(snap(T + 7 * MIN, [pane('asleep', stopped(T))]))
    expect(resumedSessions()).toEqual(['s-signer', 's-asleep'])
  })

  it('a human draft parks the resume in the inbox (never typed over it); it is not queued again on the next pass', async () => {
    stopThenSignIn()
    m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: true, reason: 'the human is typing in this pane', waiting: 1 } as Decided), delivery: new Promise(() => {}) }))
    const signed = [pane('priya', stopped(T)), pane('signer', signedHere(T + 2000, T + 5 * MIN))]
    observeLoginStops(snap(T + 6 * MIN, signed))
    expect(resumedSessions().sort()).toEqual(['s-priya', 's-signer'])
    expect(await (m.queueInput.mock.results[0].value as { decided: Promise<Decided> }).decided).toMatchObject({ parked: true })
    observeLoginStops(snap(T + 7 * MIN, signed))
    expect(resumes()).toHaveLength(2)
  })

  it('two recoveries: one resume each; a resume that did not take (stopped again, no reply between) is not repeated', async () => {
    stopThenSignIn()
    observeLoginStops(snap(T + 6 * MIN, [pane('priya', stopped(T)), pane('signer', signedHere(T + 2000, T + 5 * MIN)), pane('nora', stopped(T + 500))]))
    expect(resumedSessions().sort()).toEqual(['s-nora', 's-priya', 's-signer'])
    await settle() // each was handed to its agent
    // Priya carried on (a reply), then the sign-in ran out again at 09:00; the agent's resume did not take: she stopped again
    // right after it with no reply in between.
    const S2 = T + 55 * MIN
    observeLoginStops(snap(S2 + MIN, [pane('priya', stopped(S2, T + 20 * MIN)), pane('nora', stopped(T + 6 * MIN + 2000, T - 5 * MIN)), pane('signer', replied(T + 30 * MIN))]))
    expect(m.profiles[0].login).toMatchObject({ stopAt: S2 })
    expect(resumes()).toHaveLength(3)
    // 09:10 a second /login: Priya gets her second resume; Nora is left to the notice.
    observeLoginStops(snap(S2 + 11 * MIN, [pane('priya', stopped(S2, T + 20 * MIN)), pane('nora', stopped(T + 6 * MIN + 2000, T - 5 * MIN)), pane('signer', replied(S2 + 10 * MIN))]))
    await settle()
    expect(resumedSessions().filter((s) => s === 's-priya')).toHaveLength(2)
    expect(resumedSessions().filter((s) => s === 's-nora')).toHaveLength(1)
    observeLoginStops(snap(S2 + 12 * MIN, [pane('priya', stopped(S2, T + 20 * MIN)), pane('signer', replied(S2 + 10 * MIN))]))
    expect(resumedSessions().filter((s) => s === 's-priya')).toHaveLength(2)
  })

  it('a pane that stopped under 30 s ago waits one pass: the CLI keeps its folder\'s credential cached that long', () => {
    observeLoginStops(snap(T + MIN, [pane('priya', stopped(T))]))
    const now = T + 6 * MIN
    m.stops['s-late'] = { kind: 'login', at: now - 10_000 }
    const ps = () => [pane('priya', stopped(T)), pane('late'), pane('signer', signedHere(T + 2000, now - 5_000))]
    observeLoginStops(snap(now, ps()))
    expect(resumedSessions().sort()).toEqual(['s-priya', 's-signer'])
    observeLoginStops(snap(now + MIN, ps()))
    expect(resumedSessions().sort()).toEqual(['s-late', 's-priya', 's-signer'])
  })

  it('the resume is withdrawn if, by the time it would be typed, the pane left the folder or its sign-in ran out again', () => {
    stopThenSignIn()
    observeLoginStops(snap(T + 6 * MIN, [pane('priya', stopped(T)), pane('signer', signedHere(T + 2000, T + 5 * MIN))]))
    const wanted = (resumes()[0][2] as { stillWanted: () => boolean }).stillWanted
    expect(wanted()).toBe(true)
    m.leafAccount['priya'] = PREV
    expect(wanted()).toBe(false)
    m.leafAccount['priya'] = DEF
    m.profiles[0].login = { dir: null, stopAt: T + 7 * MIN, okAt: T + 5 * MIN, reason: 'time-limit' }
    expect(wanted()).toBe(false)
  })

  it('review r1: the resume is withdrawn once Health sees the pane reply, the human interrupt it, or it is working', () => {
    const ps = [pane('target', stopped(T)), pane('signer', replied(T + MIN))]
    observeLoginStops(snap(T + 2 * MIN, ps))
    const wanted = (resumes()[0][2] as { stillWanted: () => boolean }).stillWanted
    expect(wanted()).toBe(true)
    observeLoginStops(snap(T + 5 * MIN, [pane('target', replied(T + 4 * MIN))])) // the reviewer's probe: it answered
    expect(wanted()).toBe(false)
    observeLoginStops(snap(T + 6 * MIN, [pane('target', { ...stopped(T), interruptAt: T + 5 * MIN })]))
    expect(wanted()).toBe(false)
    observeLoginStops(snap(T + 7 * MIN, [pane('target', stopped(T), { state: 'working' })]))
    expect(wanted()).toBe(false)
  })

  it('review r1: a human interrupt after the sign-in error leaves the pane stopped (transcript or agent block)', async () => {
    const { extractClaudeLastMessage } = await import('./agent-last-message')
    const r = extractClaudeLastMessage([], [
      { type: 'assistant', isApiErrorMessage: true, timestamp: new Date(T).toISOString(), message: { model: '<synthetic>', content: 'Login reached its time limit · Please run /login' } },
      { type: 'user', timestamp: new Date(T + MIN).toISOString(), message: { content: '[Request interrupted by user]' } },
    ])
    m.stops['s-blocked'] = { kind: 'login', at: T }
    observeLoginStops(snap(T + 4 * MIN, [pane('target', { ...r, lastAt: r.timestamp, mtime: T + MIN } as Tr), pane('blocked', { turnEnded: true, lastAt: T + MIN, mtime: T + MIN, interruptAt: T + MIN }), pane('signer', replied(T + 3 * MIN))]))
    expect(resumedSessions()).toEqual([])
  })

  it('review r2: a reply after the agent\'s own sign-in block withdraws the parked resume', () => {
    m.stops['s-target'] = { kind: 'login', at: T } // an idle pane can keep reporting its earlier block
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: true, waiting: 1 }), delivery: new Promise(() => {}) }))
    observeLoginStops(snap(T + 2 * MIN, [pane('target'), pane('signer', replied(T + MIN))]))
    const wanted = (resumes()[0][2] as { stillWanted: () => boolean }).stillWanted
    expect(wanted()).toBe(true)
    observeLoginStops(snap(T + 4 * MIN, [pane('target', replied(T + 3 * MIN))]))
    expect(wanted()).toBe(false)
  })

  it('review r2: an interrupt seen once still answers that stop when a later scan has no transcript; a later stop stands', () => {
    m.stops['s-target'] = { kind: 'login', at: T }
    observeLoginStops(snap(T + 4 * MIN, [pane('target', { turnEnded: true, lastAt: T + MIN, mtime: T + MIN, interruptAt: T + MIN }), pane('signer', replied(T + 3 * MIN))]))
    expect(resumedSessions()).toEqual([])
    observeLoginStops(snap(T + 5 * MIN, [pane('target')]))
    expect(resumedSessions()).toEqual([])
    // A genuinely later stop (after the interrupt) qualifies by itself once the folder works again.
    m.stops['s-target'] = { kind: 'login', at: T + 6 * MIN }
    observeLoginStops(snap(T + 7 * MIN, [pane('target')]))
    observeLoginStops(snap(T + 9 * MIN, [pane('target'), pane('signer', replied(T + 8 * MIN))]))
    expect(resumedSessions()).toEqual(['s-target'])
  })

  it('review r1: a resume lost before it reached the agent is queued again, after a restart or in the same run; 3 tries a stop', async () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    const ps = [pane('target', stopped(T)), pane('signer', replied(T + MIN))]
    let reject!: (e: Error) => void
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: true, waiting: 1 }), delivery: new Promise((_, no) => { reject = no }) }))
    observeLoginStops(snap(T + 2 * MIN, ps))
    expect(resumedSessions()).toEqual(['s-target'])
    reject(new Error('Workspace quit — not delivered')) // a parked Claude message is dropped at a quit
    await settle()
    __resetLoginStops()
    startLoginStops({ resumeFile: file })
    // In the same run: a resume withdrawn (or held untyped) leaves it eligible at the next pass, up to 3 tries a stop.
    m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: false, submitted: false, withdrawn: true }) as Promise<{ typed: boolean; submitted: boolean }> }))
    observeLoginStops(snap(T + 3 * MIN, ps)) // the reviewer's probe: after the restart it goes again (try 2)
    expect(resumedSessions()).toEqual(['s-target', 's-target'])
    await settle()
    observeLoginStops(snap(T + 4 * MIN, ps)) // try 3
    await settle()
    observeLoginStops(snap(T + 5 * MIN, ps)) // given up: left to the notice and the human
    await settle()
    expect(resumedSessions()).toEqual(['s-target', 's-target', 's-target'])
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.target).toMatchObject({ delivered: false, attempts: 3 })
  })

  it('review r1: after an outage longer than a day every stopped pane still carries on, waiting messages included', () => {
    observeLoginStops(snap(T + MIN, [pane('priya', stopped(T)), pane('queued', stopped(T + 1000))]))
    m.pending['s-queued'] = 1
    const later = T + 3 * 24 * 60 * MIN
    observeLoginStops(snap(later, [pane('priya', stopped(T)), pane('queued', stopped(T + 1000)), pane('signer', signedHere(T + 2000, later - MIN))]))
    expect(resumedSessions().sort()).toEqual(['s-priya', 's-signer'])
    expect(m.retry).toHaveBeenCalledWith('s-queued')
  })

  it('a recovery the store recorded itself (an accepted login) resumes the mid-turn pane too', () => {
    observeLoginStops(snap(T + MIN, [pane('priya', stopped(T))]))
    m.profiles[0].login = { dir: null, stopAt: T, okAt: T + 2 * MIN } // acceptFingerprint, between passes
    observeLoginStops(snap(T + 3 * MIN, [pane('priya', stopped(T))]))
    expect(resumedSessions()).toEqual(['s-priya'])
  })
})

/**
 * RC353 (the release353 RC interaction review, Codex FAIL items 1–3, `tmp/next191/release353/REVIEW-INTERACTIONS-CODEX.md`):
 * a recovery counts as delivered only when it really was, and a parked one never lands in another conversation.
 */
describe('RC353: a sign-in recovery is recorded delivered only when it was, and only in the conversation it was for', () => {
  type Result = { typed: boolean; submitted: boolean; method?: string; typedAt?: number; withdrawn?: boolean }
  const once = (delivery: Promise<Result>, decided: Decided = { parked: false, waiting: 0 }) =>
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve(decided), delivery: delivery as Promise<{ typed: boolean; submitted: boolean }> }))
  const signed = (extra: Partial<HealthPane> = {}) => [pane('priya', signedHere(T, T + MIN), extra)]

  it('item 1: a retried queue whose item is withdrawn with no turn gets the one labelled resume (the reviewer\'s probe)', () => {
    m.pending['s-priya'] = 1
    observeLoginStops(snap(T + 2 * MIN, signed()))
    expect(m.retry).toHaveBeenCalledWith('s-priya')
    expect(resumes()).toHaveLength(0)
    m.pending['s-priya'] = 0 // the inbox withdrew it at its handover: no prompt, no reply
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
  })

  it('item 1: a retry that released nothing (no live poll) stays pending and is retried next pass; nothing is saved as delivered', () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    m.retry.mockReturnValue(false)
    m.pending['s-priya'] = 1
    observeLoginStops(snap(T + 2 * MIN, signed()))
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(m.retry).toHaveBeenCalledTimes(2)
    expect(resumes()).toHaveLength(0) // its own messages are its resume while they wait
    expect(JSON.parse(readFileSync(file, 'utf8')).panes).toEqual({}) // only the open stop is saved; a restart retries its messages
    __resetLoginStops()
    startLoginStops({ resumeFile: file })
    observeLoginStops(snap(T + 4 * MIN, signed()))
    expect(m.retry).toHaveBeenCalledTimes(3)
  })

  it('item 1: releases are bounded (3 a stop); the messages stay in the inbox, and no line is typed over them', () => {
    m.retry.mockReturnValue(true) // released each time, never a receipt: back in the queue
    m.pending['s-priya'] = 1
    for (let i = 2; i <= 6; i++) observeLoginStops(snap(T + i * MIN, signed()))
    expect(m.retry).toHaveBeenCalledTimes(3)
    expect(resumes()).toHaveLength(0)
  })

  it('item 1: the inbox delivering a waiting message settles the stop; a stop after it with no reply is not resumed (no loop)', async () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    m.pending['s-priya'] = 1
    m.items['s-priya'] = [{ id: 'm1', source: 'The user' }]
    observeLoginStops(snap(T + 2 * MIN, signed()))
    m.pending['s-priya'] = 0
    m.outcomes['s-priya'] = { m1: { at: Date.now() + 5_000, delivered: true } } // the inbox handed it over (submitted, or a receipt)
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumes()).toHaveLength(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ stopAt: T, delivered: true })
    // That turn stopped at /login again; the folder works again later: the stop did not take, so no line is typed.
    const S2 = T + 3 * MIN + 30_000
    observeLoginStops(snap(T + 10 * MIN, [pane('priya', stopped(S2, T - 5 * MIN)), pane('signer', replied(T + 9 * MIN))]))
    expect(m.profiles[0].login).toMatchObject({ okAt: T + 9 * MIN })
    expect(resumes()).toHaveLength(0)
  })

  it('item 2: typed with its Enter withheld is never pasted into that terminal again; a prompt in its transcript settles it', async () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    once(Promise.resolve({ typed: true, submitted: false, typedAt: T + 2 * MIN + 1_000 }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    observeLoginStops(snap(T + 3 * MIN, signed()))
    observeLoginStops(snap(T + 4 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ delivered: false })
    // Workspace sent its Enter (own leftover), or the human did: the conversation now holds a prompt after the paste.
    observeLoginStops(snap(T + 5 * MIN, [pane('priya', { ...signedHere(T, T + MIN), promptAt: T + 4 * MIN + 1_000 })]))
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ delivered: true })
    __resetLoginStops()
    startLoginStops({ resumeFile: file })
    observeLoginStops(snap(T + 6 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
  })

  it('item 2: the PTY went between the paste and the Enter: owed again in its new terminal, and after a restart (the probe)', async () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    once(Promise.resolve({ typed: true, submitted: false }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    m.session['priya'] = 's-priya-2' // relaunched: a new PTY, the same pane and conversation
    observeLoginStops(snap(T + 3 * MIN, signed({ sessionId: 's-priya-2' })))
    expect(resumedSessions()).toEqual(['s-priya', 's-priya-2'])
    await settle() // submitted this time
    observeLoginStops(snap(T + 4 * MIN, signed({ sessionId: 's-priya-2' })))
    expect(resumes()).toHaveLength(2)
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ delivered: true, attempts: 2 })
    // The reviewer's probe: the same unsubmitted result, then a restart: owed again.
    m.session = {}
    __resetLoginStops()
    const other = join(dir, 'other.json')
    startLoginStops({ resumeFile: other })
    m.queueInput.mockClear()
    once(Promise.resolve({ typed: true, submitted: false }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    __resetLoginStops()
    startLoginStops({ resumeFile: other })
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya', 's-priya'])
  })

  it('item 2: a hook handover on its receipt is delivered', async () => {
    const file = join(dir, 'records.json')
    startLoginStops({ resumeFile: file })
    once(Promise.resolve({ typed: false, submitted: false, method: 'hook' }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumes()).toHaveLength(1)
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ delivered: true })
  })

  it('item 3: a parked resume is withdrawn once a fresh start adopts a successor in the same PTY (the reviewer\'s probe)', () => {
    m.conversation['priya'] = 'old'
    once(new Promise(() => {}), { parked: true, waiting: 1 })
    observeLoginStops(snap(T + 2 * MIN, signed({ conversationId: 'old' })))
    const wanted = (resumes()[0][2] as { stillWanted(): boolean }).stillWanted
    expect(wanted()).toBe(true)
    m.conversation['priya'] = 'successor' // tabStore.setLeafClaudeSessionId: same pane, same PTY
    expect(wanted()).toBe(false)
  })

  it('r2 item 3: a fresh start that adopts the successor while Health reads transcripts gets no recovery (the reviewer\'s probe)', () => {
    m.conversation['priya'] = 'successor' // adopted after Health sampled "old", before the host queues
    once(new Promise(() => {}), { parked: true, waiting: 1 })
    observeLoginStops(snap(T + 2 * MIN, signed({ conversationId: 'old' })))
    expect(resumes().filter((c) => (c[2] as { stillWanted(): boolean }).stillWanted())).toHaveLength(0)
    expect(resumes()).toHaveLength(0)
    // The next pass samples the successor, whose transcript has no sign-in stop: nothing for it.
    observeLoginStops(snap(T + 3 * MIN, [pane('priya', replied(T + 2 * MIN + 30_000), { conversationId: 'successor' })]))
    expect(resumes()).toHaveLength(0)
  })

  it('item 3: withdrawn too when the pane is in another PTY, or Health saw a newer stop than the one it was queued for', () => {
    once(new Promise(() => {}), { parked: true, waiting: 1 })
    observeLoginStops(snap(T + 2 * MIN, signed()))
    const wanted = (resumes()[0][2] as { stillWanted(): boolean }).stillWanted
    expect(wanted()).toBe(true)
    m.session['priya'] = 's-priya-2'
    expect(wanted()).toBe(false)
    delete m.session['priya']
    expect(wanted()).toBe(true)
    observeLoginStops(snap(T + 4 * MIN, [pane('priya', stopped(T + 3 * MIN))])) // a later stop: another generation
    expect(wanted()).toBe(false)
  })
})

describe('RC353 review r1: only the inbox\'s or the transcript\'s word settles a recovery, never a hook that merely fired', () => {
  const signed = (extra: Partial<HealthPane> = {}) => [pane('priya', signedHere(T, T + MIN), extra)]

  it('item 1: a failed wake, then a Stop hook that took nothing: retried again, and the one resume once the queue empties', () => {
    const file = join(dir, 'ledger.json')
    startLoginStops({ resumeFile: file })
    m.retry.mockReturnValue(false)
    m.pending['s-priya'] = 1
    observeLoginStops(snap(T + 2 * MIN, signed()))
    m.lastHook = T + 2 * MIN + 1000 // takeInboxForHook stamps the turn before its proof and its dequeue
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(m.retry).toHaveBeenCalledTimes(2)
    m.pending['s-priya'] = 0 // withdrawn without delivery
    observeLoginStops(snap(T + 4 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
  })

  it('item 1: a waiting message left typed with no Enter holds that terminal (no line over it); its prompt settles the stop', () => {
    const file = join(dir, 'ledger.json')
    startLoginStops({ resumeFile: file })
    m.pending['s-priya'] = 1
    m.items['s-priya'] = [{ id: 'm1', source: 'The user' }]
    observeLoginStops(snap(T + 2 * MIN, signed()))
    m.pending['s-priya'] = 0
    m.outcomes['s-priya'] = { m1: { at: Date.now() + 2_000, delivered: false } }
    observeLoginStops(snap(T + 3 * MIN, signed()))
    observeLoginStops(snap(T + 4 * MIN, signed()))
    expect(resumes()).toHaveLength(0)
    // Its Enter went in later (wall clock, as the inbox and the transcript both stamp it): a prompt after the paste.
    observeLoginStops(snap(T + 5 * MIN, [pane('priya', { ...signedHere(T, T + MIN), promptAt: Date.now() + 60_000 })]))
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya).toMatchObject({ stopAt: T, delivered: true })
  })

  it('item 2: an unsubmitted paste stays owed across a Stop hook that took nothing, and a restart (the reviewer\'s probe)', async () => {
    const file = join(dir, 'ledger.json')
    startLoginStops({ resumeFile: file })
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: false, typedAt: T + 2 * MIN }) as Promise<{ typed: boolean; submitted: boolean }> }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    m.lastHook = T + 2 * MIN + 1000 // a Stop with no UserPromptSubmit and no handover
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya.delivered).toBe(false)
    __resetLoginStops()
    startLoginStops({ resumeFile: file })
    observeLoginStops(snap(T + 4 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya', 's-priya'])
  })

  it('item 2: a prompt in ANOTHER conversation of that terminal does not settle the paste', async () => {
    const file = join(dir, 'ledger.json')
    startLoginStops({ resumeFile: file })
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: false, typedAt: T + 2 * MIN }) as Promise<{ typed: boolean; submitted: boolean }> }))
    observeLoginStops(snap(T + 2 * MIN, signed()))
    await settle()
    m.conversation['priya'] = 'other'
    observeLoginStops(snap(T + 3 * MIN, [pane('priya', { turnEnded: true, lastAt: T + 3 * MIN, mtime: T + 3 * MIN, promptAt: T + 2 * MIN + 30_000 }, { conversationId: 'other' })]))
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya.delivered).toBe(false)
  })
})

describe('RC353 review r2: only a receipt for the messages the recovery retried, after it began; a successor recovers', () => {
  const signed = (extra: Partial<HealthPane> = {}) => [pane('priya', signedHere(T, T + MIN), extra)]

  it('item 1: the /login\'s own receipt, settled while Health read transcripts, is not the retry\'s (the reviewer\'s probe)', () => {
    const file = join(dir, 'ledger.json')
    startLoginStops({ resumeFile: file })
    // Health took its time, then awaited its reads; meanwhile Workspace's /login was submitted here and signed the folder in.
    m.outcomes['s-priya'] = { login: { at: Date.now() - 1, delivered: true } }
    m.items['s-priya'] = [{ id: 'm1', source: 'The user' }]
    m.pending['s-priya'] = 1
    m.retry.mockReturnValue(false)
    observeLoginStops(snap(T + 2 * MIN, signed()))
    expect(m.retry).toHaveBeenCalledWith('s-priya')
    m.pending['s-priya'] = 0; m.items['s-priya'] = [] // the one waiting message was withdrawn
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
    expect(JSON.parse(readFileSync(file, 'utf8')).panes.priya.delivered).toBe(false)
  })

  it('item 1: a receipt for another message (a /login still on its way at the retry, or one queued after it) does not count', () => {
    m.items['s-priya'] = [{ id: 'm1', source: 'The user' }, { id: 'login', source: 'account-login' }]
    m.pending['s-priya'] = 2
    observeLoginStops(snap(T + 2 * MIN, signed()))
    m.pending['s-priya'] = 0; m.items['s-priya'] = []
    m.outcomes['s-priya'] = { login: { at: Date.now() + 1_000, delivered: true }, later: { at: Date.now() + 2_000, delivered: true } } // m1 withdrawn
    observeLoginStops(snap(T + 3 * MIN, signed()))
    expect(resumedSessions()).toEqual(['s-priya'])
  })

  it('item 2: a predecessor\'s unsent paste does not hold the successor\'s own later recovery (the reviewer\'s probe)', async () => {
    m.conversation['priya'] = 'predecessor'
    startLoginStops({ resumeFile: join(dir, 'ledger.json') })
    m.queueInput.mockImplementationOnce(() => ({ decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: false, typedAt: T + 2 * MIN }) as Promise<{ typed: boolean; submitted: boolean }> }))
    observeLoginStops(snap(T + 2 * MIN, signed({ conversationId: 'predecessor' })))
    await settle()
    observeLoginStops(snap(T + 3 * MIN, signed({ conversationId: 'predecessor' }))) // the same conversation: held, never pasted again
    expect(resumedSessions()).toEqual(['s-priya'])
    // The old composer was cleared; 725 adopts the successor in the same PTY. It works, stops at its own /login, signs in.
    m.conversation['priya'] = 'successor'
    const newStop = T + 20 * MIN
    const successor = { ...signedHere(newStop, newStop + MIN), promptAt: newStop - 6 * MIN }
    observeLoginStops(snap(newStop + 2 * MIN, [pane('priya', successor, { conversationId: 'successor' })]))
    expect(resumedSessions()).toEqual(['s-priya', 's-priya'])
    expect((resumes()[1][2] as { stillWanted(): boolean }).stillWanted()).toBe(true)
  })
})
