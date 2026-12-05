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

describe('446 1a: the transcript backstop', () => {
  it('a turn that ended DELIVERED with no Stop completes within two checks and its verifier starts', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'Five rows gated.\n\nDELIVERED: capture-queue tick: summary at tmp/capture-queue/latest.md')
    expect(await runner.reconcileEndedTurns(end + 60_000)).toEqual([]) // first check: still inside the Stop's grace
    expect(status(runId!).nodes.capture.state).toBe('running')
    expect(await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)).toEqual([`${runId}:capture`])
    expect(status(runId!).nodes.capture.state).toBe('awaiting-verify')
    expect(created).toHaveLength(2) // the verifier
    expect(kinds(runId!, 'capture')).toEqual(expect.arrayContaining(['stop-missing', 'report']))
    expect(status(runId!).events.find((e) => e.kind === 'stop-missing')?.text).toMatch(/no Stop hook reached the run/)
  })

  it('a turn that ended NOT DELIVERED is held, not completed, and is applied once', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'The capture is still running.\n\nNOT DELIVERED: waiting on the capture to finish')
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs + 60_000)
    expect(status(runId!).nodes.capture).toMatchObject({ state: 'running', undelivered: expect.any(Object) })
    expect(created).toHaveLength(1)
    expect(kinds(runId!, 'capture').filter((k) => k === 'stop-missing')).toHaveLength(1)
  })

  it('a transcript turn older than the brief is ignored', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const briefedAt = status(runId!).nodes.capture.briefedAt!
    transcript['conv-sess-1'] = { text: 'DELIVERED: an earlier tick', turnStartedAt: briefedAt - 3_600_000, timestamp: briefedAt - 3_500_000 }
    expect(await runner.reconcileEndedTurns(briefedAt + 10 * 60_000)).toEqual([])
    expect(status(runId!).nodes.capture.state).toBe('running')
  })

  it('a Stop and the backstop on the same turn complete it once, whichever comes first', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'DELIVERED: tick done')
    await runner.onAgentStopped('sess-1', 'DELIVERED: tick done') // the Stop arrives
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs) // then the backstop looks
    expect(created).toHaveLength(2)
    expect(kinds(runId!, 'capture')).not.toContain('stop-missing')

    runner.__resetRuns(); created.length = 0
    const second = (await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })).runId!
    const end2 = turnEnds(second, 'DELIVERED: tick done')
    await runner.reconcileEndedTurns(end2 + runner.TURN_BACKSTOP.graceMs) // the backstop first
    await runner.onAgentStopped('sess-1', 'DELIVERED: tick done') // a late Stop
    expect(created).toHaveLength(2)
    expect(kinds(second).filter((k) => k === 'agent-finished')).toHaveLength(1)
  })
})

describe('446 1b: a suppressed Stop is visible on the run', () => {
  it('records stop-suppressed on the running node of that pane, and nothing for a pane no run owns', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    runner.noteStopSuppressed('sess-1', 'it came from Claude session S-other')
    runner.noteStopSuppressed('sess-nobody', 'x')
    expect(status(runId!).events.filter((e) => e.kind === 'stop-suppressed')).toEqual([expect.objectContaining({ node: 'capture', text: expect.stringContaining('S-other') })])
  })
})

describe('446 3a: a turn that ended on an API error', () => {
  it('a login failure (StopFailure) fails the node and the run at once, frees the slot, and tells the founder once', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true, account: undefined })
    expect(await runner.onAgentFailed('sess-1', 'authentication_failed')).toBe(true)
    expect(status(runId!)).toMatchObject({ finished: { ok: false, reason: 'failed' }, nodes: { capture: { state: 'failed', lastVerdict: expect.stringMatching(/login .* has expired/) }, check: { state: 'pending' } } })
    expect(runner.scheduledRunOccupants(ROOT, 'capture-queue')).toEqual([])
    expect(toasts.filter((t) => /capture failed/.test(t.title))).toHaveLength(1)
    expect(created).toHaveLength(1) // the verifier never started
  })

  it('a pane no running node owns is not a graph matter (auto-switch only, as before)', async () => {
    await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    expect(await runner.onAgentFailed('sess-elsewhere', 'authentication_failed')).toBe(false)
  })

  it('a usage limit is recorded and left to auto-switch and the time limit', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    await runner.onAgentFailed('sess-1', 'rate_limit')
    expect(status(runId!).nodes.capture.state).toBe('running')
    expect(kinds(runId!, 'capture')).toContain('turn-failed')
  })

  it('a connection or sleep failure is retried once while awake, and the retry turn failing fails it', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    turnEnds(runId!, 'API Error: Connection error.')
    const before = typed.length
    await runner.onAgentFailed('sess-1', 'unknown')
    await vi.waitFor(() => expect(typed.length).toBe(before + 1))
    expect(typed.at(-1)!.text).toMatch(/Workspace check-in .*cut off/s)
    expect(status(runId!).nodes.capture).toMatchObject({ state: 'running', turnFailure: { kind: 'transient', retried: true } })
    // The retry's own turn (it started after the retry was typed) ends on an error too.
    const retryAt = status(runId!).nodes.capture.briefedAt!
    transcript['conv-sess-1'] = { text: 'API Error: Connection error.', turnStartedAt: retryAt + 100, timestamp: retryAt + 5_000 }
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId!)).toMatchObject({ finished: { reason: 'failed' }, nodes: { capture: { state: 'failed', lastVerdict: expect.stringMatching(/failed twice/) } } })
  })

  it('while the Mac is asleep the retry waits, and the first awake check types it', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    spans.push({ suspendAt: Date.now() - 1000, resumeAt: null })
    const before = typed.length
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(typed.length).toBe(before)
    expect(status(runId!).nodes.capture.turnFailure).toMatchObject({ retryDue: true })
    spans[0].resumeAt = Date.now()
    await runner.reconcileEndedTurns(Date.now())
    await vi.waitFor(() => expect(typed.length).toBe(before + 1))
    expect(status(runId!).nodes.capture.turnFailure).toMatchObject({ retried: true, retryDue: false })
  })
})

describe('446 3b: Claude\'s error banner in the transcript, with no StopFailure', () => {
  it('"Login expired" fails the node through the backstop', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'Login expired · Please run /login', 600)
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)
    expect(status(runId!)).toMatchObject({ finished: { ok: false, reason: 'failed' }, nodes: { capture: { state: 'failed' } } })
    expect(kinds(runId!, 'capture')).toEqual(expect.arrayContaining(['stop-missing', 'turn-failed', 'node-failed']))
  })

  it('"computer went to sleep mid-response" is a transient failure: retried once', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.')
    const before = typed.length
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)
    await vi.waitFor(() => expect(typed.length).toBe(before + 1))
    expect(status(runId!).nodes.capture).toMatchObject({ state: 'running', turnFailure: { kind: 'transient', retried: true } })
  })

  it('classifies the classes and banners it acts on', () => {
    expect(runner.classifyTurnFailure('authentication_failed')).toBe('auth')
    expect(runner.classifyTurnFailure('unknown')).toBe('transient')
    expect(runner.classifyTurnFailure('rate_limit')).toBe('other')
    expect(runner.errorBannerOf('Login expired · Please run /login')).toMatchObject({ kind: 'auth' })
    expect(runner.errorBannerOf('API Error: 401 {"type":"authentication_error"}')).toMatchObject({ kind: 'auth' })
    expect(runner.errorBannerOf('DELIVERED: the login page now says "Login expired"')).toBeNull()
  })
})

describe('561a: finished runs release the schedule independently of archive policy', () => {
  it('an abandoned run releases the tick even with its live pane still open', async () => {
    const { ptyManager } = await import('../pty-manager')
    const pm = ptyManager as unknown as { getSession?: (id: string) => unknown }
    pm.getSession = (id: string) => (id === 'sess-1' ? { id } : undefined)
    try {
      const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
      runner.reapStaleRuns(Date.now() + 24 * 3_600_000, () => 60)
      expect(status(runId!).finished?.reason).toBe('abandoned')
      const idle = async (ids: string[]) => ids.map((paneId) => ({ paneId, keeps: [] }))
      expect(await runner.scheduledRunArchivableHolders(ROOT, 'capture-queue', idle, async () => false)).toEqual([])
      expect(await runner.scheduledRunArchivableHolders(ROOT, 'capture-queue', idle, async () => true)).toEqual([])
    } finally { delete pm.getSession }
  })
})

// s1 r2 (the agent's review, PM rulings 20 Oct): the backstop binds to the attempt exactly; a failed parallel run frees its
// slot when its last running node ends; one failed turn is one failure.
const PARALLEL = { name: 'parallel', maxConcurrency: 2, nodes: { a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B' } } }

describe('446 r2 (1): the backstop binds to the current attempt exactly', () => {
  it('a turn starting at the brief is this attempt\'s; one starting 1 ms before is not', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    transcript['conv-sess-1'] = { text: 'DELIVERED: earlier', turnStartedAt: brief - 1, timestamp: brief + 10_000 }
    expect(await runner.reconcileEndedTurns(brief + 10 * 60_000)).toEqual([])
    expect(kinds(runId!, 'capture')).not.toContain('stop-missing')
    transcript['conv-sess-1'] = { text: 'DELIVERED: this one', turnStartedAt: brief, timestamp: brief + 20_000 }
    expect(await runner.reconcileEndedTurns(brief + 10 * 60_000)).toEqual([`${runId}:capture`])
  })

  it('a pane now in another conversation than the attempt was briefed in does nothing and records nothing', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => {
      const p = paneLeaf(id)
      return p ? { ...p, leaf: { ...p.leaf, claudeSessionId: 'conv-other' } } : null
    }) as never)
    transcript['conv-other'] = { text: 'DELIVERED: another conversation', turnStartedAt: brief + 100, timestamp: brief + 10_000 }
    const before = status(runId!).events.length
    expect(await runner.reconcileEndedTurns(brief + 10 * 60_000)).toEqual([])
    expect(status(runId!).events).toHaveLength(before)
    expect(status(runId!).nodes.capture.state).toBe('running')
  })

  it('a read answered for another conversation id than the one asked for is dropped', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const brief = status(runId!).nodes.capture.briefedAt!
    const { readAgentLastMessage } = await import('../agent-last-message')
    vi.mocked(readAgentLastMessage).mockResolvedValueOnce({ found: true, conversationId: 'conv-stale', text: 'DELIVERED: x', timestamp: brief + 10_000, turnEnded: true, turnStartedAt: brief + 100, fromCurrentTurn: true, truncated: false, totalChars: 12 } as never)
    expect(await runner.reconcileEndedTurns(brief + 10 * 60_000)).toEqual([])
    expect(status(runId!).nodes.capture.state).toBe('running')
  })
})

describe('561a: a failed parallel run releases its slot immediately; remaining turns are still observed', () => {
  const failA = async () => {
    writeGraph('parallel', PARALLEL)
    const { runId } = await runner.startRun({ root: ROOT, graph: 'parallel', scheduled: true })
    expect(created).toHaveLength(2)
    await runner.onAgentFailed('sess-1', 'authentication_failed')
    expect(status(runId!).finished?.reason).toBe('failed')
    expect(runner.scheduledRunOccupants(ROOT, 'parallel'), '561a: finished even while b works').toEqual([])
    return runId!
  }

  it('through b\'s later Stop (observe only: b is not judged)', async () => {
    const runId = await failA()
    await runner.onAgentStopped('sess-2', 'DELIVERED: b done')
    expect(runner.scheduledRunOccupants(ROOT, 'parallel')).toEqual([])
    expect(status(runId).nodes.b.state).toBe('running')
    expect(kinds(runId, 'b')).toEqual(expect.arrayContaining(['report', 'node-ended']))
    expect(kinds(runId).filter((k) => k === 'run-settled')).toHaveLength(1)
  })

  it('through the backstop, when b\'s Stop never comes', async () => {
    const runId = await failA()
    const brief = status(runId).nodes.b.briefedAt!
    transcript['conv-sess-2'] = { text: 'DELIVERED: b done', turnStartedAt: brief + 100, timestamp: brief + 10_000 }
    await runner.reconcileEndedTurns(brief + 10_000 + runner.TURN_BACKSTOP.graceMs - 1)
    expect(runner.scheduledRunOccupants(ROOT, 'parallel'), '561a: grace does not hold a finished run').toEqual([])
    await runner.reconcileEndedTurns(brief + 10_000 + runner.TURN_BACKSTOP.graceMs)
    expect(runner.scheduledRunOccupants(ROOT, 'parallel')).toEqual([])
  })

  it('through the tick, when b\'s pane is gone', async () => {
    const runId = await failA()
    const { tabStore } = await import('../tab-store')
    vi.mocked(tabStore.findPaneById).mockImplementation(((id: string) => (id === 'pane-sess-2' ? null : paneLeaf(id))) as never)
    await runner.reconcileEndedTurns(Date.now())
    expect(runner.scheduledRunOccupants(ROOT, 'parallel')).toEqual([])
    expect(status(runId).events.find((e) => e.kind === 'node-ended')?.text).toMatch(/pane is gone/)
  })

  it('through the reaper past the run\'s limit, unless b is really working', async () => {
    const runId = await failA()
    const { ptyManager } = await import('../pty-manager')
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({ 'sess-2': 'working' })
    runner.reapStaleRuns(Date.now() + 24 * 3_600_000, () => 60)
    expect(runner.scheduledRunOccupants(ROOT, 'parallel'), '561a: a working pane does not keep the schedule').toEqual([])
    vi.mocked(ptyManager.getAgentStates).mockReturnValue({})
    runner.reapStaleRuns(Date.now() + 24 * 3_600_000, () => 60)
    expect(runner.scheduledRunOccupants(ROOT, 'parallel')).toEqual([])
    expect(status(runId).finished?.reason).toBe('failed')
  })
})

describe('446 r2 (3): one failed turn is one failure', () => {
  it('the same turn reported by StopFailure and then by its banner retries once and does not fail', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Your computer went to sleep mid-response.')
    await runner.onAgentFailed('sess-1', 'unknown')
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)
    expect(kinds(runId!).filter((k) => k === 'retry')).toHaveLength(1)
    expect(kinds(runId!).filter((k) => k === 'turn-failed')).toHaveLength(1)
    expect(status(runId!).finished).toBeUndefined()
  })

  it('while the retry waits for the Mac to wake, a second report of that turn is the same failure', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    turnEnds(runId!, 'API Error: Connection error.')
    spans.push({ suspendAt: Date.now() - 1000, resumeAt: null })
    await runner.onAgentFailed('sess-1', 'unknown')
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId!).finished).toBeUndefined()
    expect(status(runId!).nodes.capture.turnFailure).toMatchObject({ retryDue: true })
    expect(kinds(runId!).filter((k) => k === 'turn-failed')).toHaveLength(1)
  })

  it('a new turn after the retry that fails ends it, through the backstop too', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Connection error.')
    await runner.reconcileEndedTurns(end + runner.TURN_BACKSTOP.graceMs)
    expect(kinds(runId!).filter((k) => k === 'retry')).toHaveLength(1)
    // The retry's turn starts after the first one ended (that end is in this fixture's future, so count from it).
    const t0 = end + 1_000
    transcript['conv-sess-1'] = { text: 'API Error: Connection error.', turnStartedAt: t0, timestamp: t0 + 5_000 }
    await runner.reconcileEndedTurns(t0 + 5_000 + runner.TURN_BACKSTOP.graceMs)
    expect(status(runId!)).toMatchObject({ finished: { reason: 'failed' }, nodes: { capture: { state: 'failed', lastVerdict: expect.stringMatching(/failed twice/) } } })
  })
})

// s1 r3 (the agent's REJECT (2), 20 Oct): a StopFailure is placed on a turn only with evidence; a read the pane outran is
// discarded.
describe('446 r3 (1): a StopFailure is attributed only to a turn that ended on the error', () => {
  const retried = async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const end = turnEnds(runId!, 'API Error: Connection error.')
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId!).nodes.capture.turnFailure).toMatchObject({ retried: true })
    return { runId: runId!, t0: end + 1_000 }
  }

  it('the retry\'s prompt is in but unanswered: deferred; when the retry turn ends on the error, it fails', async () => {
    const { runId, t0 } = await retried()
    // The retry's prompt, no answer yet: the last text is still the earlier turn's error.
    transcript['conv-sess-1'] = { text: 'API Error: Connection error.', turnStartedAt: t0, timestamp: t0 - 2_000, turnEnded: false }
    const { readAgentLastMessage } = await import('../agent-last-message')
    vi.mocked(readAgentLastMessage).mockResolvedValueOnce({ found: true, conversationId: 'conv-sess-1', text: 'API Error: Connection error.', timestamp: t0 - 2_000, turnStartedAt: t0, turnEnded: false, fromCurrentTurn: false, truncated: false, totalChars: 28 } as never)
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId).finished).toBeUndefined()
    expect(kinds(runId).filter((k) => k === 'turn-failed')).toHaveLength(1)
    // The retry turn itself ends on the error: its StopFailure now has evidence.
    transcript['conv-sess-1'] = { text: 'API Error: Connection error.', turnStartedAt: t0, timestamp: t0 + 5_000 }
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId)).toMatchObject({ finished: { reason: 'failed' }, nodes: { capture: { state: 'failed', lastVerdict: expect.stringMatching(/failed twice/) } } })
  })

  it('a late hook after the retry turn ended without an error banner is not the retry\'s failure', async () => {
    const { runId, t0 } = await retried()
    transcript['conv-sess-1'] = { text: 'Still capturing.\n\nNOT DELIVERED: waiting on the capture', turnStartedAt: t0, timestamp: t0 + 5_000 }
    await runner.onAgentFailed('sess-1', 'unknown')
    expect(status(runId).finished).toBeUndefined()
    expect(status(runId).nodes.capture.state).toBe('running')
  })
})

describe('446 r3 (2): a StopFailure whose pane changed during the read is discarded', () => {
  it('even when the read fails: nothing is applied to the replacement and nothing is recorded', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    const { readAgentLastMessage } = await import('../agent-last-message')
    let reject!: (e: Error) => void
    vi.mocked(readAgentLastMessage).mockImplementationOnce(() => new Promise((_, r) => { reject = r }))
    const pending = runner.onAgentFailed('sess-1', 'authentication_failed')
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'))
    runner.remapPaneSession('pane-sess-1', 'replacement-session')
    const before = status(runId!).events.length
    reject(new Error('EIO'))
    expect(await pending).toBe(true)
    expect(status(runId!).finished).toBeUndefined()
    expect(status(runId!).events).toHaveLength(before)
  })

  it('a still-valid login failure with no readable transcript fails at once, as before', async () => {
    const { runId } = await runner.startRun({ root: ROOT, graph: 'capture-queue', scheduled: true })
    expect(await runner.onAgentFailed('sess-1', 'authentication_failed')).toBe(true)
    expect(status(runId!)).toMatchObject({ finished: { reason: 'failed' }, nodes: { capture: { state: 'failed' } } })
  })
})
