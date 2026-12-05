import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { applyParams, parseGraph, type AgentGraph } from './schema'
import type { RunState } from './engine'

// Dedicated scenarios using runner.test.ts's pane-boundary harness and real
// rollout records. No alternate scheduler, engine, or provider implementation.
const io = vi.hoisted(() => ({ root: '', userData: '', sessions: [] as string[],
  typed: [] as Array<{ sessionId: string; text: string }>,
  notices: [] as Array<{ title: string; agentNotice?: { kind: string } }> }))
vi.mock('electron', () => ({ app: { getPath: () => io.userData } }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./candidate', () => ({ computeCandidate: async () => 'candidate-regression' }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  kill: vi.fn(), getAgentStates: () => ({}),
  create: vi.fn(() => { const id = `pty-${io.sessions.length + 1}`; io.sessions.push(id); return id }),
  typeSubmit: vi.fn(async (sessionId: string, text: string) => { io.typed.push({ sessionId, text }) }),
  // Graph briefs go through confirmed delivery (founder.139), routed through typeSubmit.
  typeSubmitWithResult(this: { typeSubmit: (id: string, t: string) => Promise<void> }, id: string, text: string) {
    return this.typeSubmit(id, text).then(() => ({ typed: true, submitted: true, method: 'bracketed-paste' as const, typedAt: Date.now() }))
  },
  tapAgentOutput: () => () => {}, clearUnsubmittedPaste: async () => false, getAssignedClaudeSessionId: () => null,
  listSessions: () => io.sessions.map(id => ({ id, lastOutputAt: Date.now(), lastAgentOutputAt: Date.now() })),
} }))
const pane = (sessionId: string) => ({ tabId: `tab-${sessionId}`, leaf: {
  kind: 'leaf' as const, id: `leaf-${sessionId}`, sessionId, cwd: io.root,
  paneKind: 'codex' as const, codexSessionId: `provider-${sessionId}`,
  codexRolloutPath: join(io.root, `${sessionId}.jsonl`),
} })
vi.mock('../tab-store', () => ({ tabStore: {
  addTab: ({ sessionId }: { sessionId: string }) => ({ id: `tab-${sessionId}`, tree: pane(sessionId).leaf }),
  setTabGroup() {},
  findPaneBySessionId: (id: string) => io.sessions.includes(id) ? pane(id) : null,
  findPaneById: (id: string) => { const sid = io.sessions.find(s => `leaf-${s}` === id); return sid ? pane(sid) : null },
} }))
vi.mock('../codex-discovery', () => ({ resolveCodexRolloutPath: (path: string) => path }))
vi.mock('../toast', () => ({ pushToast: (notice: typeof io.notices[number]) => io.notices.push(notice) }))

let runner: typeof import('./runner')
let sequence = 0
const state = (id: string) => runner.getRunStatus(id) as RunState
const artifact = (id: string) => readFileSync(join(io.userData, 'graph-runs', `${id}.json`), 'utf8')
const work = (brief: string) => ({ agent: 'codex' as const, brief })
const reviewed = (): AgentGraph => ({ name: 'regression-review', maxConcurrency: 2, nodes: {
  implement: work('Write the temporary evidence artifact.'),
  verify: { ...work('Independently inspect the artifact.'), verifies: 'implement', maxAttempts: 2 },
  consume: { ...work('Read only accepted evidence.'), needs: ['implement'] },
} })
async function start(graph: AgentGraph, requestKey?: string) {
  const path = join(io.root, 'scenario.json')
  writeFileSync(path, JSON.stringify(graph))
  const result = await runner.startRun({ root: io.root, graph: path, requestKey })
  expect(result.errors).toBeUndefined()
  expect(result.runId).toBeTruthy()

  return result.runId!
}
async function finish(sessionId: string, message: string, expectedBriefs?: number) {
  vi.setSystemTime(Date.now() + 1000)
  const turnId = `turn-${++sequence}`
  appendFileSync(join(io.root, `${sessionId}.jsonl`), JSON.stringify({
    timestamp: new Date().toISOString(), type: 'event_msg',
    payload: { type: 'task_complete', turn_id: turnId, last_agent_message: message },
  }) + '\n')
  await runner.onAgentStopped(sessionId, 'untrusted notify title')
  const runs = runner.getRunStatus() as RunState[]
  const node = runs.flatMap(run => Object.values(run.nodes)).find(n => n.sessionId === sessionId)
  expect(node?.latestReport).toBe(message)
  if (expectedBriefs !== undefined) expect(io.typed).toHaveLength(expectedBriefs)
  return turnId
}
beforeEach(async () => {
  io.root = mkdtempSync(join(tmpdir(), 'hw-workflow-regression-'))
  io.userData = join(io.root, 'user-data')
  mkdirSync(io.userData)
  io.sessions.length = io.typed.length = io.notices.length = sequence = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-13T09:00:00Z'))
  vi.clearAllMocks()
  vi.resetModules()
  runner = await import('./runner')
  runner.__resetRuns()
  runner.CODEX_CONFIRM.tries = 1
  runner.CODEX_CONFIRM.delayMs = 0
})
afterEach(() => { runner.__resetRuns(); vi.useRealTimers(); rmSync(io.root, { recursive: true, force: true }) })

describe('small workflow regressions (no live workers)', () => {
  it('accepts independent PASS and persists prompt, confirmed evidence and attempt identity', async () => {
    // Validate the opt-in template without launching it or executing its gate.
    const template = parseGraph(JSON.parse(readFileSync(join(process.cwd(), 'src/main/services/agent-graph/__fixtures__/workflow-live-smoke.template.json'), 'utf8')))
    expect(template.errors).toEqual([])
    expect(applyParams(template.graph!, { artifactDir: io.root }).errors).toEqual([])
    expect(template.graph).toMatchObject({ maxConcurrency: 1 })
    expect(template.graph!.schedule).toBeUndefined()
    const id = await start(reviewed())
    const attempt = state(id).nodes.implement.attemptId
    expect(io.sessions).toEqual(['pty-1'])
    expect(state(id).nodes.implement.paneId).toBe('leaf-pty-1')
    await runner.onAgentStopped('provider-pty-1', 'VERDICT: PASS')

    expect(io.sessions).toHaveLength(1)
    const turn = await finish('pty-1', 'Artifact written: evidence.txt', 2)
    expect(state(id).nodes.implement.state).toBe('awaiting-verify')
    expect(state(id).nodes.consume.state).toBe('pending')
    expect(io.typed.at(-1)).toMatchObject({ sessionId: 'pty-2', text: expect.stringContaining('verifying node "implement"') })
    await finish('pty-2', 'VERDICT: PASS', io.typed.length + 1)
    expect(io.sessions).toHaveLength(3)
    await finish('pty-3', 'Accepted evidence consumed.')
    const saved = JSON.parse(artifact(id))
    expect(saved.finished).toMatchObject({ ok: true, reason: 'completed' })
    expect(saved.nodes.implement).toMatchObject({ attemptId: attempt,
      latestPrompt: expect.stringContaining('Write the temporary evidence artifact.'),
      latestReport: 'Artifact written: evidence.txt', completedTurnIds: [turn],
      history: [expect.objectContaining({ attemptId: attempt, kind: 'pass', candidate: 'candidate-regression' })] })
    expect(saved.nodes.verify.history).toContainEqual(expect.objectContaining({ attemptId: saved.nodes.verify.attemptId, kind: 'pass' }))
    expect(saved.nodes.implement.latestPrompt).toBe(io.typed[0].text)
  })

  it('bounds FAIL repair and re-review, preserving dependency gating through exhaustion', async () => {
    const id = await start(reviewed())
    await finish('pty-1', 'First candidate ready.', 2)
    await finish('pty-2', 'VERDICT: FAIL — missing evidence', 3)
    expect(io.typed.at(-1)).toMatchObject({ sessionId: 'pty-1', text: expect.stringContaining('missing evidence') })
    expect(state(id).nodes.implement.attempts).toBe(1)
    expect(state(id).nodes.consume.state).toBe('pending')
    await finish('pty-1', 'Repair candidate ready.', 4)
    expect(io.typed.at(-1)?.sessionId).toBe('pty-2')
    await finish('pty-2', 'VERDICT: FAIL — evidence still missing')
    expect(state(id).nodes.implement).toMatchObject({ state: 'failed', attempts: 2 })
    expect(state(id).nodes.consume.state).toBe('pending')
    expect(io.sessions).toEqual(['pty-1', 'pty-2'])
    expect(io.typed.map(t => t.sessionId)).toEqual(['pty-1', 'pty-2', 'pty-1', 'pty-2'])
    expect(io.notices).toContainEqual(expect.objectContaining({ title: expect.stringContaining('unresolved work'), agentNotice: expect.objectContaining({ kind: 'failure' }) }))
    expect(io.notices.some(n => n.title.includes('needs you'))).toBe(false)
  })

  it('retries malformed review without rejecting or re-briefing the producer', async () => {
    const id = await start(reviewed())
    await finish('pty-1', 'Candidate ready.', 2)
    await finish('pty-2', 'Inspection complete, but no machine verdict.', 3)
    expect(state(id).nodes.implement).toMatchObject({ state: 'awaiting-verify', attempts: 0 })
    expect(state(id).nodes.verify).toMatchObject({ reviewAttempts: 1, history: [expect.objectContaining({ kind: 'incomplete' })] })
    expect(state(id).nodes.consume.state).toBe('pending')
    expect(io.typed.map(t => t.sessionId)).toEqual(['pty-1', 'pty-2', 'pty-2'])
    await finish('pty-2', 'VERDICT: PASS', io.typed.length + 1)
    expect(state(id).nodes.implement.state).toBe('passed')
    expect(io.sessions).toHaveLength(3)
  })

  it('a repair receives a fresh attempt identity', async () => {
    const id = await start(reviewed())
    const first = state(id).nodes.implement.attemptId
    await finish('pty-1', 'Candidate ready.', 2)
    await finish('pty-2', 'VERDICT: FAIL — missing evidence', 3)
    expect(state(id).nodes.implement.attempts).toBe(1)
    expect(state(id).nodes.implement.attemptId).not.toBe(first)
  })

  it('runs two parallel tasks and admits exactly one queued task when a slot opens', async () => {
    const id = await start({ name: 'parallel', maxConcurrency: 2, nodes: { a: work('A'), b: work('B'), c: work('C') } })
    expect(io.sessions).toHaveLength(2)
    expect(state(id).nodes.c.state).toBe('pending')
    await finish('pty-2', 'B done.', 3)
    expect(io.sessions).toHaveLength(3)
    expect(state(id).nodes.a.state).toBe('running')
    expect(state(id).nodes.c.state).toBe('running')
    await runner.onAgentStopped('pty-2', 'duplicate notify')

    expect(io.sessions).toHaveLength(3)
    await finish('pty-1', 'A done.')
    await finish('pty-3', 'C done.')
    expect(state(id).finished).toMatchObject({ ok: true })
  })

  it('holds a lead question without completing work or inventing a human escalation', async () => {
    const id = await start(reviewed())
    await finish('pty-1', 'Atlas Lead, which evidence filename should I use?')
    expect(state(id).nodes.implement).toMatchObject({ state: 'running', latestReport: expect.stringContaining('Atlas Lead') })
    expect(state(id).nodes.verify.state).toBe('pending')
    expect(io.sessions).toHaveLength(1)
    expect(io.notices).toHaveLength(0)
    await finish('pty-1', 'Evidence file written after lead response.', 2)
    expect(state(id).nodes.implement.state).toBe('awaiting-verify')
    expect(io.sessions).toHaveLength(2)
  })

  it('dry-runs and applies a non-empty recovery plan once, then resumes through existing workers', async () => {
    // Restore the historical premature-completion shape used by runner.test.ts:
    // the producer is still working, although the old snapshot summoned review.
    const id = 'r_regression_premature'
    io.sessions.push('pty-1', 'pty-2') // existing panes, not recovery-created workers
    writeFileSync(join(io.root, 'pty-1.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg',
      payload: { type: 'task_started', turn_id: 'assigned-producer-turn' },
    }) + '\n')
    const dir = join(io.userData, 'graph-runs')
    mkdirSync(dir)
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({
      runId: id, root: io.root, group: 'regression', graph: reviewed(),
      finished: { ok: false, at: Date.now(), reason: 'stopped' },
      nodes: {
        implement: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0,
          attemptId: 'implement#0.0', paneId: 'leaf-pty-1', sessionId: 'pty-1',
          briefedAt: Date.now() - 1000, candidate: 'premature-candidate', latestReport: 'Premature title' },
        verify: { state: 'running', attempts: 0, reviewAttempts: 0,
          attemptId: 'verify#0.0', paneId: 'leaf-pty-2', sessionId: 'pty-2' },
        consume: { state: 'pending', attempts: 0, reviewAttempts: 0 },
      },
    }))
    await runner.restoreRunHistory()
    const before = artifact(id)
    const dry = await runner.recoverRun(id)
    expect(dry.ok).toBe(true)
    expect(dry.plan).toHaveLength(2)
    expect(dry.plan).toEqual(expect.arrayContaining([
      expect.objectContaining({ node: 'implement', action: 'revert-to-running' }),
      expect.objectContaining({ node: 'verify', action: 'rearm-reviewer' }),
    ]))
    expect(artifact(id)).toBe(before)
    expect(state(id).nodes.implement.state).toBe('awaiting-verify')
    expect(io.typed).toHaveLength(0)

    // `resume: false`: this is the recovery plan under test, not the restart
    // resume recover now performs by default (runner.test.ts covers that).
    const applied = await runner.recoverRun(id, { apply: true, resume: false })
    expect(applied).toMatchObject({ ok: true, plan: dry.plan })
    expect(state(id).finished).toBeUndefined()
    expect(state(id).nodes.implement).toMatchObject({ state: 'running',
      history: [expect.objectContaining({ kind: 'incomplete', attemptId: 'implement#0.0' })] })
    expect(state(id).nodes.implement.latestReport).toBeUndefined()
    expect(state(id).nodes.implement.candidate).toBeUndefined()
    expect(state(id).nodes.verify).toMatchObject({ state: 'pending', paneId: 'leaf-pty-2', sessionId: 'pty-2' })
    expect(state(id).nodes.consume.state).toBe('pending')
    const once = JSON.parse(artifact(id)).nodes
    expect(await runner.recoverRun(id, { apply: true, resume: false })).toMatchObject({ ok: true, plan: [] })
    expect(JSON.parse(artifact(id)).nodes).toEqual(once)
    expect(io.sessions).toEqual(['pty-1', 'pty-2'])
    expect(io.typed).toHaveLength(0)
    const { ptyManager } = await import('../pty-manager')
    expect(ptyManager.create).not.toHaveBeenCalled()
    expect(ptyManager.kill).not.toHaveBeenCalled()

    // Recovery is useful: the original worker can finish, its existing reviewer
    // is re-briefed exactly once, and only acceptance releases the consumer.
    await finish('pty-1', 'Actual producer turn completed.', 1)
    expect(state(id).nodes.implement.state).toBe('awaiting-verify')
    expect(state(id).nodes.consume.state).toBe('pending')
    expect(io.typed[0].sessionId).toBe('pty-2')
    expect(ptyManager.create).not.toHaveBeenCalled()
    await finish('pty-2', 'VERDICT: PASS', 2)
    expect(ptyManager.create).toHaveBeenCalledTimes(1)
    expect(io.sessions).toEqual(['pty-1', 'pty-2', 'pty-3'])
    await finish('pty-3', 'Accepted recovered evidence consumed.')
    expect(JSON.parse(artifact(id)).finished).toMatchObject({ ok: true, reason: 'completed' })
  })

  it.each(['current', 'legacy'] as const)('recovery applies a stopped completion once after restoring a %s snapshot', async (snapshotKind) => {
    const id = await start(reviewed())
    expect(runner.stopRun(id)).toBe(true)
    const turn = await finish('pty-1', 'Worker completed during scheduler stop.')
    const saved = JSON.parse(artifact(id))
    expect(saved.finished.reason).toBe('stopped')
    expect(saved.nodes.implement).toMatchObject({ state: 'running',
      latestReport: 'Worker completed during scheduler stop.', completedTurnIds: [turn] })
    expect(saved.nodes.verify.state).toBe('pending')
    expect(io.sessions).toHaveLength(1)
    expect(saved.nodes.implement.stoppedTurn).toEqual({ turnId: turn, attemptId: saved.nodes.implement.attemptId })
    if (snapshotKind === 'legacy') delete saved.nodes.implement.stoppedTurn
    writeFileSync(join(io.userData, 'graph-runs', `${id}.json`), JSON.stringify(saved))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    const before = artifact(id)
    const dry = await runner.recoverRun(id)
    expect(dry).toMatchObject({ ok: true, plan: [expect.objectContaining({ node: 'implement', action: 'confirm-completion' })] })
    expect(artifact(id)).toBe(before)
    expect(io.sessions).toHaveLength(1)
    const { ptyManager } = await import('../pty-manager')
    expect(ptyManager.kill).not.toHaveBeenCalled()
    expect(await runner.recoverRun(id, { apply: true })).toMatchObject({ ok: true, plan: dry.plan })
    expect(state(id).finished).toBeUndefined()
    // No second Stop or fresh worker turn: the real completion was already
    // observed. Recovery must apply it and release exactly one verifier.
    expect(state(id).nodes.implement.state).toBe('awaiting-verify')
    expect(state(id).nodes.verify.state).toBe('running')
    expect(state(id).nodes.consume.state).toBe('pending')
    expect(io.sessions).toHaveLength(2)
    expect(io.typed.at(-1)?.sessionId).toBe('pty-2')
    expect(state(id).nodes.implement.completedTurnIds).toEqual([turn])
    expect(state(id).nodes.implement.stoppedTurn).toBeUndefined()
    const once = JSON.parse(artifact(id)).nodes
    expect(await runner.recoverRun(id, { apply: true })).toMatchObject({ ok: true, plan: [] })
    expect(JSON.parse(artifact(id)).nodes).toEqual(once)
    expect(io.sessions).toHaveLength(2)
    expect(io.typed).toHaveLength(2)
    await finish('pty-2', 'VERDICT: PASS', 3)
    await finish('pty-3', 'Recovered evidence consumed.')
    expect(state(id).finished).toMatchObject({ ok: true, reason: 'completed' })
  })

  it.each(['before stop', 'during stop'])('does not turn a question %s into completed work on recovery', async (when) => {
    const id = await start(reviewed())
    if (when === 'during stop') {
      expect(runner.stopRun(id)).toBe(true)
      await finish('pty-1', 'Earlier work report, superseded by a question.')
    }
    await finish('pty-1', 'Atlas Lead, which evidence should I use?')
    if (when === 'before stop') expect(runner.stopRun(id)).toBe(true)
    expect(await runner.recoverRun(id, { apply: true })).toMatchObject({ ok: true, plan: [] })
    expect(state(id).nodes.implement.state).toBe('running')
    expect(state(id).nodes.verify.state).toBe('pending')
    expect(io.sessions).toHaveLength(1)
    expect(io.typed).toHaveLength(1)
  })

  it('blocks recovery if another producer turn started after the stopped completion', async () => {
    const id = await start(reviewed())
    expect(runner.stopRun(id)).toBe(true)
    await finish('pty-1', 'Original turn completed.')
    vi.setSystemTime(Date.now() + 1000)
    appendFileSync(join(io.root, 'pty-1.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg',
      payload: { type: 'task_started', turn_id: 'follow-up-in-progress' },
    }) + '\n')
    const before = artifact(id)
    const result = await runner.recoverRun(id, { apply: true })
    expect(result.ok).toBe(false)
    expect(result.blocked?.[0]).toContain('later producer turn')
    expect(artifact(id)).toBe(before)
    expect(io.sessions).toHaveLength(1)
    expect(io.typed).toHaveLength(1)
  })

  it('does not apply stopped evidence assigned to a different attempt', async () => {
    const id = await start(reviewed())
    expect(runner.stopRun(id)).toBe(true)
    await finish('pty-1', 'Evidence from an earlier attempt.')
    const saved = JSON.parse(artifact(id))
    saved.nodes.implement.stoppedTurn.attemptId = 'implement#earlier-attempt'
    writeFileSync(join(io.userData, 'graph-runs', `${id}.json`), JSON.stringify(saved))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(await runner.recoverRun(id, { apply: true })).toMatchObject({ ok: true, plan: [] })
    expect(state(id).nodes.implement.state).toBe('running')
    expect(state(id).nodes.verify.state).toBe('pending')
    expect(io.sessions).toHaveLength(1)
    expect(io.typed).toHaveLength(1)
  })

})
