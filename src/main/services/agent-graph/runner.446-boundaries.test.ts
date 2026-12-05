import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 446 s1 (BirdBite's report, PM rulings 20 Oct): a scheduled node that ended its turn but whose Stop never reached the
 * run read `running` until the reaper's 60 min; a turn that ended on an API error fired Claude's StopFailure, which only
 * account auto-switch heard; an abandoned run's idle pane held the schedule for as long as no archive pass ran.
 * 1a: the transcript backstop. 1b: a suppressed Stop is recorded. 2b: a leftover counts only if a pass will take it.
 * 3a/3b: an API-error turn fails (login) or retries once when awake (connection or sleep), then fails.
 * The panes are mocked as in runner.test.ts; every message and account here is made up.
 */

const { ROOT } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  return { ROOT: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-graph-446-')) }
})
const USER_DATA = mkdtempSync(join(tmpdir(), 'hw-graph-446-ud-'))

vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, getAppPath: () => '/nonexistent-app' } }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))

const created: Array<{ cwd: string; kind: string }> = []
const typed: Array<{ sessionId: string; text: string }> = []
vi.mock('../pty-manager', async () => {
  const { DraftInbox } = await import('../draft-inbox')
  const inbox = new DraftInbox({
    exists: () => true,
    quickHold: () => ({ hold: false }),
    deliver: async (id, text) => { typed.push({ sessionId: id, text }); return { typed: true, submitted: true, method: 'bracketed-paste' as const, typedAt: Date.now() } },
  })
  return { ptyManager: {
    queueInput: vi.fn((id: string, text: string, meta?: { source?: string }) => inbox.submit(id, text, meta)),
    getInboxItems: vi.fn((id: string) => inbox.waiting(id)),
    kill: vi.fn(),
    getAgentStates: vi.fn(() => ({})),
    create: vi.fn((opts: { cwd: string; kind: string }) => { created.push({ cwd: opts.cwd, kind: opts.kind }); return `sess-${created.length}` }),
    typeSubmit: vi.fn(async (sessionId: string, text: string) => { typed.push({ sessionId, text }) }),
    typeSubmitWithResult: vi.fn(async (sessionId: string, text: string) => { typed.push({ sessionId, text }); return { typed: true, submitted: true, method: 'bracketed-paste', typedAt: Date.now() } }),
    tapAgentOutput: vi.fn(() => () => {}),
    clearUnsubmittedPaste: vi.fn(async () => false),
    getAssignedClaudeSessionId: vi.fn(() => null),
    listSessions: vi.fn(() => created.map((_, i) => ({ id: `sess-${i + 1}`, lastOutputAt: Number.MAX_SAFE_INTEGER, lastAgentOutputAt: 0 }))),
  } }
})

/** Every node pane has a Claude conversation `conv-<session>`, so the backstop can read its transcript. */
const paneLeaf = (id: string) => {
  const m = /^pane-(sess-\d+)$/.exec(id)
  return m ? { tabId: `tab-${m[1]}`, leaf: { id, sessionId: m[1], claudeSessionId: `conv-${m[1]}`, cwd: ROOT } } : null
}
vi.mock('../tab-store', () => ({
  tabStore: {
    addTab: vi.fn((p: { sessionId: string; cwd: string }) => ({ id: `tab-${p.sessionId}`, tree: { kind: 'leaf', id: `pane-${p.sessionId}`, sessionId: p.sessionId, cwd: p.cwd } })),
    setTabGroup: vi.fn(),
    findPaneBySessionId: vi.fn(() => null),
    findPaneById: vi.fn(),
    onCodexHookBound: vi.fn(),
  },
}))

/** The transcript as agent-last-message reads it, per Claude conversation. */
const transcript: Record<string, { text: string; timestamp: number; turnStartedAt: number; turnEnded?: boolean }> = {}
vi.mock('../agent-last-message', () => ({
  readAgentLastMessage: vi.fn(async (pane: { claudeSessionId?: string }) => {
    const t = pane.claudeSessionId ? transcript[pane.claudeSessionId] : undefined
    if (!t) return { found: false, conversationId: pane.claudeSessionId ?? null, reason: 'transcript file not found' }
    return { found: true, conversationId: pane.claudeSessionId, text: t.text, timestamp: t.timestamp, turnEnded: t.turnEnded ?? true, turnStartedAt: t.turnStartedAt, fromCurrentTurn: true, truncated: false, totalChars: t.text.length }
  }),
}))

/** The Mac's sleep spans (awake-clock); an open span (resumeAt null) means it is asleep now. */
const spans: Array<{ suspendAt: number; resumeAt: number | null }> = []
vi.mock('../awake-clock', () => ({ asleepMs: () => 0, sleepSpans: () => spans }))

const toasts: Array<{ severity: string; title: string; detail?: string }> = []
vi.mock('../toast', () => ({ pushToast: (t: { severity: string; title: string; detail?: string }) => toasts.push(t) }))
vi.mock('../delivery-plumbing', () => ({ tellSender: async () => 'nobody' }))
vi.mock('./candidate', () => ({ computeCandidate: vi.fn(async () => 'cand-fixed') }))

type Runner = typeof import('./runner')
let runner: Runner

function writeGraph(name: string, graph: unknown): void {
  const dir = join(ROOT, '.hormesis', 'graphs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(graph), 'utf8')
}
/** BirdBite's shape: a Claude producer and its verifier. */
const CAPTURE = { name: 'capture-queue', nodes: { capture: { agent: 'claude', brief: 'Run the queue' }, check: { agent: 'claude', brief: 'Check it', verifies: 'capture' } } }

type Status = { finished?: { ok: boolean; reason?: string }; events: Array<{ kind: string; text: string; node?: string }>; nodes: Record<string, { state: string; briefedAt?: number; undelivered?: unknown; lastVerdict?: string; turnFailure?: { kind: string; retried?: boolean; retryDue?: boolean } }> }
const status = (runId: string) => runner.getRunStatus(runId) as Status
const kinds = (runId: string, node?: string) => status(runId).events.filter((e) => !node || e.node === node).map((e) => e.kind)

/** The capture node's turn as its transcript records it, ending `endsAfter` ms after its brief. */
function turnEnds(runId: string, text: string, endsAfter = 30_000): number {
  const briefedAt = status(runId).nodes.capture.briefedAt!
  transcript['conv-sess-1'] = { text, turnStartedAt: briefedAt + 200, timestamp: briefedAt + endsAfter }
  return briefedAt + endsAfter
}

beforeEach(async () => {
  created.length = 0
  typed.length = 0
  toasts.length = 0
  spans.length = 0
  for (const k of Object.keys(transcript)) delete transcript[k]
  vi.resetModules()
  const { tabStore } = await import('../tab-store')
  vi.mocked(tabStore.findPaneBySessionId).mockReset().mockReturnValue(null)
  vi.mocked(tabStore.findPaneById).mockReset().mockImplementation(paneLeaf as never)
  runner = await import('./runner')
  runner.__resetRuns()
  writeGraph('capture-queue', CAPTURE)
})

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})


describe('Hana independent 446 boundary probes', () => {
  it('does not consume a finished turn starting one second BEFORE the brief', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    transcript['conv-sess-1'] = { text: 'DELIVERED: previous assignment', turnStartedAt: brief - 1000, timestamp: brief - 100 }
    expect(await runner.reconcileEndedTurns(brief + 180_000), 'a pre-brief turn is not this assignment').toEqual([])
    expect(status(runId!).nodes.capture.state).toBe('running')
  })
  it('a failed parallel run releases its slot after the sibling ends and its pane disappears', async () => {
    writeGraph('parallel', { name: 'parallel', maxConcurrency: 2, nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'parallel', scheduled: true })
    void runId
    expect(created).toHaveLength(2)
    await runner.onAgentFailed('sess-1', 'authentication_failed')
    await runner.onAgentStopped('sess-2', 'DELIVERED: sibling done')
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockReturnValue(null)
    expect(runner.scheduledRunOccupants(ROOT, 'parallel'), 'no live work remains to own this schedule slot').toEqual([])
  })
  it('a late duplicate StopFailure after banner retry does not count as a second failed turn', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Your computer went to sleep mid-response.')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(end + runner.TURN_BACKSTOP.graceMs)
    try {
      await runner.reconcileEndedTurns(Date.now())
      expect(kinds(runId!).filter(k => k === 'retry')).toHaveLength(1)
      await runner.onAgentFailed('sess-1', 'unknown')
      expect(status(runId!).finished, 'same failed turn must not fail its just-issued retry').toBeUndefined()
    } finally { clock.mockRestore() }
  })
  it('concurrent Stop and backstop have a single completion', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'DELIVERED: done')
    await Promise.all([runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs), runner.onAgentStopped('sess-1', 'DELIVERED: done')])
    expect(created).toHaveLength(2)
    expect(status(runId!).nodes.capture.state).toBe('awaiting-verify')
    expect(status(runId!).nodes.check.state).toBe('running')
  })
  it('Codex nodes are not completed by the Claude transcript path or failed by this hook', async () => {
    writeGraph('codex-only', { name: 'codex-only', nodes: { capture: { agent: 'codex', brief: 'Do it' } } })
    const { runId } = await runner.startRun({ root: ROOT, graph: 'codex-only' })
    expect(runId).toBeTruthy()
    expect(await runner.onAgentFailed('sess-1', 'authentication_failed')).toBe(false)
    const end = turnEnds(runId!, 'DELIVERED: wrong provider')
    expect(await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)).toEqual([])
    expect(status(runId!).nodes.capture.state).toBe('running')
  })
  it('discards an awaited transcript if the pane changes to another conversation', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    const { readAgentLastMessage } = await import('../agent-last-message')
    let release!: (x: Awaited<ReturnType<typeof readAgentLastMessage>>) => void
    vi.mocked(readAgentLastMessage).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = runner.reconcileEndedTurns(brief + 180_000)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation((id: string) => {
      const old = paneLeaf(id)
      return old ? { ...old, leaf: { ...old.leaf, sessionId: 'replacement-session', claudeSessionId: 'replacement-conversation' } } as never : null
    })
    runner.remapPaneSession('pane-sess-1', 'replacement-session')
    release({ found: true, conversationId: 'conv-sess-1', text: 'DELIVERED: old conversation', timestamp: brief + 30_000, turnStartedAt: brief + 200, turnEnded: true, fromCurrentTurn: true, truncated: false, totalChars: 27 })
    expect(await pending, 'a result for the replaced conversation cannot complete the live node').toEqual([])
    expect(status(runId!).nodes.capture.state).toBe('running')
  })

})
