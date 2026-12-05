import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../shared/accounts'

/**
 * 733 (Codex RC355 interaction review, required 1; Opus F3): a login-stopped agent whose 726 resume was parked (no hook
 * listening, nothing typed), then moved by the founder to a working folder (730's confirmed move). The move relaunches it in
 * a new PTY with the same conversation; the parked resume is withdrawn there by its own guard (a different PTY,
 * `stillWanted`), and its stop, older than the move, is never planned again. On c62bfdd41 nobody spoke to it after that:
 * it waited for the founder's next prompt. 733c (PM ruling after 733b r1-r3): nothing is ever typed or handed over to it;
 * the founder gets exactly ONE notice ("<agent> moved to <account> and is waiting: say carry on") that opens the pane. Harness: 726's host harness, as Opus's RC355 probe Q1b ran it
 * (`tmp/next191/release355/review-opus-probes/probe-opus355.renew-move.test.ts`).
 *
 * K1 r2 (founder, judge card 1d3b6585; PM ruling 3 Dec): a moved agent now carries on through its own hook when one is
 * bound to the stopped conversation (login-stop-host.k1-carry.test.ts). This harness has no hook bound (no
 * `hookSessionOf`), so every case here is that ruling's FALLBACK: the notice, after one pass's wait for a hook to bind.
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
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
  movedAt: {} as Record<string, number>,
  toast: vi.fn((_t: { attentionKey?: string; title?: string; detail?: string; capacityStop?: true }) => 'id' as string | null),
  resolve: vi.fn(),
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: m.toast, resolveAttentionNotice: m.resolve }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: m.session[id] ?? `s-${id}`, claudeSessionId: m.conversation[id] ?? 'c', paneKind: 'claude', accountProfileId: m.leafAccount[id] ?? DEF, archived: m.archived[id] ?? false, accountMovedAt: m.movedAt[id] ?? 0, userTitle: id } }),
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
  getPid: (s: string) => s as unknown as number, // the PTY's shell "pid": the session id, so the lookups below key on it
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
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observeBeforeAccountMove, observeLoginStops, startLoginStops, __resetLoginStops } from './login-stop-host'
import { signedInNow } from './accounts/login-health'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

/** Opus RC355 interaction probe (Q1): 730's Settings renewal (store.noteLogin(signedInNow(...)), accounts-ipc.ts `renewed`)
 *  feeding 726's resume with the flag as built (ON), and a 730 move of a pane whose resume is parked. */
const T = Date.parse('2026-12-02T04:05:00Z')
const MIN = 60_000
type Tr = NonNullable<HealthPane['transcript']>
/** K1 r4: Health's transcript names the conversation it read (live-source); here, the one the pane was sampled in. */
const pane = (id: string, transcript?: Tr, extra: Partial<HealthPane> = {}): HealthPane => ({ paneId: id, sessionId: m.session[id] ?? `s-${id}`, tabId: 't', projectId: 'p', group: null, title: id, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...(transcript !== undefined ? { transcript: transcript && { conversationId: extra.conversationId ?? 'c', ...transcript } } : {}), ...extra })
const stopped = (at: number, replyAt = at - 5 * MIN): Tr => ({ turnEnded: true, lastAt: at, mtime: at, loginStop: { reason: 'time-limit', at }, loginError: { reason: 'time-limit', at }, replyAt, loginOkAt: replyAt })
const snap = (now: number, ps: HealthPane[]): HealthSnapshot => ({ now, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const resumes = () => m.queueInput.mock.calls.filter((c) => (c[2] as { source?: string })?.source === 'login-resume')
const settle = () => new Promise((r) => setTimeout(r, 0))
const renew = (id: string, at: number) => { const p = m.profiles.find((x) => x.id === id)!; p.login = signedInNow(p.configDir, at, p.login) }

const flags = FEATURES as { loginAutoResume: boolean }
beforeEach(() => {
  expect(flags.loginAutoResume).toBe(true) // as built in 355
  __resetLoginStops()
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  m.stops = {}; m.pending = {}; m.leafAccount = {}; m.archived = {}; m.session = {}; m.conversation = {}; m.items = {}; m.outcomes = {}; m.lastHook = undefined; m.movedAt = {}
  m.queueInput.mockClear(); m.retry.mockReset(); m.toast.mockClear(); m.resolve.mockClear()
  m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: true, reason: 'hook', waiting: 1 }), delivery: Promise.resolve({ typed: false, submitted: false, method: 'hook' }) as never }))
})

afterEach(() => { m.queueInput.mockReset() })

type Opts = { stillWanted: () => boolean; replaceKey?: string; source?: string }
const optsOf = (c: unknown[]) => c[2] as Opts
/** 726's resume queued for `a` on DEF after its renewal, parked with no hook listening (never settles), then the founder's
 *  confirmed move to PREV (working, same account): a new PTY `s-a2`, the same conversation copied and resumed there. */
async function parkedThenMoved(): Promise<void> {
  m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: true, reason: 'resuming: hook only', waiting: 1 }), delivery: new Promise(() => {}) as never }))
  m.profiles[1].login = { dir: '/acct_prevaaaa', okAt: T - MIN }
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))]))
  renew(DEF, T + 2 * MIN)
  observeLoginStops(snap(T + 3 * MIN, [pane('a', stopped(T))]))
  await settle()
  expect(resumes().map((c) => c[0])).toEqual(['s-a'])
  m.leafAccount['a'] = PREV; m.session['a'] = 's-a2'; m.movedAt['a'] = T + 4 * MIN
  // The RC353 guard (login-stop-host.ts:335) stands: the parked resume never goes to the new PTY.
  expect(optsOf(resumes()[0]).stillWanted()).toBe(false)
  m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: true, reason: 'resuming: hook only', waiting: 1 }), delivery: new Promise(() => {}) as never }))
}

const moved = () => m.toast.mock.calls.filter(([t]) => t.attentionKey === 'login-moved:a')

it('moved after a parked recovery: nothing queued for the new PTY on any later pass; ONE notice that opens the pane', async () => {
  await parkedThenMoved()
  for (const t of [5, 6, 7, 30, 60]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(resumes().map((c) => c[0])).toEqual(['s-a']) // 726's own resume only, withdrawn by its guard in the old PTY
  expect(moved()).toHaveLength(1)
  expect(moved()[0][0]).toMatchObject({ title: 'a moved to Default Claude (previous account) and is waiting: say carry on', source: { tabId: 't', paneId: 'a' }, attentionClass: 'capacity', capacityStop: true })
  expect(moved()[0][0].detail).toMatch(/^a moved to Default Claude \(previous account\) and is waiting: say carry on\. It stopped at "Please run \/login" at \d\d:\d\d; Workspace types nothing into a moved agent\.$/)
  // The founder prompts it: the notice goes, and a later pass reading no transcript never raises it again.
  observeLoginStops(snap(T + 70 * MIN, [pane('a', { ...stopped(T), promptAt: T + 69 * MIN })])); await settle()
  expect(m.resolve).toHaveBeenCalledWith('login-moved:a')
  for (const t of [71, 72]) { observeLoginStops(snap(T + t * MIN, [pane('a')])); await settle() }
  expect(moved()).toHaveLength(1)
  expect(resumes()).toHaveLength(1)
})

it('the conversation after the move is another one: the same, ONE notice, nothing typed', async () => {
  await parkedThenMoved()
  m.conversation['a'] = 'c2'
  for (const t of [5, 6, 30]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T), { conversationId: 'c2' })])); await settle() }
  expect(resumes()).toHaveLength(1)
  expect(moved()).toHaveLength(1)
})

it('already past its stop on the target (the founder prompted it, or it replied): nothing typed, no notice, ever', async () => {
  await parkedThenMoved()
  observeLoginStops(snap(T + 5 * MIN, [pane('a', { ...stopped(T), promptAt: T + 4.5 * MIN })])); await settle()
  for (const t of [6, 30]) { observeLoginStops(snap(T + t * MIN, [pane('a')])); await settle() } // no transcript later: still owed nothing
  expect(resumes()).toHaveLength(1)
  expect(moved()).toHaveLength(0)
})

it('a resume that was delivered before the move owes nothing after it', async () => {
  m.profiles[1].login = { dir: '/acct_prevaaaa', okAt: T - MIN }
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))]))
  renew(DEF, T + 2 * MIN)
  observeLoginStops(snap(T + 3 * MIN, [pane('a', stopped(T))])); await settle() // delivered by hook (beforeEach's mock)
  m.leafAccount['a'] = PREV; m.session['a'] = 's-a2'; m.movedAt['a'] = T + 4 * MIN
  for (const t of [5, 6, 30]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(resumes().map((c) => c[0])).toEqual(['s-a'])
  expect(moved()).toHaveLength(0)
})

it('moved but asleep, or working, on the target: never woken for this; the notice once awake and idle', async () => {
  await parkedThenMoved()
  observeLoginStops(snap(T + 5 * MIN, [pane('a', stopped(T), { suspended: true })])); await settle()
  observeLoginStops(snap(T + 6 * MIN, [pane('a', stopped(T), { state: 'working' })])); await settle()
  expect(moved()).toHaveLength(0)
  for (const t of [50, 51]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(moved()).toHaveLength(1)
  expect(resumes()).toHaveLength(1)
})

it('answered before the move (the agent replied after its stop): a move raises no notice', async () => {
  await parkedThenMoved()
  m.session['a'] = 's-a'; m.leafAccount['a'] = DEF; delete m.movedAt['a']
  observeLoginStops(snap(T + 3.5 * MIN, [pane('a', { ...stopped(T), replyAt: T + 3.2 * MIN })])); await settle()
  m.leafAccount['a'] = PREV; m.session['a'] = 's-a2'; m.movedAt['a'] = T + 4 * MIN; m.conversation['a'] = 'c2'
  for (const t of [5, 6, 30]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T), { conversationId: 'c2' })])); await settle() }
  expect(resumes()).toHaveLength(1)
  expect(moved()).toHaveLength(0)
})

it('its new folder needs a sign-in: the login notice speaks for it; no moved notice, nothing typed', async () => {
  await parkedThenMoved()
  m.profiles[1].login = { dir: '/acct_prevaaaa', okAt: T - MIN, stopAt: T + 4.5 * MIN }
  for (const t of [5, 6]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(m.toast.mock.calls.map(([t]) => t.title)).toContain('Sign-in ran out on Default Claude (previous account) · 1 agent stopped')
  expect(resumes()).toHaveLength(1)
  expect(moved()).toHaveLength(0)
})

// 733c: the reviewers' probes (733-r3-codex release probe, REVIEW-733b-r1..r3) on the real DraftInbox: whatever the moved
// pane's process does (its conversation switched before or after a Health read or during the PTY's wait, a second claude job,
// none in front), no path writes or hands over anything: the inbox holds no carry-on at all. Exactly one notice.
it.each([
  ['Deliver now (733-r3 probe, owed conversation open)', 'now'],
  ['Deliver now after a switch (733-r3 probe, fresh-conversation)', 'now'],
  ['the pump, the PTY waiting while the conversation switches (733b r1 item 1)', 'now'],
  ['the pump with a second claude job in front (733b r2, r3)', 'now'],
  ['a hook pickup (733b r1 item 2)', 'hook'],
  ['a wake pickup (733b r1 item 2)', 'wake'],
  ['a read pickup (733b r1 item 2)', 'read'],
] as const)('733c: %s: zero writes, nothing handed over, exactly one notice', async (_label, path) => {
  await parkedThenMoved()
  const { DraftInbox } = await import('./draft-inbox')
  const writes: string[] = []
  const inbox = new DraftInbox({
    exists: () => true, hookRoute: () => 'nohook', clickMayType: () => ({ ok: true }), quickHold: () => ({ hold: false }),
    deliver: async (id, text) => { writes.push(`${id}: ${text}`); return { typed: true, submitted: true, method: 'raw' } },
  })
  try {
    m.queueInput.mockImplementation((id, text, opts) => inbox.submit(id as string, text as string, opts as Opts) as never)
    for (const t of [5, 6, 7]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
    const taken = path === 'hook' ? inbox.takeForHook('s-a2', 'Stop') : path === 'wake' ? inbox.takeForWake('s-a2') : path === 'read' ? inbox.takeForRead('s-a2') : []
    if (path === 'now') await inbox.deliverNowChecked('s-a2')
    await settle()
    expect(taken).toEqual([])
    expect(writes).toEqual([])
    expect(resumes().map((c) => c[0])).toEqual(['s-a'])
    expect(moved()).toHaveLength(1)
  } finally { inbox.dispose() }
})

// 733c review r1 (tmp/next191/733c-review-r1/REVIEW.md): a notice that could not be emitted (no window yet, notices muted)
// stays owed and is tried again on each eligible pass until one is out, or the stop is answered; nothing is ever queued.
it('733c r1: the first notice is not emitted: tried again on the next eligible pass; exactly one emitted; zero carry-on text', async () => {
  await parkedThenMoved()
  m.toast.mockImplementationOnce(() => null)
  for (const t of [5, 6, 7, 8]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(moved()).toHaveLength(2) // the refused try, then the one emitted (K1 r2: after one pass's wait for a hook)
  expect(m.toast.mock.results.filter((r, i) => r.value && m.toast.mock.calls[i][0].attentionKey === 'login-moved:a')).toHaveLength(1)
  for (const t of [9, 10]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  expect(moved()).toHaveLength(2) // never again once out
  expect(resumes().map((c) => c[0])).toEqual(['s-a'])
})

it('733c r1 control: never emitted, then the stop is answered: no notice, nothing owed, nothing typed', async () => {
  await parkedThenMoved()
  m.toast.mockImplementation((t) => (t.attentionKey === 'login-moved:a' ? null : 'id'))
  for (const t of [5, 6]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  observeLoginStops(snap(T + 7 * MIN, [pane('a', { ...stopped(T), promptAt: T + 6.5 * MIN })])); await settle()
  m.toast.mockImplementation(() => 'id')
  for (const t of [8, 9]) { observeLoginStops(snap(T + t * MIN, [pane('a')])); await settle() }
  expect(m.toast.mock.results.filter((r, i) => r.value && m.toast.mock.calls[i][0].attentionKey === 'login-moved:a')).toHaveLength(0)
  expect(resumes()).toHaveLength(1)
})

it.each([false, true])('a move from an expired source owes its notice (restart %s)', async (restart) => {
  const dir = mkdtempSync(join(tmpdir(), 'login-move-'))
  const resumeFile = join(dir, 'records.json')
  try {
    startLoginStops({ resumeFile })
    observeLoginStops(snap(T + MIN, [pane('a', stopped(T))]))
    m.leafAccount.a = PREV
    m.session.a = 's-a2'
    m.movedAt.a = T + 2 * MIN
    if (restart) { __resetLoginStops(); startLoginStops({ resumeFile }) }
    observeLoginStops(snap(T + 3 * MIN, [pane('a')]))
    __resetLoginStops()
    startLoginStops({ resumeFile })
    observeLoginStops(snap(T + 4 * MIN, [pane('a')]))
    observeLoginStops(snap(T + 5 * MIN, [pane('a')])) // K1 r2: one pass's wait for a hook to bind
    expect(moved()).toHaveLength(1)
    expect(moved()[0][0]).toMatchObject({ source: { tabId: 't', paneId: 'a' } })
    expect(m.queueInput).not.toHaveBeenCalled()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('remembers a live login stop when the human moves before the first Health sample', async () => {
  m.stops['s-a'] = { kind: 'login', at: T }
  await observeBeforeAccountMove('a')
  m.leafAccount.a = PREV
  m.session.a = 'new-a'
  m.movedAt.a = T + MIN
  observeLoginStops(snap(T + 2 * MIN, [pane('a')]))
  observeLoginStops(snap(T + 3 * MIN, [pane('a')])) // K1 r2: one pass's wait for a hook to bind
  expect(moved()).toHaveLength(1)
  expect(m.queueInput).not.toHaveBeenCalled()
})

it('restores a parked resume after moving and restarting before the target was sampled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'parked-move-'))
  const resumeFile = join(dir, 'records.json')
  try {
    startLoginStops({ resumeFile })
    await parkedThenMoved()
    __resetLoginStops()
    startLoginStops({ resumeFile })
    observeLoginStops(snap(T + 5 * MIN, [pane('a')]))
    observeLoginStops(snap(T + 6 * MIN, [pane('a')])) // K1 r2: one pass's wait for a hook to bind
    expect(moved()).toHaveLength(1)
    expect(resumes().map(call => call[0])).toEqual(['s-a'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
