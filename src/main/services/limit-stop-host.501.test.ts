import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ toast: vi.fn(), resolve: vi.fn(), move: vi.fn(), restore: vi.fn(), auto: vi.fn(), read: vi.fn(), release: vi.fn(), reopen: vi.fn(), queue: vi.fn(), draft: false, enabled: false, suspended: false, exists: true,
  leaf: { id: 'p', sessionId: 's', paneKind: 'claude', claudeSessionId: 'c', cwd: '/work' }, sender: { mainFrame: {} } }))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: (sender: unknown) => sender === m.sender ? { webContents: sender } : null } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => m.exists ? ({ tabId: 't', leaf: m.leaf }) : null, revealPane: vi.fn(() => ({ ok: true })), reopenLimitWithProvider: m.reopen } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getMoveSnapshot: () => ({ state: m.suspended ? 'starting' : 'idle', suspended: m.suspended, draft: m.draft }), holdInboxForReplacement: () => m.restore, releaseAndWait: m.release, queueInput: m.queue } }))
vi.mock('./agent-graph/runner', () => ({ remapPaneSession: vi.fn() }))
vi.mock('./toast', () => ({ pushToast: m.toast, resolveIncidentNotice: m.resolve, resolveAttentionNotice: vi.fn() }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: vi.fn() }))
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: m.move, liveSwitchDeps: () => ({ subagentsRunning: async () => false }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'other', label: 'Other account' }] }), autoSwitch: () => ({ enabled: m.enabled, profileIds: [] }) }) }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./accounts/account-groups-host', () => ({ sameAccountLive: () => false, canonicalAccountOf: (id: string) => id }))
vi.mock('./accounts/account-facts', () => ({ headroomFor: () => ({ stale: false, weekLeftPercent: 75 }) }))
vi.mock('./accounts/autoswitch-host', () => ({ autoSwitch: () => ({ onStopFailure: m.auto, noteHumanMove: vi.fn(), reliefBlocker: () => 'off' }) }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: m.read }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: async () => '/work/transcript.jsonl' }))
import { observeLimitStops, recoverLimitStop } from './limit-stop-host'
import { enrichmentPlan, stuckStates, type HealthPane, type HealthSnapshot } from './workspace-health/invariants'
import { LIMIT_STOP_ACTION } from '../../shared/limit-stop'
const pane: HealthPane = { paneId: 'p', sessionId: 's', tabId: 't', projectId: 'hw', group: null, title: 'ToneHill lead', kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null }
const stop = { kind: 'model' as const, model: 'Fable', at: 1000 }
const snap = (ps: HealthPane[]): HealthSnapshot => ({ now: 10000, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const stopped = () => ({ ...pane, transcript: { turnEnded: false, lastAt: 1000, mtime: 1000, limitStop: stop } })
const click = (target = 'opus') => LIMIT_STOP_ACTION + encodeURIComponent(JSON.stringify({ paneId: 'p', sessionId: 's', at: 1000, target }))
const sender = () => ({ sender: m.sender, senderFrame: m.sender.mainFrame })
const records = () => m.toast.mock.calls.map(c => c[0]).filter(t => t.agentNotice?.sourceEvent === 'limit-stop')
beforeEach(() => { m.exists = false; observeLimitStops(snap([])); m.exists = true; vi.clearAllMocks(); m.toast.mockReturnValue('notice-key'); m.draft = false; m.suspended = false; m.enabled = false; m.read.mockResolvedValue({ found: true, limitStop: stop }); m.move.mockResolvedValue({ ok: true, toId: 'other' }); m.auto.mockResolvedValue(null) })
describe('501 live limit stops', () => {
  it.each(['Opus', 'opus', 'claude-opus-5-5', 'claude-opus-5-5[1m]'])('569: offers no Opus recovery for an Opus stop (%s)', model => {
    observeLimitStops(snap([{ ...stopped(), transcript: { ...stopped().transcript, limitStop: { ...stop, model } } }]))
    expect(m.toast.mock.calls.flatMap(c => c[0].actions ?? []).map(a => a.label)).not.toContain('Switch to Opus')
  })

  it('569: the observed session model wins over stale limit/launch metadata', () => {
    observeLimitStops(snap([{ ...stopped(), transcript: { ...stopped().transcript, observedModel: 'claude-opus-5-5[1m]' } }]))
    expect(m.toast.mock.calls.flatMap(c => c[0].actions ?? []).map(a => a.label)).not.toContain('Switch to Opus')
  })
  it('569: stale Opus recovery refuses without releasing the pane or its inbox', async () => {
    m.read.mockResolvedValue({ found: true, observedModel: 'claude-opus-5-5', limitStop: stop })
    expect(await recoverLimitStop(click(), '', sender())).toMatchObject({ ok: false, reason: expect.stringContaining('already uses Opus') })
    expect(m.move).not.toHaveBeenCalled()
    expect(m.restore).not.toHaveBeenCalled()
  })

  it('a new stop has a new incident identity so the 24-hour toast deduper cannot hide it', () => {
    observeLimitStops(snap([stopped()]))
    observeLimitStops(snap([{ ...pane, transcript: null }]))
    observeLimitStops(snap([{ ...stopped(), transcript: { ...stopped().transcript, limitStop: { ...stop, at: 2000 } } }]))
    const notices = records().map(t => t.agentNotice.incidentId)
    expect(notices).toHaveLength(2)
    expect(notices[1]).not.toBe(notices[0])
  })
  it('refreshes stale PTY action targets for the same stop without resolving its row', () => {
    observeLimitStops(snap([stopped()]))
    observeLimitStops(snap([{ ...stopped(), sessionId: 'resumed' }]))
    expect(records()).toHaveLength(2)
    expect(records()[1].actions[0].action).toContain('resumed')
    expect(m.resolve).not.toHaveBeenCalled()
  })
  it('keeps recovery after a missing PTY (555: the pane record is capacity, sent once; its account notice retries)', () => {
    m.toast.mockReturnValueOnce(undefined)
    observeLimitStops(snap([stopped()])); observeLimitStops(snap([stopped()]))
    expect(records()).toHaveLength(1)
    observeLimitStops(snap([]))
    expect(m.resolve).not.toHaveBeenCalled()
    m.exists = false; observeLimitStops(snap([]))
    expect(m.resolve).toHaveBeenCalledWith('p', 'limit-stop:p:1000')
  })
  it('recovers a suspended shell with deferred resume while still protecting a human draft', async () => {
    m.suspended = true
    expect(await recoverLimitStop(click(), '', sender())).toEqual({ ok: true })
    m.draft = true
    expect((await recoverLimitStop(click(), '', sender())).ok).toBe(false)
    expect(m.move).toHaveBeenCalledTimes(1)
  })
  it('plans reads for idle panes with no queued handoff and reports Health since the provider error', () => {
    expect(enrichmentPlan(snap([pane])).transcript).toContain('s')
    expect(stuckStates(snap([stopped()]))).toEqual([expect.objectContaining({ code: 'usage-limit-stop', since: 1000, title: 'ToneHill lead: Fable limit reached' })])
    expect(enrichmentPlan(snap([{ ...pane, suspended: true }])).transcript).toContain('s')
    expect(stuckStates(snap([{ ...stopped(), suspended: true }]))[0].code).toBe('usage-limit-stop')
  })
  it('records one capacity incident per stop (555: never an ask), offers real alternatives, never auto-switches when off, clears on recovery', () => {
    observeLimitStops(snap([stopped()])); observeLimitStops(snap([stopped()]))
    expect(records()).toHaveLength(1)
    expect(records()[0].actions.map((a: { label: string }) => a.label)).toEqual(['Switch to Opus', 'Use Other account', 'Reopen as Codex', 'Dismiss'])
    expect(records()[0].agentNotice.needsYou).toMatchObject({ nonAsk: 'status' })
    expect(records()[0].attentionClass).toBe('capacity')
    expect(m.auto).not.toHaveBeenCalled(); expect(m.move).not.toHaveBeenCalled()
    observeLimitStops(snap([{ ...pane, transcript: null }]))
    expect(m.resolve).toHaveBeenCalledWith('p', 'limit-stop:p:1000')
  })
  it('the human click moves the same pane and restores its queued receipts', async () => {
    expect(await recoverLimitStop(click(), '', sender())).toEqual({ ok: true })
    // 644 r2: the recovery holds the inbox itself, so the move takes no second hold.
    // 724b r3: the human's click, so the relaunch waits at his tier.
    expect(m.move).toHaveBeenCalledWith({ paneId: 'p', callerHoldsInbox: true, human: true, model: 'opus' })
    expect(m.restore).toHaveBeenCalledWith('s')
  })
  it('refuses stale evidence, human drafts and non-window callers without moving', async () => {
    expect((await recoverLimitStop(click(), '', {})).ok).toBe(false)
    m.draft = true
    expect((await recoverLimitStop(click(), '', sender())).ok).toBe(false)
    m.draft = false; m.read.mockResolvedValue({ found: true })
    expect((await recoverLimitStop(click(), '', sender())).ok).toBe(false)
    expect(m.move).not.toHaveBeenCalled()
  })
  it('a refused switch retains its waiting messages and returns its reason', async () => {
    m.move.mockResolvedValue({ ok: false, error: 'Account unavailable' })
    expect(await recoverLimitStop(click('account:other'), '', sender())).toEqual({ ok: false, reason: 'Account unavailable' })
    expect(m.restore).toHaveBeenCalledWith('s')
  })
  it('reopens as Codex with the prior conversation before restoring queued messages', async () => {
    m.reopen.mockReturnValue({ ok: true, sessionId: 'new-codex' })
    expect(await recoverLimitStop(click('codex'), '', sender())).toEqual({ ok: true })
    expect(m.release).toHaveBeenCalledWith('s')
    expect(m.reopen).toHaveBeenCalledWith('t', 'p', 'codex')
    expect(m.queue).toHaveBeenCalledWith('new-codex', expect.stringContaining('/work/transcript.jsonl'), { source: 'limit-recovery' })
    expect(m.restore).toHaveBeenCalledWith('new-codex', true)
  })
  it('a new turn during cross-provider preparation refuses before releasing anything', async () => {
    m.read.mockResolvedValueOnce({ found: true, limitStop: stop }).mockResolvedValueOnce({ found: true })
    expect((await recoverLimitStop(click('codex'), '', sender())).ok).toBe(false)
    expect(m.release).not.toHaveBeenCalled()
    expect(m.restore).toHaveBeenCalledWith('s')
  })
})
