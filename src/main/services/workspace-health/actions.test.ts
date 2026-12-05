import { describe, expect, it, vi } from 'vitest'
import { createHealthActions, undeliveredBriefFor, type HealthActionDeps } from './actions'

/** Every Health action goes through an API that already exists. */

function deps(over: Partial<HealthActionDeps> = {}): HealthActionDeps & Record<string, ReturnType<typeof vi.fn>> {
  return {
    navigate: vi.fn(),
    openOverlay: vi.fn(),
    findPane: vi.fn((ref) => (ref.paneId === 'gone' ? null : { tabId: 't1', paneId: ref.paneId ?? 'p1', sessionId: ref.sessionId ?? 's1', domainId: 'proj' })),
    resumeRun: vi.fn(async (_id, opts) => ({ ok: true, needs: [{ node: 'build', reason: 'held' }], resumed: opts.apply ? ['build'] : [] })),
    recoverRun: vi.fn(async () => ({ ok: true, plan: [{ node: 'implement', action: 'remap-session', detail: '' }] })),
    prune: vi.fn(async (body) => body.dryRun
      ? { status: 200, body: { planId: 'gc_1', summary: 'Close 2 idle agents', candidates: [{ paneId: 'a' }, { paneId: 'b' }] } }
      : { status: 200, body: { ok: true, results: [{ outcome: 'closed' }, { outcome: 'skipped' }] } }),
    findInteraction: vi.fn(async (id) => (id === 'i1'
      ? { id: 'i1', at: 1000, status: 'delivered' as const, kind: 'review' as const, text: 'Review the fix', truncated: false, source: { sessionId: 'lead', title: 'Orchestrator' }, target: { sessionId: 's1', paneId: 'p1', title: 'Ada' } }
      : undefined)),
    paneActivity: vi.fn(() => ({ state: 'idle', lastHumanInputAt: 0 })),
    deliver: vi.fn(async () => ({ httpStatus: 200, body: { ok: true, submitted: true, confirmed: true, confirmation: 'transcript' } })),
    nudgeRepaint: vi.fn(),
    relaunch: vi.fn(),
    continueInterrupted: vi.fn(async (paneId) => (paneId === 'keyed' ? { status: 'parked' as const, detail: 'you typed in this pane since the restart' } : { status: 'typed' as const, detail: 'typed "continue"' })),
    interruptedTitle: vi.fn((paneId) => (paneId === 'gone' ? null : 'Ada')),
    hungTitle: vi.fn((paneId) => (paneId === 'back' ? null : 'Ada')),
    restartHung: vi.fn((paneId) => paneId !== 'raced'),
    ...over,
  } as never
}

describe('Workspace Health actions', () => {
  it('open-pane navigates through the renderer navigation channel', async () => {
    const d = deps()
    expect(await createHealthActions(d).openPane({ paneId: 'p9' })).toMatchObject({ ok: true })
    expect(d.navigate).toHaveBeenCalledWith({ domainId: 'proj', tabId: 't1', paneId: 'p9' })
    expect(await createHealthActions(d).openPane({ paneId: 'gone' })).toMatchObject({ ok: false })
  })

  it('graph-resume calls graph.resume (dry run, then apply) for the named nodes', async () => {
    const d = deps()
    const a = createHealthActions(d)
    expect(await a.graphResume('r1', ['build'], false)).toMatchObject({ ok: true, applied: false, summary: 'would resume build' })
    expect(d.resumeRun).toHaveBeenLastCalledWith('r1', { apply: false, nodes: ['build'] })
    expect(await a.graphResume('r1', ['build'], true)).toMatchObject({ applied: true, summary: 'resumed build' })
    expect(d.resumeRun).toHaveBeenLastCalledWith('r1', { apply: true, nodes: ['build'] })
  })

  it('graph-recover calls graph.recover', async () => {
    const d = deps()
    expect(await createHealthActions(d).graphRecover('r1', true)).toMatchObject({ ok: true, applied: true, summary: 'recovered — implement: remap-session' })
    expect(d.recoverRun).toHaveBeenCalledWith('r1', { apply: true })
  })

  it("archive-idle previews prune's plan and applies only that plan, never a fresh one (R3)", async () => {
    const d = deps()
    const a = createHealthActions(d)
    const preview = await a.archiveIdle('2h', false, { via: 'mcp', callerSessionId: 'lead' })
    expect(preview).toMatchObject({ applied: false, summary: 'Close 2 idle agents: a, b', applyWith: { planId: 'gc_1', paneIds: ['a', 'b'] } })
    expect(d.prune).toHaveBeenCalledTimes(1)
    expect(d.prune).toHaveBeenLastCalledWith({ dryRun: true, action: 'close', olderThan: '2h' }, 'lead')

    // apply without the previewed plan is refused, and nothing is pruned
    expect(await a.archiveIdle('2h', true, { via: 'mcp', callerSessionId: 'lead' })).toMatchObject({ ok: false, applied: false, error: expect.stringContaining('planId and paneIds') })
    expect(await a.archiveIdle('2h', true, { via: 'ui', planId: 'gc_1', paneIds: [] })).toMatchObject({ ok: false })
    expect(d.prune).toHaveBeenCalledTimes(1)

    expect(await a.archiveIdle('2h', true, { via: 'ui', ...preview.applyWith })).toMatchObject({ applied: true, summary: 'closed 1 idle pane(s), 1 skipped or failed on re-check' })
    expect(d.prune).toHaveBeenCalledTimes(2)
    expect(d.prune).toHaveBeenLastCalledWith({ dryRun: false, action: 'close', planId: 'gc_1', paneIds: ['a', 'b'] }, null)
  })

  it('resend-input re-delivers through queueInput with the original kind, and never types over a human draft', async () => {
    const d = deps()
    const a = createHealthActions(d)
    expect(await a.resendInput('i1', false, { via: 'mcp' })).toMatchObject({ applied: false })
    expect(d.deliver).not.toHaveBeenCalled()
    expect(await a.resendInput('i1', true, { via: 'mcp' })).toMatchObject({ ok: true, applied: true, summary: 'resent to Ada (confirmed in transcript)' })
    expect(d.deliver).toHaveBeenCalledWith(expect.objectContaining({ sourceSessionId: 'lead', targetSessionId: 's1', kind: 'review', prompt: expect.stringContaining('Review the fix') }))

    const typing = deps({ paneActivity: vi.fn(() => ({ state: 'idle', lastHumanInputAt: 5000 })) })
    expect(await createHealthActions(typing).resendInput('i1', true, { via: 'mcp' })).toMatchObject({ ok: false, error: expect.stringContaining('draft') })
    expect(typing.deliver).not.toHaveBeenCalled()
    expect(await a.resendInput('missing', true, { via: 'mcp' })).toMatchObject({ ok: false })
  })

  it('resend-input refuses input still pending: it may be queued unsubmitted in the recipient (R4)', async () => {
    const d = deps({ findInteraction: vi.fn(async () => ({ id: 'i9', at: 1000, status: 'pending' as const, kind: 'review' as const, text: 'Review the fix', truncated: false, source: { sessionId: 'lead', title: 'Orchestrator' }, target: { sessionId: 's1', paneId: 'p1', title: 'Ada' } })) })
    const a = createHealthActions(d)
    expect(await a.resendInput('i9', false, { via: 'ui' })).toMatchObject({ ok: false, error: expect.stringContaining('never submitted') })
    expect(await a.resendInput('i9', true, { via: 'mcp' })).toMatchObject({ ok: false, applied: false })
    expect(d.deliver).not.toHaveBeenCalled()
  })

  it('524: resend-input refuses a message its sender withdrew: resending would undo the withdrawal', async () => {
    const d = deps({ findInteraction: vi.fn(async () => ({ id: 'i8', at: 1000, status: 'withdrawn' as const, kind: 'review' as const, text: 'Review the fix', truncated: false, source: { sessionId: 'lead', title: 'Orchestrator' }, target: { sessionId: 's1', paneId: 'p1', title: 'Ada' } })) })
    expect(await createHealthActions(d).resendInput('i8', true, { via: 'mcp' })).toMatchObject({ ok: false, applied: false, error: expect.stringContaining('withdrew') })
    expect(d.deliver).not.toHaveBeenCalled()
  })

  it('restart-app relaunches only on apply; reevaluate nudges a repaint; settings opens the overlay', async () => {
    const d = deps()
    const a = createHealthActions(d)
    await a.restartApp(false)
    expect(d.relaunch).not.toHaveBeenCalled()
    await a.restartApp(true)
    expect(d.relaunch).toHaveBeenCalledTimes(1)
    await a.reevaluate('s1')
    expect(d.nudgeRepaint).toHaveBeenCalledWith('s1')
    await a.openSettings()
    expect(d.openOverlay).toHaveBeenCalledWith('settings')
  })

  it('continue-interrupted (D38): dry run says what would be typed; apply goes through restart-resume, parked is not a failure', async () => {
    const d = deps()
    const a = createHealthActions(d)
    expect(await a.continueInterrupted('p1', false)).toMatchObject({ ok: true, applied: false, summary: expect.stringContaining('would type "continue" into Ada') })
    expect(d.continueInterrupted).not.toHaveBeenCalled()
    expect(await a.continueInterrupted('p1', true)).toMatchObject({ ok: true, applied: true, summary: 'Ada: typed "continue"' })
    expect(d.continueInterrupted).toHaveBeenCalledWith('p1')
    expect(await a.continueInterrupted('keyed', true)).toMatchObject({ ok: true, applied: false, summary: expect.stringContaining('parked') })
    expect(await a.continueInterrupted('gone', true)).toMatchObject({ ok: false })
  })

  it('restart-hung (579): the dry run says it ends the turn, and a pane that came back is never restarted', async () => {
    const d = deps()
    const a = createHealthActions(d)
    expect(await a.restartHung('p1', false)).toMatchObject({ ok: true, applied: false, summary: expect.stringContaining('ends its current turn') })
    expect(d.restartHung).not.toHaveBeenCalled()
    expect(await a.restartHung('p1', true)).toMatchObject({ ok: true, applied: true })
    expect(d.restartHung).toHaveBeenCalledWith('p1')
    vi.mocked(d.restartHung).mockClear()
    expect(await a.restartHung('back', true)).toMatchObject({ ok: false })
    expect(d.restartHung).not.toHaveBeenCalled()
    expect(await a.restartHung('raced', true)).toMatchObject({ ok: false })
  })
})

describe('571: Restart on a pane with no working agent', () => {
  const brief = { text: 'Review 881', kind: 'review' as const, sourceSessionId: 'lead', sourceTitle: 'PROD Lead', at: Date.UTC(2026, 10, 5, 4, 43) }
  const withRestart = (over: Partial<HealthActionDeps> = {}) => deps({ restartPane: vi.fn(() => 's-new'), undeliveredBrief: vi.fn(async () => brief), waitingAt: vi.fn(() => ({ title: 'Norah', waiting: 0 })), ...over })

  it('a dry run says what it would do and touches nothing', async () => {
    const d = withRestart()
    expect(await createHealthActions(d).restartAgent('p1', false)).toMatchObject({ ok: true, applied: false, summary: 'would start its agent again and resend its brief' })
    expect(d.restartPane).not.toHaveBeenCalled()
    expect(d.deliver).not.toHaveBeenCalled()
  })

  it('apply restarts it and resends the brief to the NEW session, labelled, on the same task', async () => {
    const d = withRestart({ undeliveredBrief: vi.fn(async () => ({ ...brief, taskId: 'T-ABC123' })) })
    expect(await createHealthActions(d).restartAgent('p1', true)).toMatchObject({ ok: true, applied: true })
    expect(d.restartPane).toHaveBeenCalledWith(expect.objectContaining({ tabId: 't1', paneId: 'p1' }))
    expect(d.deliver).toHaveBeenCalledWith(expect.objectContaining({ sourceSessionId: 'lead', targetSessionId: 's-new', kind: 'review', continuesTask: 'T-ABC123', prompt: expect.stringMatching(/review from PROD Lead at 04:43Z never reached this pane[\s\S]*Review 881/) }))
  })

  it('no brief on record: it starts the agent and says the lead must send one', async () => {
    const d = withRestart({ undeliveredBrief: vi.fn(async () => null) })
    expect((await createHealthActions(d).restartAgent('p1', false)).summary).toMatch(/no brief is on record/)
    await createHealthActions(d).restartAgent('p1', true)
    expect(d.deliver).not.toHaveBeenCalled()
  })

  it('refuses a working agent, a pane someone just used, and a pane that is gone', async () => {
    const working = withRestart({ paneActivity: vi.fn(() => ({ state: 'working', lastHumanInputAt: 0 })) })
    expect(await createHealthActions(working).restartAgent('p1', true)).toMatchObject({ ok: false })
    expect(working.restartPane).not.toHaveBeenCalled()
    const used = withRestart({ paneActivity: vi.fn(() => ({ state: 'idle', lastHumanInputAt: Date.now() - 1_000 })) })
    expect(await createHealthActions(used).restartAgent('p1', true)).toMatchObject({ ok: false })
    expect(used.restartPane).not.toHaveBeenCalled()
    expect(await createHealthActions(withRestart()).restartAgent('gone', true)).toMatchObject({ ok: false })
  })

  it('a pane that cannot start again says so, and nothing is resent', async () => {
    const d = withRestart({ restartPane: vi.fn(() => null) })
    expect(await createHealthActions(d).restartAgent('p1', true)).toMatchObject({ ok: false })
    expect(d.deliver).not.toHaveBeenCalled()
  })
})

describe('571: which brief never reached a pane', () => {
  const rec = (at: number, status: string, o: Record<string, unknown> = {}) => ({ at, kind: 'delegation', status, text: `t${at}`, source: { sessionId: 'lead', title: 'Lead' }, target: { paneId: 'p1' }, ...o })
  it('the newest failed one, unless something reached the pane after it', () => {
    expect(undeliveredBriefFor([rec(1, 'failed'), rec(2, 'failed')], 'p1')?.text).toBe('t2')
    expect(undeliveredBriefFor([rec(1, 'failed'), rec(2, 'delivered')], 'p1')).toBeNull()
    expect(undeliveredBriefFor([rec(1, 'delivered'), rec(2, 'failed')], 'p1')?.text).toBe('t2')
  })
  it('not another pane\'s, not a reply, not a truncated record, and not one still pending', () => {
    expect(undeliveredBriefFor([rec(1, 'failed', { target: { paneId: 'p2' } })], 'p1')).toBeNull()
    expect(undeliveredBriefFor([rec(1, 'failed', { kind: 'reply' })], 'p1')).toBeNull()
    expect(undeliveredBriefFor([rec(1, 'failed', { truncated: true })], 'p1')).toBeNull()
    expect(undeliveredBriefFor([rec(1, 'pending')], 'p1')).toBeNull()
  })
})

describe('571 r2: Restart checks again after its history read', () => {
  const brief = { text: 'Review 881', kind: 'review' as const, sourceSessionId: 'lead', sourceTitle: 'PROD Lead', at: 1 }
  const held = () => { let release!: (v: typeof brief | null) => void; const p = new Promise<typeof brief | null>((r) => { release = r }); return { p, release } }

  it('the human types during the read: nothing is restarted', async () => {
    const h = held()
    const activity = { state: 'idle', lastHumanInputAt: 0 }
    const d = deps({ restartPane: vi.fn(() => 's-new'), undeliveredBrief: vi.fn(() => h.p), paneActivity: vi.fn(() => activity) })
    const run = createHealthActions(d).restartAgent('p1', true)
    activity.lastHumanInputAt = Date.now()
    h.release(brief)
    expect(await run).toMatchObject({ ok: false })
    expect(d.restartPane).not.toHaveBeenCalled()
  })

  it('the agent starts working during the read: nothing is restarted', async () => {
    const h = held()
    const activity = { state: 'idle', lastHumanInputAt: 0 }
    const d = deps({ restartPane: vi.fn(() => 's-new'), undeliveredBrief: vi.fn(() => h.p), paneActivity: vi.fn(() => activity) })
    const run = createHealthActions(d).restartAgent('p1', true)
    activity.state = 'working'
    h.release(null)
    expect(await run).toMatchObject({ ok: false })
    expect(d.restartPane).not.toHaveBeenCalled()
  })

  it('the pane got a new session during the read: nothing is restarted', async () => {
    const h = held()
    let session = 's1'
    const d = deps({ restartPane: vi.fn(() => 's-new'), undeliveredBrief: vi.fn(() => h.p), findPane: vi.fn((ref: { paneId?: string }) => ({ tabId: 't1', paneId: ref.paneId ?? 'p1', sessionId: session, domainId: 'proj' })) })
    const run = createHealthActions(d).restartAgent('p1', true)
    session = 's2'
    h.release(null)
    expect(await run).toMatchObject({ ok: false })
    expect(d.restartPane).not.toHaveBeenCalled()
  })

  it('two restarts of one pane at once: the second is refused and the replacement lives', async () => {
    const h = held()
    const d = deps({ restartPane: vi.fn(() => 's-new'), undeliveredBrief: vi.fn(() => h.p) })
    const a = createHealthActions(d)
    const first = a.restartAgent('p1', true)
    expect(await a.restartAgent('p1', true)).toMatchObject({ ok: false, summary: expect.stringMatching(/already under way/) })
    h.release(null)
    expect(await first).toMatchObject({ ok: true, applied: true })
    expect(d.restartPane).toHaveBeenCalledTimes(1)
    expect(d.restartPane).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'p1', sessionId: 's1' }))
  })
})
