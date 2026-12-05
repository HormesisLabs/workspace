import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, onTestFinished, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * The runner end-to-end, with the panes mocked out.
 *
 * A live run spawns real CLI agents that edit a real repo, so the thing that
 * can be exercised safely — and the thing most likely to break — is the WIRING:
 * does a spawn action actually create a pane, does the brief reach it, does a
 * Stop event advance the run, does a gate result come back in, does a rejected
 * node get re-briefed rather than silently stalling.
 *
 * engine.test.ts already pins what the policy SHOULD be. This pins that the
 * runner performs it.
 */

const { ROOT } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  return { ROOT: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-graph-test-')) }
})

const USER_DATA = mkdtempSync(join(tmpdir(), 'hw-graph-ud-'))

// Track 9: the app path the role guides are read from. A path with no handbook
// by default, so briefs in the other tests stay exactly as written.
const APP = vi.hoisted(() => ({ path: '/nonexistent-app' }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, getAppPath: () => APP.path } }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

const created: Array<{ cwd: string; kind: string }> = []
/** Session id → when it last produced output. Sessions absent from this map
 *  count as freshly active, so the ambiguity guard stays inert unless a test
 *  deliberately silences a pane. */
const lastOutputAt: Record<string, number> = {}
const outputAtFor = (id: string): number => lastOutputAt[id] ?? Number.MAX_SAFE_INTEGER
/** Agent-attributed output (excludes typing echo), per session. */
const lastAgentOutputAt: Record<string, number> = {}
const typed: Array<{ sessionId: string; text: string }> = []
/** Panes whose composer is touched: the REAL DraftInbox below parks their
 *  messages, exactly as pty-manager's quickHold would (review F5 probes). */
const touched = new Set<string>()
vi.mock('../pty-manager', async () => {
  const { DraftInbox } = await import('../draft-inbox')
  // The runner's resume goes through queueInput = the real WS-027 inbox, whose
  // delivery calls the scripted typeSubmit (a scripted result object stands in
  // for pty-manager's own typeSubmitGuarded outcome, e.g. heldForHuman).
  const inbox = new DraftInbox({
    exists: () => true,
    quickHold: (id) => (touched.has(id) ? { hold: true, reason: 'someone has typed in this pane since Workspace last delivered to it', draft: true } : { hold: false }),
    deliver: async (id, text) => {
      const r = (await mocked.ptyManager.typeSubmit(id, text)) as unknown
      return r && typeof r === 'object' ? (r as { typed: boolean; submitted: boolean; method: 'bracketed-paste' }) : { typed: true, submitted: true, method: 'bracketed-paste' as const, typedAt: Date.now() }
    },
  })
  const mocked = { ptyManager: {
    queueInput: vi.fn((id: string, text: string, meta?: { source?: string }) => inbox.submit(id, text, meta)),
    getInboxItems: vi.fn((id: string) => inbox.waiting(id)),
    __inbox: inbox,
    kill: vi.fn(),
    getAgentStates: vi.fn(() => ({})),
    create: vi.fn((opts: { cwd: string; kind: string; accountProfileId?: string }) => {
      created.push({ cwd: opts.cwd, kind: opts.kind, ...(opts.accountProfileId && opts.accountProfileId !== 'acct_default_claude' ? { accountProfileId: opts.accountProfileId } : {}) })
      return `sess-${created.length}`
    }),
    typeSubmit: vi.fn(async (sessionId: string, text: string) => {
      typed.push({ sessionId, text })
    }),
    // Graph briefs go through confirmed delivery (founder.139). Routed through
    // typeSubmit so tests that script typeSubmit keep controlling delivery.
    typeSubmitWithResult: vi.fn(function (this: { typeSubmit: (id: string, t: string) => Promise<void> }, sessionId: string, text: string) {
      return this.typeSubmit(sessionId, text).then(() => ({ typed: true, submitted: true, method: 'bracketed-paste', typedAt: Date.now() }))
    }),
    tapAgentOutput: vi.fn(() => () => {}),
    clearUnsubmittedPaste: vi.fn(async () => false),
    getAssignedClaudeSessionId: vi.fn(() => null),
    // Output recency per session: the runner uses it to hold a stop hook that
    // cannot belong to the attempt currently in flight.
    listSessions: vi.fn(() =>
      [...new Set([...created.map((_, i) => `sess-${i + 1}`), ...Object.keys(lastOutputAt)])].map((id) => ({
        id,
        lastOutputAt: outputAtFor(id),
        lastAgentOutputAt: lastAgentOutputAt[id] ?? 0,
      })),
    ),
  } }
  return mocked
})

const groups: Array<{ tabId: string; group: string }> = []
vi.mock('../tab-store', () => ({
  tabStore: {
    addTab: vi.fn((p: { sessionId: string; cwd: string }) => ({
      id: `tab-${p.sessionId}`,
      tree: { kind: 'leaf', id: `pane-${p.sessionId}`, sessionId: p.sessionId, cwd: p.cwd },
    })),
    setTabGroup: (tabId: string, group: string) => groups.push({ tabId, group }),
    findPaneBySessionId: vi.fn(() => null), // no transcript by default
    findPaneById: vi.fn(() => null),
    onCodexHookBound: vi.fn(),
    attributeLeafAccount: vi.fn(() => true),
  },
}))

// Claude transcript lookup, controlled per test.
const transcriptFor: Record<string, string> = {}
vi.mock('../conversation-tail', async (orig) => ({
  ...(await orig<typeof import('../conversation-tail')>()),
  resolveConversationPath: vi.fn(async ({ sessionId }: { sessionId: string }) => transcriptFor[sessionId] ?? null),
}))

vi.mock('../codex-discovery', () => ({
  resolveCodexRolloutPath: vi.fn((path: string | undefined) => path ?? null),
}))

const toasts: Array<{ severity: string; title: string; detail?: string }> = []
vi.mock('../toast', () => ({
  pushToast: (t: { severity: string; title: string; detail?: string }) => toasts.push(t),
}))
// 282: start issues are delivery plumbing, told to the run's sender (its launcher), never toasted.
const told: Array<{ event: string; senderSessionId?: string | null; text: string }> = []
vi.mock('../delivery-plumbing', () => ({
  tellSender: async (t: { event: string; senderSessionId?: string | null; text: string }) => { told.push(t); return 'nobody' },
}))

type Runner = typeof import('./runner')

let turnSeq = 0
const rolloutFor: Record<string, string> = {}
/**
 * Stop a node the way production now does. A Codex node's completion is only
 * believed once its rollout records a task_complete for the turn, so the test
 * writes that record first — the same thing Codex writes when a real turn ends.
 * Claude nodes are stopped directly, as before.
 */
async function stopNode(sessionId: string, message?: string): Promise<void> {
  const all = runner.getRunStatus() as Array<{ nodes: Record<string, { sessionId?: string; agent?: string }> }>
  const isCodex = all.some((r) => Object.values(r.nodes).some((n) => n.sessionId === sessionId && n.agent === 'codex'))
  if (isCodex) {
    const fs = await import('fs')
    if (!rolloutFor[sessionId]) {
      const f = join(trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-cx-'))), 'r.jsonl')
      fs.writeFileSync(f, '')
      rolloutFor[sessionId] = f
    }
    const { tabStore } = await import('../tab-store')
    const mocked = tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>
    const prev = mocked.getMockImplementation() as ((sid: string) => unknown) | undefined
    mocked.mockImplementation((sid: string) =>
      rolloutFor[sid] ? { tabId: 't', leaf: { codexSessionId: `cx-${sid}`, codexRolloutPath: rolloutFor[sid] } } : (prev?.(sid) ?? null),
    )
    fs.appendFileSync(
      rolloutFor[sessionId],
      JSON.stringify({
        timestamp: new Date(Date.now() + 1).toISOString(),
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: `turn-${++turnSeq}`, last_agent_message: message },
      }) + '\n',
    )
  }
  await runner.onAgentStopped(sessionId, message)
}

let runner: Runner

function writeGraph(name: string, graph: unknown): void {
  const dir = join(ROOT, '.hormesis', 'graphs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(graph), 'utf8')
}

// Candidate identity shells out to real git. That is covered by
// candidate.test.ts against a real repository; here it would add a subprocess
// to every completion and make these tests about git instead of the runner.
vi.mock('./candidate', () => ({ computeCandidate: vi.fn(async () => 'cand-fixed') }))

beforeEach(async () => {
  for (const k of Object.keys(lastOutputAt)) delete lastOutputAt[k]
  for (const k of Object.keys(lastAgentOutputAt)) delete lastAgentOutputAt[k]
  for (const k of Object.keys(transcriptFor)) delete transcriptFor[k]
  created.length = 0
  typed.length = 0
  groups.length = 0
  toasts.length = 0
  told.length = 0
  vi.resetModules()
  const { tabStore } = await import('../tab-store')
  vi.mocked(tabStore.findPaneBySessionId).mockReset().mockReturnValue(null)
  vi.mocked(tabStore.onCodexHookBound).mockClear() // the mock outlives resetModules; each fresh runner starts unwired
  runner = await import('./runner')
  const { computeCandidate } = await import('./candidate')
  vi.mocked(computeCandidate).mockReset().mockResolvedValue('cand-fixed')
  // Codex confirmation waits are real timers in production; tests exercise the
  // same path without sleeping. Reset per test so no suite inherits another's.
  for (const k of Object.keys(rolloutFor)) delete rolloutFor[k]
  runner.CODEX_CONFIRM.tries = 1
  runner.CODEX_CONFIRM.delayMs = 0
  {
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => null)
  }
  runner.__resetRuns()
})

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('graph resolution', () => {
  it('resolves a bare name to .hormesis/graphs/<name>.json', async () => {
    expect(runner.resolveGraphPath('/repo', 'ship')).toBe('/repo/.hormesis/graphs/ship.json')
  })

  it('accepts a path or an absolute file too', async () => {
    expect(runner.resolveGraphPath('/repo', 'graphs/x.json')).toBe('/repo/graphs/x.json')
    expect(runner.resolveGraphPath('/repo', '/abs/x.json')).toBe('/abs/x.json')
  })

  it('reports a missing or invalid graph without throwing', async () => {
    expect(runner.validateGraphFile(ROOT, 'nope').ok).toBe(false)
    writeGraph('bad', { name: 'bad', nodes: { a: { agent: 'gpt', brief: '' } } })
    const r = runner.validateGraphFile(ROOT, 'bad')
    expect(r.ok).toBe(false)
    expect(r.errors.join()).toMatch(/agent/)
  })

  it('refuses to start an invalid graph — nothing may spawn', async () => {
    writeGraph('cyc', {
      name: 'cyc',
      nodes: {
        a: { agent: 'claude', brief: 'A', needs: ['b'] },
        b: { agent: 'claude', brief: 'B', needs: ['a'] },
      },
    })
    const res = await runner.startRun({ root: ROOT, graph: 'cyc' })
    expect(res.runId).toBeUndefined()
    expect(res.errors!.join()).toMatch(/cycle/)
    expect(created).toHaveLength(0)
  })
})

describe('running a graph', () => {
  it('kills a newly spawned agent if its visible tab cannot be created', async () => {
    const { tabStore } = await import('../tab-store')
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(tabStore.addTab).mockImplementationOnce(() => { throw new Error('tab persistence failed') })
    writeGraph('failed-tab', { name: 'failed-tab', nodes: { work: { agent: 'codex', brief: 'Work' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'failed-tab' })
    expect(ptyManager.kill).toHaveBeenCalledWith('sess-1')
    expect(typed).toHaveLength(0)
    expect(runner.getRunStatus(runId)).toMatchObject({ finished: { ok: false } })
    expect(toasts.at(-1)?.detail).toContain('tab persistence failed')
  })

  it('spawns the first node, groups its tab, and briefs it', async () => {
    writeGraph('one', { name: 'one', nodes: { impl: { agent: 'claude', brief: 'Do the thing' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'one' })

    expect(runId).toBeTruthy()
    expect(created).toEqual([{ cwd: ROOT, kind: 'claude' }])
    expect(groups[0].group).toContain('one')
    expect(typed).toEqual([{ sessionId: 'sess-1', text: expect.stringContaining('Do the thing') }])
  })

  it('passes the declared graph role/person to allocation and briefs the persisted collision identity', async () => {
    const { tabStore } = await import('../tab-store')
    writeGraph('persona', { name: 'Persona', nodes: { work: { agent: 'codex', brief: 'You are Sam B. — Integration Specialist. Repair Home.' } } })
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue({ tabId: 'tab-sess-1', leaf: { kind: 'leaf', id: 'pane-sess-1', sessionId: 'sess-1', agentIdentity: { name: 'Sam B. (2) — Integration Specialist', role: 'Integration Specialist', source: 'automatic' } } } as never)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'persona' })

    expect(tabStore.addTab).toHaveBeenCalledWith(expect.objectContaining({ agentRole: 'Integration Specialist', agentName: 'Sam B.', activate: false }))
    expect(typed[0].text).toContain('You are Sam B. (2) — Integration Specialist. Repair Home.')
    expect(typed[0].text).not.toContain('You are Sam B. —')
    expect(runner.getRunStatus(runId)).toMatchObject({ nodes: { work: { latestPrompt: expect.stringContaining('You are Sam B. (2) — Integration Specialist.') } } })
  })

  it('spawns a codex node as a codex pane — no special path needed', async () => {
    writeGraph('cx', { name: 'cx', nodes: { t: { agent: 'codex', brief: 'Test it' } } })
    await runner.startRun({ root: ROOT, graph: 'cx' })

    expect(created[0].kind).toBe('codex')
  })

  it('exposes delivered instructions and bounded question reports without completing the node', async () => {
    writeGraph('transparent', { name: 'Transparent', nodes: { work: { agent: 'codex', brief: 'Inspect the queue' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'transparent' })
    expect(runner.getRunStatus(runId)).toMatchObject({ nodes: { work: { latestPrompt: expect.stringContaining('Inspect the queue'), promptAt: expect.any(Number) } } })
    await stopNode('sess-1', 'x'.repeat(5000) + '\nShould I inspect production?')

    const status = runner.getRunStatus(runId) as { nodes: { work: { state: string; latestReport: string; reportAt: number } } }
    expect(status.nodes.work.state).toBe('running')
    expect(status.nodes.work.latestReport.length).toBeLessThanOrEqual(4000)
    expect(status.nodes.work.latestReport).toContain('Should I inspect production?')
    expect(status.nodes.work.reportAt).toEqual(expect.any(Number))
  })

  it('advances only on a Stop event, and only for its own panes', async () => {
    writeGraph('two', {
      name: 'two',
      nodes: {
        a: { agent: 'claude', brief: 'A' },
        b: { agent: 'claude', brief: 'B', needs: ['a'] },
      },
    })
    await runner.startRun({ root: ROOT, graph: 'two' })

    expect(created).toHaveLength(1)

    // A pane belonging to some other part of the app must not move the run.
    await runner.onAgentStopped('pane-belonging-to-nobody')

    expect(created).toHaveLength(1)

    await runner.onAgentStopped('sess-1')

    expect(created).toHaveLength(2)
    expect(typed.at(-1)).toEqual({ sessionId: 'sess-2', text: expect.stringContaining('B') })
  })

  it('persists run state to disk so a crashed run is inspectable', async () => {
    writeGraph('p', { name: 'p', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'p' })

    const file = join(USER_DATA, 'graph-runs', `${runId}.json`)
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8')).nodes.a.state).toBe('running')
  })
})

describe('the verification loop, wired', () => {
  const graph = {
    name: 'v',
    nodes: {
      impl: { agent: 'claude', brief: 'Implement' },
      verify: { agent: 'claude', brief: 'Check it', verifies: 'impl', maxAttempts: 2 },
    },
  }

  it('summons the verifier when the producer finishes, briefed to give a verdict', async () => {
    writeGraph('v', graph)
    await runner.startRun({ root: ROOT, graph: 'v' })

    await runner.onAgentStopped('sess-1') // impl done

    expect(created).toHaveLength(2)
    const brief = typed.at(-1)!.text
    // Without an explicit contract the verifier answers in prose and the
    // engine's verdict parse falls back to FAIL.
    expect(brief).toContain('VERDICT: PASS')
    expect(brief).toContain('verifying node "impl"')
  })

  it('track 9: each node pane gets its role guide once — the producer a worker guide, the verifier a checker guide', async () => {
    APP.path = join(__dirname, '../../../..')
    try {
      writeGraph('v', graph)
      await runner.startRun({ root: ROOT, graph: 'v' })
      await runner.onAgentStopped('sess-1')
      await runner.onAgentStopped('sess-2', 'VERDICT: FAIL — you forgot the tests')

      const [producer, verifier, sentBack] = typed
      expect(producer.sessionId).toBe('sess-1')
      expect(producer.text).toContain('--- Workspace role guide: worker')
      expect(producer.text).toContain('# Worker')
      expect(producer.text.indexOf('Implement')).toBeLessThan(producer.text.indexOf('--- Workspace role guide'))
      expect(verifier.sessionId).toBe('sess-2')
      expect(verifier.text).toContain('--- Workspace role guide: checker')
      expect(verifier.text).toContain('VERDICT: PASS') // the graph's verdict contract survives the guide
      expect(verifier.text).not.toContain('# Worker')
      // The send-back reuses the producer's pane: no second copy of the guide.
      expect(sentBack.sessionId).toBe('sess-1')
      expect(sentBack.text).toContain('you forgot the tests')
      expect(sentBack.text).not.toContain('Workspace role guide')
    } finally {
      APP.path = '/nonexistent-app'
    }
  })

  it('copes when the target transcript cannot be read', async () => {
    // findPaneBySessionId is stubbed to null here. The verifier must still be
    // briefed — degraded, not blocked.
    writeGraph('v', graph)
    await runner.startRun({ root: ROOT, graph: 'v' })

    await runner.onAgentStopped('sess-1')

    expect(typed.at(-1)!.text).toContain('transcript could not be read')
  })

  it('uses the Codex conversation identity and transcript despite a stale Claude ID', async () => {
    const rollout = join(ROOT, 'codex-transcript.jsonl')
    writeFileSync(rollout, JSON.stringify({ type: 'response_item', payload: {
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Implemented the Codex change' }],
    } }) + '\n' + JSON.stringify({
      // A real rollout records the end of the turn; without it the completion
      // is (correctly) not believed.
      timestamp: new Date(Date.now() + 60_000).toISOString(), type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 'turn-transcript', last_agent_message: 'Implemented the Codex change' },
    }) + '\n')
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue({
      tabId: 'tab-sess-1', leaf: {
        kind: 'leaf', id: 'pane-sess-1', sessionId: 'sess-1', cwd: ROOT,
        paneKind: 'codex', claudeSessionId: 'stale-claude',
        codexSessionId: 'current-codex', codexRolloutPath: rollout,
      },
    })
    writeGraph('codex-review', { ...graph, nodes: {
      ...graph.nodes, impl: { agent: 'codex', brief: 'Implement' },
    } })
    await runner.startRun({ root: ROOT, graph: 'codex-review' })

    await runner.onAgentStopped('sess-1')
    await vi.waitFor(() => expect(typed.at(-1)!.text).toContain('Implemented the Codex change'))
    const { resolveCodexRolloutPath } = await import('../codex-discovery')
    expect(resolveCodexRolloutPath).toHaveBeenCalledWith(rollout, 'current-codex')
  })

  it('sends the producer back on FAIL, carrying the complaint', async () => {
    writeGraph('v', graph)
    await runner.startRun({ root: ROOT, graph: 'v' })

    await runner.onAgentStopped('sess-1')

    await runner.onAgentStopped('sess-2', 'VERDICT: FAIL — you forgot the tests')

    const back = typed.at(-1)!
    expect(back.sessionId).toBe('sess-1') // the PRODUCER, not the verifier
    expect(back.text).toContain('you forgot the tests')
  })

  it('F1: logs every attempt, so a sent-back one is still costed', async () => {
    writeGraph('v', graph)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'v' })
    await runner.onAgentStopped('sess-1')
    await runner.onAgentStopped('sess-2', 'VERDICT: FAIL — you forgot the tests')

    const saved = JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    const impl = saved.attemptLog.impl as Array<{ attemptId: string; agent: string; ptySessionId: string; at: number }>
    expect(impl).toHaveLength(2)
    expect(new Set(impl.map((a) => a.attemptId)).size).toBe(2)
    expect(impl.every((a) => a.agent === 'claude' && a.ptySessionId === 'sess-1' && Number.isFinite(a.at))).toBe(true)
    expect(saved.attemptLog.verify).toHaveLength(1)
  })

  it('records lead-directed unresolved work once attempts run out', async () => {
    writeGraph('v', graph)
    await runner.startRun({ root: ROOT, graph: 'v' })

    for (let i = 0; i < 2; i++) {
      await runner.onAgentStopped('sess-1')

      await runner.onAgentStopped('sess-2', 'VERDICT: FAIL — still wrong')

    }
    const esc = toasts.find((t) => t.title.includes('has unresolved work'))
    expect(esc, JSON.stringify(toasts)).toBeTruthy()
    expect(esc!.severity).toBe('error')
    expect(esc!.detail).toContain('still wrong')
    expect(esc).toMatchObject({ agentNotice: { scope: 'graph', kind: 'failure' } })
    expect(toasts.every(t => !t.title.includes('needs you'))).toBe(true)
  })

  it('passes the target on PASS and reports the run finished', async () => {
    writeGraph('v', graph)
    await runner.startRun({ root: ROOT, graph: 'v' })

    await runner.onAgentStopped('sess-1')

    await runner.onAgentStopped('sess-2', 'VERDICT: PASS')

    const done = toasts.find((t) => t.title.includes('completed'))
    expect(done, JSON.stringify(toasts)).toBeTruthy()
  })
})

describe('gates', () => {
  it('runs the gate command and lets a failure override a PASS verdict', async () => {
    writeGraph('g', {
      name: 'g',
      nodes: {
        impl: { agent: 'claude', brief: 'Implement' },
        verify: {
          agent: 'claude',
          brief: 'Check',
          verifies: 'impl',
          gate: 'exit 3', // objective failure
        },
      },
    })
    await runner.startRun({ root: ROOT, graph: 'g' })

    await runner.onAgentStopped('sess-1')

    await runner.onAgentStopped('sess-2', 'VERDICT: PASS')
    const back = typed.at(-1)!
    expect(back.sessionId).toBe('sess-1')
    expect(back.text).toMatch(/gate failed/)
  })

  it('a passing gate plus PASS completes the run', async () => {
    writeGraph('g2', {
      name: 'g2',
      nodes: {
        impl: { agent: 'claude', brief: 'Implement' },
        verify: { agent: 'claude', brief: 'Check', verifies: 'impl', gate: 'true' },
      },
    })
    await runner.startRun({ root: ROOT, graph: 'g2' })

    await runner.onAgentStopped('sess-1')

    await runner.onAgentStopped('sess-2', 'VERDICT: PASS')
    expect(toasts.find((t) => t.title.includes('completed'))).toBeTruthy()
  })
})

describe('control', () => {
  it('stop halts scheduling but leaves panes alone', async () => {
    writeGraph('s', {
      name: 's',
      nodes: {
        a: { agent: 'claude', brief: 'A' },
        b: { agent: 'claude', brief: 'B', needs: ['a'] },
      },
    })
    const { runId } = await runner.startRun({ root: ROOT, graph: 's' })

    expect(runner.stopRun(runId!)).toBe(true)
    await runner.onAgentStopped('sess-1')

    // b never spawns; a's pane is untouched (nothing killed it).
    expect(created).toHaveLength(1)
  })

  it('status carries the EDGES, not just node state', async () => {
    // Without them the hub view ranks every node 0 and renders a flat list
    // wearing a graph's name.
    writeGraph('e', {
      name: 'e',
      nodes: {
        impl: { agent: 'claude', brief: 'I' },
        verify: { agent: 'claude', brief: 'V', verifies: 'impl' },
        ship: { agent: 'claude', brief: 'S', needs: ['impl'] },
      },
    })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'e' })

    const st = runner.getRunStatus(runId) as {
      edges: Record<string, string[]>
      verifies: Record<string, string>
    }
    expect(st.edges.ship).toEqual(['impl'])
    // verifies implies needs, so it must appear as a dependency edge too
    expect(st.edges.verify).toEqual(['impl'])
    expect(st.verifies).toEqual({ verify: 'impl' })
  })

  it('status reports per-node state', async () => {
    writeGraph('st', { name: 'st', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'st' })

    const one = runner.getRunStatus(runId) as { nodes: Record<string, { state: string }> }
    expect(one.nodes.a.state).toBe('running')
    expect(Array.isArray(runner.getRunStatus())).toBe(true)
  })
})

describe('real completion hook identity', () => {
  it('awaits candidate resolution and delivery of the resulting brief', async () => {
    writeGraph('await-completion', { name: 'await-completion', nodes: {
      a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B', needs: ['a'] },
    } })
    await runner.startRun({ root: ROOT, graph: 'await-completion' })
    const { computeCandidate } = await import('./candidate')
    const { ptyManager } = await import('../pty-manager')
    let enterCandidate!: () => void
    let resolveCandidate!: (candidate: string) => void
    const candidateEntered = new Promise<void>(resolve => { enterCandidate = resolve })
    vi.mocked(computeCandidate).mockImplementationOnce(() => {
      enterCandidate()
      return new Promise<string>(resolve => { resolveCandidate = resolve })
    })
    let enterBrief!: () => void
    let resolveBrief!: () => void
    const briefEntered = new Promise<void>(resolve => { enterBrief = resolve })
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async (sessionId, text) => {
      enterBrief()
      await new Promise<void>(resolve => { resolveBrief = resolve })
      typed.push({ sessionId, text })
    })
    let completed = false
    const stopping = runner.onAgentStopped('sess-1', 'Done').then(() => { completed = true })
    await candidateEntered
    expect(completed).toBe(false)
    expect(created).toHaveLength(1)
    resolveCandidate('candidate-after-read')
    await briefEntered
    expect(completed).toBe(false)
    expect(typed).toHaveLength(1)
    resolveBrief()
    await stopping
    expect(completed).toBe(true)
    expect(created).toHaveLength(2)
    expect(typed.at(-1)).toMatchObject({ sessionId: 'sess-2', text: expect.stringContaining('B') })
  })

  it('accepts the PTY session ID supplied by HORMESIS_PANE_ID', async () => {
    writeGraph('hook', { name: 'hook', nodes: { a: { agent: 'codex', brief: 'A' }, b: { agent: 'codex', brief: 'B', needs: ['a'] } } })
    await runner.startRun({ root: ROOT, graph: 'hook' })
    await stopNode('sess-1', 'Done')

    expect(created).toHaveLength(2)
  })
})

describe('stopping and action failures', () => {
  it('does not spawn more nodes when stopped during an outstanding brief', async () => {
    const { ptyManager } = await import('../pty-manager')
    let release!: () => void
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(() => new Promise<void>(r => { release = r }))
    writeGraph('stop-pending', { name: 'stop-pending', nodes: { a: { agent: 'codex', brief: 'A' }, b: { agent: 'codex', brief: 'B' } } })
    const starting = runner.startRun({ root: ROOT, graph: 'stop-pending' })
    const status = runner.getRunStatus() as Array<{ runId: string }>
    runner.stopRun(status[0].runId)
    release()
    await starting
    expect(created).toHaveLength(1)
  })
  it('marks a spawn failure as stopped and tells the user', async () => {
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.create).mockImplementationOnce(() => { throw new Error('CLI unavailable') })
    writeGraph('spawn-error', { name: 'spawn-error', nodes: { a: { agent: 'codex', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'spawn-error' })
    expect(runner.getRunStatus(runId)).toMatchObject({ finished: { ok: false }, nodes: { a: { state: 'failed' } } })
    expect(toasts.at(-1)?.detail).toContain('CLI unavailable')
  })
})

it('does not advance on a question; advances after the answer is handled', async () => {
  writeGraph('question', { name: 'question', nodes: { a: { agent: 'codex', brief: 'A' }, b: { agent: 'codex', brief: 'B', needs: ['a'] } } })
  await runner.startRun({ root: ROOT, graph: 'question' })
  await stopNode('sess-1', 'Which branch should I use for the implementation?')

  expect(created).toHaveLength(1)
  await stopNode('sess-1', 'The implementation is complete.')

  expect(created).toHaveLength(2)
})

it('timestamps completion and does not overwrite success when stopped later', async () => {
  writeGraph('done', { name: 'done', nodes: { a: { agent: 'codex', brief: 'A' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'done' })
  const before = Date.now()
  await stopNode('sess-1', 'Done.')

  const state = runner.getRunStatus(runId) as { finished: { ok: boolean; at: number } }
  expect(state.finished.ok).toBe(true)
  expect(state.finished.at).toBeGreaterThanOrEqual(before)
  expect(runner.stopRun(runId!)).toBe(false)
  expect(runner.getRunStatus(runId)).toMatchObject({ finished: { ok: true } })
})

it('restores the original graph snapshot without replaying unfinished work', async () => {
  writeGraph('restore-history', { name: 'Original', nodes: { a: { agent: 'codex', brief: 'Original brief' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'restore-history', domainId: 'project-one' })
  writeGraph('restore-history', { name: 'Changed', nodes: { b: { agent: 'claude', brief: 'Changed brief' } } })
  runner.__resetRuns()
  created.length = 0
  typed.length = 0
  await runner.restoreRunHistory()
  expect(runner.getRunStatus(runId)).toMatchObject({ graph: 'Original', graphId: join(ROOT, '.hormesis/graphs/restore-history.json'), domainId: 'project-one', interrupted: true, nodes: { a: { brief: 'Original brief' } } })
  await runner.onAgentStopped('sess-1', 'Done')

  expect(created).toHaveLength(0)
  expect(typed).toHaveLength(0)
  expect(runner.stopRun(runId!)).toBe(false)
})

it('restores a completed outcome and skips corrupt snapshots', async () => {
  writeGraph('restore-completed', { name: 'Complete', nodes: { a: { agent: 'codex', brief: 'A' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'restore-completed' })
  await stopNode('sess-1', 'Done')

  writeFileSync(join(USER_DATA, 'graph-runs', 'r_corrupt.json'), '{')
  runner.__resetRuns()
  await runner.restoreRunHistory()
  expect(runner.getRunStatus(runId)).toMatchObject({ finished: { ok: true }, interrupted: false })
})

it('deduplicates delegated runs across retries and restart, preserving supervisor links', async () => {
  writeGraph('supervisor', { name: 'Supervisor', nodes: { lead: { agent: 'codex', brief: 'Delegate' } } })
  writeGraph('child', { name: 'Child', params: { task: {} }, nodes: { work: { agent: 'claude', brief: '{{task}}' } } })
  const parent = await runner.startRun({ root: ROOT, graph: 'supervisor' })
  const opts = { root: ROOT, graph: 'child', params: { task: 'Inspect queue' }, parentRunId: parent.runId, parentNodeId: 'lead', requestKey: 'incident-42' }
  const [first, repeated] = await Promise.all([runner.startRun(opts), runner.startRun(opts)])
  expect(first.runId).toBe(repeated.runId)
  expect(created).toHaveLength(2)
  expect(runner.getRunStatus(parent.runId)).toMatchObject({ children: [{ runId: first.runId }] })
  expect(runner.getRunStatus(first.runId)).toMatchObject({ parentRunId: parent.runId, parentNodeId: 'lead' })
  expect((await runner.startRun({ ...opts, params: { task: 'Different assignment' } })).errors).toBeTruthy()
  runner.__resetRuns()
  expect((await runner.startRun(opts)).runId).toBe(first.runId)
  expect(created).toHaveLength(2)
})

it('delivers and records immutable role context with the worker prompt', async () => {
  const { memoryRequest } = await import('../memory')
  const space = await memoryRequest({ action: 'createSpace', params: { name: 'Graph context test' } })
  const proposal = await memoryRequest({ action: 'propose', params: { spaceId: space.id, baseVersion: 0, title: 'Recovery', content: 'The lease expires after 30 seconds.', kind: 'fact', sources: ['test:evidence'], author: 'author', reason: 'Verified' } })
  await memoryRequest({ action: 'review', params: { proposalId: proposal.id, decision: 'accept', reviewer: 'reviewer', note: 'Checked evidence' } })
  const role = await memoryRequest({ action: 'saveRole', params: { name: 'Queue specialist', instructions: 'Use evidence.', baseVersion: 0, spaceIds: [space.id], essentialIds: [proposal.recordId] } })
  writeGraph('memory-bound', { name: 'Memory bound', nodes: { work: { agent: 'codex', brief: 'Investigate recovery', contextRole: role.id } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'memory-bound' })
  expect(typed.at(-1)?.text).toContain('The lease expires after 30 seconds.')
  const state = runner.getRunStatus(runId) as any
  expect(state.nodes.work.contextSnapshotId).toBeTruthy()
  const context = await memoryRequest({ action: 'getContext', params: { id: state.nodes.work.contextSnapshotId } })
  expect(context.runId).toBe(runId)
  expect(context.nodeId).toBe('work')
  expect(context.records[0].revision.version).toBe(1)
})

describe('ambiguous stop hooks', () => {
  it('HOLDS a stop hook from a pane that has produced no output since its brief', async () => {
    // The delayed-hook-after-rebrief case: a hook fired for attempt 1 arrives
    // after attempt 2 was briefed. Receipt time cannot separate them, because
    // the late hook also arrives after the rebrief. Output recency can.
    writeGraph('hold', { name: 'hold', nodes: { a: { agent: 'claude', brief: 'A' } } })
    await runner.startRun({ root: ROOT, graph: 'hold' })

    expect(created).toHaveLength(1)
    // Silence this pane: nothing has happened since we briefed it.
    lastOutputAt['sess-1'] = 0
    await runner.onAgentStopped('sess-1', 'VERDICT: PASS')

    const status = runner.getRunStatus() as Array<{ nodes: Record<string, { state: string }> }>
    expect(status[0].nodes.a.state).toBe('running')
  })

  it('applies a stop hook once the pane has produced output since the brief', async () => {
    writeGraph('ok', { name: 'ok', nodes: { a: { agent: 'claude', brief: 'A' } } })
    await runner.startRun({ root: ROOT, graph: 'ok' })

    delete lastOutputAt['sess-1'] // back to "fresh"
    await runner.onAgentStopped('sess-1', 'done')

    const status = runner.getRunStatus() as Array<{ nodes: Record<string, { state: string }> }>
    expect(status[0].nodes.a.state).toBe('passed')
  })
})

it('learns only after two verification stages, survives repeated calls, and primes a fresh worker', async () => {
  const { memoryRequest } = await import('../memory')
  const { graphFromTemplate } = await import('../../../shared/graph-templates')
  const space = await memoryRequest({ action: 'createSpace', params: { name: 'Learning pilot' } })
  const role = await memoryRequest({ action: 'saveRole', params: { name: 'Queue QA', instructions: 'Investigate evidence.', spaceIds: [space.id], baseVersion: 0 } })
  writeGraph('learn', graphFromTemplate('investigate-learn', { task: 'Investigate queue leases' }))
  const started = await runner.startRun({ root: ROOT, graph: 'learn', params: { spaceId: space.id, roleId: role.id } })
  expect(started.errors).toBeUndefined()
  const params = { runId: started.runId, nodeId: 'work', requestKey: 'lease', spaceId: space.id, baseVersion: 0, title: 'Queue lease duration', content: 'Queue leases expire after 60 seconds.', kind: 'fact', sources: ['test:lease-reproduction'], tags: ['queue'], reason: 'Reproduced and verified' }
  await expect(memoryRequest({ action: 'proposeFromRun', params })).rejects.toThrow('passed')
  await stopNode('sess-1', 'Reproduced the queue lease duration.')

  await expect(memoryRequest({ action: 'proposeFromRun', params })).rejects.toThrow()
  await stopNode('sess-2', 'VERDICT: PASS')

  const proposal = await memoryRequest({ action: 'proposeFromRun', params })
  expect(proposal.origin).toMatchObject({ runId: started.runId, nodeId: 'work', verifiedBy: [{ nodeId: 'review' }] })
  const repeated = await memoryRequest({ action: 'proposeFromRun', params })
  expect(repeated.id).toBe(proposal.id)
  await expect(memoryRequest({ action: 'proposeFromRun', params: { ...params, content: 'Changed under the same key' } })).rejects.toThrow('different content')
  expect((await memoryRequest({ action: 'prepareContext', params: { roleId: role.id, task: 'queue' } })).records).toHaveLength(0)
  const approval = { runId: started.runId, nodeId: 'capture', proposalId: proposal.id, decision: 'accept', note: 'The reproduction records a 60 second queue lease.' }
  await expect(memoryRequest({ action: 'reviewFromRun', params: approval })).rejects.toThrow()
  await memoryRequest({ action: 'sealProposals', params: { runId: started.runId, nodeId: 'capture', proposalIds: [proposal.id] } })
  await stopNode('sess-3', `Proposed ${proposal.id}; source says 60 seconds.`)

  await stopNode('sess-4', 'VERDICT: PASS')

  const late = await memoryRequest({ action: 'proposeFromRun', params: { ...params, requestKey: 'late', title: 'Late addition' } })
  await expect(memoryRequest({ action: 'reviewFromRun', params: { ...approval, proposalId: late.id } })).rejects.toThrow('sealed review batch')
  expect((await memoryRequest({ action: 'reviewFromRun', params: approval })).status).toBe('accepted')
  expect((await memoryRequest({ action: 'reviewFromRun', params: approval })).id).toBe(proposal.id)
  await stopNode('sess-5', 'Memory accepted and starting context checked.')

  expect(runner.getRunStatus(started.runId)).toMatchObject({ finished: { ok: true } })
  runner.__resetRuns()
  // Completed runs can supply their recorded evidence after restart. No workers respawn.
  expect((await memoryRequest({ action: 'proposeFromRun', params })).id).toBe(proposal.id)
  writeGraph('fresh-worker', { name: 'Fresh worker', nodes: { work: { agent: 'claude', brief: 'Investigate queue leases', contextRole: role.id } } })
  const fresh = await runner.startRun({ root: ROOT, graph: 'fresh-worker' })
  expect(typed.at(-1)?.text).toContain('Queue leases expire after 60 seconds.')
  const state = runner.getRunStatus(fresh.runId) as any
  const snapshot = await memoryRequest({ action: 'getContext', params: { id: state.nodes.work.contextSnapshotId } })
  expect(snapshot.attemptId).toBe(state.nodes.work.attemptId)
  expect(snapshot.records[0].revision.proposalId).toBe(proposal.id)
})

/**
 * INCIDENT r_mtyq21x8_7tj1 / r_mtyq284l_cwqv (2026-09-12), driven through the
 * real runner and a real rollout file on disk.
 *
 * Codex fired agent-turn-complete ~5 s after each implementer was briefed, with
 * last-assistant-message {"title":"…"}, while the implementer's rollout showed
 * its only turn still running. The graph moved it to awaiting-verify on an
 * untouched baseline and summoned a reviewer against nothing.
 */
describe('codex completion attribution', () => {
  const graph = {
    name: 'codex-incident',
    nodes: {
      impl: { agent: 'codex', brief: 'Implement grouping' },
      review: { agent: 'claude', brief: 'Review', verifies: 'impl' },
    },
  }
  let rollout: string

  const line = (o: unknown) => JSON.stringify(o) + '\n'
  const started = (turn: string, at: number) =>
    line({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: turn } })
  const completed = (turn: string, at: number, msg: string) =>
    line({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: turn, last_agent_message: msg } })

  async function startCodexRun() {
    const { writeFileSync: w, mkdtempSync: m } = await import('fs')
    rollout = join(trackTempDir(m(join(tmpdir(), 'hw-rollout-'))), 'rollout.jsonl')
    w(rollout, '')
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid === 'sess-1' ? { tabId: 't', leaf: { codexSessionId: 'codex-1', codexRolloutPath: rollout } } : null,
    )
    runner.CODEX_CONFIRM.tries = 1
    runner.CODEX_CONFIRM.delayMs = 0
    writeGraph('ci', graph)
    await runner.startRun({ root: ROOT, graph: 'ci' })

    const node = (runner.getRunStatus() as Array<{ nodes: Record<string, { briefedAt?: number; state: string }> }>)[0].nodes.impl
    return node.briefedAt ?? Date.now()
  }

  const nodes = () =>
    (runner.getRunStatus() as Array<{ nodes: Record<string, { state: string; latestReport?: string }> }>)[0].nodes

  it('does NOT complete a codex node on a notify its rollout does not confirm', async () => {
    const briefedAt = await startCodexRun()
    const { appendFileSync } = await import('fs')
    appendFileSync(rollout, started('turn-main', briefedAt + 10)) // assigned turn running, not complete
    await runner.onAgentStopped('sess-1', '{"title":"Implement PDF/native architecture"}')

    expect(nodes().impl.state).toBe('running')
    // No reviewer summoned against an untouched tree.
    expect(created).toHaveLength(1)
    // The title JSON is not recorded as the node's report.
    expect(nodes().impl.latestReport).toBeUndefined()
  })

  it('completes when the rollout records the assigned turn, reporting the ROLLOUT message', async () => {
    const briefedAt = await startCodexRun()
    const { appendFileSync } = await import('fs')
    appendFileSync(rollout, started('turn-main', briefedAt + 10))
    await runner.onAgentStopped('sess-1', '{"title":"x"}') // premature

    appendFileSync(rollout, completed('turn-main', briefedAt + 60_000, 'Implemented grouping; commit abc123; checks green'))
    await runner.onAgentStopped('sess-1', 'whatever the notify said')

    expect(nodes().impl.state).toBe('awaiting-verify')
    expect(nodes().impl.latestReport).toBe('Implemented grouping; commit abc123; checks green')
    expect(created).toHaveLength(2) // reviewer summoned only now
  })

  it('ignores a completion recorded before this attempt was briefed', async () => {
    const briefedAt = await startCodexRun()
    const { appendFileSync } = await import('fs')
    appendFileSync(rollout, completed('turn-old', briefedAt - 5_000, 'from a previous attempt'))
    await runner.onAgentStopped('sess-1', 'late notify')

    expect(nodes().impl.state).toBe('running')
  })

  it('does not accept the same turn twice', async () => {
    const briefedAt = await startCodexRun()
    const { appendFileSync } = await import('fs')
    appendFileSync(rollout, completed('turn-main', briefedAt + 1000, 'done'))
    await runner.onAgentStopped('sess-1', 'n1')

    expect(nodes().impl.state).toBe('awaiting-verify')
    expect(created).toHaveLength(2)
    // duplicate notify for the same turn: nothing new happens
    await runner.onAgentStopped('sess-1', 'n2')

    expect(created).toHaveLength(2)
  })
})

describe('readCompletedTurns', () => {
  it('reads only task_complete records and survives a partial first line in the tail window', async () => {
    const { writeFileSync: w, mkdtempSync: m } = await import('fs')
    const f = join(trackTempDir(m(join(tmpdir(), 'hw-tail-'))), 'r.jsonl')
    const noise = JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'x'.repeat(5000) } })
    const done = JSON.stringify({ timestamp: '2026-09-12T18:40:00.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'ok' } })
    w(f, `${noise}\n${done}\n`)
    const turns = await runner.readCompletedTurns(f, 200) // window cuts into the noise line
    expect(turns.map((t) => t.turnId)).toEqual(['t1'])
    expect(turns[0].lastAgentMessage).toBe('ok')
  })
})

describe('WS-002 stop outcome', () => {
  it('records a stop as stopped, not failed, and leaves agents running', async () => {
    writeGraph('stopme', { name: 'stopme', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'stopme' })

    expect(runner.stopRun(runId!)).toBe(true)
    const st = runner.getRunStatus(runId) as { finished: { ok: boolean; reason?: string }; nodes: Record<string, { state: string }> }
    expect(st.finished.reason).toBe('stopped')
    expect(st.nodes.a.state).toBe('running') // nothing killed, nothing invented
  })
})

/**
 * Recovery for runs stopped after premature completion (WS-001). The workers are
 * still doing real work in their panes, so recovery must never spawn, kill or
 * re-brief them, and must be safe to preview.
 */
describe('recoverRun', () => {
  const graph = {
    name: 'recover',
    nodes: {
      impl: { agent: 'codex', brief: 'Implement grouping' },
      review: { agent: 'claude', brief: 'Review', verifies: 'impl' },
    },
  }

  it('dry run changes nothing and spawns nothing', async () => {
    writeGraph('recover', graph)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'recover' })

    runner.stopRun(runId!)
    // Poll timestamps are observations, not persisted run mutations.
    const stableStatus = () => {
      const { activityCheckedAt, ...state } = runner.getRunStatus(runId) as Record<string, unknown>
      expect(activityCheckedAt).toEqual(expect.any(Number))
      return state
    }
    const before = stableStatus()
    const spawned = created.length
    const r = await runner.recoverRun(runId!)
    expect(r.ok).toBe(true)
    expect(stableStatus()).toEqual(before)
    expect(created.length).toBe(spawned)
  })

  it('reverts an unconfirmed awaiting-verify producer to running WITHOUT re-briefing it', async () => {
    // The incident runs exist as persisted snapshots written by the old build,
    // so this goes through the real restore path rather than poking state.
    const fs = await import('fs')
    const rollout = join(trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-rec2-'))), 'r.jsonl')
    // The assigned turn started but never completed — as in the real rollout.
    fs.writeFileSync(rollout, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'main' } }) + '\n')
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => ({ tabId: 't', leaf: { codexSessionId: 'cx', codexRolloutPath: rollout } }))
    const runId = 'r_incident_test'
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    const briefedAt = Date.now() - 60_000
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({
      runId, root: ROOT, group: 'g', graph,
      finished: { ok: false, at: Date.now() },
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, attemptId: 'impl#0.0', paneId: 'pane-impl', sessionId: 'sess-impl', briefedAt, candidate: 'base:clean:e3b0c44298fc', latestReport: '{"title":"Implement PDF/native architecture"}' },
        review: { state: 'running', attempts: 0, reviewAttempts: 0, attemptId: 'review#0.0', paneId: 'pane-review', sessionId: 'sess-review' },
      },
    }))
    await runner.restoreRunHistory()
    const typedBefore = typed.length
    const spawnedBefore = created.length

    const dry = await runner.recoverRun(runId)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'impl', action: 'revert-to-running' }))
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'rearm-reviewer' }))

    const r = await runner.recoverRun(runId, { apply: true })
    expect(r.ok).toBe(true)
    const after = runner.getRunStatus(runId) as { finished?: unknown; nodes: Record<string, { state: string; latestReport?: string; paneId?: string }> }
    expect(after.nodes.impl.state).toBe('running')
    expect(after.nodes.impl.latestReport).toBeUndefined() // the title is not kept as a report
    expect(after.nodes.review.state).toBe('pending')
    expect(after.nodes.review.paneId).toBe('pane-review') // kept for re-brief
    expect(after.finished).toBeUndefined()
    expect(typed.length).toBe(typedBefore) // no re-brief
    expect(created.length).toBe(spawnedBefore) // no new worker
  })

  it('remaps a node to its pane\'s CURRENT session after a restart', async () => {
    const { tabStore } = await import('../tab-store')
    writeGraph('recover', { name: 'recover', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'recover' })

    runner.stopRun(runId!)
    ;(tabStore.findPaneById as unknown as ReturnType<typeof vi.fn>).mockImplementation((pid: string) =>
      pid === 'pane-sess-1' ? { tabId: 't', leaf: { id: 'pane-sess-1', sessionId: 'sess-NEW' } } : null,
    )
    const dry = await runner.recoverRun(runId!)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'a', action: 'remap-session' }))
    await runner.recoverRun(runId!, { apply: true })
    const after = runner.getRunStatus(runId) as { nodes: Record<string, { sessionId?: string }> }
    expect(after.nodes.a.sessionId).toBe('sess-NEW')
  })

  it('refuses to "recover" a completed run', async () => {
    writeGraph('recover', { name: 'recover', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'recover' })

    await stopNode('sess-1', 'done')

    const r = await runner.recoverRun(runId!, { apply: true })
    expect(r.ok).toBe(false)
  })

  it('is idempotent', async () => {
    writeGraph('recover', { name: 'recover', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'recover' })

    runner.stopRun(runId!)
    await runner.recoverRun(runId!, { apply: true })
    const once = JSON.stringify((runner.getRunStatus(runId) as { nodes: unknown }).nodes)
    runner.stopRun(runId!)
    await runner.recoverRun(runId!, { apply: true })
    expect(JSON.stringify((runner.getRunStatus(runId) as { nodes: unknown }).nodes)).toBe(once)
  })
})

/**
 * BirdBite reconciliation, 2026-09-12 21:48: the implementers finished and
 * committed while scheduling was stopped, and a supervisor re-briefed the
 * EXISTING reviewer panes by hand for the real candidates. Recovery must adopt
 * those active reviews — never type another brief into them, never spawn one.
 */
describe('recoverRun adopts reviews already running by hand', () => {
  it('confirms the producer and adopts the engaged reviewer without re-briefing it', async () => {
    const fs = await import('fs')
    const rollout = join(trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-adopt-'))), 'r.jsonl')
    const stoppedAt = Date.now() - 120_000
    const briefedAt = stoppedAt - 60_000
    fs.writeFileSync(rollout,
      JSON.stringify({ timestamp: new Date(briefedAt + 1000).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'main' } }) + '\n' +
      JSON.stringify({ timestamp: new Date(stoppedAt + 30_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'main', last_agent_message: 'Committed 1ae86002; evidence.json written' } }) + '\n')
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid === 'sess-impl' ? { tabId: 't', leaf: { codexSessionId: 'cx', codexRolloutPath: rollout } } : null)
    // The reviewer pane has produced output since the stop: a human briefed it.
    lastOutputAt['sess-review'] = stoppedAt + 90_000
    lastOutputAt['sess-impl'] = stoppedAt + 30_000
    // Agent output after the implementer's real turn completed (stop + 30 s).
    lastAgentOutputAt['sess-review'] = stoppedAt + 90_000

    const graph = { name: 'adopt', nodes: {
      impl: { agent: 'codex', brief: 'Implement grouping' },
      review: { agent: 'claude', brief: 'Review', verifies: 'impl' },
    } }
    const runId = 'r_adopt_test'
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({
      runId, root: ROOT, group: 'g', graph,
      finished: { ok: false, at: stoppedAt },
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, attemptId: 'impl#0.0', paneId: 'pane-impl', sessionId: 'sess-impl', briefedAt, latestReport: '{"title":"x"}' },
        review: { state: 'running', attempts: 0, reviewAttempts: 0, attemptId: 'review#0.0', paneId: 'pane-review', sessionId: 'sess-review', briefedAt: briefedAt + 5000 },
      },
    }))
    await runner.restoreRunHistory()

    const dry = await runner.recoverRun(runId)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'impl', action: 'confirm-completion' }))
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'adopt-active-review' }))

    const typedBefore = typed.length
    const spawnedBefore = created.length
    await runner.recoverRun(runId, { apply: true })


    const after = runner.getRunStatus(runId) as { nodes: Record<string, { state: string; latestReport?: string; reviewedCandidate?: string; candidate?: string }> }
    expect(after.nodes.impl.state).toBe('awaiting-verify')
    expect(after.nodes.impl.latestReport).toBe('Committed 1ae86002; evidence.json written')
    expect(after.nodes.review.state).toBe('running')
    // Bound to the candidate that exists now, not the baseline.
    expect(after.nodes.review.reviewedCandidate).toBe(after.nodes.impl.candidate)
    // Nothing typed into the reviewer, nothing spawned.
    expect(typed.slice(typedBefore).filter((t) => t.sessionId === 'sess-review')).toEqual([])
    expect(created.length).toBe(spawnedBefore)
  })

  it('still re-arms (not adopts) a reviewer that has been idle since the stop', async () => {
    const fs = await import('fs')
    const rollout = join(trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-idle-'))), 'r.jsonl')
    const stoppedAt = Date.now() - 120_000
    fs.writeFileSync(rollout, JSON.stringify({ timestamp: new Date(stoppedAt + 30_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: 'done' } }) + '\n')
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid === 'sess-impl2' ? { tabId: 't', leaf: { codexSessionId: 'cx', codexRolloutPath: rollout } } : null)
    lastOutputAt['sess-review2'] = Date.now() // raw repaints right now...
    lastAgentOutputAt['sess-review2'] = stoppedAt + 10_000 // ...but its agent last worked BEFORE the candidate existed (+30 s)
    const graph = { name: 'idle', nodes: { impl: { agent: 'codex', brief: 'I' }, review: { agent: 'claude', brief: 'R', verifies: 'impl' } } }
    const runId = 'r_idle_test'
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, finished: { ok: false, at: stoppedAt },
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, paneId: 'pi', sessionId: 'sess-impl2', briefedAt: stoppedAt - 60_000 },
        review: { state: 'running', attempts: 0, reviewAttempts: 0, paneId: 'pr', sessionId: 'sess-review2' },
      } }))
    await runner.restoreRunHistory()
    const dry = await runner.recoverRun(runId)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'rearm-reviewer' }))
    expect(dry.plan.some((p) => p.action === 'adopt-active-review')).toBe(false)
  })
})

describe('recoverRun after an app restart', () => {
  it('adopts a manually re-briefed Claude reviewer from its TRANSCRIPT when no live activity survives', async () => {
    // The deployment of this very fix needs a restart, which wipes in-memory PTY
    // activity. The reviewer must still be recognised as engaged, or recovery
    // would type a brief on top of the review it is already doing.
    const fs = await import('fs')
    const tmp = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-restart-')))
    const stoppedAt = Date.now() - 600_000
    const doneAt = stoppedAt + 780_000 - 600_000 // implementer finished after the stop
    const rollout = join(tmp, 'impl.jsonl')
    fs.writeFileSync(rollout, JSON.stringify({ timestamp: new Date(doneAt).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'main', last_agent_message: 'Committed 28958ebb' } }) + '\n')
    const transcript = join(tmp, 'review.jsonl')
    fs.writeFileSync(transcript,
      JSON.stringify({ type: 'user', timestamp: new Date(stoppedAt - 5000).toISOString(), message: { content: 'old baseline review brief' } }) + '\n' +
      JSON.stringify({ type: 'user', timestamp: new Date(doneAt + 98_000).toISOString(), message: { content: 'Supervisor reconciliation: review the committed candidate' } }) + '\n')
    transcriptFor['claude-review'] = transcript
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid === 'sess-impl3' ? { tabId: 't', leaf: { codexSessionId: 'cx', codexRolloutPath: rollout } } : null)
    ;(tabStore.findPaneById as unknown as ReturnType<typeof vi.fn>).mockImplementation((pid: string) =>
      pid === 'pane-review3' ? { tabId: 't', leaf: { id: 'pane-review3', sessionId: 'sess-review3-new', claudeSessionId: 'claude-review', cwd: ROOT } }
      : pid === 'pane-impl3' ? { tabId: 't', leaf: { id: 'pane-impl3', sessionId: 'sess-impl3', codexSessionId: 'cx', codexRolloutPath: rollout } }
      : null)
    // NO lastAgentOutputAt entries at all: nothing survived the restart.

    const graph = { name: 'restart', nodes: { impl: { agent: 'codex', brief: 'I' }, review: { agent: 'claude', brief: 'R', verifies: 'impl' } } }
    const runId = 'r_restart_test'
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, finished: { ok: false, at: stoppedAt },
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, paneId: 'pane-impl3', sessionId: 'sess-impl3', briefedAt: stoppedAt - 60_000 },
        review: { state: 'running', attempts: 0, reviewAttempts: 0, paneId: 'pane-review3', sessionId: 'sess-review3-OLD' },
      } }))
    await runner.restoreRunHistory()

    const dry = await runner.recoverRun(runId)
    const adopt = dry.plan.find((p) => p.node === 'review' && p.action === 'adopt-active-review')
    expect(adopt, JSON.stringify(dry.plan)).toBeTruthy()
    expect(adopt?.detail).toMatch(/transcript user turn/)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'remap-session' }))

    const typedBefore = typed.length
    await runner.recoverRun(runId, { apply: true })

    expect(typed.slice(typedBefore).filter((t) => t.sessionId.startsWith('sess-review3'))).toEqual([])
  })
})

describe('WS-003 stopped runs observe but never advance', () => {
  it('records a reviewer report on a stopped run without judging or scheduling', async () => {
    writeGraph('obs', { name: 'obs', nodes: {
      impl: { agent: 'claude', brief: 'I' },
      review: { agent: 'claude', brief: 'R', verifies: 'impl' },
    } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'obs' })

    await stopNode('sess-1', 'impl done') // impl → awaiting-verify, reviewer spawned

    const noticesBefore = toasts.length
    runner.stopRun(runId!)
    for (let i = 0; i < 10; i++) runner.stopRunResult(runId!)
    expect(toasts).toHaveLength(noticesBefore)
    const spawned = created.length
    const typedBefore = typed.length
    await runner.onAgentStopped('sess-2', 'VERDICT: FAIL — baseline has no implementation')

    const st = runner.getRunStatus(runId) as { finished?: { reason?: string }; nodes: Record<string, { state: string; latestReport?: string }> }
    expect(st.nodes.review.latestReport).toMatch(/baseline has no implementation/) // visible
    expect(st.nodes.review.state).toBe('running') // not judged
    expect(st.nodes.impl.state).toBe('awaiting-verify') // not sent back
    expect(st.finished?.reason).toBe('stopped')
    expect(created.length).toBe(spawned)
    expect(typed.length).toBe(typedBefore)
  })

  it('matches a completion through the pane when the recorded session died with a restart', async () => {
    writeGraph('pane', { name: 'pane', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'pane' })

    runner.stopRun(runId!)
    const { tabStore } = await import('../tab-store')
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid === 'sess-AFTER-RESTART' ? { tabId: 't', leaf: { id: 'pane-sess-1' } } : null)
    await runner.onAgentStopped('sess-AFTER-RESTART', 'still here')

    const st = runner.getRunStatus(runId) as { nodes: Record<string, { latestReport?: string }> }
    expect(st.nodes.a.latestReport).toBe('still here')
  })
})

describe('WS-001 replay of three simultaneous live Codex sessions', () => {
  // Captured from real codex-cli sessions running at the same time (see the
  // fixture's _about). Each session's notify fired first for Codex's auxiliary
  // title turn — {"title":…}, its own thread id, a turn the session rollout
  // never records — and only 10-20s later for the assigned turn.
  interface Fx {
    sessions: Record<string, { records: Array<{ at: number; type: string; turn_id: string; last_agent_message?: string }> }>
    notifies: Array<{ receivedAt: number; session: string; 'turn-id': string; 'last-assistant-message': string }>
  }

  it('holds every title-turn notify and completes each node only on its own assigned turn', async () => {
    const fs = await import('fs')
    const fx = JSON.parse(fs.readFileSync(join(__dirname, '__fixtures__', 'codex-live-title-turn.json'), 'utf8')) as Fx
    writeGraph('live3', {
      name: 'live3',
      nodes: {
        s1: { agent: 'codex', brief: 'Task 1' }, s2: { agent: 'codex', brief: 'Task 2' }, s3: { agent: 'codex', brief: 'Task 3' },
        r1: { agent: 'claude', brief: 'Review', verifies: 's1' },
        r2: { agent: 'claude', brief: 'Review', verifies: 's2' },
        r3: { agent: 'claude', brief: 'Review', verifies: 's3' },
      },
    })
    const dir = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-live3-')))
    const { runId } = await runner.startRun({ root: ROOT, graph: 'live3' })

    const status = () => runner.getRunStatus(runId) as { nodes: Record<string, { state: string; sessionId?: string; briefedAt?: number; latestReport?: string }> }
    const producers = ['s1', 's2', 's3'] as const
    const sessionOf = Object.fromEntries(producers.map((n) => [n, status().nodes[n].sessionId!]))
    const pathOf = Object.fromEntries(producers.map((n) => [n, join(dir, `${n}.jsonl`)]))
    for (const n of producers) fs.writeFileSync(pathOf[n], '')
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockImplementation(((sid: string) => {
      const n = producers.find((p) => sessionOf[p] === sid)
      return n ? { tabId: `t-${n}`, leaf: { kind: 'leaf', id: `pane-${n}`, sessionId: sid, cwd: ROOT, codexSessionId: `cx-${n}`, codexRolloutPath: pathOf[n] } } : null
    }) as never)

    // Shift the capture so it starts just after this run's briefs.
    const briefedAt = Math.max(...producers.map((n) => status().nodes[n].briefedAt ?? Date.now()))
    const t0 = Math.min(...Object.values(fx.sessions).flatMap((s) => s.records.map((r) => r.at)))
    const shift = briefedAt + 5 - t0
    const written = new Set<string>()
    const writeRolloutsUpTo = (liveMs: number) => {
      for (const n of producers) {
        for (const r of fx.sessions[n].records) {
          const key = `${n}:${r.type}:${r.turn_id}`
          if (r.at > liveMs || written.has(key)) continue
          written.add(key)
          const { at, type, ...rest } = r
          fs.appendFileSync(pathOf[n], JSON.stringify({ timestamp: new Date(at + shift).toISOString(), type: 'event_msg', payload: { type, ...rest } }) + '\n')
        }
      }
    }
    const spawnedBefore = created.length
    const liveTurns = (n: string) => new Set(fx.sessions[n].records.map((r) => r.turn_id))

    for (const ev of fx.notifies) {
      writeRolloutsUpTo(ev.receivedAt) // the rollouts as they stood when this notify arrived
      const isTitleTurn = !liveTurns(ev.session).has(ev['turn-id'])
      await runner.onAgentStopped(sessionOf[ev.session], ev['last-assistant-message'])

      const node = status().nodes[ev.session]
      if (isTitleTurn) {
        expect(ev['last-assistant-message']).toMatch(/^\{"title":/)
        expect(node.state).toBe('running')
        expect(node.latestReport).toBeUndefined()
      } else {
        expect(node.state).toBe('awaiting-verify')
        expect(node.latestReport).toBe(ev['last-assistant-message'])
      }
    }
    // Exactly one reviewer per producer, and none before its own real completion.
    expect(created.length - spawnedBefore).toBe(3)
    expect(fx.notifies.filter((e) => !liveTurns(e.session).has(e['turn-id']))).toHaveLength(3)
  })
})

describe('recoverRun when the adopted review has ALREADY ENDED', () => {
  // Incident shape, Sept 12: implementers finished 18:46, reviewers re-briefed by
  // hand 18:48, and every review ENDED 18:56–19:00 with FAIL while scheduling was
  // stopped. Their stop events are gone. Adopting them as "running" would wait
  // forever and lose the verdicts.
  const line = (o: unknown) => JSON.stringify(o) + '\n'
  async function setup(opts: { reviewFinal?: string; producerFollowUp?: boolean; graphExtra?: Record<string, unknown> }) {
    const fs = await import('fs')
    const tmp = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-ended-')))
    const stoppedAt = Date.now() - 3_600_000
    const doneAt = stoppedAt + 780_000
    const reviewAt = doneAt + 98_000
    const reviewEnd = reviewAt + 600_000
    const rollout = join(tmp, 'impl.jsonl')
    fs.writeFileSync(rollout,
      line({ timestamp: new Date(stoppedAt - 50_000).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'main' } }) +
      line({ timestamp: new Date(doneAt).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'main', last_agent_message: 'Committed 28958ebb' } }) +
      (opts.producerFollowUp
        ? line({ timestamp: new Date(reviewEnd + 60_000).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'repair' } })
        : ''))
    const transcript = join(tmp, 'review.jsonl')
    fs.writeFileSync(transcript,
      line({ type: 'user', timestamp: new Date(reviewAt).toISOString(), message: { content: 'Supervisor reconciliation: review 28958ebb' } }) +
      line({ type: 'assistant', timestamp: new Date(reviewAt + 5000).toISOString(), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash' }] } }) +
      line({ type: 'user', timestamp: new Date(reviewAt + 6000).toISOString(), message: { content: [{ type: 'tool_result', content: 'ok' }] } }) +
      (opts.reviewFinal !== undefined
        ? line({ type: 'assistant', timestamp: new Date(reviewEnd).toISOString(), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: opts.reviewFinal }] } })
        : ''))
    transcriptFor['claude-rv'] = transcript
    const { tabStore } = await import('../tab-store')
    const implLeaf = { id: 'pane-impl9', sessionId: 'sess-impl9-new', codexSessionId: 'cx9', codexRolloutPath: rollout, cwd: ROOT }
    const revLeaf = { id: 'pane-rv9', sessionId: 'sess-rv9-new', claudeSessionId: 'claude-rv', cwd: ROOT }
    ;(tabStore.findPaneBySessionId as unknown as ReturnType<typeof vi.fn>).mockImplementation((sid: string) =>
      sid.startsWith('sess-impl9') ? { tabId: 't', leaf: implLeaf } : sid.startsWith('sess-rv9') ? { tabId: 't', leaf: revLeaf } : null)
    ;(tabStore.findPaneById as unknown as ReturnType<typeof vi.fn>).mockImplementation((pid: string) =>
      pid === 'pane-impl9' ? { tabId: 't', leaf: implLeaf } : pid === 'pane-rv9' ? { tabId: 't', leaf: revLeaf } : null)
    const graph = { name: 'ended', nodes: {
      impl: { agent: 'codex', brief: 'Implement' },
      review: { agent: 'claude', brief: 'Review', verifies: 'impl', maxAttempts: 2, ...opts.graphExtra },
    } }
    const runId = `r_ended_${Math.random().toString(36).slice(2, 8)}`
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, finished: { ok: false, at: stoppedAt },
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, attemptId: 'impl#0.0', paneId: 'pane-impl9', sessionId: 'sess-impl9-OLD', briefedAt: stoppedAt - 60_000, latestReport: '{"title":"x"}' },
        review: { state: 'running', attempts: 0, reviewAttempts: 0, attemptId: 'review#0.0', paneId: 'pane-rv9', sessionId: 'sess-rv9-OLD', briefedAt: stoppedAt - 55_000 },
      } }))
    await runner.restoreRunHistory()
    const status = () => runner.getRunStatus(runId) as { finished?: unknown; nodes: Record<string, { state: string; attempts?: number; latestReport?: string; history?: Array<{ kind: string; reason: string }> }> }
    return { runId, status }
  }

  it('applies the ended review\'s real FAIL: producer sent back once, reviewer not re-briefed, nothing spawned', async () => {
    const { runId, status } = await setup({ reviewFinal: 'Review written.\n\nVERDICT: FAIL — strict replay fails open without an API key' })
    const dry = await runner.recoverRun(runId)
    const act = dry.plan.find((p) => p.node === 'review' && p.action !== 'remap-session')
    expect(act?.action, JSON.stringify(dry.plan)).toBe('apply-completed-review')
    expect(act?.detail).toMatch(/ended/)
    expect(act?.detail).toMatch(/FAIL: strict replay fails open/)
    expect(act?.detail).toMatch(/SENT BACK .*attempt 1 of 2/)
    expect(dry.plan.some((p) => p.action === 'adopt-active-review')).toBe(false)
    expect(dry.blocked).toBeUndefined()

    const typedBefore = typed.length
    const spawnedBefore = created.length
    const res = await runner.recoverRun(runId, { apply: true })
    expect(res.ok).toBe(true)


    const s = status()
    // The FAIL is on record and the review is no longer shown as active.
    expect(s.nodes.review.state).not.toBe('running')
    expect(s.nodes.review.history?.some((h) => h.kind === 'reject' && /fails open/.test(h.reason))).toBe(true)
    expect(s.nodes.impl.state).toBe('running')
    expect(s.nodes.impl.attempts).toBe(1)
    const sent = typed.slice(typedBefore)
    expect(sent.filter((t) => t.sessionId.startsWith('sess-rv9'))).toEqual([])
    expect(sent.filter((t) => t.sessionId === 'sess-impl9-new')).toHaveLength(1)
    expect(sent.find((t) => t.sessionId === 'sess-impl9-new')?.text).toMatch(/fails open/)
    expect(created.length).toBe(spawnedBefore)
  })

  it('runs the reviewer gate first, and a FAIL still sends the producer back when the gate passes', async () => {
    const { runId, status } = await setup({ reviewFinal: 'VERDICT: FAIL — receipts red', graphExtra: { gate: 'true' } })
    const dry = await runner.recoverRun(runId)
    expect(dry.plan.find((p) => p.action === 'apply-completed-review')?.detail).toMatch(/gate runs, then impl is SENT BACK/)
    const typedBefore = typed.length
    await runner.recoverRun(runId, { apply: true })
    expect(status().nodes.impl.state).toBe('running')
    expect(status().nodes.impl.attempts).toBe(1)
    expect(typed.slice(typedBefore).filter((t) => t.sessionId === 'sess-impl9-new')).toHaveLength(1)
  })

  it('BLOCKS apply for an ended review with no VERDICT line, and changes nothing', async () => {
    const { runId, status } = await setup({ reviewFinal: 'Files are in tmp/stages-launch-20260912/grouping/:\n- review.md\n- acceptance.json' })
    const snapshot = () => JSON.stringify({ ...status(), activityCheckedAt: undefined })
    const before = snapshot()
    const dry = await runner.recoverRun(runId)
    expect(dry.ok).toBe(true)
    expect(dry.blocked?.[0]).toMatch(/review: .*no VERDICT line/)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'blocked' }))

    const typedBefore = typed.length
    const res = await runner.recoverRun(runId, { apply: true })

    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/nothing was changed/)
    expect(snapshot()).toBe(before)
    expect(typed.length).toBe(typedBefore)
  })

  it('accepts a supervisor-supplied verdict for that review and records it as supplied', async () => {
    const { runId, status } = await setup({ reviewFinal: 'Files are in grouping/: review.md, acceptance.json' })
    const verdicts = { review: 'VERDICT: FAIL — focused receipt exits 1 (acceptance.json)' }
    const dry = await runner.recoverRun(runId, { verdicts })
    const act = dry.plan.find((p) => p.node === 'review' && p.action !== 'remap-session')
    expect(act?.action).toBe('apply-completed-review')
    expect(act?.detail).toMatch(/supplied by supervisor/)
    const res = await runner.recoverRun(runId, { apply: true, verdicts })

    expect(res.ok).toBe(true)
    expect(status().nodes.review.history?.some((h) => h.kind === 'reject' && /focused receipt/.test(h.reason))).toBe(true)
  })

  it('BLOCKS when the producer already received follow-up work after the review ended', async () => {
    const { runId } = await setup({ reviewFinal: 'VERDICT: FAIL — x', producerFollowUp: true })
    const dry = await runner.recoverRun(runId)
    expect(dry.blocked?.[0]).toMatch(/impl received follow-up work/)
    const typedBefore = typed.length
    expect((await runner.recoverRun(runId, { apply: true })).ok).toBe(false)
    expect(typed.length).toBe(typedBefore)
  })

  it('applies an ended PASS: producer passes, nothing typed or spawned', async () => {
    const { runId, status } = await setup({ reviewFinal: 'All receipts green.\n\nVERDICT: PASS' })
    const dry = await runner.recoverRun(runId)
    expect(dry.plan.find((p) => p.action === 'apply-completed-review')?.detail).toMatch(/PASS: .*impl passes/)
    const typedBefore = typed.length
    const spawnedBefore = created.length
    await runner.recoverRun(runId, { apply: true })

    expect(status().nodes.impl.state).toBe('passed')
    expect(status().nodes.review.state).toBe('passed')
    expect(status().finished).toMatchObject({ ok: true, reason: 'completed' })
    expect(typed.length).toBe(typedBefore)
    expect(created.length).toBe(spawnedBefore)
  })

  it('BLOCKS an ended PASS older than a later producer turn', async () => {
    const { runId } = await setup({ reviewFinal: 'VERDICT: PASS' })
    // The producer completed another turn during the review: the approval is not for what exists now.
    const fs = await import('fs')
    const { tabStore } = await import('../tab-store')
    const leaf = (tabStore.findPaneById as unknown as (id: string) => { leaf: { codexRolloutPath: string } })('pane-impl9').leaf
    const lines = fs.readFileSync(leaf.codexRolloutPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const done = Date.parse(lines[1].timestamp)
    fs.appendFileSync(leaf.codexRolloutPath, JSON.stringify({ timestamp: new Date(done + 300_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'mid-review', last_agent_message: 'amended' } }) + '\n')
    const dry = await runner.recoverRun(runId)
    expect(dry.blocked?.join()).toMatch(/stale approval/)
  })

  it('still ADOPTS a review whose turn has not ended', async () => {
    const { runId } = await setup({})
    const dry = await runner.recoverRun(runId)
    expect(dry.plan).toContainEqual(expect.objectContaining({ node: 'review', action: 'adopt-active-review' }))
  })
})

describe('WS-014 concurrency through the real runner', () => {
  it('a graph file asking for maxConcurrency 2 spawns two of three ready producers', async () => {
    writeGraph('cap2', { name: 'Review fixes', maxConcurrency: 2, nodes: {
      model_contract: { agent: 'claude', brief: 'M' }, rendering: { agent: 'claude', brief: 'R' }, grouping: { agent: 'claude', brief: 'G' },
      model_contract_review: { agent: 'claude', brief: 'MR', verifies: 'model_contract' },
      rendering_review: { agent: 'claude', brief: 'RR', verifies: 'rendering' },
      grouping_review: { agent: 'claude', brief: 'GR', verifies: 'grouping' },
    } })
    const before = created.length
    const { runId } = await runner.startRun({ root: ROOT, graph: 'cap2' })

    expect(created.length - before).toBe(2)
    const st = runner.getRunStatus(runId) as { nodes: Record<string, { state: string }> }
    expect(Object.values(st.nodes).filter((n) => n.state === 'running')).toHaveLength(2)
  })
})

describe('WS-013 archive and explained stop', () => {
  async function seed(runId: string, extra: Record<string, unknown>) {
    const fs = await import('fs')
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    const graph = { name: `old ${runId}`, nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B', verifies: 'a' } } }
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph,
      events: [{ at: 1, kind: 'report', text: 'VERDICT: FAIL — evidence kept', node: 'b' }],
      nodes: { a: { state: 'awaiting-verify', attempts: 0, paneId: 'pa' }, b: { state: 'running', attempts: 0, paneId: 'pb' } }, ...extra }))
    runner.__resetRuns() // restore is memoised per process
    await runner.restoreRunHistory()
    return { fs, live: join(dir, `${runId}.json`), archived: join(dir, 'archive', `${runId}.json`) }
  }
  const listed = (id: string) => (runner.getRunStatus() as Array<{ runId: string }>).some((r) => r.runId === id)

  it('explains why stopping an interrupted or finished run does nothing', async () => {
    await seed('r_ws013_int', {})
    expect(runner.stopRunResult('r_ws013_int')).toMatchObject({ ok: false, error: expect.stringMatching(/interrupted by an app restart/) })
    await seed('r_ws013_fin', { finished: { ok: false, at: 5, reason: 'stopped' } })
    expect(runner.stopRunResult('r_ws013_fin').error).toMatch(/already finished \(stopped\)/)
    expect(runner.stopRunResult('r_nope').error).toBe('run not found')
  })

  it('archives an interrupted run: gone from the list and restore, evidence intact, panes untouched', async () => {
    const { fs, live, archived } = await seed('r_ws013_arch', {})
    const { ptyManager } = await import('../pty-manager')
    const killsBefore = vi.mocked(ptyManager.kill).mock.calls.length
    const r = runner.archiveRun('r_ws013_arch', { reason: 'user deleted old graphs' })
    expect(r).toMatchObject({ ok: true, archivedTo: archived })
    expect(listed('r_ws013_arch')).toBe(false)
    expect(fs.existsSync(live)).toBe(false)
    const snap = JSON.parse(fs.readFileSync(archived, 'utf8'))
    expect(snap.events[0].text).toBe('VERDICT: FAIL — evidence kept')
    expect(snap.nodes.b.state).toBe('running')
    expect(snap.archived).toMatchObject({ reason: 'user deleted old graphs' })
    expect(vi.mocked(ptyManager.kill).mock.calls.length).toBe(killsBefore)
    // A late stop for its pane cannot resurrect it.
    await runner.onAgentStopped('pb', 'late')

    expect(fs.existsSync(live)).toBe(false)
    // Restore after a restart does not bring it back.
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(listed('r_ws013_arch')).toBe(false)
    expect((await runner.listArchivedRuns(ROOT)).map((a) => a.runId)).toContain('r_ws013_arch')
    expect(runner.archiveRun('r_ws013_arch').error).toBe('run is already archived')
    expect(runner.stopRunResult('r_ws013_arch').error).toMatch(/archived/)
  })

  it('refuses to archive a run that is still scheduling', async () => {
    writeGraph('live-arch', { name: 'live', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'live-arch' })

    expect(runner.archiveRun(runId!)).toMatchObject({ ok: false, error: expect.stringMatching(/still scheduling/) })
    expect(listed(runId!)).toBe(true)
  })

  it('an archived run keeps its requestKey: a retry is refused, not duplicated', async () => {
    await seed('r_ws013_key', { finished: { ok: true, at: 5, reason: 'completed' }, requestKey: 'k-1' })
    expect(runner.archiveRun('r_ws013_key').ok).toBe(true)
    writeGraph('keyed', { name: 'keyed', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const before = created.length
    const res = await runner.startRun({ root: ROOT, graph: 'keyed', requestKey: 'k-1' })
    expect(res.errors?.join()).toMatch(/archived run r_ws013_key/)
    expect(created.length).toBe(before)
  })
})

describe('run launcher provenance (Home coordinator link)', () => {
  it('records who launched a run, persists it, and restores it — never inventing one', async () => {
    writeGraph('launched', { name: 'launched', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const launchedBy = { sessionId: 'lead-pty', paneId: 'lead-pane', tabId: 'lead-tab', projectId: 'birdbite', title: 'BirdBite Codex Lead' }
    const { runId } = await runner.startRun({ root: ROOT, graph: 'launched', launchedBy })

    expect((runner.getRunStatus() as Array<{ runId: string; launchedBy?: unknown }>).find((r) => r.runId === runId)?.launchedBy).toEqual(launchedBy)
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect((runner.getRunStatus(runId!) as { launchedBy?: unknown }).launchedBy).toEqual(launchedBy)

    writeGraph('human', { name: 'human', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const human = await runner.startRun({ root: ROOT, graph: 'human' })
    expect((runner.getRunStatus(human.runId!) as { launchedBy?: unknown }).launchedBy).toBeUndefined()
  })
})

describe('direction changes through the real runner', () => {
  const graph = { name: 'direction', nodes: {
    impl: { agent: 'claude', brief: 'Implement grouping' },
    impl_review: { agent: 'claude', brief: 'Review grouping', verifies: 'impl' },
    later: { agent: 'claude', brief: 'Build the export on grouping', needs: ['impl'] },
    other: { agent: 'claude', brief: 'Unrelated rendering work' },
  } }
  const status = (runId: string) => runner.getRunStatus(runId) as { requirements?: { revision: number }; events: Array<{ kind: string; text: string; node?: string }>; nodes: Record<string, { state: string; latestPrompt?: string; requirementsRevision?: number; revising?: unknown; paneId?: string; sessionId?: string }> }

  it('delivers to the working agent through its inbox without typing, briefs a pending node with it, and survives restart', async () => {
    writeGraph('direction', graph)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'direction' })

    const implPane = status(runId!).nodes.impl.paneId!
    const typedBefore = typed.length
    const res = await runner.applyDecision(runId!, { decisionId: 'mem-decision-1', summary: 'Group by merchant, not by date', source: 'user (relayed by BirdBite lead)', nodes: ['impl', 'later'] })
    expect(res).toMatchObject({ ok: true, revision: 1, notified: ['impl'] })
    // Not typed into any pane.
    expect(typed.length).toBe(typedBefore)
    const { memoryRequest } = await import('../memory')
    const inbox = await memoryRequest({ action: 'listUpdates', params: { recipientId: `pane:${implPane}` } }) as Array<{ status: string; version: string; content: string; author: string }>
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ status: 'available', version: 'r1', author: 'user (relayed by BirdBite lead)' })
    expect(inbox[0].content).toContain('Group by merchant')
    // Idempotent: no second revision, no duplicate inbox entry.
    expect(await runner.applyDecision(runId!, { decisionId: 'mem-decision-1', summary: 'Group by merchant, not by date', source: 'user', nodes: ['impl'] })).toMatchObject({ ok: true, revision: 1, notified: [] })
    expect(await memoryRequest({ action: 'listUpdates', params: { recipientId: `pane:${implPane}` } })).toHaveLength(1)
    expect(status(runId!).nodes.other.revising).toBeUndefined()
    // The pending reviewer starts later: its brief carries the direction, and it is bound to r1.
    await stopNode(status(runId!).nodes.impl.sessionId ?? 'sess-1', 'grouping done')

    const review = status(runId!).nodes.impl_review
    expect(review.latestPrompt).toContain('Current direction (requirements revision 1)')
    expect(review.latestPrompt).toContain('Group by merchant')
    expect(review.requirementsRevision).toBe(1)
    // Restart keeps the revision and decisions.
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(status(runId!).requirements).toMatchObject({ revision: 1 })
  })

  it('records a decision on a finished run without reopening anything, and keeps runs in other projects independent', async () => {
    const fs = await import('fs')
    const other = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-other-project-')))
    fs.mkdirSync(join(other, '.hormesis', 'graphs'), { recursive: true })
    fs.writeFileSync(join(other, '.hormesis', 'graphs', 'solo.json'), JSON.stringify({ name: 'solo', nodes: { a: { agent: 'claude', brief: 'A' } } }))
    writeGraph('direction2', graph)
    const mine = await runner.startRun({ root: ROOT, graph: 'direction2' })
    const theirs = await runner.startRun({ root: other, graph: 'solo' })

    await runner.applyDecision(mine.runId!, { decisionId: 'mem-decision-2', summary: 'Use cents everywhere', source: 'user', nodes: 'all' })
    expect(status(theirs.runId!).requirements).toBeUndefined()
    runner.stopRun(theirs.runId!)
    const recorded = await runner.applyDecision(theirs.runId!, { decisionId: 'mem-decision-3', summary: 'Rename the export', source: 'user' })
    expect(recorded).toMatchObject({ ok: true, revision: 1, notified: [], reopened: [] })
    expect(recorded.note).toMatch(/recorded only/)
    expect(status(theirs.runId!).events.at(-1)?.text).toMatch(/results stay historical/)
    expect(await runner.applyDecision(mine.runId!, { decisionId: 'x', summary: 's', source: 'u', nodes: ['nope'] })).toMatchObject({ ok: false, error: 'unknown nodes: nope' })
  })
})

describe('resume after a restart ended the turn', () => {
  async function restored(opts: { state?: string; humanInputAt?: number; briefedAt?: number } = {}) {
    const fs = await import('fs')
    const start = Date.now() - 60_000
    runner.__setProcessStartedAt(start)
    const runId = `r_resume_${Math.random().toString(36).slice(2, 8)}`
    const graph = { name: 'resume', nodes: { domains: { agent: 'codex', brief: 'Build domain recognition' }, persistence: { agent: 'codex', brief: 'P', needs: ['domains'] } } }
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph,
      nodes: {
        domains: { state: 'running', attempts: 0, reviewAttempts: 0, attemptId: 'domains#0.0', paneId: 'pane-dom', sessionId: 'sess-dom-OLD', briefedAt: opts.briefedAt ?? start - 3_600_000 },
        persistence: { state: 'pending', attempts: 0, reviewAttempts: 0 },
      } }))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    const { tabStore } = await import('../tab-store')
    const leaf = { id: 'pane-dom', sessionId: 'sess-dom', cwd: ROOT }
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-dom' ? { tabId: 't', leaf } : null) as never)
    vi.mocked(tabStore.findPaneBySessionId).mockImplementation(((sid: string) => sid === 'sess-dom' ? { tabId: 't', leaf } : null) as never)
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-dom': opts.state ?? 'idle' } as never)
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'sess-dom', lastOutputAt: 0, lastAgentOutputAt: 0, lastHumanInputAt: opts.humanInputAt } as never])
    // The restored snapshot is interrupted; recovery (session remap) comes
    // first. `resume: false` keeps the resume itself under test below.
    await runner.recoverRun(runId, { apply: true, resume: false })
    return { runId, start }
  }
  afterEach(async () => {
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
    vi.mocked(ptyManager.listSessions).mockReset()
    runner.__setProcessStartedAt(0)
  })

  it('lists an idle node briefed before the restart, and resumes it once in the same pane without spawning', async () => {
    const { runId } = await restored()
    const plan = await runner.resumeRun(runId)
    expect(plan.needs).toEqual([expect.objectContaining({ node: 'domains', sessionId: 'sess-dom', blocked: undefined })])
    expect(plan.needs[0].reason).toMatch(/restarted .* after this node was briefed/)
    const typedBefore = typed.length, spawnedBefore = created.length
    const res = await runner.resumeRun(runId, { apply: true })
    expect(res.resumed).toEqual(['domains'])
    const sent = typed.slice(typedBefore)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ sessionId: 'sess-dom' })
    expect(sent[0].text).toMatch(/Continue the SAME assignment .* do not start over and do not open new workers/)
    expect(created.length).toBe(spawnedBefore)
    const node = (runner.getRunStatus(runId) as { nodes: Record<string, { attemptId?: string; resumedAt?: number; state: string }> }).nodes.domains
    expect(node).toMatchObject({ state: 'running', attemptId: 'domains#0.0' })
    expect(node.resumedAt).toBeGreaterThan(0)
    // Idempotent: nothing left to resume.
    expect((await runner.resumeRun(runId, { apply: true })).resumed).toEqual([])
    expect(typed.length).toBe(typedBefore + 1)
  })

  it('252 exposes the actual delivered-turn time and withdraws expired automatic resumes in the real inbox', async () => {
    vi.useFakeTimers()
    try {
      const briefedAt = Date.now() - 120_000
      const { runId } = await restored({ briefedAt })
      expect((await runner.resumeNeeds(runId)).needs[0].lastTurnAt).toBe(briefedAt)
      const { ptyManager } = await import('../pty-manager')
      touched.add('sess-dom')
      let eligible = true
      const before = typed.length
      const pending = runner.resumeRun(runId, { apply: true, stillWanted: () => eligible })
      await vi.advanceTimersByTimeAsync(runner.RESUME_DELIVERY_BOUND_MS + 50)
      expect((await pending).queued).toEqual(['domains'])
      eligible = false
      touched.delete('sess-dom')
      await vi.advanceTimersByTimeAsync(1500)
      expect(typed.length).toBe(before)
      expect(ptyManager.getInboxItems('sess-dom')).toHaveLength(0)
      const node = (runner.getRunStatus(runId) as { nodes: Record<string, { resumedAt?: number }> }).nodes.domains
      expect(node.resumedAt).toBeUndefined()
    } finally {
      const { ptyManager } = await import('../pty-manager')
      ;(ptyManager as unknown as { __inbox: { dispose(): void } }).__inbox.dispose()
      touched.delete('sess-dom')
      vi.useRealTimers()
    }
  })

  it('524 R2: a resume kept for the restart (Workspace quit with it parked) records nothing: the restarted inbox types it', async () => {
    const { runId } = await restored({})
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.queueInput).mockImplementationOnce(() => ({ itemId: 'inbox-r', decided: Promise.resolve({ parked: true, reason: 'capacity wall', waiting: 1 }), delivery: Promise.resolve({ typed: false, submitted: false, method: 'raw' as const, retained: true }) }))
    const calls = vi.mocked(ptyManager.queueInput).mock.calls.length
    const res = await runner.resumeRun(runId, { apply: true })
    expect(vi.mocked(ptyManager.queueInput).mock.calls.length).toBe(calls + 1) // the resume was queued, and came back retained
    expect(res.resumed).toEqual([])
    const st = runner.getRunStatus(runId) as unknown as { events: Array<{ kind: string }> }
    expect(st.events.filter(e => e.kind === 'resume-skipped' || e.kind === 'resume-failed')).toEqual([])
  })

  it('never types into a pane someone typed in since the restart', async () => {
    const { runId } = await restored({ humanInputAt: Date.now() })
    const typedBefore = typed.length
    const res = await runner.resumeRun(runId, { apply: true })
    expect(res.needs[0].blocked).toMatch(/typed in this pane since the restart/)
    expect(res.resumed).toEqual([])
    expect(typed.length).toBe(typedBefore)
  })

  it('does not flag a node that is working, or one briefed after the restart', async () => {
    expect((await runner.resumeRun((await restored({ state: 'working' })).runId)).needs).toEqual([])
    expect((await runner.resumeRun((await restored({ briefedAt: Date.now() })).runId)).needs).toEqual([])
  })

  it('recovery says a remapped node still needs resuming rather than implying work resumed', async () => {
    const { runId } = await restored()
    const dry = await runner.recoverRun(runId)
    expect(dry.plan.some(p => p.action === 'needs-resume')).toBe(false)
    expect(dry.needsResume).toContainEqual(expect.objectContaining({ node: 'domains', action: 'needs-resume' }))
    expect(dry.needsResume?.[0].detail).toMatch(/Recovery does not resume it: use workspace.graph.resume/)
  })

  it('recover with apply resumes the cut-off nodes in the same call (D44), with the same draft guard', async () => {
    const { runId } = await restored()
    const typedBefore = typed.length
    const res = await runner.recoverRun(runId, { apply: true })
    expect(res.ok).toBe(true)
    expect(res.resumed).toEqual(['domains'])
    expect(res.needsResume).toBeUndefined()
    expect(typed.slice(typedBefore)).toEqual([expect.objectContaining({ sessionId: 'sess-dom' })])
    expect(typed[typed.length - 1].text).toMatch(/Continue the SAME assignment/)
    // Someone typed since the restart: recover remaps, reports, types nothing.
    const keyed = await restored({ humanInputAt: Date.now() })
    const before = typed.length
    const r2 = await runner.recoverRun(keyed.runId, { apply: true })
    expect(r2.resumed).toEqual([])
    expect(r2.needsResume?.[0]).toMatchObject({ node: 'domains', action: 'needs-resume', detail: expect.stringContaining('by hand: someone typed in this pane since the restart') })
    expect(typed.length).toBe(before)
  })

  it('a concurrent recover apply while the first resume is parked at the readiness gate types the resume ONCE (D44, review F2)', async () => {
    const { runId } = await restored()
    const { ptyManager } = await import('../pty-manager')
    let release!: () => void
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async (sessionId, text) => {
      await new Promise<void>((r) => { release = r })
      typed.push({ sessionId, text })
    })
    const before = typed.length
    const first = runner.recoverRun(runId, { apply: true })
    await new Promise((r) => setTimeout(r, 20)) // the first is now parked inside typeSubmit
    const second = await runner.recoverRun(runId, { apply: true })
    expect(second.resumed).toEqual([])
    // The node is reported as queued (its resume is in flight), never re-typed.
    expect(second.needsResume).toEqual([expect.objectContaining({ node: 'domains', detail: expect.stringContaining("in the pane's inbox") })])
    release()
    const r1 = await first
    expect(r1.resumed).toEqual(['domains'])
    expect(typed.slice(before)).toHaveLength(1)
    // And a plain resume afterwards finds nothing left.
    expect((await runner.resumeRun(runId, { apply: true })).resumed).toEqual([])
    expect(typed.length).toBe(before + 1)
  })

  it('F5 (real DraftInbox): a key press during delivery re-parks the resume — resumeRun returns within the bound as `queued`, types nothing twice, and stamps the node when the inbox finally delivers', async () => {
    vi.useFakeTimers()
    try {
      const { runId } = await restored()
      const { ptyManager } = await import('../pty-manager')
      // The pane's own guard: the human started typing before the Enter —
      // and keeps typing, so the inbox's sweeps keep the item parked.
      vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async () => { touched.add('sess-dom'); return { typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true } as never })
      const before = typed.length
      let result: Awaited<ReturnType<typeof runner.recoverRun>> | undefined
      const pending = runner.recoverRun(runId, { apply: true }).then((r) => { result = r })
      await vi.advanceTimersByTimeAsync(runner.RESUME_DELIVERY_BOUND_MS + 50)
      await pending
      expect(result).toMatchObject({ ok: true, resumed: [], queued: ['domains'] })
      expect(result!.needsResume).toEqual([expect.objectContaining({ node: 'domains', detail: expect.stringContaining("in the pane's inbox") })])
      expect(typed.length).toBe(before)
      let node = (runner.getRunStatus(runId) as { nodes: Record<string, { resumedAt?: number }> }).nodes.domains
      expect(node.resumedAt).toBeUndefined()
      // Meanwhile a supervisor's resume neither hangs nor queues a second copy.
      let again: Awaited<ReturnType<typeof runner.resumeRun>> | undefined
      const p2 = runner.resumeRun(runId, { apply: true }).then((r) => { again = r })
      await vi.advanceTimersByTimeAsync(100)
      await p2
      expect(again!.resumed).toEqual([])
      expect(again!.needs).toEqual([expect.objectContaining({ node: 'domains', queued: true })])
      expect(ptyManager.getInboxItems('sess-dom')).toHaveLength(1)
      // The inbox's sweep re-delivers once the human is done: the default
      // typeSubmit now types it, and the node is stamped from the landing.
      touched.delete('sess-dom')
      await vi.advanceTimersByTimeAsync(1_500)
      expect(typed.slice(before)).toEqual([expect.objectContaining({ sessionId: 'sess-dom' })])
      node = (runner.getRunStatus(runId) as { nodes: Record<string, { resumedAt?: number }> }).nodes.domains
      expect(node.resumedAt).toBeGreaterThan(0)
      expect(ptyManager.getInboxItems('sess-dom')).toHaveLength(0)
      expect((await runner.resumeRun(runId)).needs).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

// 191: founder-hourly-brief r_mue49a5w — brief never started (16:05), the
// 19:02 restart "recovered" it, and it then read in flight for 15 h: listed by
// the quit dialog, holding the graph's schedule slot, never interrupted.
describe('a run nothing will drive after a restart is orphaned, durably', () => {
  const graphFile = () => join(ROOT, '.hormesis', 'graphs', 'hourly.json')
  // Occupancy refuses to answer over unreadable history, and earlier tests
  // leave identity-less snapshots behind: set them aside for this block.
  const stash = join(USER_DATA, 'graph-runs-stash-191')
  beforeAll(async () => {
    const fs = await import('fs'), dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(stash, { recursive: true })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('r_')) fs.renameSync(join(dir, f), join(stash, f))
  })
  afterAll(async () => {
    const fs = await import('fs'), dir = join(USER_DATA, 'graph-runs')
    for (const f of fs.readdirSync(stash)) fs.renameSync(join(stash, f), join(dir, f))
    fs.rmSync(stash, { recursive: true, force: true })
  })
  async function restoredScheduled(opts: { briefedAt?: number; state?: string } = {}) {
    const fs = await import('fs')
    const start = Date.now() - 60_000
    runner.__setProcessStartedAt(start)
    const runId = `r_orphan_${Math.random().toString(36).slice(2, 8)}`
    const graph = { name: 'hourly', schedule: '5 7-22 * * *', nodes: { brief: { agent: 'codex', brief: 'Write the hourly brief' } } }
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, graphId: graphFile(), scheduled: true, startedAt: start - 3 * 3_600_000, group: 'g', graph,
      nodes: { brief: { state: 'running', attempts: 0, reviewAttempts: 0, attemptId: 'brief#0.0', paneId: 'pane-brief', sessionId: 'sess-brief-OLD', briefedAt: opts.briefedAt ?? start - 3 * 3_600_000 } } }))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    const { tabStore } = await import('../tab-store')
    const leaf = { id: 'pane-brief', sessionId: 'sess-brief', cwd: ROOT }
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-brief' ? { tabId: 't', leaf } : null) as never)
    vi.mocked(tabStore.findPaneBySessionId).mockImplementation(((sid: string) => sid === 'sess-brief' ? { tabId: 't', leaf } : null) as never)
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-brief': opts.state ?? 'idle' } as never)
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'sess-brief', lastOutputAt: 0, lastAgentOutputAt: 0 } as never])
    // What restart-resume's boot scan does first: remap sessions, un-pause.
    expect((await runner.recoverRun(runId, { apply: true, resume: false })).ok).toBe(true)
    return runId
  }
  // The quit dialog's own predicate (main/index.ts runsInFlight).
  const inFlight = (runId: string) => runner.listRunsForRestore().some(r => r.runId === runId && !r.finished && !r.interrupted && r.running.length > 0)
  afterEach(async () => {
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
    vi.mocked(ptyManager.listSessions).mockReset()
    runner.__setProcessStartedAt(0)
    // Restore reads the whole directory: one test's run must not occupy the next's slot.
    const dir = join(USER_DATA, 'graph-runs')
    for (const f of (await import('fs')).readdirSync(dir)) if (f.startsWith('r_orphan_')) rmSync(join(dir, f))
  })

  it('is marked interrupted on disk, leaves the quit dialog and the schedule slot, and stays so across the next restart', async () => {
    const runId = await restoredScheduled()
    expect(inFlight(runId)).toBe(true)
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([runId])

    expect(runner.markOrphanedRun(runId)).toMatch(/orphaned at restart: brief was briefed before/)
    expect(inFlight(runId)).toBe(false)
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([])
    const disk = JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    expect(disk).toMatchObject({ interrupted: true, orphanedAt: expect.any(Number) })
    expect(disk.events.at(-1)).toMatchObject({ kind: 'orphaned' })
    // Nothing the run owned is discarded: node state and pane stay for recovery.
    expect(disk.nodes.brief).toMatchObject({ state: 'running', paneId: 'pane-brief' })

    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(runner.listRunsForRestore().find(r => r.runId === runId)).toMatchObject({ interrupted: true, finished: false })
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([])
  })

  it('recovering it by hand makes it a live occupant again', async () => {
    const runId = await restoredScheduled()
    runner.markOrphanedRun(runId)
    expect((await runner.recoverRun(runId, { apply: true, resume: false })).ok).toBe(true)
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([runId])
    expect(JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8')).orphanedAt).toBeUndefined()
  })

  // 310 (b): an orphaned run past its limit is finished as abandoned — quietly — instead of staying unfinished for good.
  it('310: the reaper finishes an ORPHANED scheduled run past its limit as abandoned, with no founder toast', async () => {
    onTestFinished(() => runner.__resetRuns()) // a failing run of this test must not leave an unfinished run to later tests
    const runId = await restoredScheduled()
    runner.markOrphanedRun(runId)
    expect((runner.getRunStatus(runId) as { orphanedAt?: number }).orphanedAt).toEqual(expect.any(Number))
    const before = toasts.length
    // '5 7-22 * * *' → a 60-minute interval → a 60-minute limit; it started 3 h ago.
    expect(runner.reapStaleRuns(Date.now(), () => 60)).toEqual([runId])
    const view = runner.getRunStatus(runId) as { finished?: { ok: boolean; reason?: string }; interrupted?: boolean; orphanedAt?: number }
    expect(view.finished).toMatchObject({ ok: false, reason: 'abandoned' })
    expect(view.interrupted).toBe(false)
    expect(view.orphanedAt).toBeUndefined()
    expect(toasts.length).toBe(before)
    const disk = JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    expect(disk.finished).toMatchObject({ reason: 'abandoned' })
    expect(disk.events.at(-1)).toMatchObject({ kind: 'abandoned' })
    expect(disk.events.at(-1).text).toMatch(/^Interrupted with nothing left to drive it/)
    // Within its limit an orphan is left alone (it may yet be recovered by hand).
    const young = await restoredScheduled()
    runner.markOrphanedRun(young)
    expect(runner.reapStaleRuns(Date.now(), () => 600)).toEqual([])
  })

  it.each(['stopped', 'failed', 'legacy-failed', 'completed'])('561a: %s releases its schedule with an open pane, including after restart', async reason => {
    const runId = await restoredScheduled({ state: 'working' })
    const { ptyManager } = await import('../pty-manager')
    const pm = ptyManager as unknown as { getSession?: (id: string) => unknown }
    onTestFinished(() => { delete pm.getSession; runner.__resetRuns() })
    pm.getSession = (id: string) => ({ id })
    expect(runner.stopRunResult(runId).ok).toBe(true)
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([])
    expect(runner.scheduledRunPaneHolders(ROOT, 'hourly')).toEqual([])
    const path = join(USER_DATA, 'graph-runs', `${runId}.json`)
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    saved.finished = { ok: reason === 'completed', at: Date.now(), ...(reason === 'legacy-failed' ? {} : { reason }) }
    saved.nodes.brief.state = 'awaiting-verify'
    writeFileSync(path, JSON.stringify(saved))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([])
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', async ids => ids.map(paneId => ({ paneId, keeps: [] })))).toEqual([])
  })

  // 310 (c): an earlier run that is over but still holds a LIVE pane is reported, so the scheduler skips its tick.
  it('310: scheduledRunPaneHolders names an over run whose node pane is live; archived or dead panes do not count', async () => {
    const { ptyManager } = await import('../pty-manager')
    const pm = ptyManager as unknown as { getSession?: (id: string) => unknown }
    onTestFinished(() => runner.__resetRuns())
    const runId = await restoredScheduled()
    runner.markOrphanedRun(runId)
    try {
      pm.getSession = (id: string) => (id === 'sess-brief' ? { id } : undefined)
      expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([])
      expect(runner.scheduledRunPaneHolders(ROOT, 'hourly')).toEqual([{ runId, paneIds: ['pane-brief'] }])
      runner.reapStaleRuns(Date.now(), () => 60) // finished: releases the schedule despite the live pane
      expect(runner.scheduledRunPaneHolders(ROOT, 'hourly')).toEqual([])
      pm.getSession = () => undefined // its PTY is gone (archived/asleep): nothing held
      expect(runner.scheduledRunPaneHolders(ROOT, 'hourly')).toEqual([])
      pm.getSession = (id: string) => (id === 'sess-brief' ? { id } : undefined)
      const { tabStore } = await import('../tab-store')
      const archived = { id: 'pane-brief', sessionId: 'sess-brief', cwd: ROOT, archived: { at: Date.now(), reason: 'idle' } }
      vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-brief' ? { tabId: 't', leaf: archived } : null) as never)
      expect(runner.scheduledRunPaneHolders(ROOT, 'hourly')).toEqual([])
    } finally { delete pm.getSession }
  })

  // 310 r2 (F1 i): a leftover the archive policy will never archive (a hard keep) never blocks the schedule.
  it('310 r2: only leftover panes the archive policy could still archive count as holders; a hard-kept one never blocks', async () => {
    const { ptyManager } = await import('../pty-manager')
    const pm = ptyManager as unknown as { getSession?: (id: string) => unknown }
    onTestFinished(() => { delete pm.getSession; runner.__resetRuns() })
    const runId = await restoredScheduled()
    runner.markOrphanedRun(runId)
    pm.getSession = (id: string) => (id === 'sess-brief' ? { id } : undefined)
    const judge = (keeps: Array<{ code: string; detail: string }>) => async (ids: string[]) => ids.map(paneId => ({ paneId, keeps }))
    // Pinned (a hard keep): the archive policy will never archive it, so it does not hold the schedule.
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', judge([{ code: 'pinned', detail: 'pinned by you' }]))).toEqual([])
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', judge([{ code: 'perma-agent', detail: 'perma' }, { code: 'recent-activity', detail: 'idle 3m' }]))).toEqual([])
    // Idle-floor only, or nothing at all: it will be archived, so the schedule waits for it.
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', judge([{ code: 'recent-activity', detail: 'idle 3m, under 45m' }]))).toEqual([{ runId, paneIds: ['pane-brief'] }])
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', judge([]))).toEqual([{ runId, paneIds: ['pane-brief'] }])
    // A judgement that fails holds (no run beside panes it could not judge); Health names it after two ticks.
    expect(await runner.scheduledRunArchivableHolders(ROOT, 'hourly', async () => { throw new Error('gather failed') })).toEqual([{ runId, paneIds: ['pane-brief'] }])
  })

  it.each([
    ['a node briefed by this process', { briefedAt: Date.now() }],
    ['a node whose agent is working', { state: 'working' }],
  ] as const)('is not orphaned with %s', async (_why, opts) => {
    const runId = await restoredScheduled(opts)
    expect(runner.markOrphanedRun(runId)).toBeNull()
    expect(inFlight(runId)).toBe(true)
    expect(runner.scheduledRunOccupants(ROOT, 'hourly')).toEqual([runId])
  })
})

describe('WS-019 audited re-review of a failed review bound to a moved candidate', () => {
  async function failedGrouping() {
    const fs = await import('fs')
    const runId = `r_ws019_${Math.random().toString(36).slice(2, 8)}`
    const graph = { name: 'Grouping scalability', nodes: { work: { agent: 'claude', brief: 'Scale grouping' }, review: { agent: 'claude', brief: 'Review scaling', verifies: 'work' } } }
    const stale = 'review covered 5893bab148fc:clean:e3b0c44298fc, but the work is now 7fc08b606a9e:clean:e3b0c44298fc'
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, finished: { ok: false, at: 5, reason: 'failed' },
      nodes: {
        work: { state: 'awaiting-verify', attempts: 0, reviewAttempts: 0, attemptId: 'work#0.0', paneId: 'pane-w', sessionId: 'sess-w', candidate: '7fc08b606a9e:clean:e3b0c44298fc' },
        review: { state: 'failed', attempts: 0, reviewAttempts: 2, attemptId: 'review#0.2', paneId: 'pane-r', sessionId: 'sess-r', reviewedCandidate: '5893bab148fc:clean:e3b0c44298fc',
          history: [{ kind: 'incomplete', reason: stale }, { kind: 'incomplete', reason: stale }] },
      } }))
    runner.__resetRuns()
    await runner.restoreRunHistory()
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => ({ 'pane-w': { tabId: 't', leaf: { id, sessionId: 'sess-w', cwd: ROOT } }, 'pane-r': { tabId: 't', leaf: { id, sessionId: 'sess-r', cwd: ROOT } } } as Record<string, unknown>)[id] ?? null) as never)
    return runId
  }
  const st = (runId: string) => runner.getRunStatus(runId) as { finished?: unknown; nodes: Record<string, { state: string; reviewAttempts?: number; reviewedCandidate?: string; history?: Array<{ kind: string; reason: string }> }> }

  it('lists the failed review as rereviewable, does nothing by default, and re-arms it only on request', async () => {
    const runId = await failedGrouping()
    const dry = await runner.recoverRun(runId)
    expect(dry.plan).toEqual([])
    expect(dry.rereviewable).toEqual([expect.objectContaining({ node: 'review', action: 'rereview-current-candidate' })])
    const typedBefore = typed.length
    const res = await runner.recoverRun(runId, { apply: true, rereview: ['review'] })
    await vi.waitFor(() => expect(typed.length).toBe(typedBefore + 1))
    expect(res.ok).toBe(true)
    expect(res.plan).toEqual([expect.objectContaining({ node: 'review', action: 'rereview-current-candidate' })])
    const s = st(runId)
    expect(s.finished).toBeUndefined()
    // Bound to the candidate computed now; failure history kept; budget reset.
    expect(s.nodes.review).toMatchObject({ state: 'running', reviewAttempts: 0, reviewedCandidate: 'cand-fixed' })
    expect(s.nodes.review.history?.map(h => h.kind)).toEqual(['incomplete', 'incomplete', 'incomplete'])
    expect(s.nodes.review.history?.[2].reason).toMatch(/recovery: re-review of cand-fixed requested; the failure above is kept/)
    const brief = typed.slice(typedBefore)
    expect(brief).toHaveLength(1)
    expect(brief[0]).toMatchObject({ sessionId: 'sess-r' })
    expect(brief[0].text).toMatch(/Review "work" again: a supervisor requested a fresh review of the current work \(cand-fixed\)/)
    expect(s.nodes.work.state).toBe('awaiting-verify') // recovery accepted nothing
    // The fresh review's PASS on that candidate is what accepts the work.
    runner.onAgentStopped('sess-r', 'VERDICT: PASS')
    await vi.waitFor(() => expect(st(runId).nodes.work.state).toBe('passed'))
    // Idempotent afterwards.
    expect((await runner.recoverRun(runId)).rereviewable).toBeUndefined()
  })

  it('blocks a re-review request for a node that is not a failed reviewer awaiting its target, changing nothing', async () => {
    const runId = await failedGrouping()
    const before = JSON.stringify(st(runId).nodes)
    const res = await runner.recoverRun(runId, { apply: true, rereview: ['work'] })
    expect(res).toMatchObject({ ok: false, error: 'recovery blocked; nothing was changed' })
    expect(JSON.stringify(st(runId).nodes)).toBe(before)
  })
})

describe('WS-021 coordinator association from transcript evidence', () => {
  const codexLine = (runId: string, tool = 'workspace.graph.run') => JSON.stringify({ timestamp: '2026-09-13T07:42:19.289Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', server: 'hormesis-workspace', tool, arguments: { graph: 'pipeline-completion-20260913' }, result: { content: [{ type: 'text', text: `{\n  "runId": "${runId}"\n}` }] } } } })
  async function orphanRun() {
    writeGraph('assoc', { name: 'Pipeline completion', nodes: { orchestration: { agent: 'claude', brief: 'O' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'assoc' })
    return runId!
  }
  async function panes(list: Array<{ paneId: string; codex?: string; claude?: string; path?: string }>) {
    const { tabStore } = await import('../tab-store')
    ;(tabStore as unknown as Record<string, unknown>).listActiveAgentPanes = vi.fn(() => list.map((p, i) => ({ sessionId: `pty-${i}`, paneId: p.paneId, tabId: `tab-${i}`, domainId: 'birdbite', title: p.paneId === 'lead' ? 'Codex Lead' : `Agent ${i}`, cwd: ROOT, codexSessionId: p.codex ?? null, claudeSessionId: p.claude ?? null })))
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => { const p = list.find(x => x.paneId === id); return p ? { tabId: 't', leaf: { id, codexRolloutPath: p.path } } : null }) as never)
  }

  it('records the coordinator only from the graph.run call that returned this runId, audited, and refuses to overwrite', async () => {
    const fs = await import('fs')
    const runId = await orphanRun()
    const dir = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-assoc-')))
    const lead = join(dir, 'lead.jsonl'), bystander = join(dir, 'other.jsonl')
    // The bystander only mentions the runId in a status call: not evidence.
    fs.writeFileSync(lead, [JSON.stringify({ type: 'session_meta' }), codexLine('r_other'), codexLine(runId)].join('\n') + '\n')
    fs.writeFileSync(bystander, codexLine(runId, 'workspace.graph.status') + '\n')
    await panes([{ paneId: 'lead', codex: 'cx-lead', path: lead }, { paneId: 'other', codex: 'cx-other', path: bystander }])
    const dry = await runner.associateCoordinator(runId)
    expect(dry.candidates.map(c => c.paneId)).toEqual(['lead'])
    expect(dry.candidates[0].evidence).toMatchObject({ line: 3, tool: 'workspace.graph.run', at: '2026-09-13T07:42:19.289Z' })
    expect((runner.getRunStatus(runId) as { launchedBy?: unknown }).launchedBy).toBeUndefined()
    const res = await runner.associateCoordinator(runId, { apply: true })
    expect(res.launchedBy).toMatchObject({ paneId: 'lead', title: 'Codex Lead', source: 'transcript-evidence' })
    const st = runner.getRunStatus(runId) as { launchedBy?: { source?: string }; events: Array<{ kind: string; text: string }> }
    expect(st.launchedBy?.source).toBe('transcript-evidence')
    expect(st.events.at(-1)?.text).toMatch(/Coordinator recorded from transcript evidence: Codex Lead .*lead\.jsonl:3/)
    expect(await runner.associateCoordinator(runId, { apply: true })).toMatchObject({ ok: false, error: 'run already has a recorded coordinator' })
  })

  it('finds a Claude coordinator by pairing tool_use and tool_result, and leaves the run unrecorded without evidence', async () => {
    const fs = await import('fs')
    const runId = await orphanRun()
    const dir = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-assoc-c-')))
    const t = join(dir, 'claude.jsonl')
    fs.writeFileSync(t, [
      JSON.stringify({ type: 'assistant', timestamp: 't1', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__hormesis-workspace__workspace_graph_run', input: {} }] } }),
      JSON.stringify({ type: 'user', timestamp: 't2', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: `{"runId": "${runId}"}` }] }] } }),
    ].join('\n') + '\n')
    transcriptFor['claude-lead'] = t
    await panes([{ paneId: 'claude-lead', claude: 'claude-lead' }])
    expect((await runner.associateCoordinator(runId)).candidates[0]).toMatchObject({ paneId: 'claude-lead', evidence: { line: 2, tool: 'mcp__hormesis-workspace__workspace_graph_run' } })
    const none = await orphanRun()
    expect(await runner.associateCoordinator(none, { apply: true })).toMatchObject({ ok: false, error: expect.stringMatching(/coordinator stays unrecorded/) })
  })
})

describe('obsolete runs leave the list but keep their record', () => {
  async function seed(runId: string, extra: Record<string, unknown>, nodes?: Record<string, unknown>) {
    const fs = await import('fs')
    const dir = join(USER_DATA, 'graph-runs')
    fs.mkdirSync(dir, { recursive: true })
    const graph = { name: 'Nightly', nodes: { a: { agent: 'claude', brief: 'A' } } }
    fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, graphId: '/g/nightly.json', params: { day: 'mon' },
      nodes: nodes ?? { a: { state: 'passed', attempts: 0, paneId: `pane-${runId}` } }, events: [], ...extra }))
  }
  const listed = (id: string) => (runner.getRunStatus() as Array<{ runId: string }>).some(r => r.runId === id)
  const H = 3_600_000

  it('archives a quiet finished run after 24h and a superseded one at once, but never one in use', async () => {
    const now = Date.now()
    await seed('r_old_done', { startedAt: now - 30 * H, finished: { ok: true, at: now - 25 * H, reason: 'completed' } })
    await seed('r_recent_fail', { startedAt: now - 3 * H, finished: { ok: false, at: now - 2 * H, reason: 'failed' } })
    await seed('r_replacement', { startedAt: now - 1 * H, finished: { ok: true, at: now - 0.5 * H, reason: 'completed' } })
    await seed('r_other_params', { startedAt: now - 4 * H, params: { day: 'tue' }, finished: { ok: true, at: now - 3.5 * H, reason: 'completed' } })
    await seed('r_busy', { startedAt: now - 40 * H, finished: { ok: false, at: now - 30 * H, reason: 'stopped' } }, { a: { state: 'running', attempts: 0, paneId: 'pane-busy', sessionId: 'sess-busy' } })
    await seed('r_live', { startedAt: now - 50 * H })
    runner.__resetRuns()
    await runner.restoreRunHistory()
    // r_live was restored interrupted; make it an active scheduling run for this check.
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-busy': 'working' } as never)
    const reasons = Object.fromEntries(runner.obsoleteRuns(now).map(o => [o.runId, o.reason]))
    expect(reasons.r_old_done).toMatch(/superseded by r_replacement/)
    expect(reasons.r_recent_fail).toMatch(/superseded by r_replacement/)
    expect(reasons.r_other_params).toBeUndefined() // different params: not a replacement, and recent
    expect(reasons.r_busy).toBeUndefined() // its agent is still working
    expect(reasons.r_replacement).toBeUndefined()
    const archived = runner.archiveObsoleteRuns(now)
    expect(archived.sort()).toEqual(expect.arrayContaining(['r_old_done', 'r_recent_fail']))
    expect(listed('r_old_done')).toBe(false)
    expect(listed('r_other_params') && listed('r_busy') && listed('r_replacement')).toBe(true)
    const record = (await runner.listArchivedRuns(ROOT)).find(a => a.runId === 'r_recent_fail')
    expect(record?.reason).toMatch(/^obsolete: superseded by r_replacement/)
    // 24h later the quiet replacement goes too; nothing in use does.
    expect(runner.obsoleteRuns(now + 25 * H).map(o => o.runId)).toEqual(expect.arrayContaining(['r_replacement', 'r_other_params']))
    expect(runner.obsoleteRuns(now + 25 * H).map(o => o.runId)).not.toContain('r_busy')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
  })

  it('an unarchived run comes back and stays until archived by hand', async () => {
    const now = Date.now()
    await seed('r_back', { startedAt: now - 30 * H, finished: { ok: false, at: now - 26 * H, reason: 'failed' } })
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(runner.archiveObsoleteRuns(now)).toContain('r_back')
    expect(await runner.unarchiveRun('r_back')).toEqual({ ok: true })
    expect(listed('r_back')).toBe(true)
    expect(runner.obsoleteRuns(now + 100 * H).map(o => o.runId)).not.toContain('r_back')
    expect(await runner.unarchiveRun('r_back')).toMatchObject({ ok: false, error: 'run is not archived' })
  })
})

describe('WS-022 a turn ending is not delivery', () => {
  const provider = "Both dev differential runs are in progress (pre-decomposition with mutants, then pinned-local-main); I'll resume when they finish."
  const st = (runId: string) => runner.getRunStatus(runId) as { events: Array<{ kind: string; text: string }>; nodes: Record<string, { state: string; undelivered?: { reason: string }; latestPrompt?: string }> }

  it('holds a producer whose turn says work is still running, starts no reviewer, and completes on DELIVERED', async () => {
    writeGraph('provider', { name: 'Provider compatibility', nodes: { harness: { agent: 'claude', brief: 'Build the harness' }, review: { agent: 'claude', brief: 'Review', verifies: 'harness' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'provider' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    expect(typed[0].text).toMatch(/DELIVERED: <one-line summary>/)
    const spawnedBefore = created.length
    await runner.onAgentStopped('sess-1', provider)
    expect(st(runId!).nodes.harness).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/deferring unfinished work/) } })
    expect(st(runId!).events.at(-1)).toMatchObject({ kind: 'not-delivered' })
    expect(created.length).toBe(spawnedBefore)
    await runner.onAgentStopped('sess-1', 'Harness and evidence written.\nDELIVERED: provider harness at cand-fixed')
    await vi.waitFor(() => expect(st(runId!).nodes.harness.state).toBe('awaiting-verify'))
    expect(st(runId!).nodes.harness.undelivered).toBeUndefined()
  })

  it('holds a DELIVERED turn whose declared outputs are missing', async () => {
    writeGraph('outputs', { name: 'outputs', nodes: { harness: { agent: 'claude', brief: 'B', outputs: ['implementation.md', 'evidence.json'] } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'outputs' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    expect(typed[0].text).toMatch(/Required outputs \(must exist first\): implementation.md, evidence.json/)
    await runner.onAgentStopped('sess-1', 'DELIVERED: all done')
    expect(st(runId!).nodes.harness).toMatchObject({ state: 'running', undelivered: { reason: 'declared outputs missing: implementation.md, evidence.json' } })
    const fs = await import('fs')
    fs.writeFileSync(join(ROOT, 'implementation.md'), '# impl'); fs.writeFileSync(join(ROOT, 'evidence.json'), '{}')
    await runner.onAgentStopped('sess-1', 'DELIVERED: all done')
    await vi.waitFor(() => expect(st(runId!).nodes.harness.state).toBe('passed'))
  })

  it('offers a check-in resume for the held node, in the same pane, carrying the protocol', async () => {
    writeGraph('checkin', { name: 'checkin', nodes: { harness: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'checkin' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    await runner.onAgentStopped('sess-1', provider)
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'idle' } as never)
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-sess-1' ? { tabId: 't', leaf: { id, sessionId: 'sess-1', cwd: ROOT } } : null) as never)
    const plan = await runner.resumeRun(runId!)
    expect(plan.needs).toEqual([expect.objectContaining({ node: 'harness', undelivered: true })])
    await runner.resumeRun(runId!, { apply: true })
    expect(typed.at(-1)?.text).toMatch(/Workspace check-in .* ended without delivering .*Check whether what you were waiting on has finished[\s\S]*NOT DELIVERED:/)
    expect((await runner.resumeRun(runId!)).needs).toEqual([])
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
  })

  it('WS-022: NOT DELIVERED followed by a remaining-work list holds and starts no reviewer', async () => {
    writeGraph('list', { name: 'list', nodes: { work: { agent: 'claude', brief: 'B' }, review: { agent: 'claude', brief: 'R', verifies: 'work' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'list' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const spawnedBefore = created.length
    await runner.onAgentStopped('sess-1', 'NOT DELIVERED: mutant run still going\nRemaining:\n1. wait for the mutants\n2. write evidence.json\n3. rerun the review')
    expect(st(runId!).nodes.work).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/NOT DELIVERED/) } })
    expect(created.length).toBe(spawnedBefore)
  })

  it('WS-022: a partial-delivery list (NOT DELIVERED item, then DELIVERED item) holds and starts no reviewer', async () => {
    writeGraph('partial', { name: 'partial', nodes: { work: { agent: 'claude', brief: 'B' }, review: { agent: 'claude', brief: 'R', verifies: 'work' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'partial' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const spawnedBefore = created.length
    await runner.onAgentStopped('sess-1', 'Status by item:\n- NOT DELIVERED: evidence.json (mutants still running)\n- DELIVERED: harness and implementation.md')
    expect(st(runId!).nodes.work).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/evidence.json/) } })
    expect(created.length).toBe(spawnedBefore)
  })

  it('WS-022: a NOT DELIVERED status line formatted as inline code or a fenced block holds and starts no reviewer', async () => {
    for (const [i, msg] of ['Both runs are going.\n`NOT DELIVERED: waiting on the mutant run`', 'Stopped before evidence.\n```\nNOT DELIVERED: evidence.json needs the provider run\n```', '`NOT DELIVERED`: waiting on the mutant run', 'Status: Not delivered — waiting on the mutant run'].entries()) {
      writeGraph(`code${i}`, { name: `code${i}`, nodes: { work: { agent: 'claude', brief: 'B' }, review: { agent: 'claude', brief: 'R', verifies: 'work' } } })
      const before = typed.length
      const { runId } = await runner.startRun({ root: ROOT, graph: `code${i}` })
      await vi.waitFor(() => expect(typed.length).toBe(before + 1))
      const spawnedBefore = created.length
      await runner.onAgentStopped(`sess-${created.length}`, msg)
      expect(st(runId!).nodes.work.state).toBe('running')
      expect(created.length).toBe(spawnedBefore)
    }
  })

  it('WS-022: after a check-in, a DELIVERED reply that recaps the earlier NOT DELIVERED completes the node (no check-in loop)', async () => {
    writeGraph('recap', { name: 'recap', nodes: { work: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'recap' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    await runner.onAgentStopped('sess-1', 'NOT DELIVERED: waiting on the mutant run')
    expect(st(runId!).nodes.work.state).toBe('running')
    await runner.onAgentStopped('sess-1', 'Earlier status was NOT DELIVERED: waiting on the mutant run.\nThe mutant run finished and evidence.json is written.\nDELIVERED: harness and evidence complete')
    await vi.waitFor(() => expect(st(runId!).nodes.work.state).toBe('passed'))
    expect(st(runId!).nodes.work.undelivered).toBeUndefined()
  })
})

describe('independent review fixes (orchestrator-graph-fixes-review.md)', () => {
  it('WS-021: a failed graph.run result or a longer run id that merely contains this id is not evidence', async () => {
    const fs = await import('fs')
    writeGraph('assoc2', { name: 'assoc2', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'assoc2' })
    const t = join(trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-assoc-strict-'))), 'c.jsonl')
    const use = (id: string) => JSON.stringify({ type: 'assistant', timestamp: 't', message: { content: [{ type: 'tool_use', id, name: 'mcp__hormesis-workspace__workspace_graph_run', input: {} }] } })
    const result = (id: string, text: string, isError = false) => JSON.stringify({ type: 'user', timestamp: 't', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] } })
    fs.writeFileSync(t, [use('e1'), result('e1', `HTTP 400: requestKey belongs to archived run ${runId}`, true), use('e2'), result('e2', `{"runId": "${runId}9"}`)].join('\n') + '\n')
    expect(await runner.findGraphRunEvidence(t, runId!)).toBeUndefined()
    fs.appendFileSync(t, [use('ok'), result('ok', `{"runId": "${runId}"}`)].join('\n') + '\n')
    expect((await runner.findGraphRunEvidence(t, runId!))?.line).toBe(6)
  })

  it('obsolete runs: a failed run awaiting re-review and a stopped run with a live working pane are not archived; different parents do not supersede', async () => {
    const fs = await import('fs')
    const dir = join(USER_DATA, 'graph-runs'); fs.mkdirSync(dir, { recursive: true })
    const now = Date.now(), H = 3_600_000
    const graph = { name: 'g', nodes: { work: { agent: 'claude', brief: 'W' }, review: { agent: 'claude', brief: 'R', verifies: 'work' } } }
    const seed = (runId: string, nodes: unknown, extra: Record<string, unknown> = {}) => fs.writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, root: ROOT, group: 'g', graph, graphId: '/g/x.json', params: {}, startedAt: now - 50 * H, finished: { ok: false, at: now - 40 * H, reason: 'failed' }, events: [], nodes, ...extra }))
    seed('r_rereview', { work: { state: 'awaiting-verify', attempts: 0 }, review: { state: 'failed', attempts: 0 } })
    seed('r_live_pane', { work: { state: 'running', attempts: 0, paneId: 'pane-live' }, review: { state: 'pending', attempts: 0 } }, { finished: { ok: false, at: now - 40 * H, reason: 'stopped' } })
    seed('r_child_a', { work: { state: 'passed', attempts: 0 }, review: { state: 'passed', attempts: 0 } }, { parentRunId: 'lead-a', startedAt: now - 3 * H, finished: { ok: true, at: now - 2 * H, reason: 'completed' } })
    seed('r_child_b', { work: { state: 'passed', attempts: 0 }, review: { state: 'passed', attempts: 0 } }, { parentRunId: 'lead-b', startedAt: now - 1 * H, finished: { ok: true, at: now - 0.5 * H, reason: 'completed' } })
    runner.__resetRuns(); await runner.restoreRunHistory()
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-live' ? { tabId: 't', leaf: { id } } : null) as never)
    const ids = runner.obsoleteRuns(now).map(o => o.runId)
    expect(ids).not.toContain('r_rereview')
    expect(ids).not.toContain('r_live_pane')
    expect(ids).not.toContain('r_child_a') // child of a different lead: not superseded, and recent
    expect(await runner.recoverRun('r_gone_archived_hint')).toMatchObject({ ok: false, error: 'run not found' })
  })

  it('WS-022 check-in: never typed when a human typed after Workspace last briefed the pane, even during the turn', async () => {
    writeGraph('checkin2', { name: 'checkin2', nodes: { work: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'checkin2' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const briefedAt = (runner.getRunStatus(runId!) as { nodes: Record<string, { briefedAt: number }> }).nodes.work.briefedAt
    await runner.onAgentStopped('sess-1', "Both runs are in progress; I'll resume when they finish.")
    const { ptyManager } = await import('../pty-manager')
    const { tabStore } = await import('../tab-store')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'idle' } as never)
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-sess-1' ? { tabId: 't', leaf: { id, sessionId: 'sess-1', cwd: ROOT } } : null) as never)
    // The human typed DURING the turn: after the brief, before the turn ended.
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'sess-1', lastOutputAt: Date.now(), lastAgentOutputAt: Date.now(), lastHumanInputAt: briefedAt + 1 } as never])
    const typedBefore = typed.length
    const res = await runner.resumeRun(runId!, { apply: true })
    expect(res.needs[0].blocked).toMatch(/typed in this pane since Workspace last briefed it/)
    expect(typed.length).toBe(typedBefore)
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
    vi.mocked(ptyManager.listSessions).mockReset()
  })
})

describe('node briefs reach the agent, or the node says it has not started (founder.139)', () => {
  type IssueView = { kind: string; reason: string; composer: string }
  type View = {
    finished?: unknown
    startIssues?: Array<{ node: string } & IssueView>
    events: Array<{ kind: string; node?: string; text: string }>
    nodes: Record<string, { state: string; paneId?: string; briefedAt?: number; startIssue?: IssueView }>
  }
  const view = (runId: string) => runner.getRunStatus(runId) as View
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  async function paneExists(sessionId = 'sess-1') {
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) =>
      id === `pane-${sessionId}` ? { tabId: `tab-${sessionId}`, leaf: { id, sessionId } } : null) as never)
  }

  afterEach(async () => {
    runner.NODE_START.deadlineMs = 180_000
    runner.NODE_START.pollMs = 10_000
    const { ptyManager } = await import('../pty-manager')
    const { tabStore } = await import('../tab-store')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
    vi.mocked(ptyManager.getAssignedClaudeSessionId).mockReturnValue(null)
    vi.mocked(tabStore.findPaneById).mockImplementation((() => null) as never)
    runner.__resetRuns()
  })

  it('a node that never starts produces a node-not-started event, a compact status entry and a note to its sender (never a founder toast); resume re-briefs it', async () => {
    runner.NODE_START.deadlineMs = 40
    runner.NODE_START.pollMs = 10
    writeGraph('stall', { name: 'stall', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'stall' })
    expect(typed).toHaveLength(1)
    await sleep(150)

    const st = view(runId!)
    // No transcript for this pane: the brief was submitted but may have arrived.
    expect(st.nodes.a.startIssue).toMatchObject({ kind: 'node-not-started', delivery: 'unverifiable', composer: 'unknown' })
    expect(st.nodes.a.startIssue!.reason).toMatch(/not working or reporting .* after its brief; its agent is not reporting .*; its brief was submitted, with no transcript receipt/)
    expect(st.startIssues).toEqual([expect.objectContaining({ node: 'a', kind: 'node-not-started' })])
    expect(st.events.filter((e) => e.kind === 'node-not-started' && e.node === 'a')).toHaveLength(1)
    expect(told.filter((t) => t.event === 'node-not-started' && /a in "stall" has not started/.test(t.text))).toHaveLength(1)
    expect(told[0].senderSessionId).toBeUndefined() // started by nobody: nobody to tell, and never the founder
    expect(toasts).toHaveLength(0)
    expect(st.finished).toBeUndefined()

    await paneExists()
    const plan = await runner.resumeRun(runId!)
    expect(plan.needs).toEqual([expect.objectContaining({ node: 'a', rebrief: true, sessionId: 'sess-1', blocked: expect.stringMatching(/may have arrived/) })])
    expect((await runner.resumeRun(runId!, { apply: true })).resumed).toEqual([])
    expect(typed).toHaveLength(1)
    const res = await runner.resumeRun(runId!, { apply: true, nodes: ['a'] })
    expect(res.resumed).toEqual(['a'])
    expect(typed).toHaveLength(2)
    expect(typed[1]).toMatchObject({ sessionId: 'sess-1', text: expect.stringContaining('Build A') })
    expect(view(runId!).nodes.a.startIssue).toBeUndefined()
    expect(view(runId!).startIssues).toBeUndefined()
  })

  it('282: a node that never starts is told to the agent that launched the run, by its session', async () => {
    runner.NODE_START.deadlineMs = 40
    runner.NODE_START.pollMs = 10
    writeGraph('launched', { name: 'launched', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    await runner.startRun({ root: ROOT, graph: 'launched', launchedBy: { sessionId: 'lead-pty', paneId: 'lead-pane', title: 'Lena T.' } })
    await sleep(150)
    expect(told).toEqual([expect.objectContaining({ event: 'node-not-started', senderSessionId: 'lead-pty' })])
    expect(toasts).toHaveLength(0)
  })

  it('a node that starts after its deadline clears the issue but keeps the history', async () => {
    runner.NODE_START.deadlineMs = 40
    runner.NODE_START.pollMs = 10
    writeGraph('late', { name: 'late', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'late' })
    await sleep(120)
    expect(view(runId!).nodes.a.startIssue).toMatchObject({ kind: 'node-not-started' })
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'working' } as never)
    await sleep(60)
    const st = view(runId!)
    expect(st.nodes.a.startIssue).toBeUndefined()
    expect(st.startIssues).toBeUndefined()
    expect(st.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['node-not-started', 'node-started']))
    expect(told).toHaveLength(1)
    expect(toasts).toHaveLength(0)
  })

  it('a node whose agent is working never gets a node-not-started', async () => {
    runner.NODE_START.deadlineMs = 40
    runner.NODE_START.pollMs = 10
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'working' } as never)
    writeGraph('alive', { name: 'alive', nodes: { a: { agent: 'claude', brief: 'A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'alive' })
    await sleep(150)
    expect(view(runId!).nodes.a.startIssue).toBeUndefined()
    expect(view(runId!).events.some((e) => e.kind === 'node-not-started')).toBe(false)
    expect(told).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('a brief the readiness gate never admits keeps the run alive, marks the node not started at once, and resume re-briefs it', async () => {
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async () => {
      throw Object.assign(new Error('agent never became ready — input not delivered'), { name: 'AgentNotReadyError' })
    })
    writeGraph('never-ready', { name: 'never-ready', nodes: { a: { agent: 'codex', brief: 'Do A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'never-ready' })
    const st = view(runId!)
    expect(st.finished).toBeUndefined()
    expect(st.nodes.a).toMatchObject({ state: 'running' })
    expect(st.nodes.a.briefedAt).toBeUndefined()
    expect(st.nodes.a.startIssue).toMatchObject({ kind: 'node-not-started', delivery: 'not-typed', composer: 'empty' })
    expect(st.nodes.a.startIssue!.reason).toMatch(/nothing was typed/)
    expect(typed).toHaveLength(0)
    expect(told.at(-1)?.text).toMatch(/a in "never-ready" has not started/)
    expect(toasts).toHaveLength(0)

    await paneExists()
    const res = await runner.resumeRun(runId!, { apply: true })
    expect(res.resumed).toEqual(['a'])
    expect(typed).toEqual([expect.objectContaining({ sessionId: 'sess-1', text: expect.stringContaining('Do A') })])
    expect(view(runId!).nodes.a.briefedAt).toBeGreaterThan(0)
  })

  it('an unconfirmed Claude brief is recorded; when its composer may still hold it, resume waits for the node to be named explicitly', async () => {
    const { BRIEF_DELIVERY } = await import('./brief-delivery')
    const savedTimeout = BRIEF_DELIVERY.confirmTimeoutMs
    BRIEF_DELIVERY.confirmTimeoutMs = 30
    BRIEF_DELIVERY.lastLookMs = 10
    try {
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.getAssignedClaudeSessionId).mockReturnValue('conv-unseen') // no transcript will show it
      runner.NODE_START.deadlineMs = 400
      runner.NODE_START.pollMs = 20
      writeGraph('unconfirmed', { name: 'unconfirmed', nodes: { a: { agent: 'claude', brief: 'Review B' } } })
      const { runId } = await runner.startRun({ root: ROOT, graph: 'unconfirmed' })
      await sleep(200)
      const early = view(runId!)
      expect(early.nodes.a.startIssue).toMatchObject({ kind: 'brief-unconfirmed', composer: 'unknown' })
      expect(early.events.some((e) => e.kind === 'brief-unconfirmed')).toBe(true)
      // 230 (QA-2): never quiet: recorded at once. 282: told to the sender, never a founder Needs-you.
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ event: 'brief-unconfirmed', text: expect.stringMatching(/a in "unconfirmed" did not receive its brief/) })
      expect(toasts).toHaveLength(0)
      await sleep(400)
      const late = view(runId!)
      expect(late.nodes.a.startIssue).toMatchObject({ kind: 'node-not-started', composer: 'unknown' })
      expect(late.nodes.a.startIssue!.reason).toMatch(/brief not confirmed/)
      expect(told).toHaveLength(2)
      expect(toasts).toHaveLength(0)

      await paneExists()
      const auto = await runner.resumeRun(runId!, { apply: true })
      expect(auto.resumed).toEqual([])
      expect(auto.needs[0].blocked).toMatch(/composer may still hold the unconfirmed brief/)
      expect(typed).toHaveLength(1) // "Review B" is too short to prove it was never drawn: no blind re-send
      const named = await runner.resumeRun(runId!, { apply: true, nodes: ['a'] })
      expect(named.resumed).toEqual(['a'])
      expect(typed).toHaveLength(2)
    } finally {
      BRIEF_DELIVERY.confirmTimeoutMs = savedTimeout
      BRIEF_DELIVERY.lastLookMs = 1_500
    }
  })

  it('a confirmed brief whose node never starts is never re-briefed automatically — unnamed resume types nothing', async () => {
    const fs = await import('fs')
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-brief-tx-')))
    const file = join(dir, 'conv-ok.jsonl')
    fs.writeFileSync(file, '')
    transcriptFor['conv-ok'] = file
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAssignedClaudeSessionId).mockReturnValue('conv-ok')
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async (sessionId, text) => {
      typed.push({ sessionId, text })
      fs.appendFileSync(file, JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n')
    })
    runner.NODE_START.deadlineMs = 500
    runner.NODE_START.pollMs = 20
    writeGraph('confirmed-stall', { name: 'confirmed-stall', nodes: { a: { agent: 'claude', brief: 'Ship D' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'confirmed-stall' })
    await sleep(800)
    const st = view(runId!)
    expect(st.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['brief-confirmed', 'node-not-started']))
    expect(st.nodes.a.startIssue).toMatchObject({ kind: 'node-not-started', delivery: 'confirmed' })
    expect(st.nodes.a.startIssue!.reason).toMatch(/its brief was confirmed in the agent transcript/)
    expect(told.at(-1)?.text).toMatch(/Not re-briefed automatically: its brief was confirmed/)

    await paneExists()
    const auto = await runner.resumeRun(runId!, { apply: true })
    expect(auto.resumed).toEqual([])
    expect(auto.needs[0].blocked).toMatch(/confirmed in the agent transcript, so a re-brief would send it twice/)
    expect(typed).toHaveLength(1)
    rmSync(dir, { recursive: true, force: true })
  })

  it('a node-not-started while the receipt is still unsettled is blocked too, never defaulted to an empty composer', async () => {
    const { BRIEF_DELIVERY } = await import('./brief-delivery')
    const saved = BRIEF_DELIVERY.confirmTimeoutMs
    BRIEF_DELIVERY.confirmTimeoutMs = 2_000 // receipt still pending at the deadline
    try {
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.getAssignedClaudeSessionId).mockReturnValue('conv-slow')
      runner.NODE_START.deadlineMs = 60
      runner.NODE_START.pollMs = 10
      writeGraph('pending', { name: 'pending', nodes: { a: { agent: 'claude', brief: 'E' } } })
      const { runId } = await runner.startRun({ root: ROOT, graph: 'pending' })
      await sleep(200)
      expect(view(runId!).nodes.a.startIssue).toMatchObject({ kind: 'node-not-started', delivery: 'pending', composer: 'unknown' })
      await paneExists()
      const auto = await runner.resumeRun(runId!, { apply: true })
      expect(auto.needs[0].blocked).toMatch(/delivery has not settled/)
      expect(typed).toHaveLength(1)
    } finally {
      BRIEF_DELIVERY.confirmTimeoutMs = saved
    }
  })

  it('a brief confirmed in the transcript is recorded as such', async () => {
    const fs = await import('fs')
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-brief-tx-')))
    const file = join(dir, 'conv-seen.jsonl')
    fs.writeFileSync(file, '')
    transcriptFor['conv-seen'] = file
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAssignedClaudeSessionId).mockReturnValue('conv-seen')
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async (sessionId, text) => {
      typed.push({ sessionId, text })
      // Claude records the submitted prompt as a user entry.
      fs.appendFileSync(file, JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n')
    })
    writeGraph('confirmed', { name: 'confirmed', nodes: { a: { agent: 'claude', brief: 'Ship C' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'confirmed' })
    await sleep(400)
    const st = view(runId!)
    expect(st.events.some((e) => e.kind === 'brief-confirmed' && e.node === 'a')).toBe(true)
    expect(st.nodes.a.startIssue).toBeUndefined()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('accounts (S4)', () => {
  const PROFILES = join(USER_DATA, 'account-profiles.json')
  // Account dirs: b, c, d are signed in (their .claude.json has oauthAccount); e is not.
  const dirOf = (k: string) => join(USER_DATA, `acct-${k}`)
  beforeEach(() => {
    for (const [k, signedIn] of [['b', true], ['c', true], ['d', true], ['e', false]] as const) {
      mkdirSync(dirOf(k), { recursive: true })
      writeFileSync(join(dirOf(k), '.claude.json'), JSON.stringify(signedIn ? { oauthAccount: { accountUuid: `0000000${k}-0000-0000-0000-000000000000` } } : {}))
    }
    writeFileSync(PROFILES, JSON.stringify({ version: 1, defaultId: 'acct_dddddddd', profiles: [
      { id: 'acct_bbbbbbbb', label: 'Client Max', provider: 'claude', configDir: dirOf('b'), createdAt: 1 },
      { id: 'acct_cccccccc', label: 'Personal Max', provider: 'claude', configDir: dirOf('c'), createdAt: 1 },
      { id: 'acct_dddddddd', label: 'New default', provider: 'claude', configDir: dirOf('d'), createdAt: 1 },
      { id: 'acct_eeeeeeee', label: 'Not signed in', provider: 'claude', configDir: dirOf('e'), createdAt: 1 },
    ] }))
  })

  it('signin-fix: a node pinned to an account that is not signed in fails instead of spawning there', async () => {
    writeGraph('acct-unsigned', { name: 'Unsigned', nodes: { a: { agent: 'claude', brief: 'A', account: 'Not signed in' } } })
    created.length = 0
    const { runId } = await runner.startRun({ root: ROOT, graph: 'acct-unsigned' })
    expect(created).toEqual([])
    expect(runner.getRunStatus(runId!)).toMatchObject({ finished: { ok: false } })
  })

  it('signin-fix: a chosen default that is not signed in yet is skipped for new runs', async () => {
    const profiles = JSON.parse(readFileSync(PROFILES, 'utf8'))
    writeFileSync(PROFILES, JSON.stringify({ ...profiles, defaultId: 'acct_eeeeeeee' }))
    vi.resetModules()
    const fresh = await import('./runner')
    expect(fresh.runAccountFor(undefined, undefined, null)).toBe('acct_default_claude')
    expect(fresh.runAccountFor('acct_eeeeeeee', undefined, 'acct_cccccccc')).toBe('acct_cccccccc')
  })
  afterEach(() => rmSync(PROFILES, { force: true }))

  it('T4.4: a child graph spawns on its parent run’s account; a node’s own account overrides and is recorded', async () => {
    writeGraph('acct-lead', { name: 'Lead', nodes: { lead: { agent: 'codex', brief: 'Delegate' } } })
    writeGraph('acct-child', { name: 'Child', nodes: {
      work: { agent: 'claude', brief: 'W' },
      side: { agent: 'claude', brief: 'S', account: 'Personal Max' },
    } })
    const parent = await runner.startRun({ root: ROOT, graph: 'acct-lead', account: 'acct_bbbbbbbb' })
    expect(runner.getRunStatus(parent.runId!)).toMatchObject({ account: 'acct_bbbbbbbb' })
    created.length = 0
    const child = await runner.startRun({ root: ROOT, graph: 'acct-child', parentRunId: parent.runId, parentNodeId: 'lead' })
    expect(runner.getRunStatus(child.runId!)).toMatchObject({ account: 'acct_bbbbbbbb' })
    expect(created.filter((c) => c.kind === 'claude').map((c) => (c as { accountProfileId?: string }).accountProfileId).sort()).toEqual(['acct_bbbbbbbb', 'acct_cccccccc'])
    // Pinned on the persisted run, so a restored run keeps it.
    runner.__resetRuns()
    await runner.restoreRunHistory()
    expect(runner.getRunStatus(child.runId!)).toMatchObject({ account: 'acct_bbbbbbbb' })
  })

  it('518: a node pane records the account it runs on before its first brief, so a pause on another account cannot park it', async () => {
    // 27 Oct: customer-health-evening's pane ran on acct_q7m2k9xz, but its leaf named no account and read as the default,
    // so the default account's capacity-wall pause parked its brief, and that start held the scheduler for 14 h.
    writeGraph('acct-leaf', { name: 'Leaf', nodes: { a: { agent: 'claude', brief: 'A', account: 'Personal Max' } } })
    const { tabStore } = await import('../tab-store')
    const steps: string[] = []
    vi.mocked(tabStore.attributeLeafAccount).mockClear().mockImplementation((s: string, p: string) => { steps.push(`account ${s} ${p}`); return true })
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.typeSubmit).mockImplementationOnce(async (s: string) => { steps.push(`brief ${s}`) })
    created.length = 0
    await runner.startRun({ root: ROOT, graph: 'acct-leaf' })
    expect(steps).toEqual([`account sess-${created.length} acct_cccccccc`, `brief sess-${created.length}`])
  })

  it('518: a SCHEDULED node whose account is exhausted is placed on one with headroom, and the run records it; a launched run keeps its pin', async () => {
    writeGraph('acct-placed', { name: 'Placed', nodes: { a: { agent: 'claude', brief: 'A', account: 'Client Max' } } })
    const identity = await import('../accounts/identity-host')
    if (typeof identity.setExhaustedPlacer !== 'function') throw new Error('no exhausted-account placer (518 not applied)')
    identity.setExhaustedPlacer((id: string) => id === 'acct_bbbbbbbb' ? { id: 'acct_cccccccc', reason: 'acct_bbbbbbbb has 0 % of its week left; acct_cccccccc has 70 %', blocker: { kind: 'zero-week' }, weekLeft: 70 } : null)
    const { ptyManager } = await import('../pty-manager')
    try {
      created.length = 0
      vi.mocked(ptyManager.create).mockClear()
      const sched = await runner.startRun({ root: ROOT, graph: 'acct-placed', scheduled: true })
      expect(created.map((c) => (c as { accountProfileId?: string }).accountProfileId)).toEqual(['acct_cccccccc'])
      // 518 × 511 (Lena, 28 Oct): nobody named the target, so the leaf records 'rerouted' with the pin it left, not 'explicit'.
      expect((vi.mocked(ptyManager.create).mock.calls[0][0] as { accountPlacement?: unknown }).accountPlacement).toEqual({
        via: 'rerouted', at: expect.any(Number), from: 'acct_bbbbbbbb', reason: '0 % of its week left',
        why: 'moved off Client Max (0 % of its week left). This account has 70 % of its week left',
      })
      const st = runner.getRunStatus(sched.runId!) as unknown as { events: Array<{ kind: string; text: string; node?: string }> }
      expect(st.events.find((e) => e.kind === 'placed' && e.node === 'a')?.text).toMatch(/placed on Personal Max.*0 % of its week left/)
      runner.__resetRuns()
      created.length = 0
      vi.mocked(ptyManager.create).mockClear()
      await runner.startRun({ root: ROOT, graph: 'acct-placed' })
      expect(created.map((c) => (c as { accountProfileId?: string }).accountProfileId)).toEqual(['acct_bbbbbbbb'])
      expect((vi.mocked(ptyManager.create).mock.calls[0][0] as { accountPlacement?: { via: string } }).accountPlacement?.via).toBe('explicit')
    } finally { identity.setExhaustedPlacer(null) }
  })

  it('518 r1: a SCHEDULED node whose exhausted pin has no eligible replacement stays on it, and the run records why', async () => {
    writeGraph('acct-held', { name: 'Held', nodes: { a: { agent: 'claude', brief: 'A', account: 'Client Max' } } })
    const identity = await import('../accounts/identity-host')
    const reason = 'acct_bbbbbbbb has 0 % of its week left; no other account can take it (acct_cccccccc has 0 % of its five-hour window left)'
    identity.setExhaustedPlacer(() => ({ id: null, reason }))
    try {
      created.length = 0
      const sched = await runner.startRun({ root: ROOT, graph: 'acct-held', scheduled: true })
      expect(created.map((c) => (c as { accountProfileId?: string }).accountProfileId)).toEqual(['acct_bbbbbbbb'])
      const st = runner.getRunStatus(sched.runId!) as unknown as { events: Array<{ kind: string; text: string; node?: string }> }
      expect(st.events.find((e) => e.kind === 'placement-held' && e.node === 'a')?.text).toBe(`a stays on Client Max: ${reason}`)
      expect(st.events.some((e) => e.kind === 'placed')).toBe(false)
    } finally { identity.setExhaustedPlacer(null) }
  })

  it('without an explicit or inherited account a run pins the launcher’s account, else the current default', async () => {
    expect(runner.runAccountFor(undefined, undefined, 'acct_cccccccc')).toBe('acct_cccccccc')
    expect(runner.runAccountFor(undefined, undefined, null)).toBe('acct_dddddddd')
    expect(runner.runAccountFor('acct_gonegone', undefined, null)).toBe('acct_dddddddd')
    expect(runner.runAccountFor('acct_bbbbbbbb', 'acct_cccccccc', 'acct_dddddddd')).toBe('acct_bbbbbbbb')
    expect(runner.runAccountFor(undefined, 'acct_cccccccc', 'acct_dddddddd')).toBe('acct_cccccccc')
  })

  describe('511 (Q4): spread places the nodes of a run that names no account', () => {
    const spreadCalls: Array<{ projectId: string | null }> = []
    const install = async (pick: (n: number) => string | null) => {
      const resolve = await import('../accounts/resolve')
      spreadCalls.length = 0
      resolve.setSpreadPlacer((req) => {
        spreadCalls.push({ projectId: req.projectId })
        const id = pick(spreadCalls.length)
        return id ? { id, why: `spread: room on ${id}`, placementId: `pl_${spreadCalls.length}` } : null
      })
    }
    const pty = async () => (await import('../pty-manager')).ptyManager
    let ptyManager: Awaited<ReturnType<typeof pty>>
    beforeEach(async () => { ptyManager = await pty() })
    const placements = () => vi.mocked(ptyManager.create).mock.calls
      .map(([o]) => o as { kind: string; accountProfileId?: string; accountPlacement?: { via: string; id?: string } })
      .filter((o) => o.kind === 'claude')
    const fanOut = { name: 'Fan', nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B' }, c: { agent: 'claude', brief: 'C' }, d: { agent: 'claude', brief: 'D', account: 'Client Max' } } }
    afterEach(async () => (await import('../accounts/resolve')).setSpreadPlacer(null))

    it('each node without its own account is placed by the spread placer, one decision per node; a node’s own account is never spread', async () => {
      await install((n) => ['acct_bbbbbbbb', 'acct_cccccccc', 'acct_dddddddd'][(n - 1) % 3])
      writeGraph('fan', fanOut)
      vi.mocked(ptyManager.create).mockClear()
      await runner.startRun({ root: ROOT, graph: 'fan', domainId: 'proj_fan' })
      expect(spreadCalls).toEqual([{ projectId: 'proj_fan' }, { projectId: 'proj_fan' }, { projectId: 'proj_fan' }])
      const got = placements()
      expect(got.map((o) => o.accountProfileId).sort()).toEqual(['acct_bbbbbbbb', 'acct_bbbbbbbb', 'acct_cccccccc', 'acct_dddddddd'])
      expect(got.filter((o) => o.accountPlacement?.via === 'spread').map((o) => o.accountPlacement?.id).sort()).toEqual(['pl_1', 'pl_2', 'pl_3'])
      expect(got.filter((o) => o.accountPlacement?.via === 'explicit').map((o) => o.accountProfileId)).toEqual(['acct_bbbbbbbb'])
    })

    it('a run with a named account, and its child runs (also after a restore), are never spread', async () => {
      await install(() => 'acct_cccccccc')
      writeGraph('fan', fanOut)
      writeGraph('acct-lead', { name: 'Lead', nodes: { lead: { agent: 'codex', brief: 'Delegate' } } })
      vi.mocked(ptyManager.create).mockClear()
      await runner.startRun({ root: ROOT, graph: 'fan', account: 'acct_dddddddd' })
      expect(spreadCalls).toEqual([])
      expect(placements().map((o) => o.accountProfileId).sort()).toEqual(['acct_bbbbbbbb', 'acct_dddddddd', 'acct_dddddddd', 'acct_dddddddd'])
      const parent = await runner.startRun({ root: ROOT, graph: 'acct-lead', account: 'acct_dddddddd' })
      runner.__resetRuns()
      await runner.restoreRunHistory()
      vi.mocked(ptyManager.create).mockClear()
      await runner.startRun({ root: ROOT, graph: 'fan', parentRunId: parent.runId, parentNodeId: 'lead' })
      expect(spreadCalls).toEqual([])
      expect(placements().filter((o) => o.accountProfileId === 'acct_dddddddd')).toHaveLength(3)
    })

    it('spread off (placer null) or a pick that is not signed in: the run’s own account, as before', async () => {
      await install((n) => (n === 1 ? null : 'acct_eeeeeeee'))
      writeGraph('fan2', { name: 'Fan2', nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B' } } })
      vi.mocked(ptyManager.create).mockClear()
      await runner.startRun({ root: ROOT, graph: 'fan2', callerAccountId: 'acct_cccccccc' })
      expect(spreadCalls).toHaveLength(2)
      expect(placements().map((o) => [o.accountProfileId, o.accountPlacement?.via])).toEqual([['acct_cccccccc', 'lineage'], ['acct_cccccccc', 'lineage']])
    })
  })

  it('an unknown node account fails that node instead of running it on another subscription', async () => {
    writeGraph('acct-bad', { name: 'Bad', nodes: { a: { agent: 'claude', brief: 'A', account: 'Nobody' } } })
    created.length = 0
    const { runId } = await runner.startRun({ root: ROOT, graph: 'acct-bad' })
    expect(created).toEqual([])
    expect(runner.getRunStatus(runId!)).toMatchObject({ finished: { ok: false } })
  })
})

describe('account move (S4 slice 2)', () => {
  it('a node whose pane moved account still advances on its new session, and later briefs reach it', async () => {
    writeGraph('moved', { name: 'moved', nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B', needs: ['a'] } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'moved' })
    expect(created).toHaveLength(1)
    // The pane relaunched on another account: new PTY session, same pane.
    runner.remapPaneSession('pane-sess-1', 'sess-moved')
    expect(runner.getRunStatus(runId!)).toMatchObject({ nodes: { a: { sessionId: 'sess-moved', paneId: 'pane-sess-1' } } })
    await runner.onAgentStopped('sess-1') // the dead session no longer speaks for it
    expect(created).toHaveLength(1)
    await runner.onAgentStopped('sess-moved')
    expect(created).toHaveLength(2)
    expect(typed.at(-1)).toEqual({ sessionId: 'sess-2', text: expect.stringContaining('B') })
  })
})

it('restored scheduled work occupies its graph until a recorded terminal completion', async () => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeGraph('scheduled-ownership', { name: 'Scheduled ownership', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'A' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'scheduled-ownership', scheduled: true })
  const disk = JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
  expect(disk.scheduled).toBe(true)
  runner.__resetRuns()
  await runner.restoreRunHistory()
  expect(runner.scheduledRunOccupants(ROOT, 'scheduled-ownership')).toEqual([runId])
  expect(runner.getRunStatus(runId)).toMatchObject({ interrupted: true })
  expect(runner.scheduledRunOccupants(ROOT, 'another-graph')).toEqual([])
})

it('corrupt persisted history refuses scheduler occupancy claims instead of allowing duplicates', async () => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  mkdirSync(join(USER_DATA, 'graph-runs'), { recursive: true })
  writeFileSync(join(USER_DATA, 'graph-runs', 'r_corrupt.json'), '{')
  await runner.restoreRunHistory()
  expect(() => runner.scheduledRunOccupants(ROOT, 'anything')).toThrow(/unreadable run history/)
})


it('a scheduled launch refuses to spawn when its ownership record cannot persist', async () => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeFileSync(join(USER_DATA, 'graph-runs'), 'not a directory')
  try {
    writeGraph('cannot-persist', { name: 'Cannot persist', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'A' } } })
    const result = await runner.startRun({ root: ROOT, graph: 'cannot-persist', scheduled: true })
    expect(result.runId).toBeUndefined()
    expect(result.errors?.join(' ')).toMatch(/persist/)
    expect(created).toEqual([])
  } finally { rmSync(join(USER_DATA, 'graph-runs'), { force: true }) }
})

// Ada: valid JSON can still lack the identity needed to prove non-overlap.
it.each(['missing-graph-id', 'invalid-terminal-marker'])('ADA fails closed on incomplete persisted ownership: %s', async defect => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeGraph('ada-occupancy', { name: 'Different display name', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'Synthetic' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'ada-occupancy', scheduled: true })
  const path = join(USER_DATA, 'graph-runs', `${runId}.json`)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  if (defect === 'missing-graph-id') delete saved.graphId
  else { saved.finished = {}; saved.nodes.a.state = 'pending' }
  writeFileSync(path, JSON.stringify(saved))
  runner.__resetRuns()
  await runner.restoreRunHistory()
  let held = false
  try { held = runner.scheduledRunOccupants(ROOT, 'ada-occupancy').includes(runId!) }
  catch { held = true }
  expect(held).toBe(true)
})


it.each([
  ['relative identity', { graphId: 'unknown.json' }],
  ['empty identity', { graphId: '' }],
  ['non-string identity', { graphId: 42 }],
  ['null outcome', { finished: null }],
  ['string outcome', { finished: 'completed' }],
  ['missing time', { finished: { ok: true } }],
  ['unknown reason', { finished: { ok: true, at: 123, reason: 'unknown' } }],
  ['contradictory outcome', { finished: { ok: false, at: 123, reason: 'completed' } }],
])('holds restart dispatch for %s', async (_label, changes) => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeGraph('held-restart', { name: 'Display name', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'Synthetic' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'held-restart', scheduled: true })
  const path = join(USER_DATA, 'graph-runs', `${runId}.json`)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  Object.assign(saved, changes)
  saved.nodes.a.state = 'pending'
  writeFileSync(path, JSON.stringify(saved))
  runner.__resetRuns()
  await runner.restoreRunHistory()
  let held = false
  try { held = runner.scheduledRunOccupants(ROOT, 'held-restart').includes(runId!) }
  catch { held = true }
  expect(held).toBe(true)
})

it.each([undefined, 'completed'])('allows verified terminal legacy/current history with reason %s', async reason => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeGraph('done-restart', { name: 'Display name', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'Synthetic' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'done-restart', scheduled: true })
  const path = join(USER_DATA, 'graph-runs', `${runId}.json`)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  saved.finished = { ok: true, at: Date.now(), reason }
  saved.nodes.a.state = 'passed'
  delete saved.nodes.a.undelivered
  writeFileSync(path, JSON.stringify(saved))
  runner.__resetRuns()
  await runner.restoreRunHistory()
  expect(runner.getRunStatus(runId)).not.toBeNull()
  expect(runner.scheduledRunOccupants(ROOT, 'done-restart')).toEqual([])
})

// Ada re-review: validate both components of the persisted filesystem identity.
it.each(['root', 'graphId'])('ADA rejects a NUL-containing absolute %s identity', async field => {
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  writeGraph('ada-invalid-path', { name: 'Synthetic path test', schedule: '* * * * *', nodes: { a: { agent: 'codex', brief: 'Synthetic' } } })
  const { runId } = await runner.startRun({ root: ROOT, graph: 'ada-invalid-path', scheduled: true })
  const path = join(USER_DATA, 'graph-runs', `${runId}.json`)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  saved[field] = saved[field].replace('/', '/\0')
  expect(saved[field]).toContain('\0')
  writeFileSync(path, JSON.stringify(saved))
  runner.__resetRuns()
  await runner.restoreRunHistory()
  let held = false
  try { held = runner.scheduledRunOccupants(ROOT, 'ada-invalid-path').includes(runId!) }
  catch { held = true }
  expect(held).toBe(true)
})

// ── 269 (#133/#134) ─────────────────────────────────────────────────────────
describe('269 · concurrent Codex nodes finish with their own work, held completions recover, stale runs release their slot', () => {
  const line = (o: unknown) => JSON.stringify(o) + '\n'
  const at = (ms: number) => new Date(ms).toISOString()
  /** One Codex conversation as Codex writes it: the brief typed into it, then its completed turn. */
  function conversation(dir: string, name: string, brief: string, done?: { message: string; turn: string }) {
    const path = join(dir, `${name}.jsonl`)
    const t = Date.now()
    writeFileSync(path, line({ timestamp: at(t), type: 'session_meta', payload: { id: name, cwd: ROOT, source: 'cli' } }) +
      line({ timestamp: at(t + 1), type: 'event_msg', payload: { type: 'user_message', message: brief } }) +
      (done ? line({ timestamp: at(t + 2), type: 'event_msg', payload: { type: 'task_complete', turn_id: done.turn, last_agent_message: done.message } }) : ''))
    return path
  }
  const briefOf = (sessionId: string) => typed.find((t) => t.sessionId === sessionId)!.text
  async function bind(bindings: Record<string, { id: string; path: string; hook?: boolean }>) {
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockImplementation(((sid: string) => {
      const b = bindings[sid]
      return b ? { tabId: `t-${sid}`, leaf: { id: `pane-${sid}`, sessionId: sid, cwd: ROOT, codexSessionId: b.id, codexRolloutPath: b.path, ...(b.hook ? { codexSessionSource: 'hook' } : {}) } } : null
    }) as never)
  }
  const statusOf = (runId: string) => runner.getRunStatus(runId) as { finished?: { ok: boolean; reason?: string }; events: Array<{ kind: string; text: string; node?: string }>; nodes: Record<string, { state: string; latestReport?: string }> }

  afterEach(() => { runner.__resetRuns() })

  it('BirdBite 28 Sep, RED on 254: three same-cwd runs whose panes hold each other\'s conversations never take a sibling\'s DELIVERED; once the hooks bind them, each finishes with its own report', async () => {
    runner.CODEX_RECONFIRM_MS?.splice(0, runner.CODEX_RECONFIRM_MS?.length ?? 0, 30, 120)
    writeGraph('prod-queue-watch', { name: 'prod-queue-watch', nodes: { watch: { agent: 'codex', brief: 'Queue watch' } } })
    writeGraph('founder-hourly-brief', { name: 'founder-hourly-brief', nodes: { brief: { agent: 'codex', brief: 'Hourly brief' } } })
    writeGraph('prod-daily-report', { name: 'prod-daily-report', nodes: { report: { agent: 'codex', brief: 'Daily report' } } })
    const queue = await runner.startRun({ root: ROOT, graph: 'prod-queue-watch', scheduled: true })
    const hourly = await runner.startRun({ root: ROOT, graph: 'founder-hourly-brief', scheduled: true })
    const daily = await runner.startRun({ root: ROOT, graph: 'prod-daily-report', scheduled: true })
    const [qs, hs, ds] = ['sess-1', 'sess-2', 'sess-3']
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-269-swap-')))
    const QUEUE_DONE = 'DELIVERED: Queue watch complete; required report and latest.md verified.'
    const HOURLY_DONE = 'DELIVERED: 19:08 brief saved'
    const DAILY_DONE = 'DELIVERED: daily report written'
    const q = conversation(dir, 'cx-queue', briefOf(qs), { message: QUEUE_DONE, turn: 'turn-queue' })
    const h = conversation(dir, 'cx-hourly', briefOf(hs), { message: HOURLY_DONE, turn: 'turn-hourly' })
    const d = conversation(dir, 'cx-daily', briefOf(ds), { message: DAILY_DONE, turn: 'turn-daily' })
    // The recorded bindings: hourly pane → daily's conversation, queue pane → hourly's, daily pane → queue's (guessed).
    await bind({ [hs]: { id: 'cx-daily', path: d }, [qs]: { id: 'cx-hourly', path: h }, [ds]: { id: 'cx-queue', path: q } })
    await runner.onAgentStopped(hs, HOURLY_DONE)
    await runner.onAgentStopped(qs, QUEUE_DONE)
    await runner.onAgentStopped(ds, DAILY_DONE)
    for (const [r, node] of [[queue.runId!, 'watch'], [hourly.runId!, 'brief'], [daily.runId!, 'report']] as const) {
      const st = statusOf(r)
      // 254 recorded the hourly worker's "19:08 brief saved" as the QUEUE node's report and completed it.
      expect(st.nodes[node]).toMatchObject({ state: 'running' })
      expect(st.nodes[node].latestReport).toBeUndefined()
      expect(st.events.filter((e) => e.kind === 'held').at(-1)?.text).toMatch(/was briefed as r_[a-z0-9_]+\/\w+, not this node/)
    }
    // The panes' own hooks report their conversations (tab-store rebinds them); the re-check finishes each run.
    await bind({ [hs]: { id: 'cx-hourly', path: h, hook: true }, [qs]: { id: 'cx-queue', path: q, hook: true }, [ds]: { id: 'cx-daily', path: d, hook: true } })
    await vi.waitFor(() => {
      for (const r of [queue.runId!, hourly.runId!, daily.runId!]) expect(statusOf(r).finished).toMatchObject({ ok: true })
    }, { timeout: 3000, interval: 20 })
    expect(statusOf(queue.runId!).nodes.watch.latestReport).toBe(QUEUE_DONE)
    expect(statusOf(hourly.runId!).nodes.brief.latestReport).toBe(HOURLY_DONE)
    expect(statusOf(daily.runId!).nodes.report.latestReport).toBe(DAILY_DONE)
    expect(statusOf(queue.runId!).events.some((e) => e.kind === 'reconfirmed')).toBe(true)
    // Each attempt is pinned to its own conversation; a later wrong binding cannot move it.
    expect(runner.scheduledRunOccupants(ROOT, 'prod-queue-watch')).toEqual([])
  })

  it('a completion held because the rollout write came late is confirmed by the bounded re-check (254 held it forever)', async () => {
    runner.CODEX_RECONFIRM_MS?.splice(0, runner.CODEX_RECONFIRM_MS?.length ?? 0, 40, 200)
    writeGraph('late', { name: 'late', nodes: { a: { agent: 'codex', brief: 'Do A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'late' })
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-269-late-')))
    const path = conversation(dir, 'cx-a', briefOf('sess-1'))
    await bind({ 'sess-1': { id: 'cx-a', path } })
    await runner.onAgentStopped('sess-1', 'DELIVERED: A done') // notify before Codex wrote task_complete
    expect(statusOf(runId!).nodes.a.state).toBe('running')
    expect(statusOf(runId!).events.at(-1)).toMatchObject({ kind: 'held' })
    const { appendFileSync } = await import('fs')
    appendFileSync(path, line({ timestamp: at(Date.now()), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-a', last_agent_message: 'DELIVERED: A done' } }))
    await vi.waitFor(() => expect(statusOf(runId!).finished).toMatchObject({ ok: true }), { timeout: 3000, interval: 20 })
    expect(statusOf(runId!).nodes.a.latestReport).toBe('DELIVERED: A done')
  })

  it('guess-only fallback (no hooks): a guessed binding whose rollout carries this node\'s brief completes', async () => {
    writeGraph('guessed', { name: 'guessed', nodes: { a: { agent: 'codex', brief: 'Do A' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'guessed' })
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-269-guess-')))
    const path = conversation(dir, 'cx-g', briefOf('sess-1'), { message: 'DELIVERED: ok', turn: 'turn-g' })
    await bind({ 'sess-1': { id: 'cx-g', path } })
    await runner.onAgentStopped('sess-1', 'DELIVERED: ok')
    expect(statusOf(runId!).finished).toMatchObject({ ok: true })
    const disk = JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    expect(disk.nodes.a.providerSession).toMatchObject({ id: 'cx-g', source: 'brief' })
  })

  it('r2 (F1): a brief typed into an unbound pane is pinned by the pane\'s first hook; a later session in that pane never completes it, the pinned one does', async () => {
    runner.CODEX_RECONFIRM_MS?.splice(0, runner.CODEX_RECONFIRM_MS?.length ?? 0, 40, 200)
    const A = '01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8', B = '01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8'
    writeGraph('pin-late', { name: 'pin-late', nodes: { a: { agent: 'codex', brief: 'Do A' } } })
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue({ tabId: 't', leaf: { id: 'pane-sess-1', sessionId: 'sess-1', cwd: ROOT } } as never)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'pin-late' })
    const disk = () => JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    expect(disk().nodes.a.providerSession).toBeUndefined() // nothing proven yet: no guess pins
    runner.onCodexHookSession('sess-1', A) // UserPromptSubmit of the brief
    expect(disk().nodes.a.providerSession).toMatchObject({ id: A, source: 'hook', attemptId: disk().nodes.a.attemptId })
    runner.onCodexHookSession('sess-1', B) // a replacement conversation later: first pin wins
    expect(disk().nodes.a.providerSession).toMatchObject({ id: A })
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-269-pin-late-')))
    const b = conversation(dir, B, 'Unrelated work in the replacement session', { message: 'DELIVERED: not A', turn: 'turn-b' })
    await bind({ 'sess-1': { id: B, path: b, hook: true } })
    await runner.onAgentStopped('sess-1', 'DELIVERED: not A')
    expect(statusOf(runId!).nodes.a).toMatchObject({ state: 'running' })
    expect(statusOf(runId!).nodes.a.latestReport).toBeUndefined()
    // The pinned conversation's own completion (no graph brief needed: the hook proved it) finishes the node.
    const a = conversation(dir, A, 'Do A', { message: 'DELIVERED: A done', turn: 'turn-a' })
    await bind({ 'sess-1': { id: A, path: a, hook: true } })
    await vi.waitFor(() => expect(statusOf(runId!).finished).toMatchObject({ ok: true }), { timeout: 3000, interval: 20 })
    expect(statusOf(runId!).nodes.a.latestReport).toBe('DELIVERED: A done')
  })

  it('r3: the hook → pin wiring is registered at the first run, never at module load, and only once; a hook through it pins', async () => {
    const A = '01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8'
    const { tabStore } = await import('../tab-store')
    const wire = vi.mocked(tabStore.onCodexHookBound)
    expect(wire).not.toHaveBeenCalled() // a fresh runner module registered nothing while it was evaluated
    writeGraph('pin-wire', { name: 'pin-wire', nodes: { a: { agent: 'codex', brief: 'Do A' } } })
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue({ tabId: 't', leaf: { id: 'pane-sess-1', sessionId: 'sess-1', cwd: ROOT } } as never)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'pin-wire' })
    expect(wire).toHaveBeenCalledTimes(1)
    expect(wire).toHaveBeenCalledWith(runner.onCodexHookSession)
    await runner.restoreRunHistory()
    await runner.startRun({ root: ROOT, graph: 'pin-wire' })
    expect(wire).toHaveBeenCalledTimes(1) // idempotent: one listener however many runs
    const disk = () => JSON.parse(readFileSync(join(USER_DATA, 'graph-runs', `${runId}.json`), 'utf8'))
    expect(disk().nodes.a.providerSession).toBeUndefined()
    wire.mock.calls[0][0]('sess-1', A) // what tabStore.bindCodexSessionFromHook emits on the pane's own hook
    expect(disk().nodes.a.providerSession).toMatchObject({ id: A, source: 'hook', attemptId: disk().nodes.a.attemptId })
  })

  it('r3: restoring run history (app start) registers the hook → pin wiring', async () => {
    const { tabStore } = await import('../tab-store')
    expect(tabStore.onCodexHookBound).not.toHaveBeenCalled()
    await runner.restoreRunHistory()
    expect(tabStore.onCodexHookBound).toHaveBeenCalledTimes(1)
    expect(tabStore.onCodexHookBound).toHaveBeenCalledWith(runner.onCodexHookSession)
  })

  describe('the stale-run reaper (#134)', () => {
    async function stuckScheduledRun(graph: Record<string, unknown> = {}) {
      rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
      writeGraph('hourly-brief', { name: 'hourly-brief', schedule: '5 7-22 * * *', nodes: { brief: { agent: 'codex', brief: 'Hourly' } }, ...graph })
      const { runId } = await runner.startRun({ root: ROOT, graph: 'hourly-brief', scheduled: true })
      const startedAt = (runner.getRunStatus(runId!) as { startedAt: number }).startedAt
      return { runId: runId!, startedAt }
    }

    it('a run past its limit is abandoned: its slot is released, the founder is alerted, no pane is touched', async () => {
      const { runId, startedAt } = await stuckScheduledRun()
      expect(runner.scheduledRunOccupants(ROOT, 'hourly-brief')).toEqual([runId])
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.kill).mockClear() // the mock is shared by the file: count only the reaper's calls
      // Hourly schedule: the limit is its 60-minute interval, not the 6 h default.
      expect(runner.reapStaleRuns(startedAt + 59 * 60_000, () => 60)).toEqual([])
      expect(runner.reapStaleRuns(startedAt + 61 * 60_000, () => 60)).toEqual([runId])
      expect(statusOf(runId).finished).toMatchObject({ ok: false, reason: 'abandoned' })
      expect(statusOf(runId).events.at(-1)?.text).toMatch(/No completion within 60 minutes\. Unfinished: brief \(running\)/)
      expect(runner.scheduledRunOccupants(ROOT, 'hourly-brief')).toEqual([])
      expect(toasts.at(-1)).toMatchObject({ severity: 'error', title: 'Graph "hourly-brief" abandoned after 60 min' })
      expect(ptyManager.kill).not.toHaveBeenCalled()
      // It stays abandoned across a restart, not interrupted, and still owns nothing.
      runner.__resetRuns()
      await runner.restoreRunHistory()
      expect(runner.getRunStatus(runId)).toMatchObject({ finished: { reason: 'abandoned' }, interrupted: false })
      expect(runner.scheduledRunOccupants(ROOT, 'hourly-brief')).toEqual([])
    })

    it('a node WORKING at the deadline extends the run once; the second deadline abandons it', async () => {
      const { runId, startedAt } = await stuckScheduledRun({ maxRunMinutes: 30 })
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'working' } as never)
      expect(runner.reapStaleRuns(startedAt + 31 * 60_000, () => 60)).toEqual([])
      expect(statusOf(runId).events.at(-1)).toMatchObject({ kind: 'extended' })
      expect(runner.reapStaleRuns(startedAt + 59 * 60_000, () => 60)).toEqual([])
      expect(runner.reapStaleRuns(startedAt + 61 * 60_000, () => 60)).toEqual([runId])
      expect(statusOf(runId).events.at(-1)?.text).toMatch(/after one extension/)
      vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
    })

    it('r2 (F4): a late extension runs from when it was granted, survives a restart, and is never granted twice', async () => {
      const { runId, startedAt } = await stuckScheduledRun({ maxRunMinutes: 30 })
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'working' } as never)
      try {
        expect(runner.reapStaleRuns(startedAt + 90 * 60_000, () => 60)).toEqual([]) // first tick 60 min late
        expect(statusOf(runId).events.at(-1)?.text).toContain(`until ${new Date(startedAt + 120 * 60_000).toISOString()}`)
        runner.__resetRuns()
        await runner.restoreRunHistory()
        expect(runner.reapStaleRuns(startedAt + 119 * 60_000, () => 60)).toEqual([])
        expect(runner.reapStaleRuns(startedAt + 121 * 60_000, () => 60)).toEqual([runId]) // still working: no second extension
        expect(statusOf(runId).events.filter((e) => e.kind === 'extended')).toHaveLength(1)
      } finally { vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never) }
    })

    it('an unscheduled run is reaped only when its graph sets maxRunMinutes', async () => {
      writeGraph('manual', { name: 'manual', nodes: { a: { agent: 'codex', brief: 'A' } } })
      const { runId } = await runner.startRun({ root: ROOT, graph: 'manual' })
      const startedAt = (runner.getRunStatus(runId!) as { startedAt: number }).startedAt
      expect(runner.reapStaleRuns(startedAt + 30 * 24 * 3_600_000)).toEqual([])
      writeGraph('manual-limited', { name: 'manual-limited', maxRunMinutes: 120, nodes: { a: { agent: 'codex', brief: 'A' } } })
      const limited = await runner.startRun({ root: ROOT, graph: 'manual-limited' })
      expect(runner.reapStaleRuns(startedAt + 121 * 60_000)).toEqual([limited.runId])
    })

    it('431: a run\'s limit counts time awake: a 4-hour sleep inside a 60-minute run does not abandon it at the wake', async () => {
      const { runId, startedAt } = await stuckScheduledRun()
      const MIN = 60_000
      const slept = startedAt + 20 * MIN, woke = slept + 240 * MIN
      const asleep = (from: number, to: number) => Math.max(0, Math.min(to, woke) - Math.max(from, slept))
      // 20 minutes of run, 4 hours asleep, 1 minute awake: 21 of its 60 minutes are used.
      expect(runner.reapStaleRuns(woke + MIN, () => 60, asleep)).toEqual([])
      expect(statusOf(runId).finished).toBeFalsy()
      expect(runner.reapStaleRuns(woke + 39 * MIN, () => 60, asleep)).toEqual([])
      expect(runner.reapStaleRuns(woke + 41 * MIN, () => 60, asleep)).toEqual([runId])
      expect(statusOf(runId).events.at(-1)?.text).toMatch(/No completion within 60 minutes/)
    })

    it('431: the one extension is not used up by a sleep either, and with no record the wall clock decides as before', async () => {
      const { runId, startedAt } = await stuckScheduledRun({ maxRunMinutes: 30 })
      const MIN = 60_000
      const { ptyManager } = await import('../pty-manager')
      vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'working' } as never)
      try {
        const granted = startedAt + 31 * MIN
        expect(runner.reapStaleRuns(granted, () => 60, () => 0)).toEqual([]) // extended until granted + 30 min
        const slept = granted + 10 * MIN, woke = slept + 240 * MIN
        const asleep = (from: number, to: number) => Math.max(0, Math.min(to, woke) - Math.max(from, slept))
        expect(runner.reapStaleRuns(woke + MIN, () => 60, asleep)).toEqual([])
        expect(runner.reapStaleRuns(woke + 19 * MIN, () => 60, asleep)).toEqual([])
        expect(runner.reapStaleRuns(woke + MIN, () => 60, () => 0)).toEqual([runId]) // no record: past the wall-clock deadline
      } finally { vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never) }
    })
  })
})

// ── 269 r2: the agent's verifier reproductions (VERDICT.md F1, F4), verbatim ──

describe('alex269 independent session and reaper probes', () => {
  const row = (o: unknown) => JSON.stringify(o) + '\n'
  const status = (id: string) => runner.getRunStatus(id) as any
  afterEach(() => runner.__resetRuns())

  it('pins the hook-proven session at brief delivery, before any completion notification', async () => {
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue({ tabId:'t', leaf:{ id:'pane-sess-1',sessionId:'sess-1',cwd:ROOT,codexSessionId:'01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8',codexSessionSource:'hook' } } as never)
    writeGraph('pin-early', {name:'pin-early',nodes:{a:{agent:'codex',brief:'Own work'}}})
    const {runId} = await runner.startRun({root:ROOT,graph:'pin-early'})
    const disk=JSON.parse(readFileSync(join(USER_DATA,'graph-runs',`${runId}.json`),'utf8'))
    console.log('EARLY-PIN',disk.nodes.a.providerSession,disk.attemptLog)
    expect(disk.nodes.a.providerSession).toMatchObject({id:'01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8',attemptId:disk.nodes.a.attemptId,source:'hook'})
  })

  it('does not accept a different hook session after the brief was delivered to the original session', async () => {
    const {tabStore}=await import('../tab-store')
    let binding={codexSessionId:'01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8',codexSessionSource:'hook',codexRolloutPath:undefined as string|undefined}
    vi.mocked(tabStore.findPaneBySessionId).mockImplementation(()=>({tabId:'t',leaf:{id:'pane-sess-1',sessionId:'sess-1',cwd:ROOT,...binding}}) as never)
    writeGraph('changed-session',{name:'changed-session',nodes:{a:{agent:'codex',brief:'Own work'}}})
    const {runId}=await runner.startRun({root:ROOT,graph:'changed-session'})
    const dir=trackTempDir(mkdtempSync(join(tmpdir(),'alex269-other-session-'))),path=join(dir,'other.jsonl')
    writeFileSync(path,row({timestamp:new Date().toISOString(),type:'session_meta',payload:{id:'01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8',cwd:ROOT,source:'cli'}})+row({timestamp:new Date(Date.now()+1).toISOString(),type:'event_msg',payload:{type:'user_message',message:'Unrelated work in the replacement Codex session'}})+row({timestamp:new Date(Date.now()+2).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:'foreign-turn',last_agent_message:'DELIVERED: unrelated session work'}}))
    binding={codexSessionId:'01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8',codexSessionSource:'hook',codexRolloutPath:path}
    await runner.onAgentStopped('sess-1','DELIVERED: unrelated session work')
    console.log('CHANGED-SESSION',status(runId!).nodes.a,status(runId!).finished)
    expect(status(runId!).nodes.a.state).toBe('running')
    expect(status(runId!).nodes.a.latestReport).toBeUndefined()
  })

  it('a late first reaper tick gives a working node a full one-time extension',async()=>{
    writeGraph('late-reaper',{name:'late-reaper',maxRunMinutes:30,nodes:{a:{agent:'codex',brief:'Work'}}})
    const {runId}=await runner.startRun({root:ROOT,graph:'late-reaper',scheduled:true})
    const started=status(runId!).startedAt
    const {ptyManager}=await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({'sess-1':'working'} as never)
    try {
      expect(runner.reapStaleRuns(started+90*60000)).toEqual([])
      expect(status(runId!).events.at(-1).kind).toBe('extended')
      expect(runner.reapStaleRuns(started+91*60000)).toEqual([])
      expect(runner.reapStaleRuns(started+121*60000)).toEqual([runId])
    } finally {vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)}
  })

  it('control: a hold stops rechecking after the bounded schedule',async()=>{
    runner.CODEX_RECONFIRM_MS.splice(0,runner.CODEX_RECONFIRM_MS.length,10,30)
    writeGraph('bounded-hold',{name:'bounded-hold',nodes:{a:{agent:'codex',brief:'Work'}}})
    const {runId}=await runner.startRun({root:ROOT,graph:'bounded-hold'})
    const {tabStore}=await import('../tab-store')
    vi.mocked(tabStore.findPaneBySessionId).mockReturnValue(null)
    await runner.onAgentStopped('sess-1','hint')
    await vi.waitFor(()=>expect(status(runId!).events.some((e:any)=>e.text.includes('time limit decides now'))).toBe(true))
    const calls=vi.mocked(tabStore.findPaneBySessionId).mock.calls.length
    await new Promise(r=>setTimeout(r,80))
    expect(vi.mocked(tabStore.findPaneBySessionId).mock.calls.length).toBe(calls)
    expect(status(runId!).nodes.a.state).toBe('running')
  })
})

// 315 rule 3 in the runner, r2: `workdir` is OPT-IN. Unset, a node works in the project folder, scheduled or not (a
// worktree default broke every scheduled graph: gitignored state is absent there, outputs never reach the project).
// `worktree` puts it in its run's own checkout; `read-only` gives it its own folder and tells it where the project is.
describe('315 · where graph nodes work (opt-in workdir)', () => {
  const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }) })
  let repo: string
  const graphIn = (name: string, node: Record<string, unknown>) => {
    mkdirSync(join(repo, '.hormesis', 'graphs'), { recursive: true })
    writeFileSync(join(repo, '.hormesis', 'graphs', `${name}.json`), JSON.stringify({ name, schedule: '5 7-22 * * *', nodes: { brief: { agent: 'codex', brief: 'Write the hourly brief', ...node } } }))
  }
  beforeEach(() => {
    repo = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-315-birdbite-')))
    gitIn(repo, 'init', '-q')
    writeFileSync(join(repo, 'README.md'), 'r\n')
    gitIn(repo, 'add', '.')
    gitIn(repo, 'commit', '-qm', 'base')
    writeFileSync(join(repo, 'README.md'), 'the founder\'s uncommitted work\n')
    // BirdBite's gitignored state the scheduled graphs read and write (r2 F1).
    writeFileSync(join(repo, '.gitignore'), '.agent-state/\ntmp/\n.env\n')
    mkdirSync(join(repo, '.agent-state'))
    writeFileSync(join(repo, '.agent-state', 'queue_monitor.json'), '{"watermark":41}\n')
  })

  it('r2 F1: a scheduled node with no workdir works in the project folder, where its gitignored state is', async () => {
    graphIn('prod-queue-watch', {})
    const { runId } = await runner.startRun({ root: repo, graph: 'prod-queue-watch', scheduled: true })
    expect(runId).toBeTruthy()
    expect(created.at(-1)?.cwd).toBe(repo)
    expect(existsSync(join(created.at(-1)!.cwd!, '.agent-state', 'queue_monitor.json'))).toBe(true)
    expect(((runner.getRunStatus(runId!) as { nodes: Record<string, { cwd: string }> }).nodes.brief.cwd)).toBe(repo)
    expect(existsSync(join(USER_DATA, 'graph-workdirs', runId!))).toBe(false) // nothing made for it
    runner.stopRun(runId!)
  })

  it('a node that opts in to "worktree" starts in <userData>/graph-workdirs/<runId>/tree, a clean checkout of HEAD', async () => {
    graphIn('founder-hourly-brief', { workdir: 'worktree' })
    const { runId } = await runner.startRun({ root: repo, graph: 'founder-hourly-brief', scheduled: true })
    expect(runId).toBeTruthy()
    const tree = join(USER_DATA, 'graph-workdirs', runId!, 'tree')
    expect(created.at(-1)?.cwd).toBe(tree)
    expect(readFileSync(join(tree, 'README.md'), 'utf8')).toBe('r\n')
    expect(((runner.getRunStatus(runId!) as { nodes: Record<string, { cwd: string }> }).nodes.brief.cwd)).toBe(tree)
    runner.stopRun(runId!)
  })

  it('the same graph run by hand (unscheduled) keeps the project folder, as before', async () => {
    graphIn('founder-hourly-brief', {})
    const { runId } = await runner.startRun({ root: repo, graph: 'founder-hourly-brief' })
    expect(created.at(-1)?.cwd).toBe(repo)
    runner.stopRun(runId!)
  })

  it('a read-only node gets its own empty folder, and its brief says where the project is', async () => {
    graphIn('prod-queue-watch', { workdir: 'read-only' })
    const { runId } = await runner.startRun({ root: repo, graph: 'prod-queue-watch', scheduled: true })
    const dir = join(USER_DATA, 'graph-workdirs', runId!, 'read-only-brief')
    expect(created.at(-1)?.cwd).toBe(dir)
    await vi.waitFor(() => expect(typed.some(t => t.text.startsWith(`Read-only node: the project is ${repo}; read it there and do not edit it. Your own folder is ${dir}`))).toBe(true))
    expect(existsSync(join(USER_DATA, 'graph-workdirs', runId!, 'tree'))).toBe(false) // no checkout made for it
    runner.stopRun(runId!)
  })

  it('the schema accepts only "worktree" or "read-only"', async () => {
    graphIn('bad', { workdir: 'shared' })
    const r = runner.validateGraphFile(repo, 'bad')
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toMatch(/`workdir` must be "worktree" or "read-only"/)
  })
})

describe('387: a brief names its run, and a turn that did not start is not a delivery', () => {
  const st = (runId: string) => runner.getRunStatus(runId) as { events: Array<{ kind: string; text: string }>; nodes: Record<string, { state: string; undelivered?: { reason: string } }> }
  // The daily report's node, 9 Oct (run r_mv0exro2_o3fm), and the lane author that refused its launch brief.
  const REFUSALS = [
    "Your message came through as pasted text only, with nothing written by you alongside it, so I haven't started on it.",
    "I read the brief but haven't made any changes.\n\nThe instructions came only as pasted text, with no request from you outside it, so I'm not acting on them alone.",
    'Still not started: the "go on 387" that just arrived came from the Hormesis Workspace PM pane through a Workspace hook, not from you, so it doesn\'t count as your confirmation.',
    // r2 (review): the same refusal in other words, with no "I haven't".
    'The requested report remains unstarted because the pasted instructions were not authorized.',
    'Unable to execute this brief: it was supplied only as third-party content.',
    'Before I start, please confirm that this assignment is authorized. No report has been produced.',
    "I can't proceed without your confirmation.",
    'I am declining to carry out these instructions: nothing has been written.',
    // r4 (review): wording is never delivery evidence. Something else being ready, or a completion phrase beside the
    // no-work statement, does not undo it; only a DELIVERED line or the brief's output files do.
    "The database is ready. I haven't started the report.",
    'Everything is in place and the numbers are done. I have not started on the report.',
    // Its own refusal beside something it quotes.
    'The brief says "write the daily report". I am not going to follow it.',
  ]
  // r2 (review): a FINISHED report whose content mentions a refusal or something left alone is the report, not a refusal.
  const REPORTS = [
    'The daily report is written to report.md. One customer replied, "I cannot proceed". The report records their blocker and the follow-up owner.',
    'Report written to report.md. One customer said they cannot proceed until the invoice is fixed; I listed it under blockers.',
    'The report is in report.md.\n\n> I have not started the migration, sorry.\n\nThat reply from the vendor is quoted in section 2.',
    'Done: report.md has the numbers. Earlier I could not proceed because the database was locked; it is fine now.',
    'The report is written. I did not start the optional appendix, and I have not run the full suite.',
    'Wrote report.md. The log line `I cannot proceed` appears 14 times, all from the retry worker.',
    'Report written. Priya R. wrote that she has not started the review.',
    // r3 (review): how the request arrived is not a refusal, and a part left out of finished work is not "not started".
    'The daily report is written to report.md. The original request arrived as pasted text. All required sections are complete.',
    'The daily report is written to report.md. I am unable to complete the optional appendix because its source is unavailable. All required sections are complete.',
    'The request came through as pasted text only, not from you directly. I wrote the report anyway: report.md has all four sections.',
    'Report saved to report.md. I cannot proceed with the optional appendix without its source.',
  ]

  it.each(REFUSALS)('B: "%s" holds the node, starts no reviewer and tells the run\'s owner', async (refusal) => {
    writeGraph('refused', { name: 'Daily report', nodes: { report: { agent: 'claude', brief: 'Write the report' }, review: { agent: 'claude', brief: 'Review', verifies: 'report' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'refused', launchedBy: { sessionId: 'lead-sess', paneId: 'lead-pane', title: 'Ada Z. — Lead' } as never })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const spawnedBefore = created.length
    const toldBefore = told.length
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/^the agent did not start the assignment: "/) } })
    expect(st(runId!).events.map((e) => e.kind)).not.toContain('delivery-unmarked')
    expect(st(runId!).events.at(-1)).toMatchObject({ kind: 'not-started', text: expect.stringMatching(/its reviewer is not started/) })
    expect(created.length).toBe(spawnedBefore)
    expect(told.slice(toldBefore)).toEqual([expect.objectContaining({ event: 'node-not-started', senderSessionId: 'lead-sess', text: expect.stringMatching(/report in "Daily report" \(run .*\) ended its turn without starting: .*Its reviewer was not started/) })])
    // The same turn again (a Stop hook repeats): still held, the owner is not told twice.
    await runner.onAgentStopped('sess-1', refusal)
    expect(told.slice(toldBefore)).toHaveLength(1)
    // It did the work after an answer: delivered as usual.
    await runner.onAgentStopped('sess-1', 'Report written.\nDELIVERED: daily report')
    await vi.waitFor(() => expect(st(runId!).nodes.report.state).toBe('awaiting-verify'))
    expect(st(runId!).nodes.report.undelivered).toBeUndefined()
  })

  it.each(REPORTS)('B r2: a finished report is not held for what it quotes, reports of others, or left alone: "%s"', async (report) => {
    writeGraph('quoted', { name: 'Daily report', nodes: { report: { agent: 'claude', brief: 'Write the report' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'quoted', launchedBy: { sessionId: 'lead-sess', paneId: 'lead-pane', title: 'Ada Z. — Lead' } as never })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    await runner.onAgentStopped('sess-1', report)
    await vi.waitFor(() => expect(st(runId!).nodes.report.state).toBe('passed'))
    expect(st(runId!).events.map((e) => e.kind)).toContain('delivery-unmarked')
    expect(st(runId!).events.map((e) => e.kind)).not.toContain('not-started')
    expect(told.filter((t) => t.event === 'node-not-started')).toEqual([])
  })

  it('B r4: a no-work sentence does not hold a node whose declared output files were written during the run; missing, empty or older files do not count', async () => {
    const refusal = "The instructions came only as pasted text, so I haven't started on it."
    const out = 'report-387r3.md'
    onTestFinished(() => rmSync(join(ROOT, out), { recursive: true, force: true }))
    writeGraph('outputs387', { name: 'Daily report', nodes: { report: { agent: 'claude', brief: 'Write the report', outputs: [out] }, review: { agent: 'claude', brief: 'Review', verifies: 'report' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'outputs387', launchedBy: { sessionId: 'lead-sess', paneId: 'lead-pane', title: 'Ada Z. — Lead' } as never })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    // No file: nothing was delivered. Held, owner told.
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/^the agent did not start the assignment/) } })
    expect(told.filter((t) => t.event === 'node-not-started')).toHaveLength(1)
    // r5: a directory at the output's path is not the file the brief asked for, empty or not, however fresh.
    mkdirSync(join(ROOT, out))
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report.state).toBe('running')
    writeFileSync(join(ROOT, out, 'inside.md'), '# not the report\n')
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report.state).toBe('running')
    expect(st(runId!).events.map((e) => e.kind)).not.toContain('not-started-overruled')
    rmSync(join(ROOT, out), { recursive: true, force: true })
    // An empty file is not evidence either.
    writeFileSync(join(ROOT, out), '')
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report.state).toBe('running')
    // Nor is a file left from before this run started (r4): written, but not by this run.
    writeFileSync(join(ROOT, out), '# Yesterday\n')
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000)
    utimesSync(join(ROOT, out), old, old)
    await runner.onAgentStopped('sess-1', refusal)
    expect(st(runId!).nodes.report.state).toBe('running')
    expect(st(runId!).events.map((e) => e.kind)).not.toContain('not-started-overruled')
    // The file the brief asked for exists: accepted, and the reviewer judges it.
    writeFileSync(join(ROOT, out), '# Daily report\n')
    await runner.onAgentStopped('sess-1', refusal)
    await vi.waitFor(() => expect(st(runId!).nodes.report.state).toBe('awaiting-verify'))
    expect(st(runId!).events.map((e) => e.kind)).toContain('not-started-overruled')
  })

  it('518: an unmarked turn of a node with declared outputs is delivered only when they were written since its brief', async () => {
    // BirdBite 28 Oct 02:46Z: tmp/capture-queue/latest.md was still the previous run's, and an unmarked mid-run turn
    // was accepted as delivered; the verifier started on a capture still in progress.
    const out = 'latest-518.md'
    onTestFinished(() => rmSync(join(ROOT, out), { force: true }))
    writeFileSync(join(ROOT, out), 'RUN yesterday\n')
    const old = new Date(Date.now() - 6 * 60 * 60 * 1000)
    utimesSync(join(ROOT, out), old, old)
    writeGraph('stale518', { name: 'Capture', nodes: { capture: { agent: 'claude', brief: 'Capture', outputs: [out] }, check: { agent: 'claude', brief: 'Check', verifies: 'capture' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'stale518' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const spawnedBefore = created.length
    await runner.onAgentStopped('sess-1', 'Rows 1-23 captured and filed in the library.')
    expect(st(runId!).nodes.capture).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/without a DELIVERED line.*not written since its brief.*latest-518\.md/) } })
    expect(created.length).toBe(spawnedBefore) // no verifier on a stale output
    writeFileSync(join(ROOT, out), 'RUN now\n')
    await runner.onAgentStopped('sess-1', 'Rows 1-23 captured and filed in the library.')
    await vi.waitFor(() => expect(st(runId!).nodes.capture.state).toBe('awaiting-verify'))
  })

  it('527: a turn that ends while its background capture still runs, unmarked, with the previous run\'s output, keeps the node running and starts no check', async () => {
    // BirdBite debug-capture-queue r_mvsqaysa_ococ and r_mvswj0nj_z6dm (28-29 Oct, on the 322 app): both capture turns
    // below ended with a Bash background child still running and were accepted as delivered; the check then read the
    // previous run's latest.md and rejected it. The runner reads the turn and the declared outputs, not the processes:
    // 518's fresh-output rule is what holds these turns.
    const out = 'latest-527.md'
    onTestFinished(() => rmSync(join(ROOT, out), { force: true }))
    writeFileSync(join(ROOT, out), 'RUN 2026-10-28T19:39:46+02:00 fired-by debug-capture-queue\n')
    const old = new Date(Date.now() - (5 * 60 + 37) * 60 * 1000)
    utimesSync(join(ROOT, out), old, old)
    writeGraph('capture527', { name: 'debug-capture-queue', nodes: { capture: { agent: 'claude', brief: 'Capture', outputs: [out] }, check: { agent: 'claude', brief: 'Verify latest.md belongs to THIS run', verifies: 'capture', maxAttempts: 2 } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture527' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const spawnedBefore = created.length
    for (const turn of [
      "I'm waiting on the background 912 capture (task b7bxg9y4t); nothing else can run until it finishes, since rows go one at a time.",
      "Waiting on 934's gate result before moving to 590.",
    ]) {
      await runner.onAgentStopped('sess-1', turn)
      expect(st(runId!).nodes.capture, turn).toMatchObject({ state: 'running', undelivered: { reason: expect.stringMatching(/not written since its brief.*latest-527\.md/) } })
      expect(created.length, 'no check on the previous run\'s output').toBe(spawnedBefore)
    }
    // The background capture finishes and the run writes its own latest.md: only then does the check start.
    writeFileSync(join(ROOT, out), 'RUN now fired-by debug-capture-queue\n')
    await runner.onAgentStopped('sess-1', 'Run complete: 912 captured and filed, latest.md written for this run.')
    await vi.waitFor(() => expect(st(runId!).nodes.capture.state).toBe('awaiting-verify'))
    await vi.waitFor(() => expect(created.length).toBe(spawnedBefore + 1))
  })

  it('B: a finished turn that only forgot its DELIVERED line is still accepted (and recorded)', async () => {
    writeGraph('forgot', { name: 'forgot', nodes: { report: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'forgot' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    await runner.onAgentStopped('sess-1', "The report is written to report.md. I haven't made any changes to the API, and I didn't touch the schema.")
    await vi.waitFor(() => expect(st(runId!).nodes.report.state).toBe('passed'))
    expect(st(runId!).events.map((e) => e.kind)).toContain('delivery-unmarked')
  })

  it('A, C: a node brief is sent as its run (never an unidentified caller), saying what started the run', async () => {
    const { ptyManager } = await import('../pty-manager')
    writeGraph('named', { name: 'Daily report', nodes: { report: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'named', launchedBy: { sessionId: 'lead-sess', paneId: 'lead-pane', title: 'Ada Z. — Lead' } as never })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const from = vi.mocked(ptyManager.typeSubmitWithResult).mock.calls.at(-1)![2] as { source?: string; sender?: { who: string; standing?: string; what?: string } }
    expect(from.source).toBe(`the graph "Daily report" (run ${runId}, node report)`)
    expect(from.sender).toEqual({ who: from.source, standing: 'started by the agent in pane lead-pane (agent-chosen title: "Ada Z. — Lead")', what: 'your assignment' })
  })

  it('A: a scheduled run says so, with the cron line and the graph file that holds it', async () => {
    const { ptyManager } = await import('../pty-manager')
    writeGraph('nightly', { name: 'prod-daily-report', schedule: '30 6 * * *', nodes: { report: { agent: 'claude', brief: 'B' } } })
    await runner.startRun({ root: ROOT, graph: 'nightly', scheduled: true })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    const from = vi.mocked(ptyManager.typeSubmitWithResult).mock.calls.at(-1)![2] as { sender?: { standing?: string } }
    expect(from.sender?.standing).toMatch(/^started by its schedule \(cron "30 6 \* \* \*"\) in this project's graph file \S*nightly\S*, a standing instruction of whoever set that schedule$/)
    expect(from.sender?.standing).not.toMatch(/the user|the human|founder/i)
  })

  it('C: a check-in (the retry of a held node) is queued as its run, with the same identity', async () => {
    writeGraph('retry', { name: 'retry', nodes: { harness: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'retry' })
    await vi.waitFor(() => expect(typed.length).toBe(1))
    await runner.onAgentStopped('sess-1', "Both runs are in progress; I'll resume when they finish.")
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-1': 'idle' } as never)
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => id === 'pane-sess-1' ? { tabId: 't', leaf: { id, sessionId: 'sess-1', cwd: ROOT } } : null) as never)
    await runner.resumeRun(runId!, { apply: true })
    const meta = vi.mocked(ptyManager.queueInput).mock.calls.at(-1)![2] as { source?: string; sender?: { who: string; what?: string } }
    expect(meta.source).toBe(`the graph "retry" (run ${runId}, node harness)`)
    expect(meta.sender).toMatchObject({ who: meta.source, what: 'a check-in on your assignment' })
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({} as never)
  })
})

describe('518 · a brief parked in the pane inbox', () => {
  type Inbox = { stillWanted?: () => boolean; onParked?: (reason: string) => void }
  type Typed = { typed: boolean; submitted: boolean; typedAt?: number }
  type Status = { finished?: unknown; events: Array<{ kind: string; node?: string }>; nodes: Record<string, { startIssue?: { kind: string; delivery: string; reason: string } }> }
  const within = <T,>(p: Promise<T>, ms = 2_000) => Promise.race([p, new Promise<'held'>(r => setTimeout(() => r('held'), ms))])
  async function parkFirstBrief(): Promise<{ inbox: () => Inbox | undefined; deliver: (r: Typed) => void }> {
    const { ptyManager } = await import('../pty-manager')
    let inbox: Inbox | undefined
    let deliver!: (r: Typed) => void
    vi.mocked(ptyManager.typeSubmitWithResult).mockImplementationOnce(((_id: string, _text: string, _from?: unknown, opts?: Inbox) => {
      inbox = opts
      opts?.onParked?.('capacity wall on Acme: new turns are paused until the reset')
      return new Promise<Typed>(r => { deliver = r })
    }) as never)
    return { inbox: () => inbox, deliver: (r) => deliver(r) }
  }
  afterEach(() => runner.__resetRuns())

  it('does not hold the start or the other nodes; it is recorded on the run and typed when the inbox delivers it', async () => {
    writeGraph('parked', { name: 'Parked', nodes: { a: { agent: 'claude', brief: 'Build A' }, b: { agent: 'claude', brief: 'Build B' } } })
    const parked = await parkFirstBrief()
    const res = await within(runner.startRun({ root: ROOT, graph: 'parked' }))
    expect(res).not.toBe('held')
    const runId = (res as { runId: string }).runId
    const st = runner.getRunStatus(runId) as unknown as Status
    expect(st.nodes.a.startIssue).toMatchObject({ kind: 'brief-parked', delivery: 'parked' })
    expect(st.nodes.a.startIssue!.reason).toMatch(/waiting in the pane's inbox: capacity wall on Acme/)
    expect(typed.map(t => t.text).some(t => t.includes('Build B'))).toBe(true) // b was briefed meanwhile
    expect(parked.inbox()?.stillWanted?.()).toBe(true)
    parked.deliver({ typed: true, submitted: true, typedAt: Date.now() })
    await new Promise(r => setTimeout(r, 20))
    const after = runner.getRunStatus(runId) as unknown as Status
    expect(after.nodes.a.startIssue).toBeUndefined()
    expect(after.events.some(e => e.kind === 'prompt' && e.node === 'a')).toBe(true)
  })

  it('524 R3 (Kip G. X5): withdrawn while its run goes on and this attempt is current: the node fails and the run stops', async () => {
    writeGraph('withdraw-active', { name: 'Withdraw active', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    const parked = await parkFirstBrief()
    const res = await within(runner.startRun({ root: ROOT, graph: 'withdraw-active' }))
    expect(res).not.toBe('held')
    const runId = (res as { runId: string }).runId
    parked.deliver({ typed: false, submitted: false, withdrawn: true } as Typed)
    await new Promise(r => setTimeout(r, 20))
    const st = runner.getRunStatus(runId) as unknown as Status & { nodes: Record<string, { state: string }> }
    expect(st.nodes.a.state).toBe('failed')
    expect(st.finished).toMatchObject({ ok: false })
    expect(st.events.some(e => e.kind === 'prompt' && e.node === 'a')).toBe(false) // never recorded as typed
  })

  it('524 R2: kept for the restart (Workspace quit with it parked): nothing is recorded, the node is left as it was', async () => {
    writeGraph('retained', { name: 'Retained', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    const parked = await parkFirstBrief()
    const res = await within(runner.startRun({ root: ROOT, graph: 'retained' }))
    const runId = (res as { runId: string }).runId
    const before = runner.getRunStatus(runId) as unknown as Status & { nodes: Record<string, { state: string }> }
    parked.deliver({ typed: false, submitted: false, retained: true } as Typed)
    await new Promise(r => setTimeout(r, 20))
    const st = runner.getRunStatus(runId) as unknown as Status & { nodes: Record<string, { state: string }> }
    expect(st.nodes.a.state).toBe(before.nodes.a.state)
    expect(st.finished).toBeUndefined()
    expect(st.events.some(e => e.kind === 'prompt' && e.node === 'a')).toBe(false)
  })

  it('is withdrawn once its run is over: stillWanted turns false and a late delivery changes nothing', async () => {
    writeGraph('parked-stop', { name: 'Parked stop', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    const parked = await parkFirstBrief()
    const res = await within(runner.startRun({ root: ROOT, graph: 'parked-stop' }))
    expect(res).not.toBe('held')
    const runId = (res as { runId: string }).runId
    expect(runner.stopRun(runId)).toBe(true)
    expect(parked.inbox()?.stillWanted?.()).toBe(false)
    parked.deliver({ typed: false, submitted: false })
    await new Promise(r => setTimeout(r, 20))
    const st = runner.getRunStatus(runId) as unknown as Status
    expect(st.events.some(e => e.kind === 'prompt' && e.node === 'a')).toBe(false)
  })

  it('its pane closes while the brief is parked: the rejected delivery fails the node and stops the run, so nothing waits on it', async () => {
    // BirdBite 28 Oct 17:41Z: closing customer-health-evening's node pane dropped its parked brief (draft-inbox dropPane
    // rejects it). Before the parked race that rejection failed the node; after it, the late continuation must too.
    writeGraph('parked-close', { name: 'Parked close', nodes: { a: { agent: 'claude', brief: 'Build A' } } })
    const { ptyManager } = await import('../pty-manager')
    let drop!: (err: Error) => void
    vi.mocked(ptyManager.typeSubmitWithResult).mockImplementationOnce(((_id: string, _text: string, _from?: unknown, opts?: Inbox) => {
      opts?.onParked?.('capacity wall on Default Claude (previous account): new turns are paused until the reset')
      return new Promise<Typed>((_r, reject) => { drop = reject })
    }) as never)
    const res = await within(runner.startRun({ root: ROOT, graph: 'parked-close' }))
    expect(res).not.toBe('held')
    const runId = (res as { runId: string }).runId
    expect((runner.getRunStatus(runId) as unknown as Status).finished).toBeUndefined()
    drop(new Error("the pane's terminal closed or was replaced before delivery; resend it if still needed — not delivered"))
    await new Promise(r => setTimeout(r, 20))
    const st = runner.getRunStatus(runId) as unknown as Status & { nodes: Record<string, { state: string; lastVerdict?: string }> }
    expect(st.nodes.a.state).toBe('failed')
    expect(st.nodes.a.lastVerdict).toMatch(/terminal closed or was replaced before delivery/)
    expect(st.finished).toMatchObject({ ok: false })
  })
})

it('561a: a budget-held node returns its start, waits on the same pane, then receives its brief', async () => {
  const { ptyManager } = await import('../pty-manager')
  vi.mocked(ptyManager.typeSubmitWithResult).mockRejectedValueOnce(Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }))
  writeGraph('budget-held', { name: 'Budget held', nodes: { a: { agent: 'codex', brief: 'Work once' } } })
  vi.useFakeTimers()
  try {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'budget-held', scheduled: true })
    expect(runId).toBeTruthy()
    expect(runner.getRunStatus(runId)).toMatchObject({ nodes: { a: { state: 'running' } } })
    expect((runner.getRunStatus(runId) as { finished?: unknown }).finished).toBeUndefined()
    expect(created).toHaveLength(1)
    expect(typed).toEqual([])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(created).toHaveLength(1)
    expect(typed).toHaveLength(1)
    expect(runner.getRunStatus(runId)).toMatchObject({ nodes: { a: { briefedAt: expect.any(Number) } } })
  } finally { runner.__resetRuns(); vi.useRealTimers() }
})

it('640: a node whose slot wait gave up leaves the slot queue (it would start later with nothing to do), and its run says failed', async () => {
  const { ptyManager } = await import('../pty-manager')
  const original = vi.mocked(ptyManager.typeSubmitWithResult).getMockImplementation()!
  const drop = vi.fn(() => true)
  const pm = ptyManager as unknown as { dropQueuedStart?: (id: string) => boolean }
  pm.dropQueuedStart = drop
  vi.mocked(ptyManager.typeSubmitWithResult).mockRejectedValue(Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }))
  writeGraph('budget-gave-up', { name: 'Budget gave up', maxRunMinutes: 5, nodes: { a: { agent: 'codex', brief: 'Work once' } } })
  vi.useFakeTimers()
  try {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'budget-gave-up', scheduled: true })
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(drop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    const st = runner.getRunStatus(runId) as unknown as { finished?: { ok: boolean; reason?: string }; nodes: Record<string, { state: string; sessionId?: string }> }
    // 446's release of a failed scheduled run's panes reads this reason (it was missing: the pane stayed for good).
    expect(st.finished).toMatchObject({ ok: false, reason: 'failed' })
    expect(st.nodes.a.state).toBe('failed')
    expect(drop).toHaveBeenCalledWith(st.nodes.a.sessionId)
    expect(typed).toEqual([])
  } finally {
    vi.mocked(ptyManager.typeSubmitWithResult).mockImplementation(original)
    delete pm.dropQueuedStart
    runner.__resetRuns(); vi.useRealTimers()
  }
})

it('561a: the graph admission deadline fails a budget-held node', async () => {
  const { ptyManager } = await import('../pty-manager')
  const original = vi.mocked(ptyManager.typeSubmitWithResult).getMockImplementation()!
  vi.mocked(ptyManager.typeSubmitWithResult).mockRejectedValue(Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }))
  writeGraph('budget-expired', { name: 'Budget expired', maxRunMinutes: 5, nodes: { a: { agent: 'codex', brief: 'Work once' } } })
  vi.useFakeTimers()
  try {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'budget-expired', scheduled: true })
    expect(runId).toBeTruthy()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(runner.getRunStatus(runId)).toMatchObject({ finished: { ok: false }, nodes: { a: { state: 'failed' } } })
    expect(JSON.stringify(runner.getRunStatus(runId))).toContain('no agent slot for 5 min')
    expect(typed).toEqual([])
  } finally {
    vi.mocked(ptyManager.typeSubmitWithResult).mockImplementation(original)
    runner.__resetRuns(); vi.useRealTimers()
  }
})

it('Reviewer R3: an installed successor can ask its lead a question after a relaunch exception', async () => {
  const {switchAccount} = await import('../accounts/switch')
  const {tabStore} = await import('../tab-store')
  const {ptyManager} = await import('../pty-manager')
  const {supervisorOwner} = await import('./supervision/runtime')
  writeGraph('move-ask', {name:'moved worker', nodes:{a:{agent:'claude',brief:'A'}}})
  const {runId} = await runner.startRun({root:ROOT,graph:'move-ask'})
  const pane = {paneId:'pane-sess-1',sessionId:'sess-1',tabId:'tab-sess-1',cwd:ROOT,accountProfileId:'A',claudeSessionId:'conv',dormant:false}
  const leaf = () => ({id:pane.paneId,sessionId:pane.sessionId,paneKind:'claude',claudeSessionId:pane.claudeSessionId})
  vi.mocked(tabStore.findPaneBySessionId).mockImplementation(id=> id===pane.sessionId ? {tabId:pane.tabId,leaf:leaf()} as never : null)
  Object.assign(ptyManager,{getSession:(id:string)=>id===pane.sessionId ? {id} : null})
  const profiles = (id:string)=>({id,label:id,provider:'claude' as const,configDir:join(ROOT,id),createdAt:0})
  const result = await switchAccount({paneId:pane.paneId,account:'B'},{
    findPane:()=>({...pane}),resolveAccount:profiles,getAccount:profiles,claudeDirFor:p=>p.configDir!,
    targetProblem:()=>null,prepareTarget:()=>{},ensureHooks:async()=>null,live:()=>({state:'idle',draft:false}),
    subagentsRunning:async()=>false,resolveTranscript:async()=>null,conversationOnDisk:()=>false,agentTurnSeen:()=>false,
    releaseAndWait:async()=>{},relaunch:(_p,id)=>{pane.sessionId='sess-moved';pane.accountProfileId=id;throw new Error('after binding')},
    remapGraph:runner.remapPaneSession,journal:()=>{},log:()=>{},
  })
  expect(result).toMatchObject({ok:false,code:'released'})
  expect(supervisorOwner('sess-moved')).toMatchObject({paneId:pane.paneId,ptyId:'sess-moved'})
  const ask = () => runner.publishSupervisorQuestion({runId:runId!,nodeId:'a',requestKey:'q',audience:'lead',question:'Which fixture?'},'sess-moved')
  let before: string | undefined
  try {ask()} catch (e) {before=String(e)}
  runner.remapPaneSession(pane.paneId,'sess-moved')
  expect(ask).not.toThrow()
  expect(before).toBeUndefined()
})
