import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { AccountProfile, AccountSwitchResult, PendingMove } from '../../../shared/accounts'
import { MoveWhenIdleController, MOVE_WHEN_IDLE_TIMEOUT_MS, MOVED_NOTICE_MAX, armedKinds, movedNoticeText, type WhenIdleDeps, type WhenIdleNotice, type WhenIdlePane } from './move-when-idle'
import { CACHE_NOTICE } from './switch'

// The pure controller over a fake app: an always-busy coordinator (the
// founder's Orchestrator) is queued and moved the first time it is idle with
// an untouched composer, then told what happened.

const A: AccountProfile = { id: 'default', label: 'Default' } as AccountProfile
const B: AccountProfile = { id: 'max2', label: 'MAX2' } as AccountProfile

interface World {
  now: number
  state: AgentPaneState
  draft: boolean
  subagents: boolean
  gone: boolean
  dormant: boolean
  targetProblem: string | null
  /** Week left on the target (null = unknown), for the < 10 % gate. */
  headroom: number | null
  /** 263: the fresh D30 check at the boundary; undefined = it could not be read. */
  armed: string[] | undefined
  moveResult: () => AccountSwitchResult
  moves: Array<{ paneId: string; toId: string; by: string; confirm?: number }>
  notices: WhenIdleNotice[]
  agentNotices: Array<{ paneId: string; sessionId?: string; text: string }>
  published: PendingMove[][]
  log: string[]
}

function world(over: Partial<World> = {}): { w: World; deps: WhenIdleDeps } {
  const w: World = {
    now: 1_800_000_000_000, state: 'working', draft: false, subagents: false, gone: false, dormant: false, targetProblem: null, headroom: null, armed: [],
    moveResult: () => ({ ok: true, paneId: 'p1', sessionId: 'pty-2', from: 'Default', to: 'MAX2', fromId: 'default', toId: 'max2', copied: 3, notice: CACHE_NOTICE }),
    moves: [], notices: [], agentNotices: [], published: [], log: [], ...over,
  }
  const pane = (): WhenIdlePane | null => (w.gone ? null : { paneId: 'p1', sessionId: 'pty-1', title: 'Orchestrator', accountProfileId: w.moves.length ? w.moves[w.moves.length - 1].toId : 'default', claudeSessionId: 'conv-1', dormant: w.dormant })
  const deps: WhenIdleDeps = {
    findPane: (ref) => (ref.paneId === 'p1' || ref.sessionId === 'pty-1' ? pane() : null),
    resolveAccount: (r) => [A, B].find((p) => p.id === r || p.label === r) ?? null,
    targetProblem: () => w.targetProblem,
    headroom: () => (w.headroom === null ? null : { weekLeftPercent: w.headroom, fiveHourLeftPercent: null, resetsAt: null, stale: false, observedAt: w.now }),
    snapshot: async () => ({ state: w.state, draft: w.draft, subagentsRunning: w.subagents, armed: w.armed }),
    move: async (p, toId, by, confirm) => { w.moves.push({ paneId: p.paneId, toId, by, ...(confirm !== undefined ? { confirm } : {}) }); return w.moveResult() },
    notifyAgent: (paneId, sessionId, text) => { w.agentNotices.push({ paneId, sessionId, text }) },
    notify: (n) => { w.notices.push(n) },
    publish: (pending) => { w.published.push(pending) },
    now: () => w.now,
    log: (line) => { w.log.push(line) },
  }
  return { w, deps }
}

beforeEach(() => { vi.useRealTimers() })

describe('queue', () => {
  it('a working agent is queued, not moved; the chip facts say what it waits on', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    const r = await ctl.queue({ paneId: 'p1', account: 'MAX2', requestedBy: 'human' })
    expect(r.ok && r.queued).toBe(true)
    expect(w.moves).toEqual([])
    const [m] = ctl.list()
    expect(m).toMatchObject({ paneId: 'p1', toId: 'max2', toLabel: 'MAX2', requestedBy: 'human', status: 'pending', expiresAt: w.now + MOVE_WHEN_IDLE_TIMEOUT_MS })
    expect(m.waitingOn).toMatch(/the agent is working/)
  })

  it('263: an agent already idle moves at once (when-idle is never slower than now) and NOTHING is typed into it', async () => {
    const { w, deps } = world({ state: 'idle' })
    const ctl = new MoveWhenIdleController(deps)
    const r = await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(r.ok && !r.queued && r.moved.to).toBe('MAX2')
    expect(w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'human' }])
    expect(ctl.list()).toEqual([])
    expect(w.notices).toEqual([expect.objectContaining({ kind: 'moved', armed: [], told: false })])
    // A typed line would start a turn that re-reads the whole conversation uncached on the new account.
    expect(w.agentNotices).toEqual([])
  })

  it('263: an agent with an armed Monitor is told in exactly one short line naming what to re-arm', async () => {
    const { w, deps } = world({ state: 'monitoring', armed: ['Monitor b7x2 started 12:04 not stopped: CI watcher', 'ScheduleWakeup due 12:30 (in 20 min)'] })
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(w.agentNotices).toHaveLength(1)
    expect(w.agentNotices[0]).toMatchObject({ paneId: 'p1', sessionId: 'pty-2' })
    expect(w.agentNotices[0].text.length).toBeLessThanOrEqual(MOVED_NOTICE_MAX)
    expect(w.agentNotices[0].text).toBe('[Workspace] account-move: resumed on "MAX2". The restart stopped your Monitor, ScheduleWakeup; re-arm what you still need.')
    expect(w.notices).toEqual([expect.objectContaining({ kind: 'moved', told: true, armed: w.armed })])
  })

  it('263: monitoring whose fresh check could not be read still counts as armed (the state itself is D30 evidence)', async () => {
    const { w, deps } = world({ state: 'monitoring', armed: undefined })
    await new MoveWhenIdleController(deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(w.agentNotices.map((n) => n.text)).toEqual(['[Workspace] account-move: resumed on "MAX2". The restart stopped your background work; re-arm what you still need.'])
  })

  it('263 (verdict P1-1): a stale `monitoring` state with a fresh check showing nothing armed is NOT typed to', async () => {
    const { w, deps } = world({ state: 'monitoring', armed: [] })
    await new MoveWhenIdleController(deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(w.moves).toHaveLength(1)
    expect(w.agentNotices).toEqual([])
  })

  it('263: the human may ask for the agent to be told anyway; an idle agent then gets one line', async () => {
    const { w, deps } = world({ state: 'idle' })
    await new MoveWhenIdleController(deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', notifyAgent: true })
    expect(w.agentNotices.map((n) => n.text)).toEqual(['[Workspace] account-move: resumed on "MAX2". Conversation intact; nothing to re-arm.'])
  })

  it('leaves a moved login-stopped pane untouched even with armed work and notifyAgent selected', async () => {
    const { w, deps } = world({ state: 'idle', armed: ['Monitor'] })
    const success = w.moveResult()
    if (!success.ok) throw new Error('expected a successful move')
    w.moveResult = () => ({ ...success, loginStopped: true })
    await new MoveWhenIdleController(deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', notifyAgent: true })
    expect(w.agentNotices).toEqual([])
    expect(w.notices).toEqual([expect.objectContaining({ kind: 'moved', told: false })])
  })

  it('refuses the same account, an unknown account, a missing pane, a bad target and a pane without a conversation', async () => {
    const { deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    expect(await ctl.queue({ paneId: 'p1', account: 'Default', requestedBy: 'human' })).toMatchObject({ ok: false, error: /already runs on "Default"/ })
    expect(await ctl.queue({ paneId: 'p1', account: 'nope', requestedBy: 'human' })).toMatchObject({ ok: false, error: /unknown account/ })
    expect(await ctl.queue({ paneId: 'p9', account: 'max2', requestedBy: 'human' })).toMatchObject({ ok: false, error: /pane not found/ })
    expect(await ctl.queue({ paneId: 'p1', requestedBy: 'human' })).toMatchObject({ ok: false, error: /`account`/ })
    const bad = world({ targetProblem: 'MAX2 is not signed in' })
    expect(await new MoveWhenIdleController(bad.deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })).toMatchObject({ ok: false, error: /not queued: MAX2 is not signed in/ })
    expect(ctl.list()).toEqual([])
  })

  it('158: a target with fewer than 10 % of its week left is not queued without the human\'s confirmation of that number; the confirmation rides with the move', async () => {
    const { w, deps } = world({ headroom: 3, state: 'idle' })
    const ctl = new MoveWhenIdleController(deps)
    const refused = await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(refused).toMatchObject({ ok: false, lowQuota: { percentLeft: 3 }, error: /not queued: "MAX2" has only 3 % of its week left/ })
    expect(ctl.list()).toEqual([])
    expect(w.moves).toEqual([])
    const ok = await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', confirmLowQuota: 3 })
    expect(ok.ok).toBe(true)
    expect(w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'human', confirm: 3 }])
    // Unknown quota does not gate.
    const unknown = world({ headroom: null, state: 'idle' })
    expect((await new MoveWhenIdleController(unknown.deps).queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })).ok).toBe(true)
  })

  it('dedupe: the same Claude account on another directory is not queued', async () => {
    const { deps } = world({ state: 'idle' })
    const ctl = new MoveWhenIdleController({ ...deps, sameAccount: () => true })
    expect(await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })).toMatchObject({ ok: false, error: /same Claude account/ })
    expect(ctl.list()).toEqual([])
  })

  it('a second request for the pane replaces the first (later target wins), never two entries', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    w.now += 1000
    await ctl.queue({ paneId: 'p1', account: 'MAX2', requestedBy: 'human', timeoutHours: 1 })
    expect(ctl.list()).toHaveLength(1)
    expect(ctl.list()[0].expiresAt).toBe(w.now + 3_600_000)
  })
})

describe('the idle boundary', () => {
  it('moves once the agent is idle with no draft and no subagent; monitoring counts as idle; a draft or subagent waits', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    await ctl.tick()
    expect(w.moves).toEqual([])
    w.state = 'idle'; w.draft = true
    await ctl.tick()
    expect(w.moves).toEqual([])
    expect(ctl.get('p1')?.waitingOn).toBe('unsent typed text')
    w.draft = false; w.subagents = true
    await ctl.tick()
    expect(w.moves).toEqual([])
    expect(ctl.get('p1')?.waitingOn).toMatch(/subagent/)
    w.subagents = false; w.state = 'monitoring'
    await ctl.tick()
    expect(w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'human' }])
    expect(ctl.list()).toEqual([])
    expect(w.notices[0]).toMatchObject({ kind: 'moved', toLabel: 'MAX2' })
  })

  it('193: a pane that never started a conversation moves silently — no toast, nothing typed into its fresh agent', async () => {
    const { w, deps } = world({ state: 'idle', moveResult: () => ({ ok: true, paneId: 'p1', sessionId: 'pty-2', from: 'Default', to: 'MAX2', fromId: 'default', toId: 'max2', copied: 0, notice: 'fresh', neverStarted: true }) })
    const ctl = new MoveWhenIdleController(deps)
    const r = await ctl.queue({ paneId: 'p1', account: 'MAX2', requestedBy: 'human' })
    expect(r.ok).toBe(true)
    expect(w.moves).toHaveLength(1)
    expect(w.notices).toEqual([])
    expect(w.agentNotices).toEqual([])
    expect(ctl.list()).toEqual([])
  })

  it('blocked, starting and awaiting: only awaiting (at its prompt) is a boundary', async () => {
    for (const [state, moved] of [['blocked', false], ['starting', false], ['awaiting', true]] as const) {
      const { w, deps } = world({ state })
      const ctl = new MoveWhenIdleController(deps)
      await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
      expect(w.moves.length > 0).toBe(moved)
    }
  })

  it('never moves twice: a tick during the move and a queue during the move both see it running', async () => {
    let release!: () => void
    const { w, deps } = world({ state: 'idle' })
    const slow = new Promise<void>((r) => { release = r })
    const original = deps.move
    deps.move = async (p, toId, by) => { await slow; return original(p, toId, by) }
    const ctl = new MoveWhenIdleController(deps)
    const first = ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    await new Promise((r) => setTimeout(r, 5))
    const tickWhileMoving = ctl.tick()
    const again = ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    release()
    await Promise.all([first, tickWhileMoving, again])
    expect(w.moves).toHaveLength(1)
  })

  it('M2: once the move is running the record reads `moving`, Cancel (and a repeat request, and drop) are too late, and the move completes once', async () => {
    let release!: () => void
    const { w, deps } = world({ state: 'idle' })
    const slow = new Promise<void>((r) => { release = r })
    const original = deps.move
    deps.move = async (p, toId, by) => { await slow; return original(p, toId, by) }
    const ctl = new MoveWhenIdleController(deps)
    const first = ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    await new Promise((r) => setTimeout(r, 5))
    expect(ctl.get('p1')?.status).toBe('moving')
    expect(w.published.at(-1)?.[0]?.status).toBe('moving')
    expect(ctl.cancel('p1')).toBe('too-late')
    expect(ctl.drop('p1', 'x')).toBe(false)
    expect(await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })).toMatchObject({ ok: false, error: /running now/ })
    expect(ctl.get('p1')?.status).toBe('moving')
    release()
    await first
    expect(w.moves).toHaveLength(1)
    expect(ctl.list()).toEqual([])
    expect(w.notices.map((n) => n.kind)).toEqual(['moved'])
  })

  it("a refusal from the move's own last-moment check waits for the next boundary; a permanent one drops the request with a notice", async () => {
    const { w, deps } = world({ state: 'idle', moveResult: () => ({ ok: false, code: 'draft', error: 'not moved: someone typed a message in this pane that has not been sent', draft: true }) })
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(ctl.get('p1')?.waitingOn).toBe('unsent typed text')
    w.moveResult = () => ({ ok: false, code: 'refused', error: 'not moved: its transcript could not be found on disk' })
    await ctl.tick()
    expect(ctl.list()).toEqual([])
    expect(w.notices.at(-1)).toMatchObject({ kind: 'dropped', reason: /transcript could not be found/ })
  })

  it('a dormant pane (archived, failed) moves at once without a snapshot', async () => {
    const { w, deps } = world({ dormant: true, state: 'gone' })
    const ctl = new MoveWhenIdleController(deps)
    const r = await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(r.ok && !r.queued).toBe(true)
    expect(w.moves).toHaveLength(1)
    expect(w.agentNotices).toEqual([])
  })
})

describe('timeout, cancel, drop', () => {
  it('times out after the request window with an expired notice that says what it waited on', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', timeoutHours: 2 })
    w.now += 2 * 3_600_000 - 1
    await ctl.tick()
    expect(ctl.list()).toHaveLength(1)
    w.now += 1
    await ctl.tick()
    expect(ctl.list()).toEqual([])
    expect(w.notices.at(-1)).toMatchObject({ kind: 'expired', toLabel: 'MAX2', waitingOn: expect.stringMatching(/working/) })
    expect(w.moves).toEqual([])
  })

  it('timeoutHours is capped at 48 and ignored when not positive', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', timeoutHours: 1000 })
    expect(ctl.get('p1')?.expiresAt).toBe(w.now + 48 * 3_600_000)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', timeoutHours: -3 })
    expect(ctl.get('p1')?.expiresAt).toBe(w.now + MOVE_WHEN_IDLE_TIMEOUT_MS)
  })

  it('cancel withdraws it (chip), publishes, and a later idle boundary moves nothing', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    expect(ctl.cancel('p1')).toBe('cancelled')
    expect(ctl.cancel('p1')).toBe('none')
    expect(w.published.at(-1)).toEqual([])
    expect(w.notices.at(-1)).toMatchObject({ kind: 'cancelled' })
    w.state = 'idle'
    await ctl.tick()
    expect(w.moves).toEqual([])
  })

  it('a pane that went away, or that already runs on the target, is dropped', async () => {
    const { w, deps } = world()
    const ctl = new MoveWhenIdleController(deps)
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })
    w.gone = true
    await ctl.tick()
    expect(ctl.list()).toEqual([])
    expect(w.notices.at(-1)).toBeUndefined() // no pane to name: dropped silently
    expect(w.log.at(-1)).toMatch(/dropped: the pane is gone/)
  })

  it('an agent request waits for confirmation: nothing runs until confirm(); drop() ends it with a reason', async () => {
    const { w, deps } = world({ state: 'idle' })
    const ctl = new MoveWhenIdleController(deps)
    const r = await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'agent', awaitConfirm: true, cardId: 'card-1' })
    expect(r.ok && r.queued && r.pending.status).toBe('awaiting-confirm')
    await ctl.tick()
    expect(w.moves).toEqual([])
    expect(ctl.drop('p1', 'the founder declined the move')).toBe(true)
    expect(w.notices.at(-1)).toMatchObject({ kind: 'dropped', reason: /declined/ })
    await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'agent', awaitConfirm: true, cardId: 'card-2' })
    expect(await ctl.confirm('p1')).toBe(true)
    expect(w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'agent' }])
    // 263: its own request, idle, nothing armed: no line (the [judge] reply already told it).
    expect(w.agentNotices).toEqual([])
  })
})

describe('movedNoticeText (263)', () => {
  it('is one line of at most 200 chars naming each kind of armed work once', () => {
    const text = movedNoticeText({ toLabel: 'MAX2', armed: ['/loop mode since 11:00', 'background task: npm run dev', 'CronCreate job c1 (*/5 * * * *) not deleted', 'Monitor a started 1 not stopped', 'Monitor b started 2 not stopped'] })
    expect(text).toBe('[Workspace] account-move: resumed on "MAX2". The restart stopped your Monitor, /loop, CronCreate, background task; re-arm what you still need.')
    expect(text).not.toContain('\n')
  })
  it('stays within 200 chars for a very long account label and keeps the instruction', () => {
    const text = movedNoticeText({ toLabel: 'x'.repeat(400), armed: ['Monitor a started 1 not stopped', 'ScheduleWakeup due 1', 'woken periodically: 3 wakeups', 'CronCreate (x)', 'background tasks: a; b'] })
    expect(text.length).toBeLessThanOrEqual(MOVED_NOTICE_MAX)
    expect(text).toMatch(/re-arm what you still need\.$/)
  })
  it('armedKinds reads the agent-monitoring evidence strings', () => {
    expect(armedKinds(['woken periodically: 2 wakeups ~5 min apart'])).toEqual(['/loop'])
    expect(armedKinds(['something new'])).toEqual(['background work'])
    expect(armedKinds([])).toEqual([])
  })
})

it('468 carries the observed model through the idle boundary, without interrupting a turn or draft', async () => {
  const { w, deps } = world()
  const move = vi.spyOn(deps, 'move')
  const ctl = new MoveWhenIdleController(deps)
  await ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human', model: 'claude-opus-4-6' })
  expect(move).not.toHaveBeenCalled()
  w.state = 'idle'; w.draft = true
  await ctl.tick(); expect(move).not.toHaveBeenCalled()
  w.draft = false; w.subagents = true
  await ctl.tick(); expect(move).not.toHaveBeenCalled()
  w.subagents = false
  await ctl.tick()
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'p1' }), 'max2', 'human', undefined, 'claude-opus-4-6')
})

describe('669 · restore after a restart', () => {
  const saved = (over: Partial<PendingMove> = {}): PendingMove => ({ paneId: 'p1', toId: 'max2', toLabel: 'MAX2', requestedAt: 1_800_000_000_000 - 60_000, expiresAt: 1_800_000_000_000 + MOVE_WHEN_IDLE_TIMEOUT_MS, requestedBy: 'human', status: 'pending', ...over })

  it('every change is saved; a restored move keeps its target, deadline and asker, loses its batch, and runs once when idle', async () => {
    const { w, deps } = world({ state: 'working' })
    const saves: PendingMove[][] = []
    const ctl = new MoveWhenIdleController({ ...deps, save: (l) => { saves.push(l) } })
    const back = ctl.restore([saved({ batchId: 'move-all:1', waitingOn: 'its turn is running' })])
    expect(back).toEqual([saved()])
    expect(saves.at(-1)).toEqual([saved()])
    await ctl.tick()
    expect(w.moves).toEqual([])
    w.state = 'idle'
    await ctl.tick()
    await ctl.tick()
    expect(w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'human' }])
    expect(saves.at(-1)).toEqual([])
  })

  it('a move the quit cut mid-run: gone quietly when the pane already runs on the target, run again when it does not', async () => {
    const done = world({ state: 'idle' })
    done.w.moves.push({ paneId: 'p1', toId: 'max2', by: 'human' }) // the pane relaunched on max2 before the quit
    const ctl = new MoveWhenIdleController(done.deps)
    ctl.restore([saved({ status: 'moving' })])
    expect(ctl.get('p1')?.status).toBe('pending')
    await ctl.tick()
    expect(ctl.list()).toEqual([])
    expect(done.w.notices).toEqual([])
    expect(done.w.moves).toHaveLength(1)
    const cut = world({ state: 'idle' })
    const again = new MoveWhenIdleController(cut.deps)
    again.restore([saved({ status: 'moving' })])
    await again.tick()
    expect(cut.w.moves).toEqual([{ paneId: 'p1', toId: 'max2', by: 'human' }])
  })

  it('a torn or hand-edited row never arms a move; a pane with a newer request keeps it; a closed controller saves nothing', async () => {
    const { deps } = world()
    const saves: PendingMove[][] = []
    const ctl = new MoveWhenIdleController({ ...deps, save: (l) => { saves.push(l) } })
    expect(ctl.restore([null, 42, { paneId: 'p1' }, saved({ status: 'awaiting-confirm' }), saved({ requestedBy: 'root' as never })])).toEqual([])
    await ctl.queue({ paneId: 'p1', account: 'MAX2', requestedBy: 'human' })
    expect(ctl.restore([saved({ toId: 'default', toLabel: 'Default' })])).toEqual([])
    expect(ctl.get('p1')?.toId).toBe('max2')
    const before = saves.length
    ctl.close()
    expect(ctl.restore([saved()])).toEqual([])
    expect(ctl.cancel('p1')).toBe('none')
    expect(saves.length).toBe(before)
  })
})
