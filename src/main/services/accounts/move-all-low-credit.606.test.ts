import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// 606 (founder, 10 Nov: "why can't I move all agents to another account and
// get that that account is too short on credits?"). The REAL batch paths
// ("Move all" in accounts-ipc, "Retry all when idle" in move-when-idle-host →
// switch-host → switch) onto a target with 5 % of its week left. Harness from
// move-quiet.test.ts (263); only the target's headroom is set here.

const headroom = new Map<string, { weekLeftPercent: number | null; fiveHourLeftPercent: number | null; resetsAt: number | null; stale: boolean; observedAt: number | null }>()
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
vi.mock('./account-facts', async (original) => ({
  ...(await original<typeof import('./account-facts')>()),
  headroomFor: (id: string) => headroom.get(id) ?? { weekLeftPercent: null, fiveHourLeftPercent: null, resetsAt: null, stale: false, observedAt: null },
}))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { registerAccountsHandlers } from './accounts-ipc'
import { moveAgentToAccount } from './switch-host'
import { moveWhenIdle, queueMoveWhenIdle, stopMoveWhenIdle, retryDroppedMoves, droppedMoves, registerMoveRetryAction } from './move-when-idle-host'
import { dispatchToastAction } from '../toast-actions'
import { ACCOUNTS_IPC, DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0
const handlers = new Map<string, (e: unknown, input: unknown) => unknown>()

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
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0; cards.length = 0; armedBySession.clear(); headroom.clear()
  for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
  handlers.clear()
  registerAccountsHandlers({ handle: (ch: string, fn: (e: unknown, input: unknown) => unknown) => { handlers.set(ch, fn) } } as never)
})
afterEach(() => { stopMoveWhenIdle(); setAccountStoreForTests(null) })

const FOUR_H = 4 * 3_600_000
const low = (id: string, left = 5) => headroom.set(id, { weekLeftPercent: left, fiveHourLeftPercent: 80, resetsAt: Date.now() + FOUR_H, stale: false, observedAt: Date.now() })
const asleep = (i: number) => live.set(`pty-${i}`, { state: 'idle', draft: false, suspended: true })
const onDefault = () => panes.filter((p) => (p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) === DEFAULT_CLAUDE_ACCOUNT_ID).map((p) => p.paneId)
const moveAll = (input: Record<string, unknown>) => handlers.get(ACCOUNTS_IPC.moveAll)!(null, { from: DEFAULT_CLAUDE_ACCOUNT_ID, to: max2, ...input }) as Promise<Record<string, unknown>>
/** "refills in 4 h (19:00)": the local clock time of the weekly reset. */
const REFILL = /refills in 4 h \(\d\d:\d\d\)/

describe('606: "Move all" to an account low on credit', () => {
  it('a batch of 3 live agents to a 5 % account: the check asks once (number + refill) and moves none; confirmed with that number, all 3 move', async () => {
    for (let i = 1; i <= 3; i++) addAgent(i, 'idle')
    low(max2)
    const check = await moveAll({ check: true })
    expect(check).toMatchObject({ ok: true, queued: 0, moved: 0, failed: [], members: 3, lowQuota: { percentLeft: 5, label: 'MAX2', gated: 3 } })
    expect((check.lowQuota as { resetsAt: number }).resetsAt).toBeGreaterThan(Date.now())
    expect(onDefault()).toEqual(['p1', 'p2', 'p3'])
    const r = await moveAll({ confirmLowQuota: 5 })
    expect(r).toMatchObject({ ok: true, moved: 3, queued: 0, failed: [] })
    expect(onDefault()).toEqual([])
  }, 15_000)

  it('unconfirmed, the batch is refused as ONE answer before anything moves (cancel moves none), naming the refill time', async () => {
    for (let i = 1; i <= 3; i++) addAgent(i, 'idle')
    low(max2)
    const r = await moveAll({})
    expect(r).toMatchObject({ ok: false, queued: 0, moved: 0, failed: [], lowQuota: { percentLeft: 5, gated: 3 } })
    expect(String(r.error)).toMatch(REFILL)
    expect(onDefault()).toEqual(['p1', 'p2', 'p3'])
    expect(released).toEqual([])
  }, 15_000)

  it('asleep members skip the gate: a batch of only suspended agents moves with no confirm and nothing is typed', async () => {
    addAgent(1, 'idle'); addAgent(2, 'idle')
    asleep(1); asleep(2)
    low(max2)
    const check = await moveAll({ check: true })
    expect(check.lowQuota).toBeUndefined()
    const r = await moveAll({})
    expect(r).toMatchObject({ ok: true, moved: 2, failed: [] })
    expect(onDefault()).toEqual([])
    expect(released).toEqual([])
    expect(queued).toEqual([])
  }, 15_000)

  it('a mixed batch asks once for the live members only (gated 1 of 2); cancel moves none, OK moves both', async () => {
    addAgent(1, 'idle'); addAgent(2, 'idle')
    asleep(2)
    low(max2)
    const check = await moveAll({ check: true })
    expect(check).toMatchObject({ members: 2, lowQuota: { percentLeft: 5, gated: 1 } })
    expect(await moveAll({})).toMatchObject({ ok: false, moved: 0 })
    expect(onDefault()).toEqual(['p1', 'p2'])
    expect(await moveAll({ confirmLowQuota: 5 })).toMatchObject({ ok: true, moved: 2 })
    expect(onDefault()).toEqual([])
  }, 15_000)

  it('a single asleep agent moves to a 5 % account with no confirm; a live one is refused with the refill time', async () => {
    addAgent(1, 'idle'); addAgent(2, 'idle')
    asleep(2)
    low(max2)
    const live1 = await moveAgentToAccount({ paneId: 'p1', account: max2 })
    expect(live1).toMatchObject({ ok: false, lowQuota: { percentLeft: 5 } })
    expect(String((live1 as { error: string }).error)).toMatch(REFILL)
    expect(await moveAgentToAccount({ paneId: 'p2', account: max2 })).toMatchObject({ ok: true })
    expect(await queueMoveWhenIdle({ paneId: 'p1', account: max2, caller: null })).toMatchObject({ ok: false, lowQuota: { percentLeft: 5 } })
    expect(onDefault()).toEqual(['p1'])
  }, 15_000)
})

describe('606: "Retry all when idle" to an account low on credit', () => {
  /** Two busy agents queued to MAX2 while it had room, then dropped; MAX2 then falls to 5 %. */
  async function twoDropped(): Promise<void> {
    addAgent(1, 'working'); addAgent(2, 'working')
    for (const id of ['p1', 'p2']) expect(await queueMoveWhenIdle({ paneId: id, account: max2, caller: null })).toMatchObject({ ok: true, queued: true })
    for (const id of ['p1', 'p2']) moveWhenIdle().drop(id, 'test drop')
    expect(droppedMoves().map((d) => d.paneId).sort()).toEqual(['p1', 'p2'])
    live.set('pty-1', { state: 'idle', draft: false }); live.set('pty-2', { state: 'idle', draft: false })
    low(max2)
    toasts.length = 0
  }

  it('asks once with "Move all anyway · 5 % left" and moves none; that action moves all of them', async () => {
    registerMoveRetryAction()
    await twoDropped()
    const r = await retryDroppedMoves(max2)
    expect(r).toMatchObject({ queued: 0, failed: 0, lowQuota: { percentLeft: 5, gated: 2 } })
    expect(onDefault()).toEqual(['p1', 'p2'])
    const ask = toasts.find((t) => t.actions?.some((a) => a.label === 'Move all anyway · 5 % left'))
    expect(ask?.title).toMatch(/^MAX2 has 5 % of its week left · refills in 4 h \(\d\d:\d\d\)$/)
    expect(ask?.actions?.map((a) => a.label)).toEqual(['Move all anyway · 5 % left', 'Keep them where they are'])
    expect(toasts.filter((t) => /Could not queue/.test(t.title))).toEqual([])
    // Toast actions run on a microtask (toast-actions.ts runToastAction); wait for what they did.
    expect(await dispatchToastAction(ask!.actions!.find((a) => a.label === 'Keep them where they are')!.action, 't1')).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(onDefault()).toEqual(['p1', 'p2'])
    expect(await dispatchToastAction(ask!.actions![0].action, 't1')).toBe(true)
    await vi.waitFor(() => expect(onDefault()).toEqual([]))
  }, 15_000)

  it('the confirmed number is passed to every member', async () => {
    await twoDropped()
    expect(await retryDroppedMoves(max2, { confirmLowQuota: 5 })).toMatchObject({ queued: 2, failed: 0 })
    expect(onDefault()).toEqual([])
  }, 15_000)
})
