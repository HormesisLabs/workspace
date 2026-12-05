import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../shared/accounts'

/**
 * K1 r2 (founder, judge card 1d3b6585, 3 Dec: "this shouldn't be needed it should be automagical you dig, if she has
 * something to do she should continue if not no"; PM ruling the same day, superseding 733c's "type nothing into a moved
 * agent"). An agent stopped mid-task by "Please run /login", then moved by the founder to a working account, carries on
 * by itself: Workspace hands it ONE carry-on through its own hook, bound to the conversation the stop was read in (a hook
 * of any other session never gets it), and types nothing. An agent with nothing open gets nothing and no notice. When
 * the binding fails or the delivery is not confirmed, nothing more is delivered and the "moved and is waiting" notice
 * (733c, its click fixed in K1 r1) is the fallback. 733's host harness (login-stop-host.733.test.ts) with the real
 * DraftInbox; the hook takes are the inbox's own, as pty-manager calls them with the hook's session id
 * (pty-manager-carry-on.k1.test.ts runs that wiring through the real pty-manager).
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
const m = vi.hoisted(() => ({
  profiles: [] as AccountProfile[],
  queueInput: vi.fn(),
  leafAccount: {} as Record<string, string>,
  session: {} as Record<string, string>,
  conversation: {} as Record<string, string>,
  /** The Claude session each PTY's hooks are bound to (HookWake's `session`): the resumed conversation, or after a /clear another. */
  hook: {} as Record<string, string | undefined>,
  movedAt: {} as Record<string, number>,
  withdraw: vi.fn(),
  toast: vi.fn((_t: { attentionKey?: string; title?: string; detail?: string; source?: unknown }) => 'id' as string | null),
  resolve: vi.fn(),
  /** Other live panes (tab-store's listActiveAgentPanes). */
  others: [] as Array<{ paneId: string; sessionId: string; claudeSessionId: string | null; kind: 'claude' }>,
  /** The founder's last text typed into each PTY (pty-manager's lastHumanTypedAt). */
  typed: {} as Record<string, number>,
  /** What the pre-move read of the pane's transcript returns. */
  lastMessage: { found: false } as Record<string, unknown>,
  /** A sign-in stop seen on a PTY's screen (pty-manager's capacityStopOf). */
  block: {} as Record<string, { kind: 'login'; at: number }>,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn(async () => m.lastMessage) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: m.toast, resolveAttentionNotice: m.resolve }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: m.session[id] ?? `s-${id}`, claudeSessionId: m.conversation[id] ?? 'c', paneKind: 'claude', accountProfileId: m.leafAccount[id] ?? DEF, archived: false, accountMovedAt: m.movedAt[id] ?? 0, userTitle: 'Iris P.' } }),
  getTabDomainId: () => 'proj-1',
  revealPane: () => ({ ok: true }),
  listActiveAgentPanes: () => m.others,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  capacityStopOf: (s: string) => m.block[s] ?? null,
  inboxPending: () => 0,
  retryFounderInput: vi.fn(),
  queueInput: m.queueInput,
  inboxPendingItems: () => [],
  inboxOutcome: () => ({}),
  hookSessionOf: (s: string) => m.hook[s],
  hookSessionsBoundTo: (c: string) => Object.entries(m.hook).filter(([, v]) => v === c).map(([k]) => k),
  humanTypedAt: (s: string) => m.typed[s],
  withdrawInboxItem: m.withdraw,
  getMoveSnapshot: () => ({ state: 'idle' }),
  printNotice: vi.fn(),
  getPid: (s: string) => s as unknown as number,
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
  const groups = () => accountGroups(m.profiles.map((p) => ({ ...p })), () => ({ state: 'signed-in' as const, fp: 'fp-iris', orgFp: null }))
  return { liveAccountGroups: groups, workingSiblingLive: (id: string) => workingSiblingOf(groups(), m.profiles, id) }
})
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: vi.fn() }))
vi.mock('./accounts/switch', () => ({ switchRefusal: () => null }))
vi.mock('./accounts/resolve', () => ({ setWorkingSiblingFinder: () => {} }))
import { FEATURES } from '../../shared/feature-flags'
import { DraftInbox, type InboxDeliveryResult } from './draft-inbox'
import { observeBeforeAccountMove, observeLoginStops, startLoginStops, __resetLoginStops } from './login-stop-host'
import { copyFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

const T = Date.parse('2026-12-03T09:40:00Z')
const MIN = 60_000
type Tr = NonNullable<HealthPane['transcript']>
/** K1 r4: Health's transcript names the conversation it read (live-source); unless a test says otherwise, the one the
 *  pane was sampled in. */
const pane = (id: string, transcript?: Tr, extra: Partial<HealthPane> = {}): HealthPane => ({ paneId: id, sessionId: m.session[id] ?? `s-${id}`, tabId: 't', projectId: 'p', group: null, title: 'Iris P.', kind: 'claude', state: 'idle', suspended: false, conversationId: m.conversation[id] ?? 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...(transcript !== undefined ? { transcript: transcript && { conversationId: extra.conversationId ?? m.conversation[id] ?? 'c', ...transcript } } : {}), ...extra })
/** Its turn cut off by "Please run /login" at `at`: it had something to do. */
const stopped = (at: number): Tr => ({ turnEnded: true, lastAt: at, mtime: at, loginStop: { reason: 'time-limit', at }, loginError: { reason: 'time-limit', at }, replyAt: at - 5 * MIN, loginOkAt: at - 5 * MIN })
/** Idle: its last turn ended with a reply, nothing cut off. */
const idle = (at: number): Tr => ({ turnEnded: true, lastAt: at, mtime: at, replyAt: at })
const snap = (now: number, ps: HealthPane[]): HealthSnapshot => ({ now, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)) }

let inbox: DraftInbox
let writes: string[]
function newInbox(): DraftInbox {
  return new DraftInbox({
    exists: () => true, hookRoute: () => 'nohook', clickMayType: () => ({ ok: true }), quickHold: () => ({ hold: false }),
    deliver: async (id, text) => { writes.push(`${id}: ${text}`); return { typed: true, submitted: true, method: 'raw' } },
  })
}
const flags = FEATURES as { loginAutoResume: boolean }
beforeEach(() => {
  expect(flags.loginAutoResume).toBe(true)
  __resetLoginStops()
  startLoginStops()
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0, login: { dir: null, okAt: T - 60 * MIN, stopAt: T } },
    { id: PREV, label: 'Work account', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1, login: { dir: '/acct_prevaaaa', okAt: T - MIN } },
  ]
  m.leafAccount = {}; m.session = {}; m.conversation = {}; m.hook = {}; m.movedAt = {}; m.others = []; m.typed = {}; m.lastMessage = { found: false }; m.block = {}
  m.toast.mockClear(); m.resolve.mockClear(); m.queueInput.mockReset(); m.withdraw.mockReset()
  writes = []
  // The real inbox. A Claude pane with the 277 hooks: nothing is typed by its pump; a click with no poll may type
  // (`clickMayType`), which no carry-on may ever use.
  inbox = newInbox()
  m.queueInput.mockImplementation((id: string, text: string, opts: object) => inbox.submit(id, text, opts as never))
  m.withdraw.mockImplementation((id: string, match: { itemId?: string }, by: 'workspace') => inbox.withdraw(id, match, by))
})
afterEach(() => { inbox.dispose() })

const carries = () => m.queueInput.mock.calls.filter((c) => (c[2] as { source?: string })?.source === 'login-resume')
const moved = () => m.toast.mock.calls.filter(([t]) => t.attentionKey === 'login-moved:a')
const results: InboxDeliveryResult[] = []

/** Iris (pane a) is stopped mid-task on Default Claude in conversation `c`; the founder moves her to Work account: a new
 *  PTY `s-a2` running `claude --resume c`. Its hooks are bound to `hookSession` (its resumed SessionStart's session id). */
async function stoppedThenMoved(hookSession: string | undefined): Promise<void> {
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))])); await settle()
  expect(carries()).toHaveLength(0) // its own folder is still out: nothing to carry on to yet
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = hookSession
}
async function pass(min: number, transcript?: Tr, extra: Partial<HealthPane> = {}) {
  observeLoginStops(snap(T + min * MIN, [pane('a', transcript, extra)])); await settle()
}

it('(a) stopped mid-task, moved, resumed in the same conversation: ONE carry-on, taken by its own Stop hook (bound to c); the wake only nudges; nothing typed, no notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(carries().map((c) => c[0])).toEqual(['s-a2'])
  expect(carries()[0][1]).toBe('[Workspace] You were moved to the Claude account "Work account" after "Please run /login" stopped you at ' + `${String(new Date(T).getHours()).padStart(2, '0')}:${String(new Date(T).getMinutes()).padStart(2, '0')}` + '. It works: carry on with what you were doing (if that was finished, there is nothing to do).')
  expect(carries()[0][2]).toMatchObject({ conversation: 'c' })
  const handle = m.queueInput.mock.results[0].value as { delivery: Promise<InboxDeliveryResult> }
  void handle.delivery.then((r) => results.push(r))
  // Never typed: not by the pump, not by Deliver now.
  await inbox.deliverNowChecked('s-a2'); await settle()
  expect(writes).toEqual([])
  // r3 (review r1 item 4): never in a wake's answer, even its own conversation's: the wake goes out once, as a nudge.
  expect(inbox.takeForWake('s-a2', { session: 'c' })).toEqual([])
  expect(inbox.nudgeForWake('s-a2', { session: 'c' })).toBe(true)
  expect(inbox.nudgeForWake('s-a2', { session: 'c' })).toBe(false)
  expect(inbox.hasForWake('s-a2')).toBe(false)
  // That turn's own Stop hook (session c, pty-manager passes it) takes it.
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' }).map((i) => i.text)).toEqual([carries()[0][1]])
  // A pass before its receipt: the woken turn shows in Health as a prompt and a reply. No answer to the stop, no notice.
  await pass(3.5, { ...stopped(T), promptAt: T + 3.2 * MIN, replyAt: T + 3.3 * MIN })
  expect(moved()).toHaveLength(0)
  inbox.settleHook('s-a2', 'h1', true); await settle()
  for (const t of [4, 5, 30]) await pass(t, { ...stopped(T), promptAt: T + 3.2 * MIN, replyAt: T + 3.3 * MIN })
  expect(results.at(-1)).toMatchObject({ typed: false, method: 'hook' })
  expect(carries()).toHaveLength(1)
  expect(moved()).toHaveLength(0)
  expect(writes).toEqual([])
})

it('(b) idle when moved (nothing cut off by the sign-in): nothing queued, no notice', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', idle(T - MIN))])); await settle()
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c'
  for (const t of [3, 4, 30]) await pass(t)
  expect(m.queueInput).not.toHaveBeenCalled()
  expect(moved()).toHaveLength(0)
})

it('(b) its stop was answered before the move (it replied after it): nothing queued, no notice', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))])); await settle()
  observeLoginStops(snap(T + 1.5 * MIN, [pane('a', { ...stopped(T), replyAt: T + 1.2 * MIN })])); await settle()
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c'
  for (const t of [3, 4, 30]) await pass(t)
  expect(m.queueInput).not.toHaveBeenCalled()
  expect(moved()).toHaveLength(0)
})

it('(c) resumed, but its hooks speak for another session (c2: a forked resume, a /clear): nothing queued; ONE notice that opens Iris', async () => {
  await stoppedThenMoved('c2')
  for (const t of [3, 4, 30]) await pass(t)
  expect(m.queueInput).not.toHaveBeenCalled()
  expect(moved()).toHaveLength(1)
  expect(moved()[0][0]).toMatchObject({ title: 'Iris P. moved to Work account and is waiting: say carry on', source: { tabId: 't', paneId: 'a', domainId: 'proj-1' } })
})

it('(c) no hook bound at all (a Claude without the 277 hooks): nothing queued; the notice', async () => {
  await stoppedThenMoved(undefined)
  for (const t of [3, 4]) await pass(t)
  expect(m.queueInput).not.toHaveBeenCalled()
  expect(moved()).toHaveLength(1)
})

it('(c) queued for c, then the founder types /clear: c2\'s hook never gets it (withdrawn); the next pass: the notice, nothing more delivered', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(carries()).toHaveLength(1)
  m.typed['s-a2'] = T + 3.5 * MIN // r4 (review r2 item 2): his "/clear" and its Enter are typed text too
  m.hook['s-a2'] = 'c2'; m.conversation.a = 'c2'
  expect(inbox.takeForWake('s-a2', { session: 'c2' })).toEqual([])
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c2' })).toEqual([])
  await pass(4)
  expect(moved()).toHaveLength(1)
  for (const t of [5, 30]) await pass(t)
  expect(carries()).toHaveLength(1)
  expect(moved()).toHaveLength(1)
  expect(writes).toEqual([])
})

it('review r1 item 3: handed to its Stop hook with no receipt: never handed again (a later Stop, a wake); the next pass: the notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' })).toHaveLength(1)
  inbox.settleHook('s-a2', 'h1', false) // no receipt within the window
  await settle()
  expect(inbox.takeForHook('s-a2', 'Stop', 'h2', { session: 'c' })).toEqual([])
  expect(inbox.takeForWake('s-a2', { session: 'c' })).toEqual([])
  await pass(4)
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
  expect(writes).toEqual([])
})

it('review r1 item 3 (its probe\'s order): a wake, no receipt, then a Stop before the next pass: handed over at most once', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  const text = carries()[0][1] as string
  const woke = inbox.takeForWake('s-a2', { session: 'c' })
  inbox.settleWake('s-a2', false)
  const stop = inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' })
  expect([...woke, ...stop].filter((i) => i.text === text)).toHaveLength(1)
  expect(woke).toEqual([])
})

it('review r1 item 3: handed to a Stop, then Workspace restarts from the ledger saved before its verdict: never queued again; the notice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-k1-ledger-'))
  const file = join(dir, 'login-resume-v1.json')
  try {
    __resetLoginStops(); startLoginStops({ resumeFile: file })
    await stoppedThenMoved('c')
    await pass(3)
    expect(carries()).toHaveLength(1)
    expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' })).toHaveLength(1)
    copyFileSync(file, `${file}.snap`) // the ledger as it was before the verdict
    // Workspace quits and starts again: a fresh inbox, the same pane in a new PTY, resumed in c again.
    inbox.dispose(); inbox = newInbox()
    __resetLoginStops(); copyFileSync(`${file}.snap`, file); startLoginStops({ resumeFile: file })
    m.session.a = 's-a3'; m.hook = { 's-a3': 'c' }
    for (const t of [4, 5]) await pass(t)
    expect(carries()).toHaveLength(1)
    expect(moved()).toHaveLength(1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('(c) queued, but no hook took it by the next pass (its poll backed off, or none came): withdrawn, the notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  await pass(4)
  expect(inbox.waiting('s-a2')).toEqual([])
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
})

it('queued, then the founder prompts Iris himself: the carry-on is withdrawn, no notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  m.typed['s-a2'] = T + 3.4 * MIN // his text and Enter in her terminal
  await pass(4, { ...stopped(T), promptAt: T + 3.5 * MIN }, { state: 'working' })
  await pass(5, { ...stopped(T), promptAt: T + 3.5 * MIN })
  expect(inbox.waiting('s-a2')).toEqual([])
  expect(inbox.takeForHook('s-a2', 'PostToolUse', 'h2', { session: 'c' })).toEqual([])
  expect(moved()).toHaveLength(0)
})

// 733c's probes, now with a carry-on in the inbox: every path but a hook of conversation c types nothing and hands
// nothing over.
it.each([
  ['Deliver now (733-r3 probe)', 'now'],
  ['a hook pickup with no session (733b r1 item 2)', 'hook'],
  ['a wake pickup with no session (733b r1 item 2)', 'wake'],
  ['a read pickup (733b r1 item 2)', 'read'],
] as const)('733c probe, K1 r2: %s: zero writes, nothing handed over', async (_label, path) => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(carries()).toHaveLength(1)
  const taken = path === 'hook' ? inbox.takeForHook('s-a2', 'Stop') : path === 'wake' ? inbox.takeForWake('s-a2') : path === 'read' ? inbox.takeForRead('s-a2') : []
  if (path === 'now') await inbox.deliverNowChecked('s-a2')
  await settle()
  expect(taken).toEqual([])
  expect(writes).toEqual([])
})

it('the first pass lands before the resumed Claude\'s SessionStart (no hook bound yet): it waits one pass; bound by then: the carry-on, no notice', async () => {
  await stoppedThenMoved(undefined)
  await pass(3)
  expect(m.queueInput).not.toHaveBeenCalled()
  expect(moved()).toHaveLength(0)
  m.hook['s-a2'] = 'c' // its SessionStart(resume) arrived
  await pass(4)
  expect(carries().map((c) => c[0])).toEqual(['s-a2'])
  expect(moved()).toHaveLength(0)
})

it('review r1 item 1: a stop recorded in c; the leaf is in c2 and the pre-move read finds no transcript: it stays c\'s; c2\'s hooks get nothing; the notice', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))])); await settle()
  m.conversation.a = 'c2'
  await observeBeforeAccountMove('a')
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c2'
  for (const t of [3, 4]) await pass(t)
  expect(carries()).toHaveLength(0)
  expect(moved()).toHaveLength(1)
})

it('review r1 item 1: a stop recorded in c, and the pre-move read puts the same stop in c2: conflicting, so unknown; the notice', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))])); await settle()
  m.conversation.a = 'c2'
  m.lastMessage = { found: true, conversationId: 'c2', loginError: { reason: 'time-limit', at: T } }
  await observeBeforeAccountMove('a')
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c2'
  for (const t of [3, 4]) await pass(t)
  expect(carries()).toHaveLength(0)
  expect(moved()).toHaveLength(1)
})

it('review r1 item 1: a stop seen only on the PTY\'s screen (no transcript) has no known conversation: the notice', async () => {
  m.block['s-a'] = { kind: 'login', at: T }
  observeLoginStops(snap(T + MIN, [pane('a', idle(T - MIN))])); await settle()
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c'
  for (const t of [3, 4]) await pass(t)
  expect(carries()).toHaveLength(0)
})

it('review r1 item 2: another live pane is in conversation c too (its own PTY, its hooks bound to c): no carry-on; the notice', async () => {
  await stoppedThenMoved('c')
  m.others = [{ paneId: 'b', sessionId: 's-b', claudeSessionId: 'c', kind: 'claude' }]; m.hook['s-b'] = 'c'
  for (const t of [3, 4]) await pass(t)
  expect(carries()).toHaveLength(0)
  expect(moved()).toHaveLength(1)
})

it('review r1 item 2: a second pane binds to c after the carry-on was queued: its Stop hook of c takes nothing (withdrawn); the notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(carries()).toHaveLength(1)
  m.hook['s-b'] = 'c' // another PTY's hooks now speak for c
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' })).toEqual([])
  await pass(4)
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
})

it('handed to its Stop hook, and a pass reads the woken turn (a prompt and a reply) before the verdict: still owed; no receipt: the notice, not silence', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c' })).toHaveLength(1)
  await pass(3.5, { ...stopped(T), promptAt: T + 3.1 * MIN, replyAt: T + 3.2 * MIN })
  expect(moved()).toHaveLength(0)
  inbox.settleHook('s-a2', 'h1', false); await settle()
  await pass(4, { ...stopped(T), promptAt: T + 3.1 * MIN, replyAt: T + 3.2 * MIN })
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
  // The notice stands: what Health read before it (that woken turn) does not answer it; a reply after it does.
  await pass(5, { ...stopped(T), promptAt: T + 3.1 * MIN, replyAt: T + 3.2 * MIN })
  expect(m.resolve).not.toHaveBeenCalledWith('login-moved:a')
  await pass(6, { ...stopped(T), promptAt: T + 5.5 * MIN, replyAt: T + 5.6 * MIN })
  expect(m.resolve).toHaveBeenCalledWith('login-moved:a')
})

it('review r2 item 2: queued for c and nudged; the founder types /resume of another conversation (text and Enter): it gets nothing; the next pass: ONE notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(inbox.nudgeForWake('s-a2', { session: 'c' })).toBe(true)
  m.typed['s-a2'] = T + 3.2 * MIN
  m.hook['s-a2'] = 'c3'; m.conversation.a = 'c3'
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c3' })).toEqual([])
  for (const t of [4, 5]) await pass(t)
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
  expect(writes).toEqual([])
})

it('review r3 item 2 (Grace\'s replay): queued for c and nudged; the founder types and presses Enter; the hooks switch to c3 before the pane record does; c3\'s Stop takes nothing; Health still reads c from the record: ONE notice', async () => {
  await stoppedThenMoved('c')
  await pass(3)
  expect(carries()).toHaveLength(1)
  expect(inbox.nudgeForWake('s-a2', { session: 'c' })).toBe(true)
  m.typed['s-a2'] = T + 3.2 * MIN // his text and Enter
  m.hook['s-a2'] = 'c3' // its SessionStart for c3 arrived; the pane record (m.conversation) still says c
  expect(inbox.takeForHook('s-a2', 'Stop', 'h1', { session: 'c3' })).toEqual([])
  await settle()
  await pass(4) // sampled c, read c: the record is stale
  expect(moved()).toHaveLength(1)
  m.conversation.a = 'c3' // the record catches up
  for (const t of [5, 30]) await pass(t)
  expect(moved()).toHaveLength(1)
  expect(carries()).toHaveLength(1)
  expect(writes).toEqual([])
})

it('review r2 item 1 / r3 item 1 (Grace\'s replay): Health sampled c but read c2\'s unanswered stop (a switch between); back in c and moved before c2 is read again: c gets no carry-on; ONE notice', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', { ...stopped(T), conversationId: 'c2' })])); await settle()
  // Back in c, read in c (sample and transcript agree): c's own last turn ended before the stop; nothing about c2's stop.
  await pass(1.5, idle(T - 2 * MIN))
  await observeBeforeAccountMove('a') // the pre-move read finds no new evidence
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c'
  for (const t of [3, 4, 30]) await pass(t)
  expect(carries()).toHaveLength(0)
  expect(moved()).toHaveLength(1)
  expect(writes).toEqual([])
})

it('review r3 item 1: the disputed stop is kept across a restart (the ledger): still the notice, never a carry-on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1r5-'))
  try {
    __resetLoginStops(); startLoginStops({ resumeFile: join(dir, 'login-resume-v1.json') })
    observeLoginStops(snap(T + MIN, [pane('a', { ...stopped(T), conversationId: 'c2' })])); await settle()
    __resetLoginStops(); startLoginStops({ resumeFile: join(dir, 'login-resume-v1.json') }) // Workspace restarts
    m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c2'; m.conversation.a = 'c2'
    for (const t of [3, 4]) await pass(t)
    expect(carries()).toHaveLength(0)
    expect(moved()).toHaveLength(1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('review r2 item 1: when the read and the sample agree, the stop is recorded under the transcript\'s own conversation', async () => {
  observeLoginStops(snap(T + MIN, [pane('a', { ...stopped(T), conversationId: 'c' })])); await settle()
  m.leafAccount.a = PREV; m.session.a = 's-a2'; m.movedAt.a = T + 2 * MIN; m.hook['s-a2'] = 'c'
  await pass(3)
  expect(carries().map((c) => c[2])).toMatchObject([{ conversation: 'c' }])
})
