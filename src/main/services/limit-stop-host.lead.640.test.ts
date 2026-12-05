import { beforeEach, describe, expect, it, vi } from 'vitest'
/**
 * 640 (founder, 14 Nov): a pane stopped at its usage limit or a sign-in prompt holds no live slot (pty-manager reads the
 * stop Health finds here), and its lead is told ONCE what happened and what it can do. Before, the agent (2) sat at
 * "You've hit your weekly limit" for 24 h with 4 messages waiting, and nobody but the founder's account notice knew.
 */
const m = vi.hoisted(() => ({
  stops: {} as Record<string, { kind: 'usage' | 'model' | 'login'; at: number } | null>,
  queueInput: vi.fn(),
  setCapacityStop: vi.fn(),
  rows: [] as Array<Record<string, unknown>>,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./tab-store', () => ({ tabStore: {
  clearLimitNotice: vi.fn(),
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: `s-${id}`, paneKind: 'claude', accountProfileId: 'acct_max2', archived: false, accountMovedAt: 0 } }),
  listActiveAgentPanes: () => m.rows,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getMoveSnapshot: () => ({ state: 'idle' }),
  setCapacityStop: m.setCapacityStop,
  capacityStopOf: (sessionId: string) => m.stops[sessionId] ?? null,
  inboxPending: (sessionId: string) => (sessionId === 's-nora' ? 4 : 0),
  queueInput: m.queueInput,
} }))
vi.mock('./agent-graph/runner', () => ({ remapPaneSession: vi.fn() }))
vi.mock('./toast', () => ({ pushToast: vi.fn(() => 'k'), resolveIncidentNotice: vi.fn(), resolveAttentionNotice: vi.fn() }))
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: vi.fn(), liveSwitchDeps: () => ({}) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'acct_max2', label: 'Claude MAX2' }] }), autoSwitch: () => ({ enabled: false }) }) }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./accounts/account-groups-host', () => ({ canonicalAccountOf: (id: string) => id, sameAccountLive: (a: string, b: string) => a === b }))
vi.mock('./accounts/account-facts', () => ({ headroomFor: () => ({ stale: false, weekLeftPercent: 0 }) }))
vi.mock('./accounts/autoswitch-host', () => ({ autoSwitch: () => ({ reliefBlocker: () => 'off', noteHumanMove: vi.fn() }) }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn(async () => ({ found: true, text: "You've hit your weekly limit · resets Nov 17 at 9pm (Europe/Bucharest)" })) }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: async () => null }))
vi.mock('./brief-cover', () => ({ paneSender: () => ({ who: 'x' }) }))
import { observeLimitStops } from './limit-stop-host'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'

const AT = 1_794_552_315_915
const pane = (id: string, title: string): HealthPane => ({ paneId: id, sessionId: `s-${id}`, tabId: 't', projectId: 'bb', group: null, title, kind: 'claude', state: 'blocked', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null })
const stopped = (p: HealthPane, at = AT) => ({ ...p, transcript: { turnEnded: true, lastAt: at, mtime: at, limitStop: { kind: 'usage' as const, at } } })
const snap = (ps: HealthPane[]): HealthSnapshot => ({ now: AT + 60_000, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const row = (id: string, o: Record<string, unknown> = {}) => ({ paneId: id, sessionId: `s-${id}`, domainId: 'bb', group: null, lastActivityMs: 0, ...o })
const nora = pane('nora', 'Nora N. (2) — Builder')
const daniel = pane('daniel', 'Daniel X. (2) — Fix track coordinator')
const flush = () => new Promise((r) => setTimeout(r, 50))

beforeEach(() => {
  m.stops = {}
  m.queueInput.mockReset()
  m.queueInput.mockImplementation(() => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }))
  m.setCapacityStop.mockReset()
  m.rows = [row('big', { group: 'Lead', lastActivityMs: 5 }), row('daniel', { group: 'Lead', spawnedByPaneId: 'big', lastActivityMs: 3 }), row('nora', { spawnedByPaneId: 'daniel' })]
})

describe('640: Health hands the stop to the live-agent budget', () => {
  it('a transcript stop is the budget\'s evidence; a transcript without one clears it; an unread one changes nothing', () => {
    observeLimitStops(snap([stopped(nora)]))
    expect(m.setCapacityStop).toHaveBeenCalledWith('s-nora', { kind: 'usage', at: AT })
    m.setCapacityStop.mockReset()
    observeLimitStops(snap([{ ...nora, transcript: { turnEnded: true, lastAt: AT + 1, mtime: AT + 1 } }]))
    expect(m.setCapacityStop).toHaveBeenCalledWith('s-nora', null)
    m.setCapacityStop.mockReset()
    observeLimitStops(snap([{ ...nora, transcript: undefined }]))
    expect(m.setCapacityStop).not.toHaveBeenCalled()
  })
})

describe('640: the lead of a stopped agent is told once', () => {
  it("Nora's lead (up the spawn chain) gets one note naming the stop, the 4 waiting messages and the move; not again next tick", async () => {
    m.stops['s-nora'] = { kind: 'usage', at: AT }
    observeLimitStops(snap([stopped(nora)]))
    await vi.waitFor(() => expect(m.queueInput).toHaveBeenCalledTimes(1))
    const [to, text, meta] = m.queueInput.mock.calls[0]
    expect(to).toBe('s-daniel')
    expect(meta).toEqual({ source: 'capacity-stop' })
    expect(text).toMatch(/^Nora N\. \(2\) — Builder stopped at its usage limit on Claude MAX2 \("You've hit your weekly limit/)
    expect(text).toContain('Its 4 waiting messages stay queued')
    expect(text).toContain("workspace.agents.switchAccount({ paneId: 'nora'")
    observeLimitStops(snap([stopped(nora)]))
    await flush(); await flush()
    expect(m.queueInput).toHaveBeenCalledTimes(1)
    // A new stop (it was moved, worked, and stopped again) is told again.
    m.stops['s-nora'] = { kind: 'usage', at: AT + 3_600_000 }
    observeLimitStops(snap([stopped(nora, AT + 3_600_000)]))
    await vi.waitFor(() => expect(m.queueInput).toHaveBeenCalledTimes(2))
  })

  it('a stopped lead is told to its project\'s other lead; a lead that is stopped too is not typed into', async () => {
    m.stops['s-daniel'] = { kind: 'login', at: AT }
    observeLimitStops(snap([{ ...daniel, transcript: { turnEnded: true, lastAt: AT, mtime: AT } }]))
    await vi.waitFor(() => expect(m.queueInput).toHaveBeenCalledTimes(1))
    expect(m.queueInput.mock.calls[0][0]).toBe('s-big')
    expect(m.queueInput.mock.calls[0][1]).toMatch(/stopped at a sign-in prompt/)
    m.queueInput.mockClear()
    m.stops['s-big'] = { kind: 'usage', at: AT }
    m.stops['s-nora'] = { kind: 'usage', at: AT }
    observeLimitStops(snap([stopped(nora)]))
    await flush(); await flush()
    // the agent's lead (Daniel) is stopped: nothing typed anywhere for her.
    expect(m.queueInput.mock.calls.filter((c) => String(c[1]).startsWith('Nora'))).toHaveLength(0)
  })
})
