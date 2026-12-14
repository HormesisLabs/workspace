import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// account-truth (founder.149): the REAL move path and the REAL account-truth
// host over the live stores (process reader stubbed). A move makes the agents
// API answer with the new account at once; a session OBSERVED under another
// account than its pin is re-pinned, with a warning.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-account-truth-')))
const NOW = 1_800_000_000_000
interface Pane { paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string; cwd: string; accountMovedAt?: number; relaunched?: string[] }
const panes: Pane[] = []
const quotas = new Map<string, { usedPercent: number; observedAt: number; accountKey?: string | null }>()
const live = new Map<string, { state: string; draft: boolean }>()
const released: string[] = []
const queued: Array<{ sessionId: string; text: string; source?: string }> = []
const toasts: Array<{ title: string; detail?: string }> = []
const warnings: string[] = []
const repins: Array<[string, string]> = []
const placements: Array<[string, { via: string; why?: string }]> = []
const processes: Array<{ pid: number; configDir: string | null; paneId: string | null }> = []

vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: (m: string) => warnings.push(m), error: (m: string) => warnings.push(m), debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../toast', () => ({ pushToast: (t: { title: string; detail?: string }) => toasts.push(t) }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('../subagent-tree', () => ({ readSubagentTree: async () => ({ subagents: [] }) }))
vi.mock('../scrollback-journal', () => ({ appendScrollback: () => {} }))
vi.mock('../conversation-tail', () => ({
  readConversationTail: async () => ({ lines: [] }),
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => join(dir, 'accounts', 'default', 'projects', '-proj', `${sessionId}.jsonl`),
  encodeCwd: (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-'),
}))
vi.mock('../tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => panes.map((p) => ({ ...p, tabId: `t-${p.paneId}` })),
    findPaneById: (id: string) => {
      const p = panes.find((x) => x.paneId === id)
      return p ? { tabId: `t-${id}`, leaf: { id, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, accountMovedAt: p.accountMovedAt, title: p.displayName } } : null
    },
    findPaneBySessionId: (sid: string) => {
      const p = panes.find((x) => x.sessionId === sid)
      return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName } } : null
    },
    get: (tabId: string) => ({ cwd: panes.find((p) => `t-${p.paneId}` === tabId)?.cwd }),
    getTabDomainId: () => 'proj',
    repinLeafAccount: (sid: string, profileId: string) => { const p = panes.find((x) => x.sessionId === sid); if (!p || (p.accountProfileId ?? 'acct_default_claude') === profileId) return false; p.accountProfileId = profileId; repins.push([p.paneId, profileId]); return true },
    setLeafAccountPlacement: (paneId: string, placement: { via: string; why?: string }) => { placements.push([paneId, placement]); return true },
    relaunchOnAccount: (_tabId: string, paneId: string, profileId: string) => {
      const p = panes.find((x) => x.paneId === paneId)
      if (!p) return { ok: false, error: 'pane not found' }
      p.accountProfileId = profileId
      p.accountMovedAt = Date.now()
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
    releaseAndWait: async (sid: string) => { released.push(sid) },
    typeSubmit: async () => {},
    queueInput: (sessionId: string, text: string, meta?: { source?: string }) => { queued.push({ sessionId, text, source: meta?.source }); return { itemId: 'i', decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) } },
    getInboxItems: () => [],
  },
}))
vi.mock('../agent-activity/claude-plan-usage', () => ({
  claudePlanUsageQuota: (sid: string | null) => {
    const q = sid ? quotas.get(sid) : null
    // null deliberately models a legacy unstamped report; undefined lets the
    // older fixtures stamp their current account as before.
    return q ? { accountKey: q.accountKey === null ? undefined : q.accountKey ?? createHash('sha256').update(resolve(store.claudeDirFor(store.get(panes.find(p => p.claudeSessionId === sid)?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)!))).digest('hex'), source: 'claude-statusline', sessionId: sid, observedAt: q.observedAt, stale: false, windows: [{ kind: 'five_hour', windowMinutes: 300, usedPercent: q.usedPercent, resetsAt: Math.floor(NOW / 1000) + 3600, expired: false }] } : null
  },
}))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { setNewAgentRouter, __resetEffectiveDefaultGuard } from './identity-host'
import { moveAgentToAccount } from './switch-host'
import { accountChipsSnapshot } from './chips-host'
import { reconcileAccountTruth, accountFactsOf, accountTruthOf, __setProcessReaderForTest, __resetAccountTruthForTest } from './account-truth-host'
import { buildAgentList } from '../agent-list'
import { tabStore } from '../tab-store'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0
const defaultDir = () => join(dir, 'accounts', 'default')

beforeEach(() => {
  n++
  store = new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`), defaultClaudeDir: defaultDir })
  setAccountStoreForTests(store)
  max2 = store.create('MAX2').id
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0; repins.length = 0; placements.length = 0; processes.length = 0
  __resetEffectiveDefaultGuard(); __resetAccountTruthForTest()
  __setProcessReaderForTest(async () => processes)
  const proj = join(defaultDir(), 'projects', '-proj')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, '0f3c1a2b-4d5e-4f60-8a71-92b3c4d5e6f7.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  panes.push({ paneId: 'p1', sessionId: 'pty-1', kind: 'claude', claudeSessionId: '0f3c1a2b-4d5e-4f60-8a71-92b3c4d5e6f7', displayName: 'Orchestrator', cwd: '/proj' })
  live.set('pty-1', { state: 'idle', draft: false })
})
afterEach(() => { __setProcessReaderForTest(null); setNewAgentRouter(null); setAccountStoreForTests(null) })

const api = () => buildAgentList({
  panes: tabStore.listActiveAgentPanes() as never, archived: [], activity: new Map(), selfSession: null, resolveProjectName: () => null,
  accountFacts: (paneId, pinned) => accountFactsOf(paneId, pinned), accountLabel: (id) => store.get(id)?.label ?? null,
}) as { agents: Array<{ paneId: string; accountProfileId?: string; accountSource?: string; accountLabel?: string | null }> }

describe('account-truth', () => {
  it('254-r2 A2: the real quota host never attributes an unstamped report to its pane pin', () => {
    quotas.set(panes[0].claudeSessionId, { usedPercent: 12, observedAt: Date.now(), accountKey: null })
    for (const pin of [DEFAULT_CLAUDE_ACCOUNT_ID, max2]) {
      panes[0].accountProfileId = pin
      expect(accountChipsSnapshot().chips.every(c => c.quota === null)).toBe(true)
    }
  })
  it('254-r2 A4: a census crossing an account rebind commits neither a result nor a raw cache entry', async () => {
    let finish!: (p: typeof processes) => void
    __setProcessReaderForTest(() => new Promise(resolve => { finish = resolve }))
    const pending = reconcileAccountTruth(['p1'])
    // Same PTY, changed pin: do not rely on repinLeafAccount refusing an old
    // session id, or on accountFactsOf hiding the stale cache afterward.
    panes[0].accountProfileId = max2
    panes[0].accountMovedAt = Date.now()
    finish([{ pid: 42, paneId: 'p1', configDir: null }])
    const committed = await pending
    expect(accountTruthOf('p1')).toBeNull()
    expect(committed).toEqual([])
    expect(repins).toEqual([])
    expect(panes[0].accountProfileId).toBe(max2)
  })

  it('254-r2 A5: an already cached account cannot override a later pin in the API', async () => {
    await reconcileAccountTruth(['p1'])
    expect(accountTruthOf('p1')?.accountProfileId).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    // No concurrent census: isolate the API cache guard from A4.
    panes[0].accountProfileId = max2
    expect(accountTruthOf('p1')?.accountProfileId).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2, accountSource: 'pinned' })
  })
  it('254: real quota inputs attribute the new account reading correctly even while the pane says old', () => {
    const source = createHash('sha256').update(resolve(store.claudeDirFor(store.get(max2)!))).digest('hex')
    quotas.set(panes[0].claudeSessionId, { usedPercent: 12, observedAt: Date.now(), accountKey: source })
    // Replays the 08:12:18–08:13:29 stale-pin interval, without depending on
    // reconciliation to repair the label before the next quota poll.
    for (const pin of [DEFAULT_CLAUDE_ACCOUNT_ID, max2, DEFAULT_CLAUDE_ACCOUNT_ID]) {
      panes[0].accountProfileId = pin
      const chips = accountChipsSnapshot().chips
      expect(chips.find(c => c.id === DEFAULT_CLAUDE_ACCOUNT_ID)?.quota).toBeNull()
      expect(chips.find(c => c.id === max2)?.quota?.windows[0].usedPercent).toBe(12)
    }
    quotas.set(panes[0].claudeSessionId, { usedPercent: 12, observedAt: Date.now(), accountKey: 'f'.repeat(64) })
    expect(accountChipsSnapshot().chips.every(c => c.quota === null)).toBe(true)
  })
  it('254: the frozen old transcript cannot undo an explicit move while the new process boots', async () => {
    const r = await moveAgentToAccount({ paneId: 'p1', account: 'MAX2' })
    expect(r.ok).toBe(true)
    // Reproduce the log: old copy is selected after the move, before the new process is observable.
    const old = join(defaultDir(), 'projects', '-proj', `${panes[0].claudeSessionId}.jsonl`)
    utimesSync(old, new Date(Date.now() + 1000), new Date(Date.now() + 1000))
    await reconcileAccountTruth(['p1'])
    expect(panes[0].accountProfileId).toBe(max2)
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2, accountSource: 'pinned' })
    expect(repins).toEqual([])
  })

  it('254: a census started before a move cannot overwrite its new binding or API cache', async () => {
    let finish!: (p: typeof processes) => void
    __setProcessReaderForTest(() => new Promise(resolve => { finish = resolve }))
    const pending = reconcileAccountTruth(['p1'])
    panes[0].accountProfileId = max2
    panes[0].sessionId = 'replacement-pty'
    panes[0].accountMovedAt = Date.now()
    finish([])
    await pending
    expect(panes[0].accountProfileId).toBe(max2)
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2 })
    expect(repins).toEqual([])
  })

  it('a manual "Move to account…" shows the new account in /api/agents/active at once (pinned), then observed once the new session is seen', async () => {
    // Before any reconcile: the record's pin, marked so.
    expect(api().agents[0]).toMatchObject({ accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID, accountSource: 'pinned', accountLabel: expect.any(String) })
    const r = await moveAgentToAccount({ paneId: 'p1', account: 'MAX2' })
    expect(r.ok).toBe(true)
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2, accountSource: 'pinned', accountLabel: 'MAX2' })
    // The relaunched session shows up in ps on MAX2's config dir, with its conversation there (the move copied it).
    processes.push({ pid: 1, configDir: store.claudeDirFor(store.get(max2)!), paneId: 'p1' })
    await reconcileAccountTruth()
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2, accountSource: 'observed' })
    expect(accountTruthOf('p1')).toMatchObject({ evidence: 'process', mismatch: false })
    expect(repins).toEqual([])
    expect(warnings.filter((w) => /account-truth/.test(w))).toEqual([])
    // 511 S2: a manual move placed this pane: its record now says so, and the spread rebalance leaves it there.
    expect(placements).toEqual([['p1', { via: 'moved', at: expect.any(Number), why: 'moved here by hand' }]])
  })

  it('511 S2: a rebalance move keeps the pane spread, with the rebalance’s why', async () => {
    const r = await moveAgentToAccount({ paneId: 'p1', account: 'MAX2', reason: 'rebalance', placementWhy: 'rebalanced off Default, near its 5-hour limit' })
    expect(r.ok).toBe(true)
    expect(placements).toEqual([['p1', { via: 'spread', at: expect.any(Number), why: 'rebalanced off Default, near its 5-hour limit' }]])
  })

  it('a session OBSERVED under MAX2 while its record says default: observed wins, the record is re-pinned, and a warning says so', async () => {
    // The session runs on MAX2's config dir and writes its transcript there; the record never learned it.
    const max2Proj = join(store.claudeDirFor(store.get(max2)!), 'projects', '-proj')
    mkdirSync(max2Proj, { recursive: true })
    writeFileSync(join(max2Proj, '0f3c1a2b-4d5e-4f60-8a71-92b3c4d5e6f7.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
    // The default dir's copy is the frozen one: make it older. Written a few ms apart, ext4 can give both files the same
    // mtime to the nanosecond, and a tie keeps the default copy.
    const frozen = new Date(Date.now() - 60_000); utimesSync(join(defaultDir(), 'projects', '-proj', '0f3c1a2b-4d5e-4f60-8a71-92b3c4d5e6f7.jsonl'), frozen, frozen)
    processes.push({ pid: 2, configDir: store.claudeDirFor(store.get(max2)!), paneId: 'p1' })
    // A nested claude from the pane's Bash tool on the default dir does not confuse it (its dir holds a frozen copy too).
    processes.push({ pid: 3, configDir: null, paneId: 'p1' })
    const [t] = await reconcileAccountTruth()
    expect(t).toMatchObject({ paneId: 'p1', accountProfileId: max2, accountSource: 'observed', pinned: DEFAULT_CLAUDE_ACCOUNT_ID, observed: max2, mismatch: true })
    expect(repins).toEqual([['p1', max2]])
    expect(panes[0].accountProfileId).toBe(max2)
    expect(warnings.some((w) => /account-truth: pane p1 is pinned to "Default[^"]*" but its session runs on "MAX2" \(process\); re-pinning/.test(w))).toBe(true)
    expect(api().agents[0]).toMatchObject({ accountProfileId: max2, accountSource: 'observed', accountLabel: 'MAX2' })
    // Compact rows carry it too.
    const compact = buildAgentList({ panes: tabStore.listActiveAgentPanes() as never, archived: [], activity: new Map(), selfSession: null, resolveProjectName: () => null, accountFacts: accountFactsOf, accountLabel: (id) => store.get(id)?.label ?? null, filters: { compact: true } }) as { agents: string[]; columns: string }
    expect(compact.columns).toContain('account(source)')
    expect(compact.agents[0]).toMatch(/\| MAX2\(obs\)$/)
  })

  it('no process and no other copy: the pin stands and the API says pinned; a transcript copy being written elsewhere is evidence too', async () => {
    let [t] = await reconcileAccountTruth()
    expect(t).toMatchObject({ accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID, accountSource: 'observed', evidence: 'transcript', mismatch: false })
    // Only the default copy exists → observed default (transcript evidence), which agrees with the pin.
    const max2Proj = join(store.claudeDirFor(store.get(max2)!), 'projects', '-proj')
    mkdirSync(max2Proj, { recursive: true })
    await new Promise((res) => setTimeout(res, 20))
    writeFileSync(join(max2Proj, '0f3c1a2b-4d5e-4f60-8a71-92b3c4d5e6f7.jsonl'), '{"type":"user","message":{"role":"user","content":"hi again"}}\n')
    ;[t] = await reconcileAccountTruth()
    expect(t).toMatchObject({ accountProfileId: max2, accountSource: 'observed', evidence: 'transcript', mismatch: true })
    expect(repins).toEqual([['p1', max2]])
  })

  it('J1 r2: a cached fallback copy never outranks the pane folder copy, so no wrong re-pin', async () => {
    const name = `${panes[0].claudeSessionId}.jsonl`
    const copy = (root: string, folder: string, mtime: number) => {
      const d = join(root, 'projects', folder)
      mkdirSync(d, { recursive: true })
      writeFileSync(join(d, name), '{}\n')
      utimesSync(join(d, name), new Date(mtime * 1000), new Date(mtime * 1000))
    }
    rmSync(join(defaultDir(), 'projects', '-proj', name))
    copy(defaultDir(), '-elsewhere', 100)
    await reconcileAccountTruth() // caches Default's fallback copy
    copy(store.claudeDirFor(store.get(max2)!), '-proj', 200)
    copy(defaultDir(), '-proj', 300) // the newest, in the pane's own folder
    const [t] = await reconcileAccountTruth()
    expect(t).toMatchObject({ accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID, mismatch: false })
    expect(repins).toEqual([])
  })
})
