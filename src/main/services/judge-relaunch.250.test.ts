import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJudgeCard, getJudgeCard, __setJudgeStorePathsForTest } from './judge-store'
const h = vi.hoisted(() => ({ dir: '', pane: 'live', onPaneGone: null as null | ((why: 'pane-archived') => void), onPromptGone: null as null | (() => void), hydrated: true, unreadable: false, gone: false, resolved: vi.fn(), queue: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('./toast', () => ({ resolveJudgeNotice: h.resolved, pushToast: vi.fn() }))
vi.mock('./surface-service', () => ({ syncJudgeSurface: vi.fn() }))
vi.mock('./pty-manager', () => ({ ptyManager: { restoredApprovalPromptGone: () => h.gone, queueInput: h.queue } }))
vi.mock('./tab-store', () => ({ tabStore: { setPromptGoneListener: (fn: typeof h.onPromptGone) => { h.onPromptGone = fn }, setPaneGoneListener: (fn: typeof h.onPaneGone) => { h.onPaneGone = fn }, isHydrated: () => h.hydrated, findPaneById: () => h.unreadable ? (() => { throw new Error('unreadable') })() : h.pane === 'closed' ? null : ({ leaf: { sessionId: 'new-pty', archived: h.pane === 'archived' ? { at: Date.now() } : undefined } }), listActiveAgentPanes: () => [] } }))
import { runToastAction } from './toast-actions'
import { decideJudge, getJudge, listJudge, startJudgeService, stopJudgeService, withdrawPromptCard } from './judge-service'
beforeEach(() => {
  vi.useFakeTimers(); h.pane = 'live'; h.hydrated = true; h.unreadable = false; h.gone = false; h.resolved.mockClear(); h.queue.mockClear()
  h.dir = mkdtempSync(join(tmpdir(), 'hw-250-judge-'))
  __setJudgeStorePathsForTest(join(h.dir, 'cards.json'), join(h.dir, 'artifacts'))
})
afterEach(() => { stopJudgeService(); __setJudgeStorePathsForTest(null, null); rmSync(h.dir, { recursive: true, force: true }); vi.useRealTimers() })
function card(channel: boolean, old = true, expiresAt: string | null = null) {
  return createJudgeCard(() => h.dir, {
    title: 'Allow Martin B. to run curl?', question: 'Allow curl?', artifacts: [],
    choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true,
    key: `approval:${channel}:${old}`, supersedes: null, expiresAt,
    provenance: { paneId: 'p', sessionId: 'old-pty', tabId: 't', agentName: 'Martin B.', provider: 'claude', group: null, projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: h.dir, git: null },
    scope: { roots: [h.dir], home: h.dir, userData: h.dir }, now: new Date(Date.now() + (old ? -60_000 : 60_000)).toISOString(),
    ...(channel ? { answerChannel: 'permission-hook' as const } : {}),
  }).card
}
it('restored approval waits for live evidence, then retires an interrupted prompt without approving or typing', async () => {
  const c = card(true)
  startJudgeService()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(getJudgeCard(() => h.dir, c.id)?.state).toBe('pending')
  h.gone = true // resumed Claude: Interrupted · What should Claude do instead? then empty composer
  await vi.advanceTimersByTimeAsync(15_000)
  const ended = getJudgeCard(() => h.dir, c.id)!
  expect(ended.state).toBe('expired')
  expect(ended.decision).toBeNull()
  expect(JSON.stringify(ended.audit)).toContain('interrupted by the relaunch')
  expect(h.resolved).toHaveBeenCalled()
  expect(h.queue).not.toHaveBeenCalled()
})
it('keeps a live permission, a new approval and a normal judge decision', async () => {
  const old = card(true), fresh = card(true, false), ordinary = card(false)
  startJudgeService(); await vi.advanceTimersByTimeAsync(15_000)
  expect(getJudgeCard(() => h.dir, old.id)?.state).toBe('pending')
  h.gone = true; await vi.advanceTimersByTimeAsync(15_000)
  expect(getJudgeCard(() => h.dir, fresh.id)?.state).toBe('pending')
  expect(getJudgeCard(() => h.dir, ordinary.id)?.state).toBe('pending')
})

it.each(['closed', 'archived'])('713 recovery: before its deadline a restored permission with a %s pane has no choices', async pane => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = pane
  startJudgeService()
  await vi.advanceTimersByTimeAsync(15_000)
  const [row] = listJudge({ state: ['pending'] })
  expect(row.id).toBe(c.id)
  expect([Boolean(row.orphaned), row.choices.approve, row.expiresAt]).toEqual([true, false, null])
})

it('713 recovery: a stale viewer decision with a closed pane is refused at the service boundary', async () => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = 'closed'
  // A text reply cannot authorize any tool. This tests only a temp store.
  const decision = await decideJudge(c.id, { choice: 'answer', comment: 'I will revisit this' }, 'viewer')
  expect([decision.ok, getJudgeCard(() => h.dir, c.id)?.state]).toEqual([false, 'pending'])
})

it('713 recovery: reopening a pane before deadline cannot withdraw its old founder record', async () => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = 'closed'
  startJudgeService()
  await vi.advanceTimersByTimeAsync(15_000)
  h.pane = 'live'
  h.gone = true
  await vi.advanceTimersByTimeAsync(15_000)
  expect([getJudge(c.id)?.state, Boolean(getJudge(c.id)?.orphaned)]).toEqual(['pending', true])
})

it('713 control: when already due, the gone card survives listing until the founder clicks Dismiss', async () => {
  const c = card(true, true, new Date(Date.now() - 1).toISOString())
  h.pane = 'closed'
  expect(listJudge({ state: ['pending'] })[0].orphaned).toBeTruthy()
  await runToastAction('judge-dismiss-gone:' + c.id, 'judge:' + c.id)
  await Promise.resolve()
  expect(getJudgeCard(() => h.dir, c.id)?.state).toBe('expired')
})

it.each(['not hydrated yet', 'unreadable'])('713: a tab store that is %s never counts as a closed pane', async (how) => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = 'closed'
  if (how === 'unreadable') h.unreadable = true
  else h.hydrated = false
  startJudgeService()
  await vi.advanceTimersByTimeAsync(15_000)
  expect([getJudge(c.id)?.state, Boolean(getJudge(c.id)?.orphaned), getJudge(c.id)?.choices.approve]).toEqual(['pending', false, true])
})

it('713: recovery orphans at once, before the first tick', () => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = 'archived'
  startJudgeService()
  expect(Boolean(getJudgeCard(() => h.dir, c.id)?.orphaned)).toBe(true)
})

it('713: an approval episode that ends after the pane is back cannot withdraw the orphaned record; a live card it still can', () => {
  const gone = card(true, true, new Date(Date.now() + 300_000).toISOString())
  h.pane = 'closed'
  listJudge({ state: ['pending'] })
  h.pane = 'live'
  withdrawPromptCard(gone.id, 'answered in the pane')
  expect(getJudgeCard(() => h.dir, gone.id)?.state).toBe('pending')
  const live = card(true, false, new Date(Date.now() + 300_000).toISOString())
  withdrawPromptCard(live.id, 'answered in the pane')
  expect(getJudgeCard(() => h.dir, live.id)?.state).toBe('expired')
})

it.each(['hydrating', 'lookup throws'])('review 713 R3: a due card survives %s until its missing pane is confirmed', (mode) => {
  const c = card(true, true, new Date(Date.now() - 1).toISOString())
  h.pane = 'closed'
  if (mode === 'hydrating') h.hydrated = false
  else h.unreadable = true
  startJudgeService()
  listJudge({ state: ['pending'] })
  h.hydrated = true
  h.unreadable = false
  const reread = getJudge(c.id)
  expect([reread?.state, Boolean(reread?.orphaned)]).toEqual(['pending', true])
})

it('review 713 R3: deadline on a confirmed live pane still ends the card', () => {
  const c = card(true, true, new Date(Date.now() - 1).toISOString())
  expect(getJudge(c.id)?.state).toBe('expired')
})

it('review 713 R3: archive event then immediate wake keeps the old permission card', async () => {
  const { startArchivedAsks, stopArchivedAsks } = await import('./archived-asks-host')
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  startJudgeService()
  startArchivedAsks()
  try {
    h.pane = 'archived'
    expect(h.onPaneGone).toBeTypeOf('function')
    h.onPaneGone!('pane-archived')
    await vi.advanceTimersByTimeAsync(100)
    h.pane = 'live'
    h.gone = true // new pane has an empty composer
    await vi.advanceTimersByTimeAsync(15_000)
    const current = getJudge(c.id)
    expect([current?.state, Boolean(current?.orphaned)]).toEqual(['pending', true])
  } finally {
    stopArchivedAsks()
  }
})

it('713 r4: the judge service catches the event itself, before the deferred archived-asks host has started', async () => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  startJudgeService()
  h.pane = 'archived'
  h.onPromptGone!()
  h.pane = 'live'
  h.gone = true
  await vi.advanceTimersByTimeAsync(15_000)
  expect([getJudge(c.id)?.state, Boolean(getJudge(c.id)?.orphaned)]).toEqual(['pending', true])
})

it.each(['hydrating', 'lookup throws'])('713 r4: while %s nothing settles the card; a live pane\'s ended prompt is retried on a tick', async (mode) => {
  const c = card(true, true, new Date(Date.now() + 300_000).toISOString())
  startJudgeService()
  if (mode === 'hydrating') h.hydrated = false
  else h.unreadable = true
  h.gone = true
  withdrawPromptCard(c.id, 'answered in the pane')
  expect(await decideJudge(c.id, { choice: 'approve' }, 'viewer')).toMatchObject({ ok: false, status: 409 })
  await vi.advanceTimersByTimeAsync(600_000) // past its deadline
  expect(getJudgeCard(() => h.dir, c.id)?.state).toBe('pending')
  h.hydrated = true
  h.unreadable = false
  await vi.advanceTimersByTimeAsync(15_000)
  expect([getJudge(c.id)?.state, Boolean(getJudge(c.id)?.orphaned)]).toEqual(['expired', false])
})
