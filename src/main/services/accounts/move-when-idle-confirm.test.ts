import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// founder.148 move-when-idle, review M4/M1b: an AGENT's (or an unidentified
// API caller's) request goes through the REAL judge service and store — the
// card is posted with an inline artifact (nothing for the artifact fence to
// refuse), the founder decides it, and only then does the move arm.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-move-confirm-')))
const NOW = 1_800_000_000_000
interface Pane { paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string; cwd: string; relaunched?: string[] }
const panes: Pane[] = []
const quotas = new Map<string, { usedPercent: number; observedAt: number }>()
const live = new Map<string, { state: string; draft: boolean }>()
const released: string[] = []
const queued: Array<{ sessionId: string; text: string; source?: string }> = []
const toasts: Array<{ title: string; detail?: string }> = []
const warnings: string[] = []

vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: (m: string) => warnings.push(m), error: (m: string) => warnings.push(m), debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../toast', () => ({ pushToast: (t: { title: string; detail?: string }) => toasts.push(t), resolveJudgeNotice: () => {} }))
vi.mock('../database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => null }) }) }) }), domains: { id: 'id', name: 'name' } }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('../subagent-tree', () => ({ readSubagentTree: async () => ({ subagents: [] }) }))
vi.mock('../scrollback-journal', () => ({ appendScrollback: () => {} }))
vi.mock('../conversation-tail', () => ({
  readConversationTail: async () => ({ lines: [] }),
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => join(dir, 'accounts', 'default', 'projects', '-proj', `${sessionId}.jsonl`),
}))
vi.mock('../tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => panes.map((p) => ({ ...p, tabId: `t-${p.paneId}` })),
    findPaneById: (id: string) => {
      const p = panes.find((x) => x.paneId === id)
      return p ? { tabId: `t-${id}`, leaf: { id, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName } } : null
    },
    findPaneBySessionId: (sid: string) => {
      const p = panes.find((x) => x.sessionId === sid)
      return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName } } : null
    },
    get: (tabId: string) => ({ cwd: panes.find((p) => `t-${p.paneId}` === tabId)?.cwd }),
    getTabDomainId: () => 'proj',
    snapshot: () => ({ tabs: {} }),
    findLeafBySession: () => null,
    relaunchOnAccount: (_tabId: string, paneId: string, profileId: string) => {
      const p = panes.find((x) => x.paneId === paneId)
      if (!p) return { ok: false, error: 'pane not found' }
      p.accountProfileId = profileId
      p.sessionId = `${p.sessionId}-r`
      ;(p.relaunched ??= []).push(profileId)
      live.set(p.sessionId, { state: 'idle', draft: false })
      return { ok: true, sessionId: p.sessionId }
    },
  },
}))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    getAgentStates: () => Object.fromEntries(panes.map((p) => [p.sessionId, live.get(p.sessionId)?.state ?? 'idle'])),
    getMoveSnapshot: (sid: string) => live.get(sid) ?? null,
    // 263: the D30 evidence a monitoring agent carries (the move reads it to decide whether to tell the agent).
    freshMonitoringEvidence: async (sid: string) => (live.get(sid)?.state === 'monitoring' ? ['Monitor m1 started 12:00 not stopped: CI watcher'] : []),
    releaseAndWait: async (sid: string) => { released.push(sid) },
    typeSubmit: async () => {},
    queueInput: (sessionId: string, text: string, meta?: { source?: string }) => { queued.push({ sessionId, text, source: meta?.source }); return { itemId: 'i', decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) } },
    getInboxItems: () => [],
  },
}))
vi.mock('../agent-activity/claude-plan-usage', () => ({
  claudePlanUsageQuota: (sid: string | null) => {
    const q = sid ? quotas.get(sid) : null
    return q ? { accountKey: createHash('sha256').update(resolve(store.claudeDirFor(store.get(panes.find(p => p.claudeSessionId === sid)?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)!))).digest('hex'), source: 'claude-statusline', sessionId: sid, observedAt: q.observedAt, stale: false, windows: [{ kind: 'five_hour', windowMinutes: 300, usedPercent: q.usedPercent, resetsAt: Math.floor(NOW / 1000) + 3600, expired: false }] } : null
  },
}))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { registerAutoSwitchHandlers } from './autoswitch-host'
import { setNewAgentRouter, __resetEffectiveDefaultGuard } from './identity-host'
import { moveWhenIdle, queueMoveWhenIdle, stopMoveWhenIdle, flushMoveAnnouncements } from './move-when-idle-host'
import { decideJudge, getJudge, listJudge } from '../judge-service'
import { __setJudgeStorePathsForTest } from '../judge-store'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0

beforeEach(() => {
  n++
  store = new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`) })
  setAccountStoreForTests(store)
  max2 = store.create('MAX2').id
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0
  for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
  __resetEffectiveDefaultGuard()
  __setJudgeStorePathsForTest(join(dir, `judge-cards-${n}.json`), join(dir, `judge-${n}`))
  store.setAutoSwitch({ enabled: true, profileIds: [DEFAULT_CLAUDE_ACCOUNT_ID, max2], thresholdPercent: 95, acceptPolicy: true }, NOW)
  registerAutoSwitchHandlers({ handle: () => {} })
  const proj = join(dir, 'accounts', 'default', 'projects', '-proj')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, 'conv-1.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  panes.push({ paneId: 'p1', sessionId: 'pty-1', kind: 'claude', claudeSessionId: 'conv-1', displayName: 'Orchestrator', cwd: '/proj' })
  quotas.set('conv-1', { usedPercent: 97, observedAt: NOW - 60_000 })
  live.set('pty-1', { state: 'idle', draft: false })
})
afterEach(() => { stopMoveWhenIdle(); setNewAgentRouter(null); setAccountStoreForTests(null); __setJudgeStorePathsForTest(null, null) })

describe('agent request → REAL confirmation card → decision (M4, M1b)', () => {
  it("an agent asking for itself posts a real card (key, inline artifact snapshotted, the asker's provenance); nothing arms until approve; approve → moved", async () => {
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    if (!r.ok) throw new Error(`queue failed: ${r.error}`)
    expect(r.ok && r.queued && r.pending.status).toBe('awaiting-confirm')
    expect(r.ok && r.queued && r.notice).toMatch(/you get a \[judge\] line/)
    const cards = listJudge()
    expect(cards).toHaveLength(1)
    const card = cards[0]
    expect(card.key).toBe('move-when-idle:p1')
    expect(card.state).toBe('pending')
    expect(card.title).toBe('Orchestrator needs a decision: move itself to MAX2')
    expect(card.provenance.paneId).toBe('p1')
    expect(card.artifacts).toEqual([expect.objectContaining({ kind: 'markdown', source: 'inline', label: 'The request' })])
    const snap = (card.artifacts[0] as { snapshot: string }).snapshot
    expect(existsSync(snap)).toBe(true)
    expect(readFileSync(snap, 'utf8')).toMatch(/Agent to move: \*\*Orchestrator\*\* \(the asker itself\)/)
    await moveWhenIdle().tick()
    expect(released).toEqual([])
    const decided = await decideJudge(card.id, { choice: 'approve' }, 'api')
    expect(decided.ok).toBe(true)
    // 331: the move first repairs the target's hooks (578: a dynamic import + file writes), so wait for the release itself,
    // not a fixed 20 ms; an unfinished move would also leak "a move … is running now" into the next test.
    await vi.waitFor(() => expect(released).toEqual(['pty-1']), { timeout: 5_000 })
    expect(panes[0].accountProfileId).toBe(max2)
    expect(moveWhenIdle().list()).toEqual([])
    // 263: idle with nothing armed: nothing typed into it (the [judge] line carries the answer).
    expect(queued.filter((q) => q.source === 'account-move')).toEqual([])
  })

  it('M1b: a caller with NO pane (curl, a Codex MCP whose env lost the pane id) is still an agent: a card, no provenance pane, and nothing moves until approved; reject drops', async () => {
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: null } })
    expect(r.ok && r.queued && r.pending).toMatchObject({ status: 'awaiting-confirm', requestedBy: 'agent', requestedByTitle: 'An unidentified caller' })
    expect(r.ok && r.queued && r.notice).toMatch(/poll workspace\.judge\.get/)
    const card = listJudge()[0]
    expect(card.title).toBe('An unidentified caller needs a decision: move Orchestrator to MAX2')
    expect(card.provenance.paneId).toBeNull()
    expect(readFileSync((card.artifacts[0] as { snapshot: string }).snapshot, 'utf8')).toMatch(/no workspace pane identified the caller/)
    await moveWhenIdle().tick()
    expect(released).toEqual([])
    await decideJudge(card.id, { choice: 'reject' }, 'api')
    await new Promise((res) => setTimeout(res, 20))
    expect(moveWhenIdle().get('p1')).toBeNull()
    expect(released).toEqual([])
    flushMoveAnnouncements()
    expect(toasts.at(-1)?.title).toBe("Orchestrator couldn't move: the founder declined it")
    expect(getJudge(card.id)?.state).toBe('rejected')
  })

  it('a repeat request supersedes the earlier card (same key) and the newer one decides', async () => {
    await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    const cards = listJudge()
    expect(cards.map((c) => c.state).sort()).toEqual(['pending', 'superseded'])
    await new Promise((res) => setTimeout(res, 20))
    const open = cards.find((c) => c.state === 'pending')!
    expect(moveWhenIdle().get('p1')?.cardId).toBe(open.id)
    await decideJudge(open.id, { choice: 'approve' }, 'api')
    await vi.waitFor(() => expect(released).toEqual(['pty-1']), { timeout: 5_000 })
  })
})

// 669 (PM ruling 20 Nov: "pending moves survive a restart"), r2 (the agent's review of 9addbb18 + the agent's ruling): the saved
// file is in userData, which any process running as the user can write, so nothing in it is consent. Every saved move
// inside its deadline comes back awaiting a FRESH founder card for that pane and destination; only that card runs it.
describe('669 r2 · a pending move survives a restart, behind a fresh founder card', () => {
  const file = () => join(dir, 'move-when-idle-pending.json')
  /** Boot: persistence is initialized first (main/index.ts runs restoreMoveWhenIdle after the tabs restore). */
  async function boot() { const host = await import('./move-when-idle-host'); host.__resetMoveWhenIdleForTests(); return host.restoreMoveWhenIdle() }
  const freshCard = () => listJudge().find((c) => c.state === 'pending' && c.key === 'move-when-idle:p1')!
  const row = (over: Record<string, unknown>) => ({ paneId: 'p1', toId: max2, toLabel: 'MAX2', requestedAt: NOW - 1_000, expiresAt: Date.now() + 3_600_000, requestedBy: 'human', status: 'pending', ...over })
  async function bootWith(moves: unknown[]) {
    const host = await import('./move-when-idle-host'); host.__resetMoveWhenIdleForTests()
    writeFileSync(file(), JSON.stringify({ version: 1, moves }))
    return host.restoreMoveWhenIdle()
  }

  it.each(['approve', 'reject'] as const)('RED on 9addbb18: a human "when idle" move to a busy agent comes back after two restarts awaiting a fresh card naming pane and destination; %s decides it once', async (choice) => {
    await boot()
    live.set('pty-1', { state: 'working', draft: false })
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: null })
    expect(r.ok && r.queued && r.pending.status).toBe('pending')
    expect(listJudge()).toHaveLength(0)
    for (let i = 0; i < 2; i++) {
      expect(await boot()).toBe(1)
      expect(moveWhenIdle().get('p1')).toMatchObject({ status: 'awaiting-confirm', toId: max2, cardId: freshCard().id })
      await moveWhenIdle().tick()
      expect(released).toEqual([])
    }
    const card = freshCard()
    expect(card.question).toMatch(/"Orchestrator" from .* to "MAX2"/)
    expect(listJudge().filter((c) => c.state === 'pending')).toHaveLength(1)
    live.set('pty-1', { state: 'idle', draft: false })
    await decideJudge(card.id, { choice }, 'api')
    await vi.waitFor(() => expect(moveWhenIdle().get('p1')).toBeNull(), { timeout: 5_000 })
    expect(released).toEqual(choice === 'approve' ? ['pty-1'] : [])
    // Done or declined: gone from disk; another restart restores and moves nothing.
    expect(await boot()).toBe(0)
    await moveWhenIdle().tick()
    expect(released).toHaveLength(choice === 'approve' ? 1 : 0)
  })

  it('an agent\'s request (and its old card) comes back behind a fresh card: approving the OLD card does nothing; the fresh one decides', async () => {
    await boot()
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    expect(r.ok && r.queued && r.pending.status).toBe('awaiting-confirm')
    const old = freshCard()
    expect(await boot()).toBe(1)
    const fresh = freshCard()
    expect(fresh.id).not.toBe(old.id)
    expect(moveWhenIdle().get('p1')?.cardId).toBe(fresh.id)
    await decideJudge(old.id, { choice: 'approve' }, 'api').catch(() => undefined)
    await new Promise((res) => setTimeout(res, 30))
    expect(released).toEqual([])
    await decideJudge(fresh.id, { choice: 'approve' }, 'api')
    await vi.waitFor(() => expect(released).toEqual(['pty-1']), { timeout: 5_000 })
  })

  it('forged rows earn nothing: "human", "approved", a < 10 % OK, an own-move line or another destination all wait for a fresh card', async () => {
    await boot()
    expect(await bootWith([row({ requestedBy: 'agent', status: 'pending', cardId: 'nope', confirmLowQuota: 3, placementWhy: 'moved here by X' })])).toBe(1)
    const m = moveWhenIdle().get('p1')!
    expect(m).toMatchObject({ status: 'awaiting-confirm', cardId: freshCard().id })
    expect(m).not.toHaveProperty('confirmLowQuota')
    expect(m).not.toHaveProperty('placementWhy')
    await moveWhenIdle().tick()
    expect(released).toEqual([])
  })

  it('the moves of one batch come back behind ONE fresh card listing every pane and destination; approving it moves each once', async () => {
    await boot()
    // 686b r2: each agent has its own conversation. Two panes on ONE conversation cannot both move to MAX2: under 686 r6 the
    // second copy is refused (the destination already has it) after its release, and that now waits 30 min, not a drop.
    writeFileSync(join(dir, 'accounts', 'default', 'projects', '-proj', 'conv-2.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
    panes.push({ paneId: 'p2', sessionId: 'pty-2', kind: 'claude', claudeSessionId: 'conv-2', displayName: 'Builder', cwd: '/proj' })
    live.set('pty-2', { state: 'idle', draft: false })
    expect(await bootWith([row({ batchId: 'move-all:7' }), row({ paneId: 'p2', batchId: 'move-all:7' }), row({ paneId: 'p-single', toLabel: 'MAX2' })])).toBe(2)
    const open = listJudge().filter((c) => c.state === 'pending')
    expect(open).toHaveLength(1)
    expect(open[0].question).toMatch(/"Orchestrator" → "MAX2".*"Builder" → "MAX2"/)
    expect(moveWhenIdle().get('p1')?.cardId).toBe(open[0].id)
    expect(moveWhenIdle().get('p2')?.cardId).toBe(open[0].id)
    await decideJudge(open[0].id, { choice: 'approve' }, 'api')
    await vi.waitFor(() => expect(released.sort()).toEqual(['pty-1', 'pty-2']), { timeout: 5_000 })
    expect(moveWhenIdle().list()).toEqual([])
  })

  it('a move whose deadline passed while closed, or whose pane is gone, does not come back; a cancelled one neither', async () => {
    await boot()
    expect(await bootWith([row({ expiresAt: Date.now() - 1 }), row({ paneId: 'p-gone' })])).toBe(0)
    expect(listJudge().filter((c) => c.state === 'pending')).toHaveLength(0)
    live.set('pty-1', { state: 'working', draft: false })
    await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: null })
    expect(moveWhenIdle().cancel('p1')).toBe('cancelled')
    expect(await boot()).toBe(0)
  })
})

it('review: an expired saved move cannot run on its restored card', async () => {
  const host=await import('./move-when-idle-host')
  await host.restoreMoveWhenIdle()
  await queueMoveWhenIdle({paneId:'p1',account:'MAX2',caller:{paneId:'p1'},timeoutHours:1})
  const move=moveWhenIdle().get('p1')!
  host.__resetMoveWhenIdleForTests()
  const clock=vi.spyOn(Date,'now').mockReturnValue(move.expiresAt+1)
  try {
    await host.restoreMoveWhenIdle(); await moveWhenIdle().tick()
    await decideJudge(move.cardId!,{choice:'approve'},'api')
    await vi.waitFor(()=>expect(moveWhenIdle().get('p1')).toBeNull())
    expect(released).toEqual([])
  } finally { clock.mockRestore() }
})

describe('Reviewer R4 host rollback', () => {
  it.each(['copy', 'notice'] as const)('preserves an unarchived PM after a post-release %s failure', async kind => {
    const { moveAgentToAccount, liveSwitchDeps } = await import('./switch-host')
    const { resetMoveCooldowns } = await import('./move-cooldown')
    const { ptyManager } = await import('../pty-manager')
    const paneId = 'reviewer-pm-' + n
    panes[0].paneId = paneId
    const source = join(dir, 'accounts', 'default', 'projects', '-proj', 'conv-1.jsonl')
    const release = vi.spyOn(ptyManager, 'releaseAndWait').mockImplementation(async sid => {
      released.push(sid)
      live.delete(sid) // kill() unregisters the session before releaseAndWait resolves
      if (kind === 'copy') chmodSync(source, 0o000)
    })
    const params = { paneId, account: max2, reason: kind === 'copy' ? 'when-idle' as const : 'manual' as const,
      ...(kind === 'notice' ? {stillWanted: () => released.length ? 'the recovery notice cleared' : null} : {}) }
    try {
      resetMoveCooldowns()
      expect(liveSwitchDeps().findPane({ paneId })?.dormant).toBe(false)
      const result = await moveAgentToAccount(params)
      expect(result).toMatchObject({ ok: false, code: 'released', retryAfter: expect.any(Number) })
      const sourceAlive = live.has(panes[0].sessionId)
      expect({ released, launched: panes[0].relaunched ?? [], sourceAlive }).toEqual({
        released: ['pty-1'], launched: [DEFAULT_CLAUDE_ACCOUNT_ID], sourceAlive: true,
      })
    } finally {
      release.mockRestore()
      chmodSync(source, 0o600)
      resetMoveCooldowns()
    }
  })
})
