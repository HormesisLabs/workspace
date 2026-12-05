import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// 263 (founder, 30 Sep: "move multiple agents from one Claude account to
// another → a spam of notifications"). The REAL move path (accounts-ipc
// "Move all" → move-when-idle-host → switch-host → switch) with the live deps
// mocked at the process edge. Measures what the human and the agents receive:
// toasts, and PTY input typed into moved agents.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-move-quiet-')))
const NOW = 1_800_000_000_000
interface Pane { paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string; cwd: string; archived?: boolean; relaunched?: string[] }
const panes: Pane[] = []
const quotas = new Map<string, { usedPercent: number; observedAt: number }>()
const live = new Map<string, { state: string; draft: boolean; suspended?: boolean }>()
const released: string[] = []
const queued: Array<{ sessionId: string; text: string; source?: string }> = []
const toasts: Array<{ title: string; detail?: string; ttlMs?: number; updateOnly?: boolean; attentionKey?: string; agentNotice?: { humanRequest?: unknown; incidentId?: string }; actions?: Array<{ label: string; action: string }> }> = []
const resolved: string[] = []
const warnings: string[] = []
let useRealTranscriptResolver = false
const armedBySession = new Map<string, string[]>()

vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: (m: string) => warnings.push(m), error: (m: string) => warnings.push(m), debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../toast', () => ({ pushToast: (t: (typeof toasts)[number]) => toasts.push(t), resolveMoveDroppedNotice: (paneId: string, toId: string) => resolved.push(`${paneId}->${toId}`), resolveMoveDroppedBatchNotice: (toId: string) => resolved.push(`batch->${toId}`) }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('../subagent-tree', () => ({ readSubagentTree: vi.fn(async () => ({ subagents: [] })) }))
vi.mock('../scrollback-journal', () => ({ appendScrollback: () => {} }))
vi.mock('../conversation-tail', () => ({
  readConversationTail: async () => ({ lines: [] }),
  // Like the real one: the newest copy on disk, or null when the conversation is nowhere.
  resolveConversationPath: async (input: { sessionId: string; cwd?: string; restore?: boolean }) => {
    if (useRealTranscriptResolver) { const real = await vi.importActual<typeof import('../conversation-tail')>('../conversation-tail'); return real.resolveConversationPath(input) }
    const { sessionId } = input; const p = join(dir, 'accounts', 'default', 'projects', '-proj', `${sessionId}.jsonl`); return existsSync(p) ? p : null },
}))
vi.mock('../tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => panes.map((p) => ({ ...p, tabId: `t-${p.paneId}` })),
    findPaneById: (id: string) => {
      const p = panes.find((x) => x.paneId === id)
      return p ? { tabId: `t-${id}`, leaf: { id, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, archived: p.archived, title: p.displayName } } : null
    },
    findPaneBySessionId: (sid: string) => {
      const p = panes.find((x) => x.sessionId === sid)
      return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName } } : null
    },
    get: (tabId: string) => ({ cwd: panes.find((p) => `t-${p.paneId}` === tabId)?.cwd }),
    getTabDomainId: () => 'proj',
    relaunchOnAccount: (_tabId: string, paneId: string, profileId: string, opts: { dormant: boolean }) => {
      const p = panes.find((x) => x.paneId === paneId)
      if (!p) return { ok: false, error: 'pane not found' }
      p.accountProfileId = profileId
      if (opts.dormant) return { ok: true }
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
    // D30 evidence the tracker holds for a monitoring pane (263 reads it at the move boundary).
    freshMonitoringEvidence: async (sid: string) => armedBySession.get(sid) ?? [],
    releaseAndWait: async (sid: string) => { released.push(sid) },
    typeSubmit: async () => {},
    queueInput: (sessionId: string, text: string, meta?: { source?: string }) => { queued.push({ sessionId, text, source: meta?.source }); return { itemId: 'i', decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) } },
    getInboxItems: () => [],
    // Every agent here has taken turns: a missing transcript is a LOST
    // conversation, not a never-started pane (193).
    agentTurnSeenAt: () => 1,
  },
}))
vi.mock('../agent-activity/claude-plan-usage', () => ({
  claudePlanUsageQuota: (sid: string | null) => {
    const q = sid ? quotas.get(sid) : null
    return q ? { accountKey: createHash('sha256').update(resolve(store.claudeDirFor(store.get(panes.find(p => p.claudeSessionId === sid)?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)!))).digest('hex'), source: 'claude-statusline', sessionId: sid, observedAt: q.observedAt, stale: false, windows: [{ kind: 'five_hour', windowMinutes: 300, usedPercent: q.usedPercent, resetsAt: Math.floor(NOW / 1000) + 3600, expired: false }] } : null
  },
}))
// The confirmation card (judge pattern): posted cards and a way to decide them.
const cards: Array<{ id: string; raw: { title: string; question: string; key?: string; choices: unknown; artifacts: Array<{ kind: string; path: string }> }; caller: { paneId: string | null }; decide: (state: string) => void; state: string }> = []
vi.mock('../judge-service', () => ({
  postJudgeCard: async (raw: never, caller: { paneId: string | null }) => {
    const id = `card-${cards.length + 1}`
    // A repeat with the same key supersedes the earlier card, as the judge store does.
    for (const c of cards) if (c.raw.key && c.raw.key === (raw as { key?: string }).key && c.state === 'pending') { c.state = 'superseded'; c.decide('superseded') }
    let decide!: (s: string) => void
    const decided = new Promise<string>((r) => { decide = r })
    const card = { id, raw: raw as never, caller, decide: (st: string) => { card.state = st; decide(st) }, state: 'pending', decided }
    cards.push(card as never)
    return { ok: true, card: { id }, superseded: [] }
  },
  awaitJudge: async (id: string) => { const c = cards.find((x) => x.id === id) as unknown as { decided: Promise<string> }; return { state: await c.decided } },
}))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { registerAccountsHandlers } from './accounts-ipc'
import { moveAgentToAccount } from './switch-host'
import { moveWhenIdle, queueMoveWhenIdle, stopMoveWhenIdle } from './move-when-idle-host'
import { ACCOUNTS_IPC, DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0
const handlers = new Map<string, (e: unknown, input: unknown) => unknown>()
/** Longer than any grouping window: whatever is announced has been by then. */
const settle = () => new Promise((r) => setTimeout(r, 2_300))

function addAgent(i: number, state: string): void {
  const proj = join(dir, 'accounts', 'default', 'projects', '-proj')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, `conv-${i}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  panes.push({ paneId: `p${i}`, sessionId: `pty-${i}`, kind: 'claude', claudeSessionId: `conv-${i}`, displayName: `Agent ${i}`, cwd: '/proj' })
  live.set(`pty-${i}`, { state, draft: false })
}

beforeEach(() => {
  n++
  useRealTranscriptResolver = false
  store = new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`) })
  setAccountStoreForTests(store)
  max2 = store.create('MAX2').id
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0; cards.length = 0; armedBySession.clear()
  for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
  handlers.clear()
  registerAccountsHandlers({ handle: (ch: string, fn: (e: unknown, input: unknown) => unknown) => { handlers.set(ch, fn) } } as never)
})
afterEach(() => { stopMoveWhenIdle(); setAccountStoreForTests(null) })

describe('263: moving agents between accounts is quiet', () => {
  it('"Move all" of 10 idle agents: every agent moves, ONE grouped toast, and nothing is typed into any of them', async () => {
    for (let i = 1; i <= 10; i++) addAgent(i, 'idle')
    const r = await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    expect(r).toMatchObject({ ok: true, moved: 10, queued: 0, failed: [] })
    expect(panes.every((p) => p.accountProfileId === max2)).toBe(true)
    await settle()
    // Measured on 252: 10 toasts ("Agent N moved to MAX2") and 10 typed account-move notices.
    expect(queued).toEqual([])
    expect(toasts.map((t) => t.title)).toEqual(['Moved 10 agents to MAX2'])
  }, 15_000)

  it('an agent with an armed Monitor is told in exactly ONE short line (≤ 200 chars) naming what to re-arm; idle ones get nothing', async () => {
    addAgent(1, 'idle')
    addAgent(2, 'monitoring')
    addAgent(3, 'idle')
    armedBySession.set('pty-2', ['Monitor b7x2 started 12:04 not stopped: CI watcher'])
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    await settle()
    expect(queued).toHaveLength(1)
    expect(queued[0].sessionId).toBe('pty-2-r')
    expect(queued[0].text.length).toBeLessThanOrEqual(200)
    expect(queued[0].text).toMatch(/Monitor/)
    expect(queued[0].text).toMatch(/re-arm/)
    expect(toasts.map((t) => t.title)).toEqual(['Moved 3 agents to MAX2 · 1 will re-arm background work'])
  }, 15_000)

  it('ten immediate moves through the API path (an agent moving its team) are ONE toast', async () => {
    for (let i = 1; i <= 10; i++) addAgent(i, 'idle')
    for (let i = 1; i <= 10; i++) expect(await moveAgentToAccount({ paneId: `p${i}`, account: max2 })).toMatchObject({ ok: true })
    await settle()
    expect(toasts.map((t) => t.title)).toEqual(['Moved 10 agents to MAX2'])
    expect(queued).toEqual([])
  }, 15_000)

  it('a queued move of a busy agent: nothing typed when it finally moves at its idle boundary, one toast', async () => {
    addAgent(1, 'working')
    const q = await queueMoveWhenIdle({ paneId: 'p1', account: max2, caller: null })
    expect(q.ok && q.queued).toBe(true)
    live.set('pty-1', { state: 'idle', draft: false })
    await moveWhenIdle().tick()
    expect(panes[0].accountProfileId).toBe(max2)
    await settle()
    expect(queued).toEqual([])
    expect(toasts.map((t) => t.title)).toEqual(['Agent 1 moved to MAX2'])
  }, 15_000)

  it('asleep (suspended) agents in a batch are rebound only: never released, never typed to', async () => {
    addAgent(1, 'idle')
    addAgent(2, 'idle')
    live.set('pty-2', { state: 'idle', draft: false, suspended: true })
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    await settle()
    expect(released).toEqual(['pty-1'])
    expect(panes[1].accountProfileId).toBe(max2)
    expect(queued).toEqual([])
    expect(toasts).toHaveLength(1)
  }, 15_000)

  it('P1-1: a pane still classified `monitoring` whose FRESH check shows nothing armed (the task ended) is not typed to', async () => {
    addAgent(1, 'monitoring')
    armedBySession.set('pty-1', []) // the fresh boundary check: the background task has ended
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    await settle()
    expect(panes[0].accountProfileId).toBe(max2)
    expect(queued).toEqual([])
  }, 15_000)

  it('P1-2: a failed move retried successfully before the notice window closes announces only the move, and the failure notice is resolved', async () => {
    addAgent(77, 'idle')
    const file = join(dir, 'accounts', 'default', 'projects', '-proj', 'conv-77.jsonl')
    const { renameSync } = await import('fs')
    renameSync(file, `${file}.away`)
    expect((await queueMoveWhenIdle({ paneId: 'p77', account: max2, caller: null })).ok).toBe(false)
    renameSync(`${file}.away`, file)
    expect((await queueMoveWhenIdle({ paneId: 'p77', account: max2, caller: null })).ok).toBe(true)
    await settle()
    expect(toasts.map((t) => t.title)).toEqual(['Agent 77 moved to MAX2'])
    expect(resolved).toContain(`p77->${max2}`)
  }, 15_000)

  it('P1-3: "Move all" with a busy member that moves 3 s later is ONE summary, updated in place', async () => {
    addAgent(1, 'idle')
    addAgent(2, 'working')
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    await settle()
    expect(toasts.map((t) => t.title)).toEqual(['Moved 1 of 2 agents to MAX2 · 1 waiting for their idle moment'])
    await new Promise((r) => setTimeout(r, 1_000))
    live.set('pty-2', { state: 'idle', draft: false })
    await moveWhenIdle().tick()
    await settle()
    expect(panes.every((p) => p.accountProfileId === max2)).toBe(true)
    expect(toasts.slice(1)).toEqual([expect.objectContaining({ title: 'Moved 2 agents to MAX2', updateOnly: true, attentionKey: toasts[0].attentionKey })])
    expect(queued).toEqual([])
  }, 20_000)

  // 263 A-r3: the agent's reproductions (VERDICT-A-r2 P1-2, P1-3), verbatim scenarios.
  it('Reviewer r2: immediate batch failures stay visible (two idle agents whose transcripts are missing → one grouped notice)', async () => {
    for (let i = 81; i <= 82; i++) addAgent(i, 'idle')
    const { renameSync } = await import('fs')
    const files = [81, 82].map((i) => join(dir, 'accounts', 'default', 'projects', '-proj', `conv-${i}.jsonl`))
    for (const file of files) renameSync(file, `${file}.away`)
    try {
      const result = await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
      expect(result).toMatchObject({ ok: true, moved: 0, failed: [expect.anything(), expect.anything()] })
      await settle()
      expect(toasts).toHaveLength(1)
      expect(toasts[0].title).toBe("2 agents couldn't move to MAX2")
    } finally { for (const file of files) renameSync(`${file}.away`, file) }
  }, 15_000)

  it('Reviewer r2: a released batch member dropped, then retried successfully before the flush, announces only the move', async () => {
    addAgent(91, 'working'); addAgent(92, 'working')
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    moveWhenIdle().drop('p91', 'temporary failure')
    live.set('pty-91', { state: 'idle', draft: false })
    expect((await queueMoveWhenIdle({ paneId: 'p91', account: max2, caller: null })).ok).toBe(true)
    await settle()
    expect(toasts.map((t) => t.title)).toEqual(['Agent 91 moved to MAX2'])
    // The other member still completes the batch later, and the resolved failure never reappears.
    live.set('pty-92', { state: 'idle', draft: false })
    await moveWhenIdle().tick()
    await settle()
    expect(toasts.map((t) => t.title).filter((t) => /couldn't move/.test(t))).toEqual([])
  }, 20_000)

  it('a batch whose moves are all dropped is ONE sticky notice with "Retry all", not one per agent', async () => {
    for (let i = 1; i <= 4; i++) addAgent(i, 'working')
    await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2 })
    // The target vanishes before any of them is idle: every pending move is dropped.
    for (let i = 1; i <= 4; i++) moveWhenIdle().drop(`p${i}`, 'the target account was removed')
    await settle()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].title).toBe("4 agents couldn't move to MAX2")
    expect(toasts[0].ttlMs).toBe(0)
    expect(toasts[0].actions?.map((a) => a.label)).toEqual(['Retry all when idle'])
  }, 15_000)
})


describe('466: move routes restore verified archives before cloning', () => {
  for (const route of ['switchAccount', 'Model…', 'Move agents…'] as const) {
    it(`${route} preserves the full conversation`, async () => {
      const number = 466 + ['switchAccount', 'Model…', 'Move agents…'].indexOf(route)
      addAgent(number, 'idle')
      // A registered imported root ensures the production resolver sees only the test fixture.
      const sourceDir = join(dir, 'accounts', 'default')
      const sourceProfile = store.importExisting('Archive source', sourceDir)
      panes[0].accountProfileId = sourceProfile.id
      const src = join(sourceDir, 'projects', '-proj', `conv-${number}.jsonl`)
      const bytes = readFileSync(src); utimesSync(src, 1, 1)
      const core = await import('../transcript-archive/core')
      const candidates = await core.planArchive([join(sourceDir, 'projects')], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
      const candidate = candidates.find(c => c.path === src)!
      await core.archiveFile(candidate, () => true); expect(existsSync(src)).toBe(false)
      useRealTranscriptResolver = true
      if (route === 'Move agents…') expect(await handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: sourceProfile.id, to: max2 })).toMatchObject({ ok: true, moved: 1 })
      else expect(await moveAgentToAccount({ paneId: `p${number}`, ...(route === 'Model…' ? { model: 'claude-fable-5-1' } : { account: max2 }) })).toMatchObject({ ok: true })
      const target = route === 'Model…' ? src : join(store.claudeDirFor(store.get(max2)!), 'projects', '-proj', `conv-${number}.jsonl`)
      expect(readFileSync(target)).toEqual(bytes)
      expect(panes[0].claudeSessionId).toBe(`conv-${number}`)
    })
  }
})
