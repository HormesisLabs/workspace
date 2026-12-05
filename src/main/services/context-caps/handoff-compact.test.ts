import { describe, expect, it } from 'vitest'
import { COMPACT_FOCUS, compactCommand, handoffCompactCommand, nextArm, proposeRotation, evaluateCaps } from './model'
import { DEFAULT_CONTEXT_CAPS, normalizeAtCap, type ContextCaps } from '../../../shared/context-caps'
import { ContextCapsHost, HANDOFF_COMPACT_WAIT_MS, type CapsState, type ContextCapsDeps, type PaneFacts, type RotationRequest } from './host'

// 236: at the cap, hand-off-then-compact (the agent refreshes its note, then /compact continues from it), run as an A/B
// against plain compaction. The arm alternates per pane (the first at random), the hand-off step times out into plain
// compaction, both lines are typed draft-safe (never parked, never hook text), and the compaction's focus names the note.

const T0 = 1_700_000_000_000
const NOTE = '/w/tmp/handoff/Norah Z..md'
const pane = (over: Partial<PaneFacts> = {}): PaneFacts => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', name: 'Norah Z. — Accounts', roleLabel: 'Accounts', group: 'Backend', lead: false,
  projectId: 'proj', projectPath: '/w', cwd: '/w', conversationId: 'c1', account: 'acct', state: 'idle', lastAgentOutputAt: T0 - 15 * 60_000, protectedPane: false, ...over,
})

interface Rig {
  deps: ContextCapsDeps
  typed: string[]
  asked: string[]
  events: Array<Record<string, unknown>>
  requests: RotationRequest[]
  state: CapsState | null
  now: number
  lastInput: number
  lastAt: number
  pane: PaneFacts
  note: { mtimeMs: number; size: number } | null
  typeResult: 'typed' | 'withdrawn' | 'failed'
  askResult: 'typed' | 'withdrawn' | 'failed'
}

function rig(opts: { atCap?: ContextCaps['atCap']; random?: number; rotate?: boolean } = {}): Rig {
  const r: Rig = { typed: [], asked: [], events: [], requests: [], state: null, now: T0, lastInput: 700_000, lastAt: T0 - 60_000, pane: pane(), note: null, typeResult: 'typed', askResult: 'typed', deps: null! }
  r.deps = {
    now: () => r.now,
    caps: () => ({ ...DEFAULT_CONTEXT_CAPS, atCap: opts.atCap ?? DEFAULT_CONTEXT_CAPS.atCap }),
    setCaps: () => {},
    usage: async () => new Map([['c1', { lastAt: r.lastAt, lastInput: r.lastInput, lastFresh: 5_000, hourInput: 5_000_000, hourFresh: 100_000, hourOut: 20_000, hourMessages: 20 }]]),
    panes: () => [r.pane],
    contextWindow: () => ({ size: 1_000_000, source: 'claude-statusline' }),
    openWork: async () => new Map(),
    compact: async (_p, cmd) => { r.typed.push(cmd); return r.typeResult },
    ask: async (_p, text) => { r.asked.push(text); return r.askResult },
    handoffPath: () => NOTE,
    noteStat: () => r.note ? { path: NOTE, ...r.note } : null,
    random: () => opts.random ?? 0.9,
    paneBound: async () => [],
    rotationCard: async () => null,
    lanes: () => [],
    account: () => ({ id: 'acct', label: 'Default Claude', tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: 50 }),
    accounts: () => [{ id: 'acct', label: 'Default Claude', tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: 50 }],
    printInPane: () => {},
    ticker: () => {},
    withdrawCard: () => {},
    setPause: () => {},
    setLaneHold: () => {},
    notify: async () => 'delivered',
    readHandoff: () => r.note ? { path: NOTE, text: 'task: 236; next: deliver' } : null,
    transcriptPath: async () => '/t/c1.jsonl',
    rotate: async (req) => { r.requests.push(req); return { ok: true, recordPath: '/r/p1.json', successor: { paneId: 'p2', sessionId: 's2', name: req.pane.name }, lanesMoved: [] } },
    wallCard: async () => null,
    rolePackPath: () => null,
    telemetry: (e) => { r.events.push(e) },
    loadState: () => r.state,
    saveState: (s) => { r.state = JSON.parse(JSON.stringify(s)) },
    inbox: () => {},
    liveRotation: () => opts.rotate === true,
  }
  return r
}
const capEvents = (r: Rig) => r.events.filter((e) => e.event === 'cap-event')
/** The agent took a turn after the compaction, at `ctx` context. */
const turn = (r: Rig, ctx: number) => { r.now += 60_000; r.lastAt = r.now - 1_000; r.lastInput = ctx; r.pane = pane({ lastAgentOutputAt: r.now - 11 * 60_000 }) }

describe('236 · model', () => {
  it('the trial default is the A/B; every compacting mode proposes compaction first', () => {
    expect(DEFAULT_CONTEXT_CAPS.atCap).toBe('ab')
    const m = { paneId: 'p1', sessionId: 's1', name: 'Norah Z.', role: 'worker' as const, projectId: null, contextPerTurn: 700_000, contextWindow: 1_000_000, contextWindowSource: 'claude-statusline' as const, tokensPerHour: 1, freshPerHour: 1, outputPerHour: 1, turnsPerHour: 1, cacheHitShare: 1, lastTurnAt: T0 }
    const s = { state: 'idle', lanes: [], idleSince: T0 - 20 * 60_000, lastRotationAt: null, deferred: false, protectedPane: false, account: null, openWork: [], compactions: 0, compactPending: false }
    for (const atCap of ['ab', 'handoff-compact', 'compact'] as const) {
      const caps = { ...DEFAULT_CONTEXT_CAPS, atCap }
      expect(proposeRotation(m, evaluateCaps(m, caps), s, T0, caps)?.action).toBe('compact')
    }
    const caps = { ...DEFAULT_CONTEXT_CAPS, atCap: 'handoff' as const }
    expect(proposeRotation(m, evaluateCaps(m, caps), s, T0, caps)?.action).toBe('rotate')
  })

  it('the setting: every known mode is kept; unset or unknown is the A/B default', () => {
    for (const v of ['ab', 'handoff-compact', 'compact', 'handoff'] as const) expect(normalizeAtCap(v)).toBe(v)
    for (const v of [undefined, null, '', 'rotate', 3]) expect(normalizeAtCap(v)).toBe('ab')
  })

  it('arm: fixed modes are fixed; the A/B picks the first at random, then alternates', () => {
    expect(nextArm('compact', 'compact', () => 0.9)).toBe('compact')
    expect(nextArm('handoff-compact', null, () => 0.1)).toBe('handoff-compact')
    expect(nextArm('ab', null, () => 0.1)).toBe('compact')
    expect(nextArm('ab', null, () => 0.9)).toBe('handoff-compact')
    expect(nextArm('ab', 'compact', () => 0.1)).toBe('handoff-compact')
    expect(nextArm('ab', 'handoff-compact', () => 0.9)).toBe('compact')
  })

  it('the hand-off compaction continues from the note at its path and keeps the usual focus', () => {
    expect(handoffCompactCommand(NOTE)).toBe(`/compact continue from your hand-off note at ${NOTE}; ${COMPACT_FOCUS}`)
    expect(compactCommand()).toBe(`/compact ${COMPACT_FOCUS}`)
  })
})

describe('236 · host: hand-off then compact', () => {
  it('asks for the note, waits for it to be written and the agent back at its prompt, then compacts from it; the event is recorded', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    r.note = { mtimeMs: T0 - 3600_000, size: 400 } // an old note exists: it must be refreshed, not reused
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    expect(r.asked).toHaveLength(1)
    expect(r.asked[0]).toContain(NOTE)
    expect(r.asked[0]).toMatch(/open hand-offs/)
    expect(r.typed).toEqual([]) // nothing compacted before the note
    r.now += 60_000; await h.tick()
    expect(r.typed).toEqual([]) // the note has not moved
    r.now += 60_000; r.note = { mtimeMs: r.now - 5_000, size: 812 }
    r.pane = pane({ state: 'working', lastAgentOutputAt: r.now })
    await h.tick()
    expect(r.typed).toEqual([]) // written, but the agent is still mid-turn
    r.now += 60_000; r.pane = pane({ state: 'idle', lastAgentOutputAt: r.now - 30_000 })
    await h.tick()
    expect(r.typed).toEqual([handoffCompactCommand(NOTE)])
    expect(r.asked).toHaveLength(1) // asked once
    const [ev] = capEvents(r)
    expect(ev).toMatchObject({ paneId: 'p1', arm: 'handoff-compact', attempt: 1, contextBefore: 700_000, notePath: NOTE, noteBytes: 812, askedAt: T0, noteAt: T0 + 120_000 - 5_000, typedAt: T0 + 180_000, fallback: null, conversationId: 'c1', transcriptPath: '/t/c1.jsonl' })
    // Post tokens once the agent has taken a turn.
    turn(r, 90_000); await h.tick()
    expect(r.events.find((e) => e.event === 'cap-event-post')).toMatchObject({ eventId: ev.eventId, contextAfter: 90_000 })
  })

  it('times out after 5 min into plain compaction, and says why', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    expect(r.asked).toHaveLength(1)
    r.now += HANDOFF_COMPACT_WAIT_MS - 1; await h.tick()
    expect(r.typed).toEqual([])
    r.now += 2; await h.tick()
    expect(r.typed).toEqual([compactCommand()])
    expect(r.events.find((e) => e.event === 'handoff-timeout')).toMatchObject({ paneId: 'p1', why: 'the note was not written or refreshed' })
    expect(capEvents(r)[0]).toMatchObject({ arm: 'handoff-compact', fallback: 'the note was not written or refreshed', notePath: null })
  })

  it('a fallback still waits for a boundary: an agent busy at the timeout is compacted only once back at a boundary', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    r.now += HANDOFF_COMPACT_WAIT_MS + 1; r.note = { mtimeMs: r.now - 1, size: 10 }; r.pane = pane({ state: 'working', lastAgentOutputAt: r.now })
    await h.tick()
    expect(r.typed).toEqual([])
    expect(r.events.find((e) => e.event === 'handoff-timeout')).toMatchObject({ why: 'the agent was not back at its prompt' })
    r.now += 11 * 60_000; r.pane = pane({ state: 'idle', lastAgentOutputAt: r.now - 11 * 60_000 })
    await h.tick()
    expect(r.typed).toEqual([compactCommand()])
  })

  it('draft-safe: an ask or a compaction that would park is withdrawn and retried, never counted', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    r.askResult = 'withdrawn'
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    expect(r.asked).toHaveLength(1)
    expect(r.state?.pendingHandoff.p1).toBeUndefined() // not asked, as far as the flow is concerned
    r.askResult = 'typed'; r.now += 60_000; await h.tick()
    expect(r.asked).toHaveLength(2)
    const askedAt = r.now
    expect(r.state?.pendingHandoff.p1).toMatchObject({ askedAt })
    r.now += 60_000; r.note = { mtimeMs: r.now - 1, size: 50 }; r.typeResult = 'withdrawn'
    await h.tick()
    expect(r.typed).toEqual([handoffCompactCommand(NOTE)])
    expect(capEvents(r)).toEqual([]) // withdrawn: nothing typed, nothing recorded
    expect(r.state?.compactions.p1).toBeUndefined()
    r.typeResult = 'typed'; r.now += 60_000; await h.tick()
    expect(r.typed).toEqual([handoffCompactCommand(NOTE), handoffCompactCommand(NOTE)])
    expect(capEvents(r)).toHaveLength(1)
  })
})

describe('236 · host: the A/B', () => {
  it('per pane: the first event at random, then alternating, so each agent gets both arms', async () => {
    const r = rig({ atCap: 'ab', random: 0.1 }) // < 0.5: plain compaction first
    const h = new ContextCapsHost(r.deps)
    const arms: unknown[] = []
    for (let i = 0; i < 3; i++) {
      r.lastInput = 700_000; r.now += 60_000; r.lastAt = r.now - 60_000; r.pane = pane({ lastAgentOutputAt: r.now - 15 * 60_000 })
      await h.tick() // compacts, or asks for the note
      if (r.state?.pendingHandoff.p1) { r.now += 60_000; r.note = { mtimeMs: r.now - 1, size: 99 }; r.pane = pane({ lastAgentOutputAt: r.now - 20_000 }); await h.tick() }
      arms.push(capEvents(r).at(-1)?.arm)
      turn(r, 90_000); await h.tick() // the compaction worked: the episode ends
    }
    expect(arms).toEqual(['compact', 'handoff-compact', 'compact'])
    expect(r.state?.arms.p1).toMatchObject({ last: 'compact', episodes: 3 })
  })

  it('a second attempt in one episode keeps its arm; two failed compactions propose rotation, and the record carries the arm and the note', async () => {
    const r = rig({ atCap: 'ab', random: 0.9, rotate: true }) // handoff-compact first
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    r.now += 60_000; r.note = { mtimeMs: r.now - 1, size: 99 }; await h.tick()
    turn(r, 700_000) // still over after the first compaction
    r.pane = pane({ lastAgentOutputAt: r.now - 15 * 60_000 })
    await h.tick()
    expect(r.asked).toHaveLength(2) // the note is refreshed for attempt 2
    r.now += 60_000; r.note = { mtimeMs: r.now - 1, size: 120 }; await h.tick()
    expect(capEvents(r).map((e) => [e.arm, e.attempt])).toEqual([['handoff-compact', 1], ['handoff-compact', 2]])
    turn(r, 700_000); r.pane = pane({ lastAgentOutputAt: r.now - 15 * 60_000 })
    await h.tick() // told about the rotation
    r.now += 60_000; await h.tick()
    expect(r.requests).toHaveLength(1)
    expect(r.requests[0].arm).toBe('handoff-compact')
    expect(r.requests[0].handoffPath).toBe(NOTE)
    expect(r.requests[0].brief('/r/p1.json')).toContain(`Hand-off note: ${NOTE}`)
  })

  it('Rotate live stays off: with the A/B default nothing rotates without the human', async () => {
    const r = rig({ random: 0.1 })
    const h = new ContextCapsHost(r.deps)
    for (let i = 0; i < 6; i++) { turn(r, 700_000); r.pane = pane({ lastAgentOutputAt: r.now - 15 * 60_000 }); r.note = { mtimeMs: r.now, size: 1 }; await h.tick() }
    expect(r.requests).toEqual([])
  })
})

// ── 236 r2: Verifier F's (the agent) probes, folded in. They pin what the lane's tests did not: nothing typed at
//    wait-idle (the ask and /compact wait for the idle floor), /compact after the note waits for open work to clear. ──
const idleFor = (r: Rig, ms: number) => { r.pane = pane({ state: 'idle', lastAgentOutputAt: r.now - ms }) }
const allArms: Array<[string, Partial<{ atCap: ContextCaps['atCap']; random: number }>]> = [['ab→compact', { atCap: 'ab', random: 0.1 }], ['ab→handoff-compact', { atCap: 'ab', random: 0.9 }], ['compact', { atCap: 'compact' }], ['handoff-compact', { atCap: 'handoff-compact' }]]

describe('VF 236 · nothing is typed before a real boundary', () => {
  it.each(allArms)('%s: idle 3 min (under the 10-min floor): no ask, no /compact', async (_n, o) => {
    const r = rig(o); idleFor(r, 3 * 60_000)
    const h = new ContextCapsHost(r.deps)
    await h.tick()
    expect(r.asked).toEqual([]); expect(r.typed).toEqual([])
    idleFor(r, 11 * 60_000); await h.tick()
    expect(r.asked.length + r.typed.length).toBe(1)
  })
  it.each(allArms)('%s: working / blocked / starting: nothing typed', async (_n, o) => {
    for (const state of ['working', 'blocked', 'starting']) {
      const r = rig(o); r.pane = pane({ state, lastAgentOutputAt: r.now - 20 * 60_000 })
      await new ContextCapsHost(r.deps).tick()
      expect(r.asked.length + r.typed.length, state).toBe(0)
    }
  })
  it.each(allArms)('%s: open work (a hand-off either way): nothing typed', async (_n, o) => {
    const r = rig(o); r.deps.openWork = async () => new Map([['p1', [{ code: 'handoff-out', detail: 'waits on Bo A.' }]]])
    await new ContextCapsHost(r.deps).tick()
    expect(r.asked.length + r.typed.length).toBe(0)
  })
  it.each(allArms)('%s: a protected pane (opened by the human) is never asked or compacted', async (_n, o) => {
    const r = rig(o); r.pane = pane({ protectedPane: true })
    const h = new ContextCapsHost(r.deps)
    for (let i = 0; i < 12; i++) { await h.tick(); r.now += 60_000; r.pane = pane({ protectedPane: true, state: 'idle', lastAgentOutputAt: r.now - 20 * 60_000 }) }
    expect(r.asked.length + r.typed.length).toBe(0)
  })
  it("'handoff' (191's default, a stored choice): never asks, never compacts", async () => {
    const r = rig({ atCap: 'handoff' })
    const h = new ContextCapsHost(r.deps)
    for (let i = 0; i < 12; i++) { await h.tick(); r.now += 60_000; idleFor(r, 20 * 60_000) }
    expect(r.asked).toEqual([]); expect(r.typed).toEqual([])
  })
})

describe('VF 236 · after the note: /compact only at the prompt with no open work', () => {
  it('note written, agent idle, but open work appeared (a hand-off in): waits; types once it is gone', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    let open = false
    r.deps.openWork = async () => new Map(open ? [['p1', [{ code: 'handoff-in', detail: 'Bo A. waits on you' }]]] : [])
    const h = new ContextCapsHost(r.deps)
    await h.tick(); expect(r.asked).toHaveLength(1)
    r.now += 60_000; r.note = { mtimeMs: r.now - 1_000, size: 300 }; idleFor(r, 30_000); open = true
    await h.tick(); expect(r.typed).toEqual([])
    r.now += 60_000; idleFor(r, 30_000); open = false
    await h.tick(); expect(r.typed).toEqual([handoffCompactCommand(NOTE)])
  })
  it('note written, agent mid-lane (a lane it owns is working): waits', async () => {
    const r = rig({ atCap: 'handoff-compact' })
    let lanes: Array<{ id: string; state: string; role: 'owner'; pointer: null }> = []
    r.deps.lanes = () => lanes
    const h = new ContextCapsHost(r.deps)
    await h.tick(); expect(r.asked).toHaveLength(1)
    r.now += 60_000; r.note = { mtimeMs: r.now - 1_000, size: 300 }; idleFor(r, 30_000); lanes = [{ id: 'L9', state: 'working', role: 'owner', pointer: null }]
    await h.tick(); expect(r.typed).toEqual([])
  })
})

describe('VF 236 · Rotate live off: nothing rotates without the human', () => {
  it('ab: two compactions that left it over → a rotation is proposed, never performed', async () => {
    const r = rig({ atCap: 'ab', random: 0.1 })
    const h = new ContextCapsHost(r.deps)
    for (let i = 0; i < 40; i++) { await h.tick(); r.now += 60_000; r.lastAt = r.now - 1_000; r.lastInput = 700_000; if (r.note) r.note = { mtimeMs: r.now - 1, size: 99 }; idleFor(r, 20 * 60_000) }
    expect(r.requests).toEqual([])
    expect(r.typed.length).toBeLessThanOrEqual(DEFAULT_CONTEXT_CAPS.compactAttempts)
  })
})

describe('VF 236 · the A/B across episodes', () => {
  it('ab: arms alternate across 4 separate breaches of one pane', async () => {
    const r = rig({ atCap: 'ab', random: 0.1 })
    const h = new ContextCapsHost(r.deps)
    const arms: unknown[] = []
    for (let ep = 0; ep < 4; ep++) {
      r.lastInput = 700_000; r.lastAt = r.now - 1_000; idleFor(r, 20 * 60_000)
      await h.tick()
      arms.push(r.events.filter((e) => e.event === 'cap-episode').at(-1)?.arm)
      // The breach ends: a turn under the threshold.
      r.now += 60_000; r.lastInput = 100_000; r.lastAt = r.now - 1_000; idleFor(r, 20 * 60_000); await h.tick(); r.now += 60_000
    }
    expect(arms).toEqual(['compact', 'handoff-compact', 'compact', 'handoff-compact'])
  })
})
