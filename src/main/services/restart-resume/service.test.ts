import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONTINUE_ALL_PARALLEL, CONTINUE_STAGGER_MS, continueText, RestartResumeService, type PaneFacts, type RestartResumeDeps, type RestorePane, type RestoreResumeNeed, type RestoreRunSummary } from './service'

const BOOT = Date.parse('2026-09-15T06:20:00Z')
const CUT = BOOT - 5 * 60_000
const at = (ms: number) => new Date(ms).toISOString()
const j = (rows: unknown[]) => rows.map((r) => JSON.stringify(r))
const cutTail = [
  { type: 'user', timestamp: at(CUT - 60_000), message: { role: 'user', content: 'go' } },
  { type: 'assistant', timestamp: at(CUT), message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
]
const endedTail = [
  { type: 'user', timestamp: at(CUT - 60_000), message: { role: 'user', content: 'go' } },
  { type: 'assistant', timestamp: at(CUT), message: { id: 'm', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } },
]
const continuedTail = [...cutTail, { type: 'user', timestamp: at(BOOT + 90_000), message: { role: 'user', content: 'continue' } }, { type: 'assistant', timestamp: at(BOOT + 95_000), message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } }]
const codexCut = [{ type: 'event_msg', timestamp: at(CUT), payload: { type: 'task_started' } }]

function pane(paneId: string, extra: Partial<RestorePane> = {}): RestorePane {
  return { paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, projectId: 'proj', group: null, kind: 'claude', title: paneId, conversationId: `c-${paneId}`, archived: false, ...extra }
}

interface World {
  now: number
  panes: RestorePane[]
  facts: Record<string, PaneFacts>
  tails: Record<string, { lines: string[]; mtime: number }>
  prefs: { autoContinueInterrupted: boolean; autoResumeScheduledGraphNodes: boolean }
  runs: RestoreRunSummary[]
  needs: Record<string, RestoreResumeNeed[]>
  typed: Array<[string, string]>
  recovered: string[]
  resumed: Array<[string, string[]]>
  published: number
  submitted: boolean
  /** Inbox double: sessions whose composer is touched park; parked items wait here. */
  touched: Set<string>
  inbox: Record<string, number>
  /** Other agents' input pending or in flight for a session (founder.145 C1). */
  otherPending: Record<string, number>
  /** Delivery result override (heldForHuman etc.). */
  deliveryExtra: Record<string, unknown>
  /** graph.orphan: runs asked, and the reason the runner would give per run. */
  orphanChecked: string[]
  orphans: Record<string, string>
}

function world(over: Partial<World> = {}): { w: World; deps: RestartResumeDeps } {
  const w: World = { now: BOOT + 40_000, panes: [], facts: {}, tails: {}, prefs: { autoContinueInterrupted: false, autoResumeScheduledGraphNodes: true }, runs: [], needs: {}, typed: [], recovered: [], resumed: [], published: 0, submitted: true, touched: new Set(), inbox: {}, otherPending: {}, deliveryExtra: {}, orphanChecked: [], orphans: {}, ...over }
  const deps: RestartResumeDeps = {
    staggerMs: 0, // the stagger has its own test (154)
    bootAt: () => BOOT,
    previousLaunchAt: () => BOOT - 10 * 60_000,
    previousLastAliveAt: () => deps.bootAt() - 1000,
    // This fixture describes running nodes at a quick shutdown. Tests for
    // missing historical running evidence override this with an empty list.
    previousActiveTurns: () => Object.entries(w.needs).flatMap(([runId, needs]) => needs.flatMap(n => {
      const p = w.panes.find(p => p.paneId === n.paneId)
      return p && n.lastTurnAt != null ? [{ kind: 'graph' as const, paneId: p.paneId, conversationId: p.conversationId, cutAt: n.lastTurnAt, runId, nodeId: n.node }] : []
    })),
    now: () => w.now,
    prefs: () => w.prefs,
    listPanes: () => w.panes,
    paneFacts: (sid) => w.facts[sid] ?? { state: 'idle', draft: w.touched.has(sid) },
    readTail: async (p) => { const t = w.tails[p.paneId]; return t ? { lines: t.lines, omitted: false, mtime: t.mtime } : null },
    // The draft inbox as the service sees it: a touched composer parks the
    // item (it stays in the inbox); otherwise it is typed and delivered.
    submit: (sid, text) => {
      if (w.touched.has(sid)) {
        w.inbox[sid] = (w.inbox[sid] ?? 0) + 1
        return { decided: Promise.resolve({ parked: true, reason: 'someone has typed in this pane since Workspace last delivered to it, so its composer may hold their text' }), delivery: new Promise(() => {}) }
      }
      if (!w.deliveryExtra.heldForHuman) w.typed.push([sid, text])
      return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ confirmation: 'confirmed', typed: !w.deliveryExtra.heldForHuman, submitted: w.submitted && !w.deliveryExtra.heldForHuman, ...w.deliveryExtra }) }
    },
    pendingInput: (sid) => ({ own: w.inbox[sid] ?? 0, other: w.otherPending[sid] ?? 0 }),
    graph: {
      listRuns: () => w.runs,
      recover: async (runId) => { w.recovered.push(runId); const r = w.runs.find((x) => x.runId === runId); if (r) r.interrupted = false; return { ok: true } },
      resumeNeeds: async (runId) => ({ ok: true, needs: w.needs[runId] ?? [] }),
      orphan: (runId) => { w.orphanChecked.push(runId); return w.orphans[runId] ?? null },
      resume: async (runId, nodes) => {
        w.resumed.push([runId, nodes])
        const needs = w.needs[runId] ?? []
        const resumed = nodes.filter((n) => needs.some((x) => x.node === n && !x.blocked))
        w.needs[runId] = needs.filter((x) => !resumed.includes(x.node))
        return { ok: true, resumed, needs }
      },
    },
    publish: () => { w.published++ },
  }
  return { w, deps }
}

beforeEach(() => { vi.useRealTimers() })

describe('boot scan: detection (D38)', () => {
  it('marks a Claude pane whose transcript ends at a tool call before the restart, not one whose turn ended', async () => {
    const { w, deps } = world({ panes: [pane('a'), pane('b')], tails: { a: { lines: j(cutTail), mtime: CUT }, b: { lines: j(endedTail), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list().map((m) => m.paneId)).toEqual(['a'])
    expect(svc.list()[0]).toMatchObject({ source: 'transcript', cutAt: CUT, reason: 'stopped at a tool call with no result', sessionId: 's-a', title: 'a' })
    expect(svc.report()).toMatchObject({ bootAt: BOOT, scannedAt: w.now })
    expect(w.published).toBe(1)
  })

  it('marks a Codex pane with no task_complete', async () => {
    const { deps } = world({ panes: [pane('c', { kind: 'codex' })], tails: { c: { lines: j(codexCut), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list()).toMatchObject([{ paneId: 'c', reason: 'the task never completed' }])
  })

  it('a pane already working, or with no transcript, is never marked', async () => {
    const { deps } = world({ panes: [pane('a'), pane('n', { conversationId: null })], tails: { a: { lines: j(cutTail), mtime: CUT } }, facts: { 's-a': { state: 'working', draft: false } } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list()).toEqual([])
  })

  it('a pane archived at restore is marked (Continue wakes it)', async () => {
    const { deps } = world({ panes: [pane('z', { archived: true })], tails: { z: { lines: j(cutTail), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list()).toMatchObject([{ paneId: 'z', archived: true }])
  })

  it('a perma-bound pane whose supervisor owns its turns (scheduled, on-demand, unreadable) is never marked; an always-on one is (founder.145 C1)', async () => {
    const perma = (id: string, lifecycle: NonNullable<RestorePane['perma']>['lifecycle']) => pane(id, { perma: { id, lifecycle } })
    const { w, deps } = world({
      panes: [perma('sched', 'scheduled'), perma('demand', 'on-demand'), perma('unread', 'unknown'), perma('always', 'always-on'), pane('plain')],
      tails: Object.fromEntries(['sched', 'demand', 'unread', 'always', 'plain'].map((id) => [id, { lines: j(cutTail), mtime: CUT }])),
      prefs: { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true },
    })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    // Auto-continue typed into the always-on and the plain pane only, once each; the rest were never marked.
    expect(svc.list()).toEqual([])
    expect(w.typed.map(([sid]) => sid).sort()).toEqual(['s-always', 's-plain'])
    // Nor can a Continue reach a supervisor-owned pane by any other route.
    expect(await svc.continue('sched', 'ui')).toMatchObject({ status: 'refused' })
  })

  it('Continue refuses while ANOTHER agent\'s input is pending or in flight for the session — it takes the turn (founder.145 C1)', async () => {
    const { w, deps } = world({ panes: [pane('a')], tails: { a: { lines: j(cutTail), mtime: CUT } }, otherPending: { 's-a': 1 } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'refused', detail: expect.stringContaining('another message is on its way') })
    expect(w.typed).toEqual([])
    expect(svc.list()).toHaveLength(1) // still marked: the refresh clears it once that message lands and the agent works
    w.otherPending['s-a'] = 0
    expect((await svc.continue('a', 'ui')).status).toBe('typed')
  })

  it('does not type into anyone without the setting', async () => {
    const { w, deps } = world({ panes: [pane('a')], tails: { a: { lines: j(cutTail), mtime: CUT } } })
    await new RestartResumeService(deps).boot()
    expect(w.typed).toEqual([])
  })
})

describe('boot scan: graph runs (D44)', () => {
  const run = (runId: string, scheduled: boolean, interrupted = true): RestoreRunSummary => ({ runId, graph: scheduled ? 'prod-daily-report' : 'release', projectId: 'proj', scheduled, interrupted, finished: false })
  const need = (node: string, paneId: string, blocked?: string): RestoreResumeNeed => ({ node, paneId, sessionId: `s-${paneId}`, reason: 'the app restarted after this node was briefed', lastTurnAt: CUT, blocked })

  it('recovers every interrupted run and resumes a SCHEDULED run\'s cut-off nodes on its own', async () => {
    const { w, deps } = world({ panes: [pane('rep')], runs: [run('r1', true)], needs: { r1: [need('report', 'rep')] } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.recovered).toEqual(['r1'])
    expect(w.resumed).toEqual([['r1', ['report']]])
    expect(svc.list()).toEqual([])
    expect(svc.report().runs).toEqual([{ runId: 'r1', graph: 'prod-daily-report', scheduled: true, recovered: true, resumed: ['report'] }])
  })

  // 191: recovery un-pauses every interrupted run; one with no node to continue
  // read "in flight" forever. It goes back to interrupted instead.
  it('a recovered run with nothing to continue is handed back to interrupted; one with a cut node is not asked', async () => {
    const { w, deps } = world({
      panes: [pane('rep')],
      runs: [run('dead', true), run('alive', true), run('running-before', true, false)],
      needs: { dead: [{ node: 'brief', paneId: 'gone', reason: 'agent never became ready', rebrief: true, blocked: 'its pane is gone' }], alive: [need('report', 'rep')] },
      orphans: { dead: 'orphaned at restart: brief was briefed before 19:02' },
    })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.orphanChecked).toEqual(['dead'])
    expect(svc.report().runs.find((r) => r.runId === 'dead')).toMatchObject({ recovered: false, blocked: expect.stringContaining('orphaned at restart') })
    expect(svc.report().runs.find((r) => r.runId === 'alive')).toMatchObject({ recovered: true, resumed: ['report'] })
  })

  it('a run started by a human or agent is recovered but its nodes wait as Interrupted graph marks', async () => {
    const { w, deps } = world({ panes: [pane('impl')], runs: [run('r2', false)], needs: { r2: [need('implement', 'impl')] } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.recovered).toEqual(['r2'])
    expect(w.resumed).toEqual([])
    expect(svc.list()).toMatchObject([{ paneId: 'impl', source: 'graph', run: { runId: 'r2', nodeId: 'implement', graph: 'release', scheduled: false } }])
  })

  it('the scheduled-run setting off leaves scheduled nodes waiting; auto-continue on resumes every run', async () => {
    const a = world({ panes: [pane('rep')], runs: [run('r1', true)], needs: { r1: [need('report', 'rep')] }, prefs: { autoContinueInterrupted: false, autoResumeScheduledGraphNodes: false } })
    await new RestartResumeService(a.deps).boot()
    expect(a.w.resumed).toEqual([])
    const b = world({ panes: [pane('impl')], runs: [run('r2', false)], needs: { r2: [need('implement', 'impl')] }, prefs: { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true } })
    await new RestartResumeService(b.deps).boot()
    expect(b.w.resumed).toEqual([['r2', ['implement']]])
  })

  it('a node graph.resume blocks (someone typed) is marked parked, never resumed', async () => {
    const { w, deps } = world({ panes: [pane('rep')], runs: [run('r1', true)], needs: { r1: [need('report', 'rep', 'someone typed in this pane since the restart')] } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.resumed).toEqual([])
    expect(svc.list()).toMatchObject([{ paneId: 'rep', run: { nodeId: 'report' }, continue: { status: 'parked', detail: 'someone typed in this pane since the restart' } }])
  })

  it('F1: a scheduled node resumed at boot is NOT re-marked by its still-cut transcript, and with auto-continue on gets no second "continue"', async () => {
    const mk = (prefs: World['prefs']) => world({
      panes: [pane('rep')], runs: [run('r1', true)], needs: { r1: [need('report', 'rep')] },
      // The tail still ends at the pre-boot cut: Claude appends the resume prompt a moment later.
      tails: { rep: { lines: j(cutTail), mtime: CUT } }, prefs,
    })
    const a = mk({ autoContinueInterrupted: false, autoResumeScheduledGraphNodes: true })
    const svcA = new RestartResumeService(a.deps)
    await svcA.boot()
    expect(a.w.resumed).toEqual([['r1', ['report']]])
    expect(svcA.list()).toEqual([])
    const b = mk({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true })
    const svcB = new RestartResumeService(b.deps)
    await svcB.boot()
    expect(b.w.resumed).toEqual([['r1', ['report']]])
    expect(b.w.typed).toEqual([])
    expect(svcB.list()).toEqual([])
  })

  it('a graph node pane is not double-marked by its transcript, and undelivered / rebrief needs are left to graph.resume', async () => {
    const { deps } = world({
      panes: [pane('rep'), pane('u')], runs: [run('r2', false)], tails: { rep: { lines: j(cutTail), mtime: CUT }, u: { lines: j(endedTail), mtime: CUT } },
      needs: { r2: [need('report', 'rep'), { ...need('other', 'u'), undelivered: true }] },
    })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list().map((m) => [m.paneId, m.source])).toEqual([['rep', 'graph']])
  })

  it('a blocked recovery is reported and its nodes are not touched; a finished run is skipped', async () => {
    const { w, deps } = world({ panes: [pane('rep')], runs: [run('r1', true), { ...run('done', true, false), finished: true }], needs: { r1: [need('report', 'rep')] } })
    deps.graph.recover = async () => ({ ok: false, error: 'recovery blocked; nothing was changed', blocked: ['x: ended review has no VERDICT'] })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.resumed).toEqual([])
    expect(svc.report().runs).toEqual([{ runId: 'r1', graph: 'prod-daily-report', scheduled: true, recovered: false, resumed: [], error: 'recovery blocked; nothing was changed', blocked: 'x: ended review has no VERDICT' }])
  })
})

describe('Continue (draft-safe)', () => {
  async function booted(over: Partial<World> = {}) {
    const ctx = world({ panes: [pane('a')], tails: { a: { lines: j(cutTail), mtime: CUT } }, ...over })
    const svc = new RestartResumeService(ctx.deps)
    await svc.boot()
    return { ...ctx, svc }
  }

  it('types the continue line into an untouched composer and clears the mark', async () => {
    const { w, svc } = await booted()
    expect(await svc.continue('a', 'ui')).toEqual({ paneId: 'a', status: 'typed', detail: 'asked it to continue' })
    expect(w.typed).toEqual([['s-a', continueText(BOOT, 'Bash')]])
    expect(svc.list()).toEqual([])
  })

  it('a touched composer parks in the pane\'s inbox (WS-027) — nothing typed, the mark says so, and a second Continue never queues another', async () => {
    const { w, svc } = await booted({ touched: new Set(['s-a']) })
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'parked', detail: expect.stringContaining('waits in the pane\'s chip') })
    expect(w.typed).toEqual([])
    expect(w.inbox['s-a']).toBe(1)
    expect(svc.list()[0].continue).toMatchObject({ status: 'parked', via: 'ui' })
    expect(await svc.continue('a', 'mcp')).toMatchObject({ status: 'parked' })
    expect(await svc.continueAll('ui')).toMatchObject([{ paneId: 'a', status: 'parked' }])
    expect(w.inbox['s-a']).toBe(1)
  })

  it('a key that lands while the inbox is delivering leaves "continue" for the human (heldForHuman), never typed on the draft', async () => {
    const { w, svc } = await booted({ deliveryExtra: { heldForHuman: true } })
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'parked', detail: expect.stringContaining('left for you to send') })
    expect(w.typed).toEqual([])
    expect(svc.list()).toHaveLength(1)
  })

  it('refuses a working pane (and clears it) and a pane at a permission prompt', async () => {
    const working = await booted()
    working.w.facts['s-a'] = { state: 'working', draft: false }
    expect(await working.svc.continue('a', 'ui')).toMatchObject({ status: 'refused', detail: 'already working' })
    expect(working.svc.list()).toEqual([])
    const blocked = await booted({ facts: { 's-a': { state: 'blocked', draft: false } } })
    expect(await blocked.svc.continue('a', 'ui')).toMatchObject({ status: 'refused' })
    expect(blocked.w.typed).toEqual([])
  })

  it('refuses when the transcript moved past the cut since detection (someone else continued it)', async () => {
    const { w, svc } = await booted()
    w.tails.a = { lines: j(continuedTail), mtime: BOOT + 95_000 }
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'refused', detail: 'the agent has continued since' })
    expect(w.typed).toEqual([])
    expect(svc.list()).toEqual([])
  })

  it('refuses an unknown pane and never types twice for the same pane', async () => {
    const { w, svc } = await booted()
    expect((await svc.continue('nope', 'ui')).status).toBe('refused')
    await svc.continue('a', 'ui')
    expect((await svc.continue('a', 'ui')).status).toBe('refused')
    expect(w.typed).toHaveLength(1)
  })

  it('keeps the mark when the Enter was not sent (the agent is not reading input yet)', async () => {
    const { svc } = await booted({ submitted: false })
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'refused', detail: expect.stringContaining('typed but not submitted') })
    expect(svc.list()).toHaveLength(1)
  })

  it('a graph node continues through graph.resume, never with a bare "continue"', async () => {
    const { w, svc } = await booted({ panes: [pane('rep')], runs: [{ runId: 'r2', graph: 'release', projectId: 'proj', scheduled: false, interrupted: true, finished: false }], needs: { r2: [{ node: 'report', paneId: 'rep', sessionId: 's-rep', reason: 'restart' }] }, tails: {} })
    expect(await svc.continue('rep', 'ui')).toEqual({ paneId: 'rep', status: 'typed', detail: 'resumed report in release' })
    expect(w.resumed).toEqual([['r2', ['report']]])
    expect(w.typed).toEqual([])
    expect(svc.list()).toEqual([])
  })

  it('Continue all goes one pane after another and reports each', async () => {
    const { w, svc } = await booted({ panes: [pane('a'), pane('b'), pane('k')], tails: { a: { lines: j(cutTail), mtime: CUT }, b: { lines: j(cutTail), mtime: CUT }, k: { lines: j(cutTail), mtime: CUT } }, touched: new Set(['s-k']) })
    const rs = await svc.continueAll('mcp')
    expect(rs.map((r) => [r.paneId, r.status])).toEqual([['a', 'typed'], ['b', 'typed'], ['k', 'parked']])
    expect(w.typed.map(([s]) => s)).toEqual(['s-a', 's-b'])
    expect(svc.list().map((m) => m.paneId)).toEqual(['k'])
    // A subset, by pane id.
    expect((await svc.continueAll('ui', ['k'])).map((r) => r.status)).toEqual(['parked'])
  })
})

describe('auto-continue setting', () => {
  it('on: continues every interrupted agent once per boot, still draft-safe', async () => {
    const { w, deps } = world({ panes: [pane('a'), pane('k')], tails: { a: { lines: j(cutTail), mtime: CUT }, k: { lines: j(cutTail), mtime: CUT } }, touched: new Set(['s-k']), prefs: { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.typed).toEqual([['s-a', continueText(BOOT, 'Bash')]])
    expect(svc.list()).toMatchObject([{ paneId: 'k', continue: { status: 'parked', via: 'auto' } }])
    await svc.boot()
    expect(w.typed).toHaveLength(1)
  })
})

describe('auto-continue by default (154)', () => {
  const ON = { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true }
  const cut = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { lines: j(cutTail), mtime: CUT }]))
  const run = (runId: string, scheduled: boolean): RestoreRunSummary => ({ runId, graph: 'release', projectId: 'proj', scheduled, interrupted: true, finished: false })

  it('covers hand-run panes AND a human-started run\'s graph nodes, each once, graph nodes through graph.resume', async () => {
    const { w, deps } = world({ prefs: ON, panes: [pane('a'), pane('node')], tails: cut('a'), runs: [run('r1', false)], needs: { r1: [{ node: 'build', paneId: 'node', sessionId: 's-node', reason: 'briefed before the restart', lastTurnAt: CUT }] } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(w.typed).toEqual([['s-a', continueText(BOOT, 'Bash')]])
    expect(w.resumed).toEqual([['r1', ['build']]])
    expect(svc.list()).toEqual([])
    expect(svc.report().runs[0].resumed).toEqual(['build'])
    expect(svc.report().continuing).toEqual([])
    await svc.boot()
    expect(w.typed).toHaveLength(1)
    expect(w.resumed).toHaveLength(1)
  })

  it('keeps every guard on the automatic pass: a working pane, a prompt, a perma supervisor\'s pane, another pending message', async () => {
    const refusedNotices: Array<Array<{ title: string; detail: string }>> = []
    const { w, deps } = world({
      prefs: ON,
      panes: [pane('work'), pane('prompt'), pane('sched', { perma: { id: 'sched', lifecycle: 'scheduled' } }), pane('busy'), pane('ok')],
      tails: cut('work', 'prompt', 'sched', 'busy', 'ok'),
      facts: { 's-prompt': { state: 'blocked', draft: false } },
      otherPending: { 's-busy': 1 },
    })
    deps.notifyRefused = (r) => refusedNotices.push(r)
    // "work" starts working between detection and the pass.
    const svc = new RestartResumeService({ ...deps, paneFacts: (sid) => (sid === 's-work' && svc.list().length ? { state: 'working', draft: false } : deps.paneFacts(sid)) })
    await svc.boot()
    expect(w.typed).toEqual([['s-ok', continueText(BOOT, 'Bash')]])
    expect(svc.list().map((m) => [m.paneId, m.continue?.status, m.continue?.via])).toEqual([['prompt', 'refused', 'auto'], ['busy', 'refused', 'auto']])
    // One notice for the pass, only for panes still interrupted (not the one that is simply working).
    expect(refusedNotices).toEqual([[{ title: 'prompt', detail: 'waiting at a prompt only you can answer' }, { title: 'busy', detail: expect.stringContaining('another message is on its way') }]])
  })

  it('no refusal, no notice', async () => {
    const notices: unknown[] = []
    const { deps } = world({ prefs: ON, panes: [pane('a')], tails: cut('a') })
    await new RestartResumeService({ ...deps, notifyRefused: (r) => notices.push(r) }).boot()
    expect(notices).toEqual([])
  })

  it('staggered: starts CONTINUE_STAGGER_MS apart, never more than CONTINUE_ALL_PARALLEL in flight; the chip counts them down', async () => {
    vi.useFakeTimers()
    try {
      const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
      const { deps } = world({ prefs: ON, panes: ids.map((id) => pane(id)), tails: cut(...ids) })
      const started: Array<[string, number]> = []
      const t0 = Date.now()
      const svc = new RestartResumeService({ ...deps, staggerMs: undefined, submit: (sid, text, meta) => { started.push([sid, Date.now() - t0]); return deps.submit(sid, text, meta) } })
      const scan = svc.boot()
      await vi.advanceTimersByTimeAsync(0)
      expect(started.map(([, at]) => at)).toEqual([0])
      expect(svc.report().continuing).toHaveLength(5) // one typed already, five to go
      await vi.advanceTimersByTimeAsync(CONTINUE_STAGGER_MS * 5)
      await scan
      expect(started.map(([, at]) => at)).toEqual([0, 1, 2, 3, 4, 5].map((i) => i * CONTINUE_STAGGER_MS))
      expect(svc.report().continuing).toEqual([])
      expect(svc.list()).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('the gate never has more than CONTINUE_ALL_PARALLEL continues in flight, however slow they are', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => `q${i}`)
    const { deps } = world({ prefs: ON, panes: ids.map((id) => pane(id)), tails: cut(...ids) })
    let inFlight = 0, peak = 0
    const releases: Array<() => void> = []
    const svc = new RestartResumeService({ ...deps, submit: () => {
      inFlight++; peak = Math.max(peak, inFlight)
      const decided = new Promise<{ parked: boolean }>((r) => releases.push(() => { inFlight--; r({ parked: false }) }))
      return { decided, delivery: decided.then(() => ({ typed: true, submitted: true, confirmation: 'confirmed' as const })) }
    } })
    const scan = svc.boot()
    for (let i = 0; i < 50 && releases.length < ids.length; i++) { await new Promise((r) => setTimeout(r, 0)); releases.splice(0).forEach((r) => r()) }
    await scan
    expect(peak).toBeLessThanOrEqual(CONTINUE_ALL_PARALLEL)
    expect(peak).toBeGreaterThan(1)
  })

  it('a parked continue is withdrawn — never typed late — once the agent takes a turn of its own (the human sent their prompt)', async () => {
    const { w, deps } = world({ prefs: ON, panes: [pane('k')], tails: cut('k'), touched: new Set(['s-k']) })
    let wanted: (() => boolean) | undefined
    let settle!: (r: { confirmation?: 'confirmed'; typed: boolean; submitted: boolean; withdrawn?: boolean }) => void
    let turnAt: number | undefined
    const svc = new RestartResumeService({
      ...deps,
      turnSeenAt: () => turnAt,
      submit: (_sid, _text, meta) => {
        wanted = meta?.stillWanted
        return { decided: Promise.resolve({ parked: true, reason: 'someone is writing in this pane' }), delivery: new Promise((r) => { settle = r }) }
      },
    })
    await svc.boot()
    expect(svc.list()).toMatchObject([{ paneId: 'k', continue: { status: 'parked', via: 'auto' } }])
    expect(wanted!()).toBe(true)
    turnAt = Date.now() + 1 // the human's own prompt ran: a Stop hook
    expect(wanted!()).toBe(false)
    settle({ typed: false, submitted: false, withdrawn: true }) // what the inbox does with it
    await new Promise((r) => setTimeout(r, 0))
    expect(svc.list()).toEqual([])
    expect(w.typed).toEqual([])
  })

  it('a parked continue that the inbox types later (WS-027 r8 idle redelivery) clears the mark', async () => {
    const { deps } = world({ prefs: ON, panes: [pane('k')], tails: cut('k') })
    let settle!: (r: { confirmation?: 'confirmed'; typed: boolean; submitted: boolean }) => void
    const svc = new RestartResumeService({ ...deps, submit: () => ({ decided: Promise.resolve({ parked: true, reason: 'touched' }), delivery: new Promise((r) => { settle = r }) }) })
    await svc.boot()
    expect(svc.list()).toHaveLength(1)
    settle({ typed: true, submitted: true, confirmation: 'confirmed' as const })
    await new Promise((r) => setTimeout(r, 0))
    expect(svc.list()).toEqual([])
  })

  it('the continue line: boot time, the last tool, at most ~40 tokens, never a bare "continue"', () => {
    const boot = new Date(2026, 8, 16, 9, 7).getTime()
    expect(continueText(boot, 'Bash')).toBe('Workspace restarted at 09:07 while you were mid-turn; continue where you left off (last tool: Bash).')
    expect(continueText(boot)).toBe('Workspace restarted at 09:07 while you were mid-turn; continue where you left off.')
    const long = continueText(boot, 'mcp__hormesis-workspace__workspace_layout_openPreview\n; rm -rf /')
    expect(long).not.toMatch(/[\n/ ]rm|;\s*rm/)
    // A conservative token estimate for English + identifiers: ≤ 40.
    for (const text of [continueText(boot, 'Bash'), long]) {
      const tokens = text.split(/(?<=[\s_.:;()-])|(?=[\s_.:;()-])/).filter((t) => t.trim()).length
      expect(tokens, text).toBeLessThanOrEqual(40)
    }
  })
})

describe('refresh', () => {
  it('clears a mark once the pane works, its transcript moves past the cut, or it goes away; keeps the rest', async () => {
    const { w, deps } = world({ panes: [pane('a'), pane('b'), pane('c'), pane('d')], tails: { a: { lines: j(cutTail), mtime: CUT }, b: { lines: j(cutTail), mtime: CUT }, c: { lines: j(cutTail), mtime: CUT }, d: { lines: j(cutTail), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    expect(svc.list()).toHaveLength(4)
    w.facts['s-a'] = { state: 'working', draft: false }
    w.tails.b = { lines: j(continuedTail), mtime: BOOT + 95_000 }
    w.panes = w.panes.filter((p) => p.paneId !== 'c')
    const before = w.published
    await svc.refresh()
    expect(svc.list().map((m) => m.paneId)).toEqual(['d'])
    expect(w.published).toBe(before + 1)
    // Nothing changed: no publish.
    await svc.refresh()
    expect(w.published).toBe(before + 1)
  })

  it('follows a pane to its new session (respawn) and clears a graph mark once the run no longer needs it', async () => {
    const { w, deps } = world({ panes: [pane('rep')], runs: [{ runId: 'r2', graph: 'release', projectId: 'proj', scheduled: false, interrupted: true, finished: false }], needs: { r2: [{ node: 'report', paneId: 'rep', sessionId: 's-rep', reason: 'restart' }] } })
    const svc = new RestartResumeService(deps)
    await svc.boot()
    w.panes = [pane('rep', { sessionId: 's-rep-2' })]
    await svc.refresh()
    expect(svc.list()[0].sessionId).toBe('s-rep-2')
    w.needs.r2 = []
    await svc.refresh()
    expect(svc.list()).toEqual([])
  })

  it('before the boot scan, refresh does nothing', async () => {
    const { w, deps } = world({ panes: [pane('a')], tails: { a: { lines: j(cutTail), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    await svc.refresh()
    expect(svc.list()).toEqual([])
    expect(w.published).toBe(0)
  })
})

describe('timers', () => {
  it('start schedules the boot scan after the delay and refreshes after that; stop clears both', async () => {
    vi.useFakeTimers()
    const { w, deps } = world({ panes: [pane('a')], tails: { a: { lines: j(cutTail), mtime: CUT } } })
    const svc = new RestartResumeService(deps)
    svc.start(1000, 500)
    expect(svc.list()).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(svc.list()).toHaveLength(1)
    w.facts['s-a'] = { state: 'working', draft: false }
    await vi.advanceTimersByTimeAsync(500)
    expect(svc.list()).toEqual([])
    svc.stop()
    vi.useRealTimers()
  })
})


describe('252: an interruption belongs to just the next launch', () => {
  const time = (hhmm: string) => Date.parse(`2026-09-28T${hhmm}:00+03:00`)
  const tailAt = (cut: number) => ({ lines: j(cutTail.map(r => ({ ...r, timestamp: at(cut) }))), mtime: cut })
  function launch(boot: number, previous: number | null, cut: number, extra: Partial<World> = {}) {
    const h = world({ now: boot + 10_000, panes: [pane('martin')], tails: { martin: tailAt(cut) },
      prefs: { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true }, ...extra })
    h.deps.bootAt = () => boot
    Object.assign(h.deps, { previousLaunchAt: () => previous })
    return { ...h, svc: new RestartResumeService(h.deps) }
  }

  it('replays QA: 15:25 kill, 16:01 zero, 16:02 Ada only, 16:05 Alex only; Martin stays manual', async () => {
    // QA's retained transcript last called Bash at 15:18:15.408; killed at 15:25.
    // Both scans report 0 graph nodes. Reprint/readiness may hide a live pane
    // at one scan; the same old transcript becomes visible on another boot.
    const cut = time('15:18') + 15_408
    const first = launch(time('16:01'), time('15:18'), cut, { facts: { 's-martin': { state: 'working', draft: false } } })
    await first.svc.boot()
    expect(first.svc.list()).toEqual([])
    for (const [boot, previous, fresh, freshCut] of [
      ['16:02', '16:01', 'ada', '16:01'], ['16:05', '16:02', 'alex', '16:04'],
    ]) {
      const h = launch(time(boot), time(previous), cut, { panes: [pane('martin'), pane(fresh)],
        tails: { martin: tailAt(cut), [fresh]: tailAt(time(freshCut) + 30_000) },
        facts: boot === '16:02' ? { 's-martin': { state: 'working', draft: false } } : {} })
      await h.svc.boot()
      expect(h.w.typed.map(([sid]) => sid)).toEqual([`s-${fresh}`])
      if (boot === '16:05') {
        expect(h.svc.list().map(m => m.paneId)).toEqual(['martin'])
        expect((await h.svc.continue('martin', 'ui')).status).toBe('typed')
      } else expect(h.svc.list()).toEqual([])
    }
  })

  it.each(['working', 'unreadable', 'disabled', 'declined', 'continued'] as const)('consumes even a %s decision at the first launch, within the age cap', async mode => {
    const cut = BOOT - 60_000
    const first = launch(BOOT, BOOT - 120_000, cut)
    if (mode === 'working') first.w.facts['s-martin'] = { state: 'working', draft: false }
    if (mode === 'unreadable') delete first.w.tails.martin
    if (mode === 'disabled') first.w.prefs.autoContinueInterrupted = false
    if (mode === 'declined') first.w.facts['s-martin'] = { state: 'blocked', draft: false }
    await first.svc.boot()
    const next = launch(BOOT + 60_000, BOOT, cut)
    await next.svc.boot()
    expect(next.w.typed).toEqual([])
    expect(next.svc.list()).toHaveLength(1)
  })

  it('a rescan after a zero scan cannot revive a missed turn in the same launch', async () => {
    const h = launch(BOOT, BOOT - 120_000, BOOT - 60_000, { facts: { 's-martin': { state: 'working', draft: false } } })
    await h.svc.boot()
    h.w.facts = {}
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
    expect(h.svc.list()).toHaveLength(1)
  })

  it('a previous-generation turn is consumed even when under 15 minutes old', async () => {
    const h = launch(BOOT, BOOT - 60_000, BOOT - 120_000)
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
  })

  it('a turn from the previous launch is stale after 15 minutes', async () => {
    const h = launch(BOOT, BOOT - 60 * 60_000, BOOT - 16 * 60_000)
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
    expect(h.svc.list()).toHaveLength(1)
  })

  it('missing launch evidence fails closed, with manual Continue still available', async () => {
    const h = launch(BOOT, null, BOOT - 60_000)
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
    expect((await h.svc.continue('martin', 'mcp')).status).toBe('typed')
  })

  it('a genuinely new turn in the previous launch may continue once', async () => {
    const h = launch(BOOT, BOOT - 120_000, BOOT - 60_000)
    await h.svc.boot()
    expect(h.w.typed).toHaveLength(1)
    await h.svc.boot()
    expect(h.w.typed).toHaveLength(1)
  })

  it.each(['claude', 'codex'] as const)('uses event time, not a newly touched file, for %s', async kind => {
    const h = launch(BOOT, BOOT - 60_000, BOOT - 120_000)
    h.w.panes[0].kind = kind
    if (kind === 'codex') h.w.tails.martin.lines = j([{ type: 'event_msg', timestamp: at(BOOT - 120_000), payload: { type: 'task_started' } }])
    h.w.tails.martin.mtime = BOOT + 1000
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
    expect(h.svc.list()).toHaveLength(1)
  })

  it.each([['fresh', BOOT - 60_000, true], ['consumed', BOOT - 180_000, false], ['stale', BOOT - 16 * 60_000, false], ['unknown', undefined, false]] as const)('scheduled graph nodes obey the same gate: %s', async (label, lastTurnAt, allowed) => {
    const h = launch(BOOT, label === 'stale' ? BOOT - 60 * 60_000 : BOOT - 120_000, BOOT - 60_000, {
      prefs: { autoContinueInterrupted: false, autoResumeScheduledGraphNodes: true },
      runs: [{ runId: 'r', graph: 'daily', projectId: 'proj', scheduled: true, interrupted: true, finished: false }],
      needs: { r: [{ node: 'n', paneId: 'martin', sessionId: 's-martin', reason: 'cut', lastTurnAt }] },
    })
    if (label === 'stale') h.deps.previousActiveTurns = () => []
    await h.svc.boot()
    expect(h.w.resumed).toEqual(allowed ? [['r', ['n']]] : [])
    if (!allowed) {
      expect(h.svc.list()).toMatchObject([{ source: 'graph' }])
      expect((await h.svc.continue('martin', 'ui')).status).toBe('typed')
    }
  })

  it('withdraws automatic queued input if the boundary becomes invalid or shutdown begins', async () => {
    const h = launch(BOOT, BOOT - 120_000, BOOT - 60_000)
    const log = vi.fn(); h.deps.log = log
    let settle!: (r: { typed: boolean; submitted: boolean; withdrawn: boolean }) => void
    let wanted: (() => boolean) | undefined
    h.deps.submit = (_sid, _text, meta) => {
      wanted = meta?.stillWanted
      return { decided: Promise.resolve({ parked: true }), delivery: new Promise(resolve => { settle = resolve }) }
    }
    await h.svc.boot()
    expect(wanted?.()).toBe(true)
    h.deps.previousLastAliveAt = () => null
    expect(wanted?.()).toBe(false)
    expect(log.mock.calls.flat()).toContain('[restart-resume] pane martin: skipped: consumed')
    settle({ typed: false, submitted: false, withdrawn: true })
    await vi.waitFor(() => expect(h.svc.list()[0]?.continue).toMatchObject({ status: 'refused', detail: expect.stringContaining('skipped: consumed') }))
    h.deps.previousLastAliveAt = () => BOOT - 1000
    h.svc.stop()
    expect(wanted?.()).toBe(false)
  })

  it('rechecks launch evidence after the last tail read, before queuing input', async () => {
    const h = launch(BOOT, BOOT - 120_000, BOOT - 60_000)
    const read = h.deps.readTail
    let reads = 0
    h.deps.readTail = async (...args) => {
      if (++reads === 2) h.deps.previousLastAliveAt = () => null
      return read(...args)
    }
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
  })

  it('logs pane IDs and decisions without transcript/prompt text', async () => {
    const cases = [
      { previous: BOOT - 120_000, cut: BOOT - 60_000, decision: 'continued' },
      { previous: BOOT - 60_000, cut: BOOT - 120_000, decision: 'skipped: consumed' },
      { previous: BOOT - 60 * 60_000, cut: BOOT - 16 * 60_000, decision: 'skipped: stale' },
    ]
    for (const c of cases) {
      const h = launch(BOOT, c.previous, c.cut)
      const log = vi.fn(); h.deps.log = log
      h.w.tails.martin.lines.unshift(JSON.stringify({ type: 'user', timestamp: at(c.cut - 1), message: { content: 'private-prompt-marker' } }))
      await h.svc.boot()
      expect(log.mock.calls.flat()).toContain(`[restart-resume] pane martin: ${c.decision}`)
      expect(log.mock.calls.flat().join(' ')).not.toContain('private-prompt-marker')
    }
  })

})


describe('252 r2: previous last-alive, not reopen or brief age', () => {
  const setup = (cut: number, alive: number, activeTurns: unknown[] = [], graph = false) => {
    const h = world({ now: BOOT + 10_000, panes: [pane('a')],
      prefs: { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true },
      tails: { a: { lines: j(cutTail.map(r => ({ ...r, timestamp: at(cut) }))), mtime: cut } },
      ...(graph ? { runs: [{ runId: 'r', graph: 'daily', projectId: 'proj', scheduled: true, interrupted: true, finished: false }], needs: { r: [{ node: 'n', paneId: 'a', sessionId: 's-a', reason: 'cut', lastTurnAt: cut }] } } : {}),
    })
    h.deps.previousLaunchAt = () => alive - 60 * 60_000
    Object.assign(h.deps, { previousLastAliveAt: () => alive, previousActiveTurns: () => activeTurns })
    return { ...h, svc: new RestartResumeService(h.deps) }
  }

  it('P3: scheduled node briefed 30 minutes earlier and running at last-alive resumes once', async () => {
    const cut = BOOT - 30 * 60_000
    const h = setup(cut, BOOT - 1000, [{ kind: 'graph', paneId: 'a', conversationId: 'c-a', cutAt: cut, runId: 'r', nodeId: 'n' }], true)
    await h.svc.boot(); await h.svc.boot()
    expect(h.w.resumed).toEqual([['r', ['n']]])
  })

  it('P4: a tool still in flight at last-alive resumes even after a 20-minute quiet call', async () => {
    const cut = BOOT - 20 * 60_000
    const h = setup(cut, BOOT - 1000, [{ kind: 'tool', paneId: 'a', conversationId: 'c-a', cutAt: cut }])
    await h.svc.boot()
    expect(h.w.typed).toHaveLength(1)
  })

  it.each([12, 72])('a turn active just before shutdown resumes after %i hours switched off', async hours => {
    const alive = BOOT - hours * 60 * 60_000
    const h = setup(alive - 2 * 60_000, alive)
    await h.svc.boot()
    expect(h.w.typed).toHaveLength(1)
  })

  it('an old quiet turn with no last-alive in-flight evidence stays manual', async () => {
    const h = setup(BOOT - 20 * 60_000, BOOT - 1000)
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
  })

  it.each(['missing', 'future', 'before-previous'])('invalid last-alive (%s) denies automatic input', async kind => {
    const h = setup(BOOT - 60_000, BOOT - 1000)
    h.deps.previousLastAliveAt = () => kind === 'missing' ? null : kind === 'future' ? BOOT + 1 : BOOT - 2 * 60 * 60_000
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
  })

  it.each(['conversation', 'time', 'node', 'generation'])('in-flight exceptions cannot bypass %s identity', async mismatch => {
    const cut = BOOT - 30 * 60_000
    const active = { kind: 'graph', paneId: 'a', conversationId: 'c-a', cutAt: cut, runId: 'r', nodeId: 'n' }
    const h = setup(cut, BOOT - 1000, [active], true)
    if (mismatch === 'conversation') active.conversationId = 'another'
    if (mismatch === 'time') active.cutAt++
    if (mismatch === 'node') active.nodeId = 'another'
    if (mismatch === 'generation') h.deps.previousLaunchAt = () => BOOT - 20 * 60_000
    await h.svc.boot()
    expect(h.w.resumed).toEqual([])
  })

  it('activity after the last heartbeat is bounded by one cadence, never arbitrary time while off', async () => {
    const alive = BOOT - 12 * 60 * 60_000
    const gap = setup(alive + 10_000, alive)
    await gap.svc.boot()
    expect(gap.w.typed).toHaveLength(1)
    const later = setup(alive + 60_000, alive)
    await later.svc.boot()
    expect(later.w.typed).toEqual([])
  })

  it('elapsed time after reopening does not age the previous last-alive stamp', async () => {
    const h = setup(BOOT - 60_000, BOOT - 1000)
    h.w.now = BOOT + 60 * 60_000
    await h.svc.boot()
    expect(h.w.typed).toHaveLength(1)
  })


  it('after-boot evidence is rejected even though the previous-last-alive path bypasses the 24-hour overlay', async () => {
    const h = setup(BOOT + 5000, BOOT - 1000, [{ kind: 'tool', paneId: 'a', conversationId: 'c-a', cutAt: BOOT + 5000 }])
    await h.svc.boot()
    expect(h.w.typed).toEqual([])
    expect(h.svc.list()).toEqual([])
  })

})
