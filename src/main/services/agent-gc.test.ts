import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetPlans,
  computeWaits,
  DEFAULT_PRUNE_OLDER_THAN_MS,
  evaluatePane,
  executePrune,
  OPEN_INTERACTION_HORIZON_MS,
  UNSTAGED_SHARED_SUSPEND_HOLD_MS,
  parseOlderThan,
  PRUNE_PLAN_TTL_MS,
  recordPlan,
  selectPruneCandidates,
  setGcSnapshotSource,
  waitingOn,
  waitingOnFrom,
  laneDebtOf,
  type GcHost,
  type GcLane,
  type GcInteraction,
  type GcPane,
  type GcRun,
  type GcSnapshot,
  type PruneOptions,
} from './agent-gc'

const H = 3_600_000
const NOW = 100 * H

function pane(id: string, over: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id,
    projectId: 'proj', group: 'Backend', state: 'idle', suspended: false, visible: false, pinned: false,
    conversationId: `c-${id}`, lastAgentOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - 4 * H, lastOutputAt: NOW - 3 * H,
    ...over,
  }
}

function snap(over: Partial<GcSnapshot> = {}): GcSnapshot {
  return { now: NOW, panes: [], runs: [], interactions: [], assignments: [], isResumable: () => true, ...over }
}

function interaction(id: string, from: string, to: string, over: Partial<GcInteraction> = {}): GcInteraction {
  return { id, at: NOW - 3.5 * H, updatedAt: NOW - 3.5 * H, kind: 'delegation', status: 'delivered', source: { paneId: from, title: from }, target: { paneId: to, title: to }, ...over }
}

function run(id: string, over: Partial<GcRun> = {}): GcRun {
  return { runId: id, graph: 'g', active: false, outcome: 'completed', nodes: [], ...over }
}

const SUSPEND: PruneOptions = { action: 'suspend', olderThanMs: 2 * H }
const codes = (s: GcSnapshot, id: string, opts = SUSPEND) => evaluatePane(s, s.panes.find((p) => p.paneId === id)!, opts).exclusions.map((e) => e.code)

function lane(over: Partial<GcLane> = {}): GcLane {
  return { id: '180/fleet-continuity', state: 'reviewing', ownerPaneId: 'a', reviewerPaneId: 'b', integratorPaneId: 'c', leadPaneId: 'd', ...over }
}

describe('lanes: whose move is it', () => {
  it.each([
    ['assigned', 'a'], ['working', 'a'], ['failed', 'a'],
    ['delivered', 'b'], ['reviewing', 'b'],
    ['passed', 'c'], ['staged', 'c'],
    ['escalated', 'd'],
  ] as const)('%s waits on %s', (state, paneId) => {
    expect(laneDebtOf(lane({ state }))).toMatchObject({ paneId })
  })

  it('a closed lane waits on nobody', () => {
    for (const state of ['shipped', 'dropped'] as const) expect(laneDebtOf(lane({ state }))).toBeNull()
  })

  it('a lane with no integrator or no lead holds nobody open in those states', () => {
    expect(laneDebtOf(lane({ state: 'passed', integratorPaneId: null }))).toBeNull()
    expect(laneDebtOf(lane({ state: 'escalated', leadPaneId: null }))).toBeNull()
  })

  it('holds open ONLY the pane the lane is waiting on — the others are free to sleep', () => {
    // The reviewer owes three rulings; the owner and the integrator are waiting
    // on her and owe nobody. Suspension is resumable and role addressing reaches
    // them whatever their session id becomes, so they are fair game.
    const s = snap({ panes: [pane('a'), pane('b'), pane('c')], lanes: [lane({ state: 'reviewing' })] })
    expect(codes(s, 'b')).toContain('open-lane')
    expect(codes(s, 'a')).not.toContain('open-lane')
    expect(codes(s, 'c')).not.toContain('open-lane')
    expect(evaluatePane(s, s.panes[1], SUSPEND).exclusions.find((e) => e.code === 'open-lane')?.detail)
      .toBe('owes the next move on lane 180/fleet-continuity as reviewer (reviewing)')
  })

  it('fails closed when the lane store is unreadable', () => {
    expect(codes(snap({ panes: [pane('a')], lanesUnavailable: true }), 'a')).toContain('lanes-unavailable')
  })

  it('a caller that gathered no lanes is unaffected — absent is not "none"', () => {
    // Older callers pass no `lanes`; they lose nothing they had, and the other
    // exclusions still apply.
    expect(codes(snap({ panes: [pane('a')] }), 'a')).toEqual([])
  })
})

describe('unstaged work', () => {
  it('holds a pane with uncommitted changes in its tree', () => {
    const s = snap({ panes: [pane('a')], hasUnstagedWork: () => true })
    expect(codes(s, 'a')).toEqual(['unstaged-work'])
  })

  it('is asked LAST — never for a pane something cheaper already excluded', () => {
    const asked: string[] = []
    const s = snap({ panes: [pane('a', { visible: true })], hasUnstagedWork: (p) => { asked.push(p.paneId); return true } })
    expect(codes(s, 'a')).toEqual(['visible'])
    expect(asked).toEqual([])
  })

  it('a clean tree, or a caller that cannot answer, excludes nothing', () => {
    expect(codes(snap({ panes: [pane('a')], hasUnstagedWork: () => false }), 'a')).toEqual([])
    expect(codes(snap({ panes: [pane('a')] }), 'a')).toEqual([])
  })

  // 191: one dirty repo shared by 244 panes held every one of them — the
  // budget sweep found 0 candidates at live=60/60 with panes idle for days.
  describe('a SHARED dirty tree is bounded for suspension', () => {
    const idleFor = (ms: number) => pane('a', { lastAgentOutputAt: NOW - ms, lastHumanInputAt: NOW - ms, lastOutputAt: NOW - ms })
    const shared = (p: GcPane, sharers = 244) => snap({ panes: [p], hasUnstagedWork: () => true, unstagedWorkSharers: () => sharers })
    const ANY_IDLE = { action: 'suspend' as const, olderThanMs: 0 }

    it('stops holding a pane idle past the hold', () => {
      expect(codes(shared(idleFor(UNSTAGED_SHARED_SUSPEND_HOLD_MS + 1)), 'a', ANY_IDLE)).toEqual([])
      expect(codes(shared(idleFor(8 * 24 * H)), 'a', ANY_IDLE)).toEqual([])
    })

    it('still holds a pane that was active inside the hold — it may be mid-edit', () => {
      expect(codes(shared(idleFor(UNSTAGED_SHARED_SUSPEND_HOLD_MS - 60_000)), 'a', ANY_IDLE)).toEqual(['unstaged-work'])
    })

    it('a pane alone on its tree keeps the unbounded rule: that dirt is its own', () => {
      expect(codes(shared(idleFor(8 * 24 * H), 1), 'a', ANY_IDLE)).toEqual(['unstaged-work'])
      expect(codes(snap({ panes: [idleFor(8 * 24 * H)], hasUnstagedWork: () => true }), 'a', ANY_IDLE)).toEqual(['unstaged-work'])
    })

    it('CLOSE keeps the unbounded rule: a successor would inherit the tree', () => {
      expect(codes(shared(idleFor(8 * 24 * H)), 'a', { action: 'close', olderThanMs: 0 })).toEqual(['unstaged-work'])
    })
  })
})

describe('candidate selection', () => {
  it('proposes an old idle resumable pane with no open work, with reasons', () => {
    const s = snap({ panes: [pane('a')] })
    const p = selectPruneCandidates(s, SUSPEND)
    expect(p.candidates.map((c) => c.paneId)).toEqual(['a'])
    expect(p.candidates[0].category).toBe('no-run')
    expect(p.candidates[0].reasons).toEqual(['idle 3h', 'no graph run', 'no open work, handoff or obligation'])
    expect(p.summary).toBe('Suspend 1 idle agent: 0 from finished runs, 1 with no graph run (0 excluded)')
  })

  it.each([
    ['caller', { sessionId: 's-self' }, { callerSessionId: 's-self' }],
    ['pinned', { pinned: true }, {}],
    ['visible', { visible: true }, {}],
    ['human-input', { lastHumanInputAt: NOW - 2.5 * H }, {}],
    ['recent-activity', { lastAgentOutputAt: NOW - 30 * 60_000, lastOutputAt: NOW - 30 * 60_000 }, {}],
    ['already-suspended', { suspended: true }, {}],
  ] as const)('excludes %s', (code, over, opts) => {
    const s = snap({ panes: [pane('a', over)] })
    expect(codes(s, 'a', { ...SUSPEND, ...opts })).toContain(code)
  })

  it.each(['working', 'blocked', 'awaiting', 'starting', 'hung'] as const)('excludes a %s agent', (state) => {
    expect(codes(snap({ panes: [pane('a', { state })] }), 'a')).toContain('live-state')
  })

  it('treats typing since the last agent output as a possible draft even when old', () => {
    const s = snap({ panes: [pane('a', { lastAgentOutputAt: NOW - 10 * H, lastHumanInputAt: NOW - 9 * H, lastOutputAt: NOW - 9 * H })] })
    expect(codes(s, 'a')).toEqual(['human-input'])
  })

  it('lets close prune a suspended pane that suspend would skip', () => {
    const s = snap({ panes: [pane('a', { suspended: true })] })
    expect(codes(s, 'a', { action: 'close', olderThanMs: 2 * H })).toEqual([])
  })

  it('never prunes a pane that cannot resume, and only asks the disk when nothing else excludes', () => {
    const isResumable = vi.fn(() => false)
    const s = snap({ panes: [pane('a'), pane('b', { visible: true }), pane('c', { conversationId: null })], isResumable })
    expect(codes(s, 'a')).toEqual(['not-resumable'])
    expect(codes(s, 'b')).toEqual(['visible'])
    expect(codes(s, 'c')).toEqual(['not-resumable'])
    expect(isResumable).toHaveBeenCalledTimes(1)
  })

  // 192: a codex that self-updated and exited before its first turn left a
  // bare shell with no conversation. `not-resumable` protected nothing there.
  it('a pane whose agent is gone and that never had a conversation has nothing to lose', () => {
    const neverStarted = vi.fn((p: GcPane) => p.paneId === 'gone')
    const s = snap({ panes: [pane('gone', { kind: 'codex', conversationId: null }), pane('booting', { kind: 'codex', conversationId: null })], neverStarted })
    expect(codes(s, 'gone')).toEqual([])
    expect(evaluatePane(s, s.panes[0], SUSPEND).reasons).toContain('never started a conversation; its agent is gone')
    expect(codes(s, 'booting')).toEqual(['not-resumable'])
    // 193: a recorded id is waived only when the host proves it was never
    // written anywhere (a pre-assigned claude --session-id); otherwise the disk decides.
    const phantom = snap({ panes: [pane('x')], isResumable: () => false, neverStarted: () => true })
    expect(codes(phantom, 'x')).toEqual([])
    const lost = snap({ panes: [pane('x')], isResumable: () => false, neverStarted: () => false })
    expect(codes(lost, 'x')).toEqual(['not-resumable'])
  })

  it('excludes an owner of an active or paused obligation, not a completed one', () => {
    const next = { id: 'o1', ownerPaneId: 'a', kind: 'review', state: 'sent', capability: 'unavailable' }
    for (const state of ['active', 'paused'] as const) {
      expect(codes(snap({ panes: [pane('a')], assignments: [{ id: 'x', state, leadPaneId: 'lead', next }] }), 'a')).toContain('open-obligation')
    }
    expect(codes(snap({ panes: [pane('a')], assignments: [{ id: 'x', state: 'completed', leadPaneId: 'lead', next }] }), 'a')).toEqual([])
  })

  it('fails closed when obligations or interactions cannot be read', () => {
    expect(codes(snap({ panes: [pane('a')], obligationsUnavailable: true }), 'a')).toEqual(['obligations-unavailable'])
    expect(codes(snap({ panes: [pane('a')], interactionsUnavailable: true }), 'a')).toEqual(['interactions-unavailable'])
  })

  it('excludes open graph nodes and proposes nodes of finished runs', () => {
    const n = (state: GcRun['nodes'][number]['state'], undelivered = false) => [{ nodeId: 'n', state, paneId: 'a', undelivered }]
    expect(codes(snap({ panes: [pane('a')], runs: [run('r', { active: true, nodes: n('awaiting-verify') })] }), 'a')).toContain('graph-node-open')
    expect(codes(snap({ panes: [pane('a')], runs: [run('r', { active: true, nodes: n('running', true) })] }), 'a')).toContain('graph-node-open')
    expect(codes(snap({ panes: [pane('a')], runs: [run('r', { active: true, nodes: n('running') })] }), 'a')).toContain('graph-node-open')
    expect(codes(snap({ panes: [pane('a')], runs: [run('r', { active: true, nodes: n('passed') })] }), 'a')).toContain('graph-node-open')
    // 310 (PM brief, reverses the old "left running by a stopped run: recoverable" rule): a run that is no longer live
    // holds no node pane — the archive keeps the conversation, so the pane stays resumable. See agent-gc.leak.310.test.ts.
    expect(codes(snap({ panes: [pane('a')], runs: [run('r', { nodes: n('running') })] }), 'a')).not.toContain('graph-node-open')
    const rereview = run('r', { active: true, nodes: [{ nodeId: 'build', state: 'awaiting-verify', paneId: 'b', undelivered: false }, { nodeId: 'review', state: 'failed', paneId: 'a', undelivered: false, verifies: 'build' }] })
    expect(codes(snap({ panes: [pane('a'), pane('b')], runs: [rereview] }), 'a')).toContain('graph-node-open')
    const done = snap({ panes: [pane('a')], runs: [run('r', { nodes: n('passed') })] })
    const p = selectPruneCandidates(done, SUSPEND)
    expect(p.candidates[0].category).toBe('finished-run')
    expect(p.candidates[0].reasons).toContain('node n of r (completed)')
    expect(p.summary).toContain('1 from finished runs')
  })

  it('matches run nodes by session when the pane id was not recorded', () => {
    const s = snap({ panes: [pane('a')], runs: [run('r', { active: true, nodes: [{ nodeId: 'n', state: 'awaiting-verify', sessionId: 's-a', undelivered: false }] })] })
    expect(codes(s, 'a')).toContain('graph-node-open')
  })

  it('excludes the target of an unanswered delegation or review', () => {
    for (const kind of ['delegation', 'review'] as const) {
      const s = snap({ panes: [pane('lead', { state: 'working' }), pane('w')], interactions: [interaction('i', 'lead', 'w', { kind, updatedAt: NOW - 2.5 * H })] })
      expect(codes(s, 'w')).toContain('unanswered-handoff')
    }
  })

  it('does not treat messages, failed or withdrawn sends, replies or old handoffs as open', () => {
    const base = { panes: [pane('lead', { state: 'working' }), pane('w')] }
    expect(codes(snap({ ...base, interactions: [interaction('i', 'lead', 'w', { kind: 'message' })] }), 'w')).toEqual([])
    expect(codes(snap({ ...base, interactions: [interaction('i', 'lead', 'w', { status: 'failed' })] }), 'w')).toEqual([])
    expect(codes(snap({ ...base, interactions: [interaction('i', 'lead', 'w', { status: 'withdrawn' })] }), 'w')).toEqual([]) // 524
    expect(codes(snap({ ...base, interactions: [interaction('i', 'lead', 'w'), interaction('r', 'w', 'lead', { kind: 'reply', replyTo: 'i' })] }), 'w')).toEqual([])
    const old = NOW - OPEN_INTERACTION_HORIZON_MS - 1
    expect(codes(snap({ ...base, interactions: [interaction('i', 'lead', 'w', { at: old, updatedAt: old })] }), 'w')).toEqual([])
  })
})

describe('waiting on others', () => {
  it('D30: a lead at its prompt with a background until-loop (monitoring) still reads Waiting on / Needs attention', () => {
    const waiting = snap({
      panes: [pane('lead', { state: 'monitoring' }), pane('Sam', { state: 'working' })],
      interactions: [interaction('i1', 'lead', 'Sam')],
    })
    expect(waitingOnFrom(waiting, 'lead')).toMatchObject({ state: 'waiting-on-others', label: 'Waiting on Sam' })
    const done = snap({
      panes: [pane('lead', { state: 'monitoring' }), pane('Sam', { state: 'monitoring', lastAgentOutputAt: NOW - 2.5 * H, lastOutputAt: NOW - 2.5 * H })],
      interactions: [interaction('i1', 'lead', 'Sam')],
    })
    // The target finished its turn and waits on its own loop: finished, not "sent, no reply".
    expect(computeWaits(done).get('lead')).toEqual([expect.objectContaining({ status: 'finished' })])
    expect(waitingOnFrom(done, 'lead')).toMatchObject({ state: 'needs-attention', label: 'Needs attention: Sam finished' })
  })

  it('D30: an unknown pane (starting that never proved ready) is never prunable — fail closed', () => {
    expect(codes(snap({ panes: [pane('u', { state: 'unknown' })] }), 'u')).toContain('live-state')
  })

  it('names the agents a lead delegated to, and excludes it from GC', () => {
    const s = snap({
      panes: [pane('lead'), pane('Sam', { state: 'working' }), pane('Amira', { lastAgentOutputAt: NOW - 5 * H, lastOutputAt: NOW - 5 * H })],
      interactions: [interaction('i1', 'lead', 'Sam'), interaction('i2', 'lead', 'Amira')],
    })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'waiting-on-others', label: 'Waiting on Sam, Amira' })
    expect(codes(s, 'lead')).toEqual(['waiting-on-others'])
  })

  it('reads a coordinator of an active run as waiting, not idle', () => {
    const s = snap({
      panes: [pane('lead'), pane('w', { state: 'working' })],
      runs: [run('r', { active: true, launchedBy: { sessionId: 's-lead' }, nodes: [{ nodeId: 'build', state: 'running', paneId: 'w', undelivered: false }] })],
    })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'waiting-on-others', label: 'Waiting on w' })
    expect(codes(s, 'lead')).toEqual(['coordinator', 'waiting-on-others'])
  })

  it('counts the parent node and the supervisor of an active child run as coordinators', () => {
    const s = snap({
      panes: [pane('parent'), pane('sup'), pane('w', { state: 'working' })],
      runs: [
        run('p', { active: true, nodes: [{ nodeId: 'pn', state: 'running', paneId: 'parent', undelivered: false }] }),
        run('c', { active: true, parentRunId: 'p', parentNodeId: 'pn', supervisorPaneId: 'sup', nodes: [{ nodeId: 'x', state: 'running', paneId: 'w', undelivered: false }] }),
      ],
    })
    const waits = computeWaits(s)
    expect(waits.get('parent')?.some((t) => t.runId === 'c')).toBe(true)
    expect(waits.get('sup')?.map((t) => t.name)).toEqual(['w'])
  })

  it('an active run with nothing spawned yet is still waited on', () => {
    const s = snap({ panes: [pane('lead')], runs: [run('r', { active: true, launchedBy: { paneId: 'lead' }, nodes: [{ nodeId: 'n', state: 'pending', undelivered: false }] })] })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'waiting-on-others', label: 'Waiting on run g' })
  })

  it('reads a lead whose obligation is with someone else as waiting', () => {
    const s = snap({ panes: [pane('lead'), pane('rev')], assignments: [{ id: 'x', state: 'active', leadPaneId: 'lead', next: { id: 'o', ownerPaneId: 'rev', kind: 'review', state: 'sent', capability: 'unavailable' } }] })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'waiting-on-others', label: 'Waiting on rev' })
    expect(codes(s, 'rev')).toContain('open-obligation')
  })

  it('becomes needs-attention when the waited-on agents finished or are gone', () => {
    const s = snap({
      panes: [pane('lead'), pane('Sam', { lastAgentOutputAt: NOW - 2.5 * H, lastOutputAt: NOW - 2.5 * H })],
      interactions: [interaction('i1', 'lead', 'Sam'), interaction('i2', 'lead', 'Gone', { target: { paneId: 'Gone', title: 'Gone' } })],
    })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'needs-attention', label: 'Needs attention: Sam finished; Gone gone' })
    expect(codes(s, 'lead')).toEqual(['needs-attention'])
  })

  it('closes a finished delegation once the sender has taken a turn after it', () => {
    const s = snap({
      panes: [pane('lead', { lastAgentOutputAt: NOW - 2.2 * H, lastOutputAt: NOW - 2.2 * H }), pane('Sam', { lastAgentOutputAt: NOW - 3 * H, lastOutputAt: NOW - 3 * H })],
      interactions: [interaction('i1', 'lead', 'Sam')],
    })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: null, on: [] })
    expect(codes(s, 'Sam')).toEqual([])
  })

  it('reads a suspended delegation target as finished, not working', () => {
    const s = snap({ panes: [pane('lead'), pane('Sam', { suspended: true, lastAgentOutputAt: 0, lastOutputAt: NOW - 3 * H })], interactions: [interaction('i', 'lead', 'Sam')] })
    expect(waitingOnFrom(s, 'lead')).toMatchObject({ state: 'needs-attention', label: 'Needs attention: Sam finished' })
  })

  it('only a sender turn after a suspended target was suspended closes the wait', () => {
    const sam = pane('Sam', { suspended: true, lastAgentOutputAt: 0, lastOutputAt: NOW - 2.5 * H })
    const before = snap({ panes: [pane('lead', { lastAgentOutputAt: NOW - 3 * H }), sam], interactions: [interaction('i', 'lead', 'Sam')] })
    expect(waitingOnFrom(before, 'lead').on).toHaveLength(1)
    const after = snap({ panes: [pane('lead', { lastAgentOutputAt: NOW - 2.2 * H, lastOutputAt: NOW - 2.2 * H }), sam], interactions: [interaction('i', 'lead', 'Sam')] })
    expect(waitingOnFrom(after, 'lead').on).toHaveLength(0)
  })

  it('keeps a working pane in its own state but still reports what it waits on', () => {
    const s = snap({ panes: [pane('lead', { state: 'working' }), pane('Sam', { state: 'working' })], interactions: [interaction('i', 'lead', 'Sam')] })
    const w = waitingOnFrom(s, 'lead')
    expect(w.state).toBeNull()
    expect(w.on).toHaveLength(1)
  })

  it('waitingOn(paneId) reads the installed live source', async () => {
    setGcSnapshotSource(undefined)
    await expect(waitingOn('lead')).rejects.toThrow(/not installed/)
    setGcSnapshotSource(async () => snap({ panes: [pane('lead'), pane('Sam', { state: 'working' })], interactions: [interaction('i', 'lead', 'Sam')] }))
    await expect(waitingOn('lead')).resolves.toMatchObject({ label: 'Waiting on Sam' })
    setGcSnapshotSource(undefined)
  })
})

describe('scope', () => {
  it('filters by project, group and run membership', () => {
    const s = snap({
      panes: [pane('a'), pane('b', { projectId: 'other' }), pane('c', { group: 'Frontend' })],
      runs: [run('r', { nodes: [{ nodeId: 'n', state: 'passed', paneId: 'c', undelivered: false }] })],
    })
    const ids = (scope: PruneOptions['scope']) => selectPruneCandidates(s, { ...SUSPEND, scope }).candidates.map((c) => c.paneId).sort()
    expect(ids(undefined)).toEqual(['a', 'b', 'c'])
    expect(ids({ projectId: 'proj' })).toEqual(['a', 'c'])
    expect(ids({ group: 'backend' })).toEqual(['a', 'b'])
    expect(ids({ runId: 'r' })).toEqual(['c'])
  })
})

describe('executePrune', () => {
  beforeEach(() => __resetPlans())

  /** A host over mutable live state: `live()` is read at snapshotNow time. */
  function host(live: () => GcSnapshot, hooks: { gather?: () => void | Promise<void>; prepare?: () => void | Promise<void> } = {}) {
    const calls: string[] = []
    const h: GcHost = {
      gather: vi.fn(async () => { calls.push('gather'); await hooks.gather?.(); const s = live(); return { interactions: s.interactions } }),
      snapshotNow: vi.fn((g) => { calls.push('check'); return { ...live(), ...g } }),
      prepareClose: vi.fn(async (paneId: string) => { calls.push(`prepare:${paneId}`); await hooks.prepare?.(); return { cwd: '/repo', transcriptPath: `/t/${paneId}.jsonl` } }),
      commitClosed: vi.fn((r) => { calls.push(`record:${r.paneId}`) }),
      suspend: vi.fn((sessionId: string) => { calls.push(`suspend:${sessionId}`); return true }),
      close: vi.fn((tabId: string, paneId: string) => { calls.push(`close:${tabId}/${paneId}`) }),
    }
    return { h, calls }
  }

  const plan = (s: GcSnapshot, opts: PruneOptions = SUSPEND) => recordPlan(selectPruneCandidates(s, opts), opts.scope, NOW)

  it('closes a never-started pane with an honest record: no conversation, a fresh launch to reopen (192)', async () => {
    const s = snap({ panes: [pane('z', { kind: 'codex', conversationId: null })], neverStarted: () => true })
    const { h } = host(() => s)
    const close = { action: 'close', olderThanMs: 2 * H } as PruneOptions
    const res = await executePrune(h, { planId: plan(s, close).planId, paneIds: ['z'] }, () => NOW)
    expect(res.results[0]).toMatchObject({ outcome: 'closed', record: { conversationId: null, resumeCommand: 'codex' } })
    // 193: a phantom claude id is not recorded as a conversation to resume.
    const c = snap({ panes: [pane('p', { conversationId: 'phantom-id' })], isResumable: () => false, neverStarted: () => true })
    const ch = host(() => c).h
    const cres = await executePrune(ch, { planId: plan(c, close).planId, paneIds: ['p'] }, () => NOW)
    expect(cres.results[0]).toMatchObject({ outcome: 'closed', record: { conversationId: null, resumeCommand: 'claude' } })
  })

  it('refuses without a dry-run plan, an explicit list, or with panes the plan did not propose', async () => {
    const s = snap({ panes: [pane('a'), pane('b', { visible: true })] })
    const { h } = host(() => s)
    expect((await executePrune(h, { planId: 'nope', paneIds: ['a'] }, () => NOW)).error).toMatch(/dry run/)
    const p = plan(s)
    expect((await executePrune(h, { planId: p.planId, paneIds: [] }, () => NOW)).error).toMatch(/explicit list/)
    expect((await executePrune(h, { planId: p.planId, paneIds: ['a', 'b'] }, () => NOW)).error).toMatch(/not proposed.*b/)
    expect((await executePrune(h, { planId: p.planId, paneIds: ['a'], action: 'close' }, () => NOW)).error).toMatch(/proposed 'suspend'/)
    expect((await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW + PRUNE_PLAN_TTL_MS + 1)).error).toMatch(/expired/)
    expect(h.suspend).not.toHaveBeenCalled()
  })

  it('suspend gathers archive evidence first and reports an archive hard keep as skipped with its reason (founder.139)', async () => {
    const s = snap({ panes: [pane('a')] })
    const { h, calls } = host(() => s)
    h.prepareSuspend = vi.fn(async (paneId: string) => { calls.push(`prepareSuspend:${paneId}`); return { evidence: paneId } })
    h.suspend = vi.fn((sessionId: string, ctx?: { prepared?: unknown; olderThanMs: number }) => {
      calls.push(`suspend:${sessionId}:${JSON.stringify(ctx)}`)
      return { ok: false as const, detail: 'kept: monitor-or-loop (ScheduleWakeup due in 12m)' }
    })
    const p = plan(s)
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(calls).toEqual(['gather', 'prepareSuspend:a', 'check', `suspend:s-a:${JSON.stringify({ prepared: { evidence: 'a' }, olderThanMs: SUSPEND.olderThanMs })}`])
    expect(r.results).toEqual([{ paneId: 'a', title: 'a', outcome: 'skipped', detail: 'kept: monitor-or-loop (ScheduleWakeup due in 12m)' }])
  })

  it('suspends the pane under its CURRENT session and cannot act twice on one plan', async () => {
    const s = snap({ panes: [pane('a')] })
    const { h, calls } = host(() => s)
    const p = plan(s)
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(r.results).toMatchObject([{ paneId: 'a', outcome: 'suspended' }])
    expect(calls).toEqual(['gather', 'check', 'suspend:s-a'])
    expect((await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)).error).toMatch(/already claimed/)
  })

  it('concurrent calls on the same plan act on a pane exactly once', async () => {
    const s = snap({ panes: [pane('a'), pane('b')] })
    const p = plan(s, { action: 'close', olderThanMs: 2 * H })
    const { h } = host(() => s)
    const [first, second, third] = await Promise.all([
      executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW),
      executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW),
      executePrune(h, { planId: p.planId, paneIds: ['b', 'a'] }, () => NOW),
    ])
    expect(first.results).toMatchObject([{ paneId: 'a', outcome: 'closed' }])
    expect(second).toMatchObject({ ok: false, error: expect.stringMatching(/already claimed.*a/) })
    expect(third).toMatchObject({ ok: false, error: expect.stringMatching(/already claimed.*a/) })
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.commitClosed).toHaveBeenCalledTimes(1)
  })

  it('input arriving during the async history read skips the suspend', async () => {
    const panes = [pane('a')]
    const p = plan(snap({ panes }))
    const { h } = host(() => snap({ panes }), { gather: async () => { await Promise.resolve(); panes[0] = { ...panes[0], lastHumanInputAt: NOW } } })
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(r.results).toMatchObject([{ paneId: 'a', outcome: 'skipped' }])
    expect(r.results[0].exclusions?.map((e) => e.code)).toContain('human-input')
    expect(h.suspend).not.toHaveBeenCalled()
  })

  it('input arriving while the close is being prepared skips the close and writes no record', async () => {
    const panes = [pane('a')]
    const p = plan(snap({ panes }), { action: 'close', olderThanMs: 2 * H })
    const { h } = host(() => snap({ panes }), { prepare: async () => { await Promise.resolve(); panes[0] = { ...panes[0], lastHumanInputAt: NOW, state: 'working' } } })
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(r.results[0]).toMatchObject({ outcome: 'skipped' })
    expect(r.results[0].exclusions?.map((e) => e.code)).toEqual(expect.arrayContaining(['human-input', 'live-state']))
    expect(h.commitClosed).not.toHaveBeenCalled()
    expect(h.close).not.toHaveBeenCalled()
  })

  it('the final check, the record and the close run in one synchronous turn', async () => {
    const s = snap({ panes: [pane('a')] })
    const p = plan(s, { action: 'close', olderThanMs: 2 * H })
    let turnEnded = false
    const { h, calls } = host(() => s)
    h.snapshotNow = vi.fn((g) => { calls.push('check'); queueMicrotask(() => { turnEnded = true }); return { ...s, ...g } })
    h.commitClosed = vi.fn(() => { calls.push('record'); expect(turnEnded).toBe(false) })
    h.close = vi.fn(() => { calls.push('close'); expect(turnEnded).toBe(false) })
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(r.results[0]).toMatchObject({ outcome: 'closed', record: { resumeCommand: 'claude --resume c-a', transcriptPath: '/t/a.jsonl', cwd: '/repo' } })
    expect(calls).toEqual(['gather', 'prepare:a', 'check', 'record', 'close'])
  })

  it('re-checks every exclusion immediately before acting', async () => {
    let current = snap({ panes: [pane('a'), pane('b'), pane('c'), pane('d')] })
    const p = plan(current)
    expect(p.panes.size).toBe(4)
    current = snap({
      panes: [
        pane('a', { lastHumanInputAt: NOW }), // human started typing
        pane('b', { state: 'working' }),
        pane('c', { conversationId: 'c-other' }),
      ],
    })
    const { h } = host(() => current)
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a', 'b', 'c', 'd'] }, () => NOW)
    expect(r.results.map((x) => [x.paneId, x.outcome])).toEqual([['a', 'skipped'], ['b', 'skipped'], ['c', 'skipped'], ['d', 'skipped']])
    expect(r.results[0].exclusions?.map((e) => e.code)).toContain('human-input')
    expect(r.results[1].exclusions?.map((e) => e.code)).toContain('live-state')
    expect(r.results[2].detail).toMatch(/different conversation/)
    expect(r.results[3].detail).toBe('pane is gone')
    expect(h.suspend).not.toHaveBeenCalled()
  })

  it('re-evaluates each pane against fresh state, so an earlier action is seen by a later check', async () => {
    const panes = [pane('lead'), pane('w')]
    const s = snap({ panes })
    const p = plan(s)
    let n = 0
    const { h } = host(() => (++n === 1 ? s : snap({ panes, interactions: [interaction('i', 'lead', 'w', { updatedAt: NOW - 2.5 * H })] })))
    const r = await executePrune(h, { planId: p.planId, paneIds: ['lead', 'w'] }, () => NOW)
    expect(r.results.map((x) => x.outcome)).toEqual(['suspended', 'skipped'])
  })

  it('does not close when the record cannot be written', async () => {
    const s = snap({ panes: [pane('a'), pane('b')] })
    const p = plan(s, { action: 'close', olderThanMs: 2 * H })
    const { h, calls } = host(() => s)
    h.commitClosed = vi.fn((r) => { if (r.paneId === 'b') throw new Error('disk full'); calls.push(`record:${r.paneId}`) })
    const r = await executePrune(h, { planId: p.planId, paneIds: ['b', 'a'] }, () => NOW)
    expect(r.results.map((x) => [x.paneId, x.outcome])).toEqual([['b', 'failed'], ['a', 'closed']])
    expect(calls.filter((c) => c.startsWith('record') || c.startsWith('close'))).toEqual(['record:a', 'close:t-a/a'])
  })

  it('reports a failed async re-check without acting', async () => {
    const s = snap({ panes: [pane('a')] })
    const p = plan(s)
    const { h } = host(() => s)
    h.gather = vi.fn(async () => { throw new Error('boom') })
    const r = await executePrune(h, { planId: p.planId, paneIds: ['a'] }, () => NOW)
    expect(r.results).toMatchObject([{ outcome: 'failed' }])
    expect(h.suspend).not.toHaveBeenCalled()
  })
})

describe('interaction history coverage', () => {
  it('fails closed when the history does not reach back over the open-handoff horizon', () => {
    const panes = [pane('w')]
    expect(codes(snap({ panes, interactionsCompleteFrom: NOW - OPEN_INTERACTION_HORIZON_MS + 1 }), 'w')).toEqual(['interactions-unavailable'])
    expect(codes(snap({ panes, interactionsCompleteFrom: NOW - OPEN_INTERACTION_HORIZON_MS - 1 }), 'w')).toEqual([])
    expect(codes(snap({ panes, interactionsCompleteFrom: 0 }), 'w')).toEqual([])
  })
})

describe('unfinished runs', () => {
  it('a restart-interrupted, unfinished run keeps its coordinator waiting and its nodes excluded', () => {
    // The host maps unfinished (interrupted or not) to active.
    const interrupted = run('r', {
      active: true, outcome: 'interrupted, unfinished', launchedBy: { paneId: 'lead' },
      nodes: [
        { nodeId: 'build', state: 'passed', paneId: 'prod', undelivered: false },
        { nodeId: 'review', state: 'awaiting-verify', paneId: 'rev', undelivered: false },
        { nodeId: 'ship', state: 'pending', undelivered: false },
      ],
    })
    const s = snap({ panes: [pane('lead'), pane('prod'), pane('rev')], runs: [interrupted] })
    const p = selectPruneCandidates(s, { action: 'close', olderThanMs: 2 * H })
    expect(p.candidates).toEqual([])
    expect(codes(s, 'lead')).toContain('coordinator')
    expect(codes(s, 'prod')).toContain('graph-node-open')
    expect(waitingOnFrom(s, 'lead').state).not.toBeNull()
  })
})

describe('parseOlderThan', () => {
  it('accepts durations and milliseconds, defaults to 2h, rejects junk', () => {
    expect(parseOlderThan(undefined)).toBe(DEFAULT_PRUNE_OLDER_THAN_MS)
    expect(parseOlderThan('90m')).toBe(90 * 60_000)
    expect(parseOlderThan('1.5h')).toBe(1.5 * H)
    expect(parseOlderThan('1d')).toBe(24 * H)
    expect(parseOlderThan(5000)).toBe(5000)
    expect(parseOlderThan('soon')).toBeUndefined()
    expect(parseOlderThan(-1)).toBeUndefined()
  })
})

it('does not attribute a shared dirty repository to one pane, and still keeps it', () => {
  const s = snap({ panes: [pane('a')], hasUnstagedWork: () => true,
    unstagedWorkDetail: () => 'uncommitted changes in shared working tree (100 panes); edit ownership unknown',
  })
  expect(evaluatePane(s, s.panes[0], SUSPEND).exclusions).toEqual([
    { code: 'unstaged-work', detail: 'uncommitted changes in shared working tree (100 panes); edit ownership unknown' },
  ])
})
