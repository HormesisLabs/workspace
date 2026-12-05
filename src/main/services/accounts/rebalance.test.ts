import { describe, it, expect } from 'vitest'
import { planRebalance, placementAfterMove, SpreadRebalancer, MOVE_COOLDOWN_MS, RATE_WINDOW_MS, MAX_MOVES_PER_ACCOUNT, type RebalancePane, type RebalanceMove, type RebalanceDeps } from './rebalance'
import type { PlacementAccount } from './placement'

const NOW = 90_000_000
const acct = (id: string, over: Partial<PlacementAccount> = {}): PlacementAccount => ({
  id, label: id.toUpperCase(), isDefault: false, signedIn: true, blocked: null, weekLeftPercent: 80, fiveHourLeftPercent: 80, stale: false,
  fiveHourFillsAt: null, wallAt: null, budget5hTokens: null, weekTokensLeft: null, busy: 0, ...over,
})
const spread = { via: 'spread' as const, at: NOW - 3600_000 }
const pane = (paneId: string, account: string, over: Partial<RebalancePane> = {}): RebalancePane => ({
  paneId, sessionId: `s-${paneId}`, account, domainId: 'proj', placement: spread, state: 'idle', draft: false, ...over,
})
const walled = acct('a', { fiveHourLeftPercent: 6 }) // near its 5-hour wall
const opts = { now: NOW, probeUnknown: false }
const plan = (panes: RebalancePane[], accounts = [walled, acct('b'), acct('c', { fiveHourLeftPercent: 40 })], over: Partial<Parameters<typeof planRebalance>[0]> = {}) =>
  planRebalance({ accounts, panes, active: () => true, recent: new Map(), opts, ...over })

describe('511 S2 rebalance plan', () => {
  it('moves an idle spread pane off an account near its 5-hour wall to the placer’s pick, with a why', () => {
    const moves = plan([pane('p1', 'a')])
    expect(moves).toEqual([{ paneId: 'p1', sessionId: 's-p1', fromId: 'a', toId: 'b', why: expect.stringMatching(/^rebalanced off A, near its 5-hour limit; spread: /) }])
  })

  it('never a working turn, a pane at a permission prompt, one with armed work, or a drafting human', () => {
    for (const state of ['working', 'starting', 'blocked', 'queued', 'monitoring', 'asleep', 'gone']) expect(plan([pane('p1', 'a', { state })]), state).toEqual([])
    expect(plan([pane('p1', 'a', { draft: true })])).toEqual([])
    expect(plan([pane('p1', 'a', { state: 'awaiting' })])).toHaveLength(1)
  })

  it('never a pane someone else placed: explicit, resume, lineage, default, moved, or none', () => {
    for (const via of ['explicit', 'resume', 'lineage', 'default', 'moved'] as const) expect(plan([pane('p1', 'a', { placement: { via, at: 1 } })]), via).toEqual([])
    expect(plan([pane('p1', 'a', { placement: undefined })])).toEqual([])
  })

  it('nothing moves while no account is near its wall, and never onto one that is (nothing ping-pongs)', () => {
    expect(plan([pane('p1', 'b')])).toEqual([])
    const fillingSoon = acct('b', { fiveHourLeftPercent: 70, fiveHourFillsAt: NOW + 10 * 60_000 })
    expect(plan([pane('p1', 'a')], [walled, fillingSoon])).toEqual([])
  })

  it('respects the cooldown after any move, the per-account rate, and a project where spread is off', () => {
    expect(plan([pane('p1', 'a', { movedAt: NOW - MOVE_COOLDOWN_MS + 1 })])).toEqual([])
    expect(plan([pane('p1', 'a', { movedAt: NOW - MOVE_COOLDOWN_MS })])).toHaveLength(1)
    const five = ['1', '2', '3', '4', '5'].map((n) => pane(`p${n}`, 'a'))
    expect(plan(five)).toHaveLength(MAX_MOVES_PER_ACCOUNT)
    expect(plan(five, undefined, { recent: new Map([['a', 1]]) })).toHaveLength(MAX_MOVES_PER_ACCOUNT - 1)
    expect(plan([pane('p1', 'a', { domainId: 'off' })], undefined, { active: (id) => id !== 'off' })).toEqual([])
  })

  it('spreads its own moves like a burst: the second goes where the first did not', () => {
    const moves = plan([pane('p1', 'a'), pane('p2', 'a')], [walled, acct('b'), acct('c')])
    expect(moves.map((m) => m.toId)).toEqual(['b', 'c'])
  })
})

describe('511 S2 rebalancer (controller)', () => {
  function rig(panes: RebalancePane[], live: Record<string, { state: string; draft: boolean }> = {}) {
    const moved: RebalanceMove[] = []
    let now = NOW
    const deps: RebalanceDeps = {
      inputs: () => [walled, acct('b'), acct('c', { fiveHourLeftPercent: 40 })],
      panes: () => panes,
      active: () => true,
      probeUnknown: () => false,
      stateOf: (sid) => live[sid] ?? { state: 'idle', draft: false },
      move: async (m) => { moved.push(m); return { ok: true } },
      now: () => now,
    }
    return { r: new SpreadRebalancer(deps), moved, advance: (ms: number) => { now += ms }, deps }
  }

  it('re-checks at the moment of the move: a pane that started a turn (or got a draft) since the plan stays', async () => {
    const { r, moved } = rig([pane('p1', 'a'), pane('p2', 'a')], { 's-p1': { state: 'working', draft: false }, 's-p2': { state: 'idle', draft: true } })
    expect(await r.evaluate()).toEqual([])
    expect(moved).toEqual([])
  })

  it('a working pane is never moved; it is moved at its next stop', async () => {
    const live: Record<string, { state: string; draft: boolean }> = {}
    const panes = [pane('p1', 'a', { state: 'working' })]
    const { r, moved } = rig(panes, live)
    expect(await r.evaluate()).toEqual([])
    panes[0] = { ...panes[0], state: 'idle' }
    expect((await r.evaluate()).map((m) => m.paneId)).toEqual(['p1'])
    expect(moved).toHaveLength(1)
  })

  it('the rate holds across passes and lapses after RATE_WINDOW_MS', async () => {
    const panes = ['1', '2', '3'].map((n) => pane(`p${n}`, 'a'))
    const { r, advance } = rig(panes)
    expect(await r.evaluate()).toHaveLength(2)
    expect(await r.evaluate()).toHaveLength(0)
    advance(RATE_WINDOW_MS)
    expect(await r.evaluate()).toHaveLength(2)
  })

  it('a refused move (switch-host: turn not ended) does not count against the rate', async () => {
    const panes = ['1', '2', '3'].map((n) => pane(`p${n}`, 'a'))
    const { r, deps } = rig(panes)
    let first = true
    deps.move = async () => { if (first) { first = false; return { ok: false, error: 'busy' } } return { ok: true } }
    expect((await r.evaluate()).map((m) => m.paneId)).toEqual(['p2'])
  })

  it('reads no account facts when no idle spread pane exists (it runs every minute)', async () => {
    let read = 0
    const { r, deps } = rig([pane('p1', 'a', { placement: { via: 'default', at: 1 } }), pane('p2', 'a', { state: 'working' })])
    deps.inputs = () => { read++; return [] }
    expect(await r.evaluate()).toEqual([])
    expect(read).toBe(0)
  })
})

describe('511 S2 placement after a move', () => {
  it('a rebalance keeps the pane spread with its why; any other move placed it (never rebalanced again)', () => {
    expect(placementAfterMove('rebalance', 'rebalanced off A', 5)).toEqual({ via: 'spread', at: 5, why: 'rebalanced off A' })
    expect(placementAfterMove(undefined, undefined, 5)).toEqual({ via: 'moved', at: 5, why: 'moved here by hand' })
    expect(placementAfterMove('when-idle', undefined, 5)).toMatchObject({ via: 'moved', why: 'moved here at its idle moment' })
    expect(placementAfterMove('auto-threshold', undefined, 5)).toMatchObject({ via: 'moved' })
  })
})

it('review: no later move targets an account that became terms-blocked during the first move', async () => {
  const accounts = [walled, acct('b')]
  const moved: string[] = []
  const r = new SpreadRebalancer({
    inputs: () => accounts,
    panes: () => [pane('p1', 'a'), pane('p2', 'a')],
    active: () => true, probeUnknown: () => false, now: () => NOW,
    stateOf: () => ({ state: 'idle', draft: false }),
    move: async (m) => {
      moved.push(m.paneId)
      accounts[1].blocked = 'a pane on it is at Claude’s new-terms screen, waiting for the founder'
      return { ok: true }
    },
  })
  await r.evaluate()
  expect(moved).toEqual(['p1'])
})

it('review r1: nor one that hit its limit during an earlier move of the pass; a target still fine keeps its panes', async () => {
  const accounts = [walled, acct('b'), acct('c')]
  const moved: Array<[string, string]> = []
  const r = new SpreadRebalancer({
    inputs: () => accounts,
    panes: () => [pane('p1', 'a'), pane('p2', 'a')],
    active: () => true, probeUnknown: () => false, now: () => NOW,
    stateOf: () => ({ state: 'idle', draft: false }),
    move: async (m) => {
      moved.push([m.paneId, m.toId])
      accounts[2].blocked = 'Claude stopped a turn on it at its usage limit; no reading since'
      return { ok: true }
    },
  })
  expect((await r.evaluate()).map((m) => m.toId)).toEqual(['b'])
  expect(moved).toEqual([['p1', 'b']])
})
