import { trackTempDir } from '../test-support/temp-dirs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, expect, it, vi } from 'vitest'

const userData = trackTempDir(mkdtempSync(join(tmpdir(), 'agent-gc-host-')))
const order: string[] = []
const H = 3_600_000
const now = Date.now()
type Item = { id: string; at: number; updatedAt: number; kind: string; status: string; text: string; truncated: boolean; source: { sessionId: string; paneId?: string; title: string }; target: { sessionId: string; paneId?: string; title: string }; replyTo?: string }
const item = (id: string, at: number, over: Partial<Item> = {}): Item => ({ id, at, updatedAt: at, kind: 'delegation', status: 'delivered', text: 'x', truncated: false, source: { sessionId: 'pty-lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 'pty-w', paneId: 'w', title: 'Worker' }, ...over })
/** What InteractionStore.list() returns: the newest 200 only. */
let stored: Item[] = [item('i1', now - H)]
let runViews: unknown[] = []

vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: vi.fn(() => ({ 'pty-lead': 'idle', 'pty-w': 'working' })),
  getSuspensionSnapshot: vi.fn(() => [
    { sessionId: 'pty-lead', kind: 'claude', visible: false, lastVisibleAt: 1, lastOutputAt: 50, busy: false, suspended: true },
    { sessionId: 'pty-w', kind: 'codex', visible: true, lastVisibleAt: 1, lastOutputAt: 60, busy: true, suspended: false },
  ]),
  listSessions: vi.fn(() => [
    // 516 A: the human-acted clock (409) is what the GC reads; `lastHumanInputAt` also carries xterm's own replies.
    { id: 'pty-lead', lastOutputAt: 50, lastAgentOutputAt: 40, lastHumanInputAt: 30, lastHumanActedAt: 30 },
    { id: 'pty-w', lastOutputAt: 60, lastAgentOutputAt: 60, lastHumanInputAt: 0 },
  ]),
  // 480: the composer's draft latch (the lead's composer is empty; the worker's PTY gives no answer).
  composerDraft: vi.fn((id: string) => (id === 'pty-lead' ? false : undefined)),
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listArchivedAgentPanes: vi.fn(() => []),
  listActiveAgentPanes: vi.fn(() => [
    { paneId: 'lead', sessionId: 'pty-lead', tabId: 't1', kind: 'claude', displayName: 'Lead', domainId: 'p1', group: 'Lead', claudeSessionId: 'conv-lead', codexSessionId: null },
    { paneId: 'w', sessionId: 'pty-w', tabId: 't2', kind: 'codex', displayName: 'Worker', domainId: 'p1', group: 'Backend', claudeSessionId: null, codexSessionId: 'conv-w' },
  ]),
  findPaneById: vi.fn((id: string) => ({ tabId: id === 'lead' ? 't1' : 't2', leaf: id === 'lead' ? { id, cwd: '/repo', paneKind: 'claude', claudeSessionId: 'conv-lead' } : { id, cwd: '/repo', paneKind: 'codex', codexSessionId: 'conv-w', codexRolloutPath: '/r.jsonl' } })),
  get: vi.fn(() => ({ cwd: '/repo', domainId: 'p1', group: 'Lead' })),
  findPaneBySessionId: vi.fn((id: string) => (id === 'pty-lead' ? { tabId: 't1', leaf: { id: 'lead' } } : null)),
  suspendLeafToJournal: vi.fn(() => true),
  closePane: vi.fn(() => { order.push('close') }),
} }))
// 532 item 9: `sqliteStore.on` gives the store its SQLite history read (historySince), as on 326; off, the pre-499 shape.
const sqliteStore = vi.hoisted(() => ({ on: false, failReads: false }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: vi.fn(async () => { if(sqliteStore.failReads) throw Error('SQLITE_IOERR'); return stored.slice(-200) }),
  ...(sqliteStore.on ? { historySince: vi.fn(async (since: number) => { if(sqliteStore.failReads) throw Error('SQLITE_IOERR'); return stored.filter((i) => i.at >= since) }) } : {}) }) }))
vi.mock('./agent-graph/runner', () => ({
  restoreRunHistory: vi.fn(async () => {}),
  getRunStatus: vi.fn(() => runViews),
}))
const ledger = { snapshot: vi.fn(() => ({
  assignments: [{ id: 'a1', state: 'active', lead: { paneId: 'lead' }, next: 'o1' }],
  obligations: [{ id: 'o1', owner: { paneId: 'w' }, kind: 'review', state: 'sent', capability: { state: 'dead' } }],
})) }
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: vi.fn(() => ({ ledger })) }))
vi.mock('./claude-discovery', () => ({ findResumableSessionFromCwd: vi.fn(async () => '/tmp') }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn(() => null) }))
const archiveHost = vi.hoisted(() => ({
  gatherArchive: vi.fn(async () => ({ gathered: true })),
  checkAndArchiveNow: vi.fn(() => ({ paneId: 'lead', outcome: 'archived', detail: 'idle 5h' }) as Record<string, unknown>),
  liveArchiveDeps: {},
  archiveSnapshotNow: vi.fn(),
}))
vi.mock('./pane-archive-host', () => archiveHost)
const liveness = vi.hoisted(() => ({ verdicts: {} as Record<string, { liveness: string }> }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: (sid: string) => liveness.verdicts[sid] }) }))
const onDisk = vi.hoisted(() => new Set<string>())
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ profileForClaudeSession: (id: string) => (onDisk.has(id) ? { id: 'acct' } : null), projectsDirFor: () => '/projects' }) }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn(async () => { order.push('record'); return '/t/conv-lead.jsonl' }) }))

const { liveGcSnapshot, liveGcHost, listClosedAgents, handlePruneRequest, handleWaitingOnRequest } = await import('./agent-gc-host')
const { obligationRuntime } = await import('./agent-graph/review-return/obligation-runtime')
const { selectPruneCandidates, waitingOnFrom } = await import('./agent-gc')
const historyFile = join(userData, 'agent-interactions.json')

const defaultRun = {
  runId: 'r1', graph: 'g', interrupted: true, launchedBy: { sessionId: 'pty-lead' }, supervisorOwner: { paneId: 'lead' },
  nodes: { build: { state: 'running', paneId: 'w', sessionId: 'old-pty', liveSessionId: 'pty-w', undelivered: { at: 1, reason: 'x' } } },
  verifies: { review: 'build' },
}

beforeEach(() => {
  order.length = 0
  stored = [item('i1', now - H)]
  runViews = [defaultRun]
  writeFileSync(historyFile, JSON.stringify({ version: 1, items: stored }))
})

it('maps the live stores into a snapshot', async () => {
  const s = await liveGcSnapshot()
  expect(s.panes).toEqual([
    expect.objectContaining({ paneId: 'lead', sessionId: 'pty-lead', title: 'Lead', state: 'idle', suspended: true, visible: false, pinned: false, conversationId: 'conv-lead', lastAgentOutputAt: 40, lastHumanInputAt: 30, lastOutputAt: 50 }),
    expect.objectContaining({ paneId: 'w', kind: 'codex', state: 'working', visible: true, conversationId: 'conv-w' }),
  ])
  expect(s.runs).toEqual([{ runId: 'r1', graph: 'g', active: true, outcome: 'interrupted, unfinished', launchedBy: { paneId: undefined, sessionId: 'pty-lead' }, supervisorPaneId: 'lead', parentRunId: undefined, parentNodeId: undefined, nodes: [{ nodeId: 'build', state: 'running', paneId: 'w', sessionId: 'pty-w', undelivered: true, verifies: undefined }] }])
  expect(s.interactions[0]).toMatchObject({ id: 'i1', kind: 'delegation', source: { paneId: 'lead' }, target: { paneId: 'w' } })
  expect(s.assignments).toEqual([{ id: 'a1', state: 'active', leadPaneId: 'lead', next: { id: 'o1', ownerPaneId: 'w', kind: 'review', state: 'sent', capability: 'dead' } }])
  expect(s.isResumable(s.panes[0])).toBe(true)
  expect(s.isResumable(s.panes[1])).toBe(false)
  // 480: the latch rides on the gc pane when the PTY answers, and is absent when it does not.
  expect(s.panes[0].draft).toBe(false)
  expect('draft' in s.panes[1]).toBe(false)
})

it('fails closed when the obligation ledger cannot be read', async () => {
  vi.mocked(obligationRuntime).mockImplementationOnce(() => { throw new Error('locked') })
  const s = await liveGcSnapshot()
  expect(s.obligationsUnavailable).toBe(true)
  expect(s.assignments).toEqual([])
})

it('reads the full in-horizon interaction history, not just the newest 200', async () => {
  // 260 records in the horizon; the one open handoff to w is the OLDEST.
  stored = [item('old-open', now - 60 * H, { target: { sessionId: 'pty-w', paneId: 'w', title: 'Worker' } }),
    ...Array.from({ length: 259 }, (_, n) => item(`m${n}`, now - 50 * H + n * 1000, { kind: 'message', target: { sessionId: 'x', paneId: 'x', title: 'X' } }))]
  writeFileSync(historyFile, JSON.stringify({ version: 1, items: [item('ancient', now - 100 * H), ...stored] }))
  const g = await liveGcHost.gather()
  expect(g.interactions).toHaveLength(260)
  expect(g.interactions.some((i) => i.id === 'old-open')).toBe(true)
  expect(g.interactions.some((i) => i.id === 'ancient')).toBe(false)
  expect(g.interactionsCompleteFrom).toBe(0)
})

it('fails closed when only the capped list is readable and it is truncated inside the horizon', async () => {
  stored = Array.from({ length: 250 }, (_, n) => item(`m${n}`, now - 10 * H + n * 1000, { kind: 'message' }))
  rmSync(historyFile)
  const s = await liveGcSnapshot()
  expect(s.interactionsCompleteFrom).toBe(now - 10 * H + 50 * 1000)
  const p = selectPruneCandidates({ ...s, isResumable: () => true }, { action: 'close', olderThanMs: 0 })
  expect(p.candidates).toEqual([])
  expect(p.excluded.every((e) => e.exclusions.some((x) => x.code === 'interactions-unavailable'))).toBe(true)
  // An uncapped list with no file is simply the whole (small) store.
  stored = [item('i1', now - H)]
  expect((await liveGcHost.gather()).interactionsCompleteFrom).toBe(0)
})

it('532 item 9, RED on 326: over the history cap with no open hand-off, the idle panes are prunable', async () => {
  // 326: the JSON file is gone (499 renamed it `.migrated`); the store is SQLite. Every pane was excluded
  // `interactions-unavailable` (1,336 of 1,336), so the live-agent budget never freed.
  sqliteStore.on = true
  try {
    stored = Array.from({ length: 250 }, (_, n) => item(`m${n}`, now - 10 * H + n * 1000, { kind: 'message' }))
    rmSync(historyFile)
    const s = await liveGcSnapshot()
    expect(s.interactions).toHaveLength(250)
    expect(s.interactionsCompleteFrom).toBe(0)
    const p = selectPruneCandidates({ ...s, isResumable: () => true }, { action: 'close', olderThanMs: 0 })
    expect(p.excluded.flatMap((e) => e.exclusions.map((x) => x.code))).not.toContain('interactions-unavailable')
  } finally { sqliteStore.on = false }
})

it('532 item 9: an open hand-off older than the newest 200 still keeps its pane', async () => {
  sqliteStore.on = true
  try {
    stored = [item('old-open', now - 60 * H, { target: { sessionId: 'pty-w', paneId: 'w', title: 'Worker' } }),
      ...Array.from({ length: 259 }, (_, n) => item(`m${n}`, now - 50 * H + n * 1000, { kind: 'message', target: { sessionId: 'x', paneId: 'x', title: 'X' } }))]
    rmSync(historyFile)
    const g = await liveGcHost.gather()
    expect(g.interactions.some((i) => i.id === 'old-open')).toBe(true)
    expect(g.interactionsCompleteFrom).toBe(0)
  } finally { sqliteStore.on = false }
})

it('treats a restart-interrupted unfinished run as active; a finished one is not', async () => {
  runViews = [{ runId: 'r2', graph: 'g', interrupted: true, launchedBy: { paneId: 'lead' }, nodes: { build: { state: 'passed', paneId: 'w', liveSessionId: 'pty-w' } } }]
  let s = await liveGcSnapshot()
  expect(s.runs[0]).toMatchObject({ active: true })
  s = { ...s, panes: s.panes.map((p) => ({ ...p, state: 'idle' as const, visible: false, lastHumanInputAt: 0, lastAgentOutputAt: 1, lastOutputAt: 1 })), interactions: [], assignments: [], isResumable: () => true }
  const p = selectPruneCandidates(s, { action: 'close', olderThanMs: 0 })
  expect(p.candidates).toEqual([])
  expect(p.excluded.find((e) => e.paneId === 'lead')?.exclusions.map((x) => x.code)).toContain('coordinator')
  expect(p.excluded.find((e) => e.paneId === 'w')?.exclusions.map((x) => x.code)).toContain('graph-node-open')
  expect(waitingOnFrom(s, 'lead').state).toBe('needs-attention')
  runViews = [{ runId: 'r3', graph: 'g', interrupted: true, finished: { ok: true, at: 1, reason: 'completed' }, nodes: {} }]
  expect((await liveGcSnapshot()).runs[0]).toMatchObject({ active: false, outcome: 'completed' })
})

it('reads live pane state at snapshotNow time, after the async gather', async () => {
  const g = await liveGcHost.gather()
  const { ptyManager } = await import('./pty-manager')
  vi.mocked(ptyManager.listSessions).mockReturnValueOnce([
    { id: 'pty-lead', lastOutputAt: 99, lastAgentOutputAt: 40, lastHumanInputAt: 98, lastHumanActedAt: 98 },
  ] as never)
  expect(liveGcHost.snapshotNow(g).panes[0]).toMatchObject({ lastHumanInputAt: 98 })
})

// 516 A: every write through the keystroke funnel stamps the PTY's `lastHumanInputAt`, xterm's focus, cursor and colour
// replies included (480 case 2). A worker its lead briefed by queueInput, on screen while its TUI asked for the cursor,
// read as "you typed here". The GC's human clock is `lastHumanActedAt`: the human's own keys and pastes, never a reply.
it('516 A: a terminal reply is not the human typing; a keystroke is', async () => {
  const g = await liveGcHost.gather()
  const { ptyManager } = await import('./pty-manager')
  vi.mocked(ptyManager.listSessions).mockReturnValueOnce([
    { id: 'pty-lead', lastOutputAt: 99, lastAgentOutputAt: 40, lastHumanInputAt: 98 },
  ] as never)
  expect(liveGcHost.snapshotNow(g).panes[0]).toMatchObject({ lastHumanInputAt: 0 })
  vi.mocked(ptyManager.listSessions).mockReturnValueOnce([
    { id: 'pty-lead', lastOutputAt: 99, lastAgentOutputAt: 40, lastHumanInputAt: 98, lastHumanActedAt: 97 },
  ] as never)
  expect(liveGcHost.snapshotNow(g).panes[0]).toMatchObject({ lastHumanInputAt: 97 })
})

it('commits a durable, resumable record synchronously, then closes', async () => {
  const prepared = await liveGcHost.prepareClose('lead')
  // 375 r2: the account the conversation lives on travels with the record (a later resume runs on it).
  expect(prepared).toEqual({ cwd: '/repo', transcriptPath: '/t/conv-lead.jsonl', accountProfileId: 'acct_default_claude' })
  order.length = 0
  const record = { paneId: 'lead', tabId: 't1', kind: 'claude' as const, title: 'Lead', projectId: 'p1', group: 'Lead', cwd: prepared.cwd, conversationId: 'conv-lead', resumeCommand: 'claude --resume conv-lead', transcriptPath: prepared.transcriptPath, closedAt: now, planId: 'gc_1', reasons: ['idle 3h'] }
  expect(liveGcHost.commitClosed(record)).toBeUndefined()
  order.push('record')
  liveGcHost.close('t1', 'lead')
  expect(order).toEqual(['record', 'close'])
  expect(readFileSync(join(userData, 'agent-gc', 'closed.jsonl'), 'utf8')).toContain('"conversationId":"conv-lead"')
  expect(await listClosedAgents()).toEqual([expect.objectContaining({ paneId: 'lead', resumeCommand: 'claude --resume conv-lead' })])
})

function fakeHost(snapshot: import('./agent-gc').GcSnapshot) {
  return {
    gather: vi.fn(async () => ({ interactions: snapshot.interactions })),
    snapshotNow: vi.fn(() => snapshot),
    prepareClose: vi.fn(async () => ({ transcriptPath: null })),
    commitClosed: vi.fn(),
    suspend: vi.fn(() => true),
    close: vi.fn(),
  }
}

function idle(paneId: string, over: Partial<import('./agent-gc').GcPane> = {}): import('./agent-gc').GcPane {
  return { paneId, sessionId: `pty-${paneId}`, tabId: `t-${paneId}`, kind: 'claude', title: paneId, projectId: 'p1', group: 'Backend', state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `c-${paneId}`, lastAgentOutputAt: now - 3 * 3_600_000, lastHumanInputAt: 0, lastOutputAt: now - 3 * 3_600_000, ...over }
}

function fleet() {
  return { now, panes: [idle('a'), idle('b', { visible: true }), idle('c', { projectId: 'p2' })], runs: [], interactions: [], assignments: [], isResumable: () => true }
}

it('dry run proposes a plan with candidates and counted exclusions, and changes nothing', async () => {
  const host = fakeHost(fleet())
  const r = await handlePruneRequest({}, null, host)
  expect(r.status).toBe(200)
  const body = r.body as { dryRun: boolean; planId: string; action: string; olderThanMs: number; candidates: Array<{ paneId: string }>; excludedBy: Record<string, number>; summary: string }
  expect(body).toMatchObject({ dryRun: true, action: 'suspend', olderThanMs: 2 * 3_600_000, excludedBy: { visible: 1 } })
  expect(body.planId).toMatch(/^gc_/)
  expect(body.candidates.map((c) => c.paneId)).toEqual(['a', 'c'])
  expect(host.suspend).not.toHaveBeenCalled()
})

it('scope project resolves the calling pane, and bad input is rejected', async () => {
  const host = fakeHost(fleet())
  const r = await handlePruneRequest({ scope: 'project', olderThan: '1h' }, 'pty-lead', host)
  expect((r.body as { candidates: Array<{ paneId: string }> }).candidates.map((c) => c.paneId)).toEqual(['a'])
  expect((await handlePruneRequest({ scope: 'project' }, null, host)).status).toBe(400)
  expect((await handlePruneRequest({ scope: 'everything' }, null, host)).status).toBe(400)
  expect((await handlePruneRequest({ olderThan: 'soon' }, null, host)).status).toBe(400)
  expect((await handlePruneRequest({ action: 'delete' }, null, host)).status).toBe(400)
  expect((await handlePruneRequest({ dryRun: false }, null, host)).status).toBe(400)
  expect((await handlePruneRequest({ dryRun: false, planId: 'gc_x', paneIds: ['a'] }, null, host)).status).toBe(409)
})

it('a real run acts only on the listed panes of its plan', async () => {
  const host = fakeHost(fleet())
  const dry = (await handlePruneRequest({}, null, host)).body as { planId: string }
  const r = await handlePruneRequest({ dryRun: false, planId: dry.planId, paneIds: ['c'] }, null, host)
  expect(r.status).toBe(200)
  expect((r.body as { results: unknown[] }).results).toMatchObject([{ paneId: 'c', outcome: 'suspended' }])
  expect(host.suspend).toHaveBeenCalledTimes(1)
  expect(host.suspend).toHaveBeenCalledWith('pty-c', expect.objectContaining({ olderThanMs: expect.any(Number) }))
})

it('waiting-on lists every waiting pane or answers for one', async () => {
  const s = { ...fleet(), panes: [idle('lead'), idle('w', { state: 'working' as const })], interactions: [{ id: 'i', at: now - 0.5 * 3_600_000, updatedAt: now - 0.5 * 3_600_000, kind: 'delegation' as const, status: 'delivered' as const, source: { paneId: 'lead' }, target: { paneId: 'w', title: 'w' } }] }
  expect(await handleWaitingOnRequest(undefined, async () => s)).toMatchObject({ panes: [{ paneId: 'lead', state: 'waiting-on-others', label: 'Waiting on w' }] })
  expect(await handleWaitingOnRequest('w', async () => s)).toMatchObject({ paneId: 'w', state: null, on: [] })
})

it('prune suspend archives only through the archive policy: hard keeps refuse it (founder.139)', async () => {
  // No evidence gathered → refused, never archived blind.
  expect(liveGcHost.suspend('pty-lead')).toEqual({ ok: false, detail: expect.stringContaining('not gathered') })
  const prepared = await liveGcHost.prepareSuspend!('lead')
  // 558 r2: the suspend's re-check judges this pane alone, so its GC gather reads this pane alone (`gcOnly`).
  expect(archiveHost.gatherArchive).toHaveBeenCalledWith(archiveHost.liveArchiveDeps, new Set(['lead']), { gcOnly: true })
  for (const keep of [
    { code: 'monitor-or-loop', detail: 'live child process: tail -f deploy.log' },
    { code: 'monitor-or-loop', detail: 'ScheduleWakeup due 07:42 (in 12m)' },
    { code: 'keep-alive', detail: 'agent: watching the deploy' },
    { code: 'human-input', detail: 'someone typed since the agent last spoke' },
  ]) {
    archiveHost.checkAndArchiveNow.mockReturnValueOnce({ paneId: 'lead', outcome: 'skipped', detail: 'kept', keeps: [keep] })
    expect(liveGcHost.suspend('pty-lead', { prepared, olderThanMs: 2 * H })).toEqual({ ok: false, detail: `kept: ${keep.code} (${keep.detail})` })
  }
  expect(archiveHost.checkAndArchiveNow).toHaveBeenLastCalledWith({ gathered: true }, 'lead', 2 * H, 'policy', 'suspend')
  expect(liveGcHost.suspend('pty-lead', { prepared, olderThanMs: 2 * H })).toBe(true)
})

// ── treeIsDirty (fleet continuity s1) ──────────────────────────────────────

it('reads a working tree: clean, dirty, cached, and not-a-repo', async () => {
  const { treeIsDirty, clearDirtyCache, refreshDirtyCache } = await import('./agent-gc-host')
  const { execFileSync } = await import('child_process')
  const repo = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-dirty-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 'l@h')
  git('config', 'user.name', 'Leo')
  writeFileSync(join(repo, 'a.txt'), 'one')
  git('add', '-A')
  git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'base')

  clearDirtyCache()
  await refreshDirtyCache([repo])
  expect(treeIsDirty(repo)).toBe(false)

  // The cache answers within the sweep interval, so a mid-interval edit is not
  // seen — deliberate: the sweep runs every minute and several panes share a cwd.
  writeFileSync(join(repo, 'a.txt'), 'two')
  await refreshDirtyCache([repo])
  expect(treeIsDirty(repo)).toBe(false)
  clearDirtyCache()
  await refreshDirtyCache([repo])
  expect(treeIsDirty(repo)).toBe(true)

  // An untracked file is uncommitted work too.
  git('checkout', '--', 'a.txt')
  writeFileSync(join(repo, 'b.patch'), 'diff')
  clearDirtyCache()
  await refreshDirtyCache([repo])
  expect(treeIsDirty(repo)).toBe(true)

  // Not a repo is a clean answer, not a failure: no repo, no uncommitted work.
  clearDirtyCache()
  const noRepo = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-norepo-')))
  await refreshDirtyCache([noRepo])
  expect(treeIsDirty(noRepo)).toBe(false)
  // No cwd at all: nothing to be dirty.
  expect(treeIsDirty(undefined)).toBe(false)
  rmSync(repo, { recursive: true, force: true })
})

// 192: only the liveness sweep's own `exited` verdict, on a pane with no
// conversation, proves there is nothing to resume. Unknown never counts.
it('neverStarted: agent process gone and no conversation id, nothing else', async () => {
  const snap = await liveGcSnapshot()
  const bare = (sid: string, conversationId: string | null = null) => ({ ...snap.panes[0], sessionId: sid, conversationId })
  liveness.verdicts = { gone: { liveness: 'exited' }, booting: { liveness: 'unknown' }, up: { liveness: 'live' } }
  expect(snap.neverStarted?.(bare('gone'))).toBe(true)
  expect(snap.neverStarted?.(bare('booting'))).toBe(false)
  expect(snap.neverStarted?.(bare('up'))).toBe(false)
  expect(snap.neverStarted?.(bare('unseen'))).toBe(false)
  // 193: a claude id counts only when it is written somewhere.
  onDisk.add('conv-1')
  expect(snap.neverStarted?.(bare('gone', 'conv-1'))).toBe(false)
  expect(snap.neverStarted?.(bare('gone', 'conv-phantom'))).toBe(true)
  expect(snap.neverStarted?.({ ...bare('gone', 'conv-phantom'), kind: 'codex' })).toBe(false)
  expect(snap.neverStarted?.({ ...bare('gone'), archived: true })).toBe(false)
})


// 335 r2: the verifier's probe (probe335-gc), adopted: the GC snapshot lists an archived pane's output clock as its archive
// stamp, and the main-lead pick must not read it.
it('335 verifier: main lead uses activity rather than a later archive operation', async () => {
  const { tabStore } = await import('./tab-store')
  const { mainLeads } = await import('./pane-archive')
  const { ptyManager } = await import('./pty-manager')
  // B last worked 10 days ago, but was archived 25h ago. A last worked 26h ago,
  // and the user last touched A 27h ago versus B 10 days ago. A is the main lead.
  vi.mocked(ptyManager.listSessions).mockReturnValue([
    { id: 'pty-lead', lastAgentOutputAt: now - 26 * H, lastHumanInputAt: now - 27 * H, lastOutputAt: now - 26 * H },
  ] as never)
  vi.mocked(tabStore.listArchivedAgentPanes).mockReturnValue([
    { paneId: 'old', sessionId: 'pty-old', tabId: 't-old', kind: 'claude', displayName: 'Old', domainId: 'p1', group: 'Lead', claudeSessionId: 'conv-old', codexSessionId: null, archivedAt: now - 25 * H },
  ] as never)
  const gc = await liveGcSnapshot()
  expect(gc.panes.find(p => p.paneId === 'old')).toMatchObject({ archived: true, lastAgentOutputAt: now - 25 * H })
  const signals = new Map([
    ['lead', { role: 'Lead', lastInteractionAt: now - 27 * H }],
    ['old', { role: 'Lead', lastInteractionAt: now - 240 * H }],
  ])
  const correctedClock = { ...gc, panes: gc.panes.map(p => p.paneId === 'old' ? { ...p, lastAgentOutputAt: now - 240 * H, lastOutputAt: now - 240 * H } : p) }
  expect(mainLeads({ gc: correctedClock, signals, shells: [], archived: [] }).get('p1')).toBe('lead')
  expect(mainLeads({ gc, signals, shells: [], archived: [] }).get('p1')).toBe('lead')
})

it('334b a cached git result keeps its original evidence age when gathered into the synchronous cache', async () => {
  const { clearDirtyCache, refreshDirtyCache, treeIsDirty } = await import('./agent-gc-host')
  const { repoDirt } = await import('./pane-own-edits')
  clearDirtyCache()
  const path = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-dirt-age-')))
  const now = Date.now()
  await repoDirt(path, now - 54_000)
  await refreshDirtyCache([path])
  expect(treeIsDirty(path, now)).toBe(false)
  expect(treeIsDirty(path, now + 2_000), 'expired git evidence must keep the pane').toBe(true)
})

it('472 dry run applies the suspension keeps before recording its candidate plan', async () => {
  const host = { ...fakeHost(fleet()), previewSuspend: vi.fn(async () => new Map([
    ['a', [{ code: 'archive-keep' as const, detail: 'monitor-or-loop: CronCreate c1' }]],
  ])) }
  const r = await handlePruneRequest({}, null, host)
  expect(r.body).toMatchObject({ candidates: [{ paneId: 'c' }], excludedBy: { 'archive-keep': 1 }, summary: expect.stringContaining('Suspend 1 idle agent:') })
  expect(host.suspend).not.toHaveBeenCalled()
})

it('472 live preview reads the archive monitor rules without performing an archive', async () => {
  archiveHost.archiveSnapshotNow.mockReturnValue({ gc: fleet(), shells: [], archived: [], signals: new Map([
    ['a', { monitor: { active: true, evidence: ['CronCreate c1'] } }],
    ['c', { monitor: { active: false, evidence: [] } }],
  ]) })
  const result = await liveGcHost.previewSuspend!(['a', 'c'], 2 * H)
  expect(result.get('a')).toContainEqual({ code: 'archive-keep', detail: 'monitor-or-loop: CronCreate c1' })
  expect(result.get('c')).toEqual([])
  // 558 r2: the preview judges the named panes alone (`gcOnly`).
  expect(archiveHost.gatherArchive).toHaveBeenLastCalledWith({}, new Set(['a', 'c']), { gcOnly: true })
})

it('472 preview names the human-input keep the GC idle threshold does not see (516: typed in its tab 1 h ago)', async () => {
  const snap = fleet()
  snap.panes = [idle('a')]
  archiveHost.archiveSnapshotNow.mockReturnValue({ gc: snap, shells: [], archived: [], signals: new Map([
    ['a', { monitor: { active: false, evidence: [] }, lastTypedAt: now - H }],
  ]) })
  expect(selectPruneCandidates(snap, { action: 'suspend', olderThanMs: 2 * H }).candidates).toHaveLength(1)
  const keeps = await liveGcHost.previewSuspend!(['a'], 2 * H)
  expect(keeps.get('a')).toContainEqual({ code: 'archive-keep', detail: 'recent-human-input: you typed here 1h ago' })
})

it('X4 authoritative history read failure keeps every pane',async()=>{
 sqliteStore.on=true;sqliteStore.failReads=true;rmSync(historyFile);
 try{const s=await liveGcSnapshot();expect(s.interactionsUnavailable).toBe(true);const p=selectPruneCandidates({...s,isResumable:()=>true},{action:'close',olderThanMs:0});expect(p.candidates).toEqual([]);expect(p.excluded.every(e=>e.exclusions.some(x=>x.code==='interactions-unavailable'))).toBe(true)}finally{sqliteStore.on=false;sqliteStore.failReads=false}
});
it('X5 old open handoff beyond newest 200 remains a prune exclusion',async()=>{
 sqliteStore.on=true;rmSync(historyFile);
 try{stored=[item('old-open',now-60*H),...Array.from({length:259},(_,n)=>item('new'+n,now-H+n,{kind:'message'}))];const s=await liveGcSnapshot();const p=selectPruneCandidates({...s,isResumable:()=>true},{action:'close',olderThanMs:0});expect(p.excluded.find(e=>e.paneId==='w')?.exclusions.map(x=>x.code)).toContain('unanswered-handoff')}finally{sqliteStore.on=false}
});

it('653 · a suspend at critical memory offers idle panes on screen, says so, and each act re-reads memory', async () => {
  const CRIT = 'kernel memory pressure is critical'
  let critical: string | null = CRIT
  const snapshot = { ...fleet(), panes: [idle('b', { visible: true }), idle('a'), idle('c', { visible: true, projectId: 'p2' })] }
  const host = { ...fakeHost(snapshot), memoryCritical: vi.fn(() => critical), previewSuspend: vi.fn(async () => new Map()) }
  const dry = await handlePruneRequest({}, null, host)
  const body = dry.body as { planId: string; summary: string; memoryCritical?: { why: string; rule: string }; candidates: Array<{ paneId: string }>; excludedBy: Record<string, number> }
  // Off screen first, then on screen.
  expect(body.candidates.map((c) => c.paneId)).toEqual(['a', 'b', 'c'])
  expect(body.excludedBy).not.toHaveProperty('visible')
  expect(body.summary).toMatch(/^Critical memory: idle agents on screen may be suspended too/)
  expect(body.memoryCritical).toEqual({ why: CRIT, rule: expect.stringContaining('leads, panes with a pending card, working agents and panes typed in within the last 2 min are never suspended') })
  // The archive's keeps are read under the critical rule (leads, cards and 2-min keys hold there).
  expect(host.previewSuspend).toHaveBeenCalledWith(expect.arrayContaining(['a', 'b', 'c']), 2 * H, { memoryCritical: true })

  const run = await handlePruneRequest({ dryRun: false, planId: body.planId, paneIds: ['b'] }, null, host)
  expect((run.body as { results: unknown[] }).results).toMatchObject([{ paneId: 'b', outcome: 'suspended' }])
  expect(host.suspend).toHaveBeenLastCalledWith('pty-b', expect.objectContaining({ memoryCritical: CRIT }))
  // Memory recovered between the dry run and the act: the pane on screen is refused at the act.
  critical = null
  const late = await handlePruneRequest({ dryRun: false, planId: body.planId, paneIds: ['c'] }, null, host)
  expect((late.body as { results: unknown[] }).results).toMatchObject([{ paneId: 'c', outcome: 'skipped', exclusions: [expect.objectContaining({ code: 'visible' })] }])
  expect(host.suspend).toHaveBeenCalledTimes(1)
})

it('653 · close is never widened, and neither is a suspend outside critical memory', async () => {
  const host = { ...fakeHost(fleet()), memoryCritical: vi.fn(() => 'kernel memory pressure is critical') }
  const close = (await handlePruneRequest({ action: 'close' }, null, host)).body as { candidates: Array<{ paneId: string }>; excludedBy: Record<string, number>; memoryCritical?: unknown }
  expect(close.candidates.map((c) => c.paneId)).toEqual(['a', 'c'])
  expect(close.excludedBy).toMatchObject({ visible: 1 })
  expect(close.memoryCritical).toBeUndefined()
  const calm = { ...fakeHost(fleet()), memoryCritical: vi.fn(() => null) }
  const sus = (await handlePruneRequest({}, null, calm)).body as { excludedBy: Record<string, number>; summary: string }
  expect(sus.excludedBy).toMatchObject({ visible: 1 })
  expect(sus.summary).not.toMatch(/Critical memory/)
})

it('653 · the live suspend uses the archive\'s memory rules only when the act says memory is critical', async () => {
  archiveHost.checkAndArchiveNow.mockClear()
  const prepared = await liveGcHost.prepareSuspend!('lead')
  liveGcHost.suspend('pty-lead', { prepared, olderThanMs: 0, memoryCritical: 'kernel memory pressure is critical' })
  expect(archiveHost.checkAndArchiveNow).toHaveBeenLastCalledWith(expect.anything(), 'lead', 0, 'memory', 'suspend', { source: 'agent', why: 'agents.prune at critical memory: kernel memory pressure is critical' })
  liveGcHost.suspend('pty-lead', { prepared, olderThanMs: 0 })
  expect(archiveHost.checkAndArchiveNow).toHaveBeenLastCalledWith(expect.anything(), 'lead', 0, 'policy', 'suspend')
})

it('653 r2 (review) · at critical memory a prune acts off screen first, then on screen, the focused pane last, whatever order it was given', async () => {
  const snapshot = { ...fleet(), panes: [idle('a'), idle('b', { visible: true }), idle('c', { visible: true, projectId: 'p2' })] }
  const screen: Record<string, { visible: boolean; focused: boolean }> = { a: { visible: false, focused: false }, b: { visible: true, focused: true }, c: { visible: true, focused: false } }
  const host = { ...fakeHost(snapshot), memoryCritical: vi.fn(() => 'kernel memory pressure is critical'), screenOf: vi.fn((id: string) => screen[id]) }
  const dry = (await handlePruneRequest({}, null, host)).body as { planId: string }
  await handlePruneRequest({ dryRun: false, planId: dry.planId, paneIds: ['b', 'c', 'a'] }, null, host)
  expect((host.suspend.mock.calls as unknown as Array<[string]>).map((c) => c[0])).toEqual(['pty-a', 'pty-c', 'pty-b'])
  // Outside critical memory the caller's order stands (and the screen holds anyway).
  const calm = { ...fakeHost(fleet()), memoryCritical: vi.fn(() => null), screenOf: vi.fn((id: string) => screen[id]) }
  const dry2 = (await handlePruneRequest({}, null, calm)).body as { planId: string }
  await handlePruneRequest({ dryRun: false, planId: dry2.planId, paneIds: ['c', 'a'] }, null, calm)
  expect((calm.suspend.mock.calls as unknown as Array<[string]>).map((c) => c[0])).toEqual(['pty-c', 'pty-a'])
  expect(calm.screenOf).not.toHaveBeenCalled()
})

it('653 r2 · the live screenOf reads the renderer-reported screen and the focused pane', () => {
  expect(liveGcHost.screenOf!('lead')).toEqual({ visible: false, focused: false })
})
