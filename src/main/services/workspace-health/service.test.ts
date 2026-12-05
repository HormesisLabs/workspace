import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HealthFinding, HealthReport } from '../../../shared/workspace-health'
import type { HealthPane, HealthSnapshot } from './invariants'
import { HEALTH_TTL_MS, WorkspaceHealthService, type HealthActionHost, type HealthSource } from './service'

const MIN = 60_000
const T0 = Date.UTC(2026, 8, 15, 12, 0, 0)

function blockedPane(over: Partial<HealthPane> = {}): HealthPane {
  return {
    paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: null, title: 'Lior', kind: 'codex',
    state: 'blocked', suspended: false, conversationId: 'c1', spawnedAt: T0 - 60 * MIN, agentStartedAt: T0 - 60 * MIN,
    lastAgentOutputAt: T0, lastHumanInputAt: 0, blockedSince: T0 - 40 * MIN, stateSince: null, ...over,
  }
}

/** A source whose snapshot the test rewrites between evaluations. */
function fakeSource(initial: Partial<HealthSnapshot>) {
  let current: Partial<HealthSnapshot> = initial
  const source: HealthSource & { set(s: Partial<HealthSnapshot>): void; lastPlan?: unknown; bases: number } = {
    bases: 0,
    set(s) { current = s },
    base: vi.fn(async () => {
      source.bases++
      return { snapshot: { now: clock.now, bootAt: T0 - 5 * 60 * MIN, panes: [], runs: [], interactions: [], terminals: null, notifications: null, ...structuredClone(current) } as HealthSnapshot, errors: [] }
    }),
    enrich: vi.fn(async (_snap, plan) => { source.lastPlan = plan; return [] }),
  }
  return source
}

const clock = { now: T0 }

function fakeActions(): HealthActionHost & Record<string, ReturnType<typeof vi.fn>> {
  const ok = async () => ({ ok: true, applied: true, summary: 'done' })
  return {
    openPane: vi.fn(ok), graphResume: vi.fn(async (_r, _n, apply) => ({ ok: true, applied: apply, summary: apply ? 'resumed' : 'would resume' })),
    graphRecover: vi.fn(ok), archiveIdle: vi.fn(ok), resendInput: vi.fn(ok), reevaluate: vi.fn(ok),
    restartApp: vi.fn(ok), openSettings: vi.fn(ok),
  } as never
}

function setup(initial: Partial<HealthSnapshot>) {
  clock.now = T0
  const source = fakeSource(initial)
  const actions = fakeActions()
  const toasts: HealthFinding[] = []
  const reports: HealthReport[] = []
  const service = new WorkspaceHealthService(source, actions, { publish: (r) => reports.push(r), toast: (f) => toasts.push(f) }, () => clock.now)
  return { source, actions, toasts, reports, service }
}

afterEach(() => { vi.useRealTimers() })

describe('WorkspaceHealthService — dedup and TTL', () => {
  it('keeps one finding per problem across evaluations, with a stable first-seen time', async () => {
    const { service, reports } = setup({ panes: [blockedPane()] })
    await service.evaluate()
    clock.now += MIN
    const second = await service.evaluate()
    expect(second.findings).toHaveLength(1)
    expect(second.findings[0]).toMatchObject({ id: 'blocked-on-human:permission:s1', firstSeenAt: T0, lastSeenAt: T0 + MIN, since: T0 - 40 * MIN })
    expect(second).toMatchObject({ status: 'red', counts: { red: 1, amber: 0 } })
    expect(reports).toHaveLength(2)
  })

  it('toasts a red finding once per incident, never amber ones', async () => {
    const { service, toasts, source } = setup({ panes: [blockedPane(), blockedPane({ paneId: 'p2', sessionId: 's2', blockedSince: T0 - 5 * MIN })] })
    await service.evaluate()
    expect(toasts.map((t) => t.id)).toEqual(['blocked-on-human:permission:s1'])
    for (let i = 0; i < 5; i++) { clock.now += MIN; await service.evaluate() }
    expect(toasts).toHaveLength(1)
    // Still red past its TTL: reminded once more.
    clock.now = T0 + HEALTH_TTL_MS['blocked-on-human'] + MIN
    source.set({ panes: [blockedPane()] })
    await service.evaluate()
    expect(toasts).toHaveLength(1)
  })

  it('does not re-announce a finding that flaps within its TTL, and forgets it after', async () => {
    const { service, toasts, source } = setup({ panes: [blockedPane()] })
    await service.evaluate()
    source.set({ panes: [] })
    clock.now += 2 * MIN
    expect((await service.evaluate()).findings).toEqual([])
    source.set({ panes: [blockedPane()] })
    clock.now += 2 * MIN
    const back = await service.evaluate()
    expect(back.findings[0].firstSeenAt).toBe(T0)
    expect(toasts).toHaveLength(1)

    source.set({ panes: [] })
    await service.evaluate()
    clock.now += HEALTH_TTL_MS['blocked-on-human'] + MIN
    await service.evaluate()
    source.set({ panes: [blockedPane()] })
    const fresh = await service.evaluate()
    expect(fresh.findings[0].firstSeenAt).toBe(clock.now)
    expect(toasts).toHaveLength(2)
  })

  it('hides a dismissed finding for its TTL, then shows it again', async () => {
    const { service, reports } = setup({ panes: [blockedPane()] })
    await service.evaluate()
    expect(service.dismiss('blocked-on-human:permission:s1')).toBe(true)
    expect(reports.at(-1)).toMatchObject({ status: 'green', dismissed: 1, findings: [] })
    clock.now += MIN
    expect(await service.evaluate()).toMatchObject({ findings: [], dismissed: 1 })
    clock.now += HEALTH_TTL_MS['blocked-on-human']
    expect((await service.evaluate()).findings).toHaveLength(1)
    expect(service.dismiss('nope')).toBe(false)
  })

  it('tracks how long a pane has held its state across evaluations', async () => {
    const awaiting = { ...blockedPane(), state: 'awaiting' as const, blockedSince: null, lastAgentOutputAt: 0 }
    const { service } = setup({ panes: [awaiting] })
    expect((await service.evaluate()).findings).toEqual([]) // first sight: age unknown
    clock.now += 3 * MIN
    // The clock starts at the first sighting: a lower bound, never a guess.
    expect((await service.evaluate()).findings).toEqual([expect.objectContaining({ code: 'question', since: T0 })])
    // A state change restarts it.
    service['source'] = fakeSource({ panes: [{ ...awaiting, state: 'idle' }] })
    clock.now += MIN
    await service.evaluate()
    service['source'] = fakeSource({ panes: [awaiting] })
    clock.now += MIN
    expect((await service.evaluate()).findings).toEqual([])
  })
})

describe('WorkspaceHealthService — evaluation', () => {
  it('remembers when each pane was last seen working, for brief receipt (R2)', async () => {
    const working = { ...blockedPane(), state: 'working' as const, blockedSince: null }
    const { service, source } = setup({ panes: [working] })
    const seen: Array<number | null | undefined> = []
    source.enrich = vi.fn(async (snap) => { seen.push(snap.panes[0]?.lastWorkingAt); return [] })
    await service.evaluate()
    source.set({ panes: [{ ...working, state: 'idle' }] })
    clock.now += MIN
    await service.evaluate()
    expect(seen).toEqual([T0, T0])
  })

  it('runs one evaluation at a time; concurrent callers share it', async () => {
    const { service, source } = setup({ panes: [] })
    const [a, b] = await Promise.all([service.evaluate(), service.evaluate()])
    expect(a).toBe(b)
    expect(source.bases).toBe(1)
  })

  it('passes the enrichment plan to the source before evaluating', async () => {
    const { service, source } = setup({ panes: [blockedPane({ state: 'starting', blockedSince: null, agentStartedAt: T0 - 30 * MIN })] })
    await service.evaluate()
    expect(source.lastPlan).toMatchObject({ foreground: ['s1'], transcript: ['s1'] })
  })

  it('reports enrichment failures as source errors and still evaluates', async () => {
    const { service, source } = setup({ panes: [blockedPane()] })
    source.enrich = vi.fn(async () => { throw new Error('ps unavailable') })
    const r = await service.evaluate()
    expect(r.sourceErrors).toEqual(['enrich: ps unavailable'])
    expect(r.findings).toHaveLength(1)
  })

  it('ticks on an unref’d timer after a first delay, and stops', async () => {
    vi.useFakeTimers()
    const { service, source } = setup({ panes: [] })
    service.start(60_000, 20_000)
    await vi.advanceTimersByTimeAsync(19_000)
    expect(source.bases).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(source.bases).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(source.bases).toBe(2)
    service.stop()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(source.bases).toBe(2)
  })
})

describe('WorkspaceHealthService — actions', () => {
  const graphStall = (): Partial<HealthSnapshot> => ({
    panes: [blockedPane({ state: 'idle', blockedSince: null, lastAgentOutputAt: T0 - 60 * MIN })],
    runs: [{ runId: 'r1', graph: 'g', projectId: null, startedAt: T0 - 90 * MIN, finished: false, interrupted: false, lastEventAt: T0 - 5 * MIN,
      nodes: [{ nodeId: 'build', state: 'running', paneId: 'p1', briefedAt: T0 - 70 * MIN, undelivered: { at: T0 - 30 * MIN, reason: 'NOT DELIVERED' } }] }],
  })

  it('dry-runs a mutating action unless apply is true, and calls graph.resume for the node', async () => {
    const { service, actions } = setup(graphStall())
    const r = await service.evaluate()
    const f = r.findings[0]
    expect(f.code).toBe('undelivered-hold')
    expect(await service.act(f.id, f.actions[0].id, { via: 'mcp' })).toMatchObject({ applied: false, summary: 'would resume' })
    expect(actions.graphResume).toHaveBeenLastCalledWith('r1', ['build'], false)
    await service.act(f.id, 'graph-resume', { via: 'mcp', apply: true })
    expect(actions.graphResume).toHaveBeenLastCalledWith('r1', ['build'], true)
  })

  it('refuses human-only actions over MCP but runs them from the UI', async () => {
    const { service, actions } = setup({ terminals: { ptmxFds: 500, ptmxMax: 511, systemTtys: 505, livePtys: 200, spawnedPtys: 300 } })
    const f = (await service.evaluate()).findings.find((x) => x.code === 'ptmx-budget')!
    expect(await service.act(f.id, 'restart-app', { via: 'mcp', apply: true })).toMatchObject({ ok: false, error: expect.stringContaining('human') })
    expect(actions.restartApp).not.toHaveBeenCalled()
    await service.act(f.id, 'restart-app', { via: 'ui', apply: true })
    expect(actions.restartApp).toHaveBeenCalledWith(true)
    await service.act(f.id, 'archive-idle', { via: 'mcp', apply: false, callerSessionId: 'lead' })
    expect(actions.archiveIdle).toHaveBeenCalledWith('2h', false, expect.objectContaining({ callerSessionId: 'lead' }))
  })

  it('opens the pane for a blocked-on-you finding without a dry run', async () => {
    const { service, actions } = setup({ panes: [blockedPane()] })
    const f = (await service.evaluate()).findings[0]
    await service.act(f.id, 'open-pane', { via: 'ui' })
    expect(actions.openPane).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'p1', tabId: 't1' }))
  })

  it('answers clearly for unknown findings and actions', async () => {
    const { service } = setup({ panes: [blockedPane()] })
    const f = (await service.evaluate()).findings[0]
    expect(await service.act('gone', 'open-pane', { via: 'mcp' })).toMatchObject({ ok: false, error: expect.stringContaining('list findings again') })
    expect(await service.act(f.id, 'graph-recover', { via: 'mcp' })).toMatchObject({ ok: false, error: expect.stringContaining('offers') })
  })
})

describe('450: the founder build is not alarmed hourly about a wall nobody is on', () => {
  const wall = (nothingToDecide: boolean): Partial<HealthSnapshot> => ({
    context: { at: T0, rotate: false, rotationsToday: 0, proposals: [], top: [], accounts: [{ id: 'acct_k3v9p2wd', label: 'fixture-inbox', level: 'wall', why: 'the week is used up (0 % left)', since: T0 - 60 * MIN, rotated: 2, paused: true, laneHold: true, cardId: null, decision: null, nothingToDecide }] },
  })
  it('no agent or lane on the walled account: listed (amber), never toasted; with agents on it the red toast opens once per incident', async () => {
    const quiet = setup(wall(true))
    for (let i = 0; i < 4; i++) { await quiet.service.evaluate(); clock.now += 61 * MIN }
    expect(quiet.toasts).toEqual([])
    expect(quiet.reports.at(-1)!.findings.map((f) => [f.id, f.severity])).toEqual([['context-caps:wall:acct_k3v9p2wd', 'amber']])
    const used = setup(wall(false))
    for (let i = 0; i < 4; i++) { await used.service.evaluate(); clock.now += 61 * MIN }
    expect(used.toasts.map((t) => t.id)).toEqual(['context-caps:wall:acct_k3v9p2wd'])
  })
})

it('puts the first cleanup confirmation ahead of per-agent amber findings', async () => {
  const { service } = setup({ scratch: {
    freeBytes: 100e9, totalBytes: 500e9, reclaimableBytes: 2e9, deletableBytes: 2e9,
    reportBytes: 0, autoEnabled: false, pressure: 'ok', scannedAt: T0, lastRun: null,
    trashBytes: 0, sessions: 1, foreign: 0, unregistered: 0, incomplete: false,
  }, panes: [blockedPane({ blockedSince: T0 - 10 * MIN })] } as Partial<HealthSnapshot>)
  const report = await service.evaluate()
  expect(report.findings[0].code).toBe('first-gc-confirm')
  expect(report.findings[0].detail.toLowerCase()).toContain('unpushed commits')
  expect(report.findings[0].detail).not.toContain('never deleted on their own')
})


describe('579: Dismiss on a hung pane is the human letting it go', () => {
  it('releases that finding\'s pane, and no other finding releases anything', async () => {
    const released: string[] = []
    const source = fakeSource({ panes: [blockedPane({ state: 'hung', blockedSince: null, lastAgentOutputAt: T0 - 25 * MIN }), blockedPane({ sessionId: 's2', paneId: 'p2' })] })
    const service = new WorkspaceHealthService(source, fakeActions(), { publish: () => {}, toast: () => {}, releaseHung: (f) => released.push(f.subject.sessionId!) }, () => clock.now)
    await service.evaluate()
    expect(service.dismiss('blocked-on-human:permission:s2')).toBe(true)
    expect(released).toEqual([])
    expect(service.dismiss('stuck-state:agent-hung:s1')).toBe(true)
    expect(released).toEqual(['s1'])
  })
  // 331 (571 × 579): with the liveness sweep's `stuck` (no recorded conversation) on it too, the shown finding is still
  // agent-hung, so the human's Dismiss frees the slot the hung pane holds.
  it('331: a hung pane with no recorded conversation is still released by its Dismiss', async () => {
    const released: string[] = []
    const liveness = { liveness: 'stuck' as const, cause: 'no-session', detail: 'no recorded conversation', relaunchable: true }
    const source = fakeSource({ panes: [blockedPane({ state: 'hung', blockedSince: null, lastAgentOutputAt: T0 - 25 * MIN, ownsForeground: true, liveness })] })
    const service = new WorkspaceHealthService(source, fakeActions(), { publish: () => {}, toast: () => {}, releaseHung: (f) => released.push(f.subject.sessionId!) }, () => clock.now)
    const report = await service.evaluate()
    expect(report.findings.map((f) => f.code)).toEqual(['agent-hung'])
    expect(service.dismiss('stuck-state:agent-hung:s1')).toBe(true)
    expect(released).toEqual(['s1'])
  })
})

describe('570: limit dismissal belongs to the stop, not a timer', () => {
  it('stays dismissed beyond the TTL, but a new stop is visible', async () => {
    const limited = (at: number) => blockedPane({ state: 'idle', blockedSince: null, transcript: { turnEnded: false, lastAt: at, mtime: at, limitStop: { kind: 'usage', at } } })
    const { service, source } = setup({ panes: [limited(T0)] })
    await service.evaluate()
    expect(service.dismiss('stuck-state:usage-limit-stop:s1')).toBe(true)
    clock.now += HEALTH_TTL_MS['stuck-state'] + MIN
    expect((await service.evaluate()).findings).toEqual([])
    source.set({ panes: [limited(clock.now)] })
    expect((await service.evaluate()).findings).toEqual([expect.objectContaining({ code: 'usage-limit-stop', since: clock.now })])
  })
})


it('570: a provider timestamp ahead of this clock keeps its exact dismissal identity', async () => {
  const at = T0 + MIN
  const { service } = setup({ panes: [blockedPane({ state: 'idle', blockedSince: null, transcript: { turnEnded: false, lastAt: at, mtime: at, limitStop: { kind: 'usage', at } } })] })
  const report = await service.evaluate()
  expect(report.findings[0].since).toBe(at)
  service.dismiss(report.findings[0].id)
  clock.now += 32 * MIN
  expect((await service.evaluate()).findings).toEqual([])
})
