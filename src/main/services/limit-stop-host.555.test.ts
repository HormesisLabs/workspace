import { beforeEach, describe, expect, it, vi } from 'vitest'
/**
 * 555 (a), founder 31 Oct ("notifications from agents that don't actually need me"): three agents stopped on one walled
 * account (fixtureInbox) were three "Needs your answer" alerts routed as escalation:decision (AUDIT.md #9, #11, #13). A usage
 * limit is capacity: each pane's record goes to the digest; the founder gets ONE notice per account, and only when
 * automatic moves cannot move its agents.
 */
// The controller's answer per pane (null: automatic moves will move it). By default what the settings say.
const m = vi.hoisted(() => ({ toast: vi.fn(), resolve: vi.fn(), resolveKey: vi.fn(), blocker: vi.fn((_profile: string, _pane: string): string | null => null),
  settings: { enabled: true, policyAcceptedAt: 1, profileIds: ['acct_default_claude', 'acct_max2'], thresholdPercent: 95 },
  archived: false, closed: false, moveState: 'idle', movedAt: 0, cleared: {} as Record<string, number>,
  account: { p1: 'acct_moss', p2: 'acct_moss', p3: 'acct_moss_dir2', p4: 'acct_default_claude' } as Record<string, string> }))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./tab-store', () => ({ tabStore: { clearLimitNotice: (id: string, at: number) => { m.cleared[id] = at }, findPaneById: (id: string) => m.closed ? null : ({ tabId: 't', leaf: { id, sessionId: `s-${id}`, paneKind: 'claude', accountProfileId: m.account[id], archived: m.archived, accountMovedAt: m.movedAt, limitNoticeClearedAt: m.cleared[id] } }) } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getMoveSnapshot: () => ({ state: m.moveState }) } }))
vi.mock('./agent-graph/runner', () => ({ remapPaneSession: vi.fn() }))
vi.mock('./toast', () => ({ pushToast: m.toast, resolveIncidentNotice: m.resolve, resolveAttentionNotice: m.resolveKey }))
// The REAL action registry (r2): what a button's answer is depends on how the prefix was registered.
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: vi.fn(), liveSwitchDeps: () => ({}) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'acct_moss', label: 'fixture-inbox' }, { id: 'acct_moss_dir2', label: 'Claude MAX2' }, { id: 'acct_rt', label: 'Default Claude (previous account)' }] }), autoSwitch: () => m.settings }) }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
// acct_moss_dir2 is the same login as acct_moss (one account on two directories).
vi.mock('./accounts/account-groups-host', () => ({ canonicalAccountOf: (id: string) => id === 'acct_moss_dir2' ? 'acct_moss' : id, sameAccountLive: (a: string, b: string) => a === b || [a, b].every(x => x.startsWith('acct_moss')) }))
vi.mock('./accounts/account-facts', () => ({ headroomFor: (id: string) => ({ stale: false, weekLeftPercent: id === 'acct_rt' ? 90 : 0 }) }))
vi.mock('./accounts/autoswitch-host', () => ({ autoSwitch: () => ({ reliefBlocker: m.blocker, noteHumanMove: vi.fn() }) }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: async () => null }))
import { LIMIT_STOP_ACCOUNT_ACTION, RELIEF_GRACE_MS, limitStopAccountKey, observeLimitStops, dismissLimitNotice, reconcileLimitNotices } from './limit-stop-host'
import { runToastAction } from './toast-actions'
import { classifyNeedsYou } from '../../shared/needs-you-class'
import { classifyToast } from './attention-policy-host'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

const pane = (id: string, title: string): HealthPane => ({ paneId: id, sessionId: `s-${id}`, tabId: 't', projectId: 'bb', group: null, title, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null })
const stopped = (p: HealthPane, at = 1000) => ({ ...p, transcript: { turnEnded: false, lastAt: at, mtime: at, limitStop: { kind: 'usage' as const, at } } })
const snap = (ps: HealthPane[]): HealthSnapshot => ({ now: 10000, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const felix = pane('p1', 'Felix A. (2) — Reviewer'), elena = pane('p2', 'Elena J. (2) — Video producer'), will = pane('p3', 'Will G. — Launch Lead')
const accountNotices = () => m.toast.mock.calls.map(c => c[0]).filter(t => t.capacityStop)
const paneRecords = () => m.toast.mock.calls.map(c => c[0]).filter(t => t.agentNotice?.sourceEvent === 'limit-stop')

const bySettings = (profile: string) => !m.settings.enabled ? 'off' : m.settings.profileIds.includes(profile) ? 'no-room' : 'outside-group'
beforeEach(() => {
  m.blocker.mockImplementation(bySettings)
  observeLimitStops(snap([felix, elena, will].map(p => ({ ...p, transcript: null })))) // clear module state from the last test
  m.cleared = {}
  vi.clearAllMocks(); m.toast.mockImplementation((t: { attentionKey?: string }) => t.attentionKey ?? 'k')
  m.settings = { enabled: true, policyAcceptedAt: 1, profileIds: ['acct_default_claude', 'acct_max2'], thresholdPercent: 95 }
})

describe('555 (a): a usage limit is capacity, never a decision', () => {
  it("each stopped pane's own record is never an ask: capacity class, no human admission (the digest)", () => {
    observeLimitStops(snap([stopped(felix)]))
    const rec = paneRecords()[0]
    expect(rec).toBeDefined()
    const verdict = classifyNeedsYou(rec.agentNotice)
    expect(verdict?.ask).toBe(false)
    expect(rec.agentNotice.humanRequest).toBeUndefined()
    const item = classifyToast(rec)
    expect(item.class).toBe('capacity')
    expect(item.humanAction).toBeUndefined()
  })

  it('three agents on one walled account (two directories, one login) are ONE founder notice, named, with one move', () => {
    observeLimitStops(snap([stopped(felix), stopped(elena), stopped(will)]))
    const notices = accountNotices()
    expect(notices).toHaveLength(1)
    const n = notices[0]
    expect(n.attentionKey).toBe(limitStopAccountKey('acct_moss'))
    expect(n.title).toBe('fixture-inbox: 3 agents stopped at the usage limit')
    expect(n.detail).toContain('Felix A. (2) — Reviewer, Elena J. (2) — Video producer, Will G. — Launch Lead')
    expect(n.detail).toContain('not in the automatic-moves group')
    expect(n.actions.map((a: { label: string }) => a.label)).toEqual(['Move all 3 to Default Claude (previous account)', 'Dismiss'])
    expect(n.agentNotice).toBeUndefined()
    expect(n.intendedResponder?.kind).toBe('human')
    // It reaches him (admitted), as capacity, without an OS-banner urgency.
    expect(classifyToast(n)).toMatchObject({ class: 'capacity', humanAction: { rule: 'human:capacity-stop', urgent: false } })
    // The next Health tick with the same set adds nothing.
    observeLimitStops(snap([stopped(felix), stopped(elena), stopped(will)]))
    expect(accountNotices()).toHaveLength(1)
  })

  it('no founder notice while automatic moves can take them off; one appears when they cannot', () => {
    m.account.p1 = 'acct_default_claude'
    m.blocker.mockReturnValue(null)
    observeLimitStops(snap([stopped(felix)]))
    expect(accountNotices()).toHaveLength(0)
    m.blocker.mockImplementation(bySettings)
    observeLimitStops(snap([stopped(felix)]))
    expect(accountNotices()).toHaveLength(1)
    expect(accountNotices()[0].detail).toContain('No account in the automatic-moves group has room.')
    m.account.p1 = 'acct_moss'
  })

  it('auto-switch off says so', () => {
    m.settings = { ...m.settings, enabled: false }
    observeLimitStops(snap([stopped(felix)]))
    expect(accountNotices()[0].detail).toContain('Automatic moves are off.')
  })

  it('updates in place as agents recover, and clears once none is stopped there', () => {
    observeLimitStops(snap([stopped(felix), stopped(elena)]))
    observeLimitStops(snap([stopped(felix), { ...elena, transcript: null }]))
    const [first, second] = accountNotices()
    expect(second.updateOnly).toBe(true)
    expect(second.attentionKey).toBe(first.attentionKey)
    expect(second.title).toBe('fixture-inbox: 1 agent stopped at the usage limit')
    expect(m.resolveKey).not.toHaveBeenCalled()
    observeLimitStops(snap([{ ...felix, transcript: null }, { ...elena, transcript: null }]))
    expect(m.resolveKey).toHaveBeenCalledWith(limitStopAccountKey('acct_moss'))
  })

  it('a notice that found no window is sent again on the next tick', () => {
    m.toast.mockImplementation((t: { capacityStop?: boolean; attentionKey?: string }) => t.capacityStop ? undefined : 'k')
    observeLimitStops(snap([stopped(felix)]))
    m.toast.mockImplementation((t: { attentionKey?: string }) => t.attentionKey ?? 'k')
    observeLimitStops(snap([stopped(felix)]))
    expect(accountNotices()).toHaveLength(2)
    expect(accountNotices()[1].updateOnly).toBeUndefined()
  })
})

/**
 * 555 r2 (Codex REVIEW r1, fix 2): spared only for the panes automatic moves will really move. A pane a human placed, one
 * with a draft, or one whose move failed keeps its account notice, while its relievable neighbours stay out of it; and a
 * stop automatic moves have not relieved within the grace is told anyway.
 */
describe('555 r2: the account notice keeps every pane automatic moves will not move', () => {
  it('the residual panes after a blocked or failed move are named, with why; the relievable one is left out', () => {
    m.account.p1 = 'acct_default_claude'; m.account.p2 = 'acct_default_claude'; m.account.p3 = 'acct_default_claude'
    try {
      m.blocker.mockImplementation((_profile: string, paneId: string) => ({ p1: 'placed', p2: 'move-failed', p3: null } as Record<string, string | null>)[paneId])
      observeLimitStops(snap([stopped(felix), stopped(elena), stopped(will)]))
      expect(m.blocker).toHaveBeenCalledWith('acct_default_claude', 'p1')
      const [n] = accountNotices()
      expect(n.title).toBe('acct_default_claude: 2 agents stopped at the usage limit')
      expect(n.detail).toContain('Felix A. (2) — Reviewer, Elena J. (2) — Video producer.')
      expect(n.detail).not.toContain('Will G.')
      expect(n.detail).toContain('Automatic moves never move an agent you placed there yourself.')
      expect(n.detail).toContain('An automatic move failed.')
    } finally { m.account.p1 = 'acct_moss'; m.account.p2 = 'acct_moss'; m.account.p3 = 'acct_moss_dir2' }
  })

  it('a relievable stop still standing after the grace is told; a controller that throws is told at once', () => {
    m.account.p1 = 'acct_default_claude'
    try {
      m.blocker.mockReturnValue(null)
      observeLimitStops({ ...snap([stopped(felix)]), now: 1000 + RELIEF_GRACE_MS - 1 })
      expect(accountNotices()).toHaveLength(0)
      observeLimitStops({ ...snap([stopped(felix)]), now: 1000 + RELIEF_GRACE_MS })
      expect(accountNotices()).toHaveLength(1)
      expect(accountNotices()[0].detail).toContain('Automatic moves made no move in 5 minutes.')
      observeLimitStops(snap([{ ...felix, transcript: null }]))
      vi.clearAllMocks()
      m.blocker.mockImplementation(() => { throw new Error('controller not ready') })
      observeLimitStops(snap([stopped(felix, 2000)]))
      expect(accountNotices()[0].detail).toContain('Automatic moves could not be checked.')
    } finally { m.account.p1 = 'acct_moss' }
  })

  it("the account button's answer is its real outcome: a move that fails says so (registered for completion)", async () => {
    observeLimitStops(snap([stopped(felix)]))
    const move = accountNotices()[0].actions[0].action as string
    expect(move.startsWith(LIMIT_STOP_ACCOUNT_ACTION)).toBe(true)
    // The per-pane recovery refuses (no app window in this rig): the button must not report "done".
    const out = await runToastAction(move, 'toast-1', { sender: {} })
    expect(out).toEqual({ ok: false, reason: '0 of 1 moved: Only the app window can choose recovery' })
  })
})


describe('570: stale stops leave all notice surfaces', () => {
  it.each(['move', 'archive', 'closed', 'working'])('clears a previously observed stop on %s even before the next transcript read', mode => {
    observeLimitStops(snap([stopped(felix)]))
    try {
      if (mode === 'move') { m.account.p1 = 'acct_rt'; m.movedAt = 2000 }
      if (mode === 'archive') m.archived = true
      if (mode === 'closed') m.closed = true
      observeLimitStops(snap([{ ...felix, state: mode === 'working' ? 'working' : 'idle' }]))
      expect(m.resolve).toHaveBeenCalledWith('p1', 'limit-stop:p1:1000')
      expect(m.resolveKey).toHaveBeenCalledWith(limitStopAccountKey('acct_moss'))
      expect(accountNotices()).toHaveLength(1)
    } finally { m.account.p1 = 'acct_moss'; m.archived = false; m.closed = false; m.movedAt = 0 }
  })
  it('does not recreate a pre-move transcript stop after restart', () => {
    m.movedAt = 2000
    try {
      observeLimitStops(snap([stopped(felix)]))
      expect(accountNotices()).toEqual([])
      expect(paneRecords()).toEqual([])
    } finally { m.movedAt = 0 }
  })
})


it('570: dismissing an account clears each incident durably; a new stop returns', () => {
  observeLimitStops(snap([stopped(felix), stopped(elena)]))
  expect(dismissLimitNotice(limitStopAccountKey('acct_moss'))).toBe(true)
  expect(m.cleared).toEqual({ p1: 1000, p2: 1000 })
  m.toast.mockClear()
  observeLimitStops(snap([stopped(felix), stopped(elena)]))
  expect(accountNotices()).toEqual([])
  observeLimitStops(snap([stopped(felix, 2000), stopped(elena)]))
  expect(accountNotices()).toHaveLength(1)
  expect(accountNotices()[0].title).toContain('1 agent')
})
it.each(['move', 'archive', 'closed', 'working'])('570: lifecycle %s clears without waiting for a Health evaluation', mode => {
  observeLimitStops(snap([stopped(felix)]))
  if (mode === 'move') m.movedAt = 2000
  if (mode === 'archive') m.archived = true
  if (mode === 'closed') m.closed = true
  if (mode === 'working') m.moveState = 'working'
  try {
    reconcileLimitNotices()
    expect(m.resolveKey).toHaveBeenCalledWith(limitStopAccountKey('acct_moss'))
    expect(m.resolve).toHaveBeenCalledWith('p1', 'limit-stop:p1:1000')
  } finally { m.movedAt = 0; m.archived = false; m.closed = false; m.moveState = 'idle' }
})

it('570: a fresh stop is not hidden by stale working state or a late dismiss of the old stop', () => {
  observeLimitStops(snap([stopped(felix)]))
  observeLimitStops(snap([{ ...stopped(felix, 2000), state: 'working' }]))
  expect(paneRecords()).toHaveLength(2)
  dismissLimitNotice(JSON.stringify(['pane:p1', 'limit-stop:p1:1000']))
  m.toast.mockClear()
  observeLimitStops(snap([{ ...stopped(felix, 2000), state: 'working' }]))
  expect(m.cleared.p1).toBe(1000)
  expect(m.resolveKey).not.toHaveBeenCalledWith(limitStopAccountKey('acct_moss'))
})
