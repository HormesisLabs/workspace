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



describe('Reviewer r2 failure attribution', () => {
  it('does not attribute a delayed original failure hook to an in-progress retry prompt', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Your computer went to sleep mid-response.')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(end + runner.TURN_BACKSTOP.graceMs)
    try {
      await runner.reconcileEndedTurns(Date.now())
      expect(kinds(runId!).filter(k => k === 'retry')).toHaveLength(1)
      expect(status(runId!).finished).toBeUndefined()
      const { readAgentLastMessage } = await import('../agent-last-message')
      // Real extractClaudeLastMessage shape after the retry's user prompt is appended,
      // but before a new assistant response: last text belongs to the earlier failed turn.
      vi.mocked(readAgentLastMessage).mockResolvedValueOnce({ found: true, conversationId: 'conv-sess-1', text: 'API Error: Your computer went to sleep mid-response.', timestamp: end, turnStartedAt: Date.now() + 1, turnEnded: false, fromCurrentTurn: false, truncated: false, totalChars: 57 } as never)
      await runner.onAgentFailed('sess-1', 'unknown')
      expect(status(runId!).finished, 'retry is running; no second failed turn exists').toBeUndefined()
      expect(kinds(runId!).filter(k => k === 'turn-failed')).toHaveLength(1)
    } finally { clock.mockRestore() }
  })
  it('drops a pending StopFailure when its pane session and conversation are replaced', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    const { readAgentLastMessage } = await import('../agent-last-message')
    let release!: (x: Awaited<ReturnType<typeof readAgentLastMessage>>) => void
    vi.mocked(readAgentLastMessage).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = runner.onAgentFailed('sess-1', 'authentication_failed')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => {
      const p = paneLeaf(id)
      return p ? { ...p, leaf: { ...p.leaf, sessionId: 'replacement-session', claudeSessionId: 'replacement-conversation' } } : null
    }) as never)
    runner.remapPaneSession('pane-sess-1', 'replacement-session')
    const before = status(runId!).events.length
    release({ found: true, conversationId: 'conv-sess-1', text: 'Login expired', timestamp: brief + 30_000, turnStartedAt: brief + 200, turnEnded: true, fromCurrentTurn: true, truncated: false, totalChars: 13 } as never)
    await pending
    expect(status(runId!).finished, 'old session error must not fail its replacement').toBeUndefined()
    expect(status(runId!).events).toHaveLength(before)
  })
})
