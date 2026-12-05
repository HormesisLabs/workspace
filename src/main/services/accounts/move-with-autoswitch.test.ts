import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// founder.148 move-when-idle, on the accounts-recursion base: the REAL move
// path (switch-host → switch, with the live deps) and the REAL move-when-idle
// host, with auto-switch ENABLED and the default account exhausted — the
// state the founder's workspace was in when "Move to account…" was asked for.
// The 147 cycle ran through effectiveDefaultId, which the move path and the
// chips both touch; here both are wired as index.ts/handlers.ts wire them.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-move-autoswitch-')))
const NOW = 1_800_000_000_000
interface Pane { paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string; cwd: string; archived?: boolean; relaunched?: string[] }
const panes: Pane[] = []
const quotas = new Map<string, { usedPercent: number; observedAt: number }>()
const live = new Map<string, { state: string; draft: boolean; suspended?: boolean }>()
const released: string[] = []
const queued: Array<{ sessionId: string; text: string; source?: string }> = []
const toasts: Array<{ title: string; detail?: string; ttlMs?: number; agentNotice?: { humanRequest?: unknown; incidentId?: string }; actions?: Array<{ label: string; action: string }> }> = []
const resolved: string[] = []
const warnings: string[] = []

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
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => { const p = join(dir, 'accounts', 'default', 'projects', '-proj', `${sessionId}.jsonl`); return existsSync(p) ? p : null },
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
    // 263: the D30 evidence a monitoring agent carries (the move reads it to decide whether to tell the agent).
    freshMonitoringEvidence: async (sid: string) => (live.get(sid)?.state === 'monitoring' ? ['Monitor m1 started 12:00 not stopped: CI watcher'] : []),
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
import { registerAutoSwitchHandlers, autoSwitch } from './autoswitch-host'
import { accountChipsSnapshot } from './chips-host'
import { effectiveDefaultId, setNewAgentRouter, __resetEffectiveDefaultGuard } from './identity-host'
import { moveAgentToAccount } from './switch-host'
import { readSubagentTree } from '../subagent-tree'
import { moveWhenIdle, queueMoveWhenIdle, cancelPendingMove, MOVE_NOTICE_SOURCE, stopMoveWhenIdle, registerMoveWhenIdleHandlers, flushMoveAnnouncements } from './move-when-idle-host'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0

beforeEach(() => {
  n++
  store = new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`) })
  setAccountStoreForTests(store)
  max2 = store.create('MAX2').id
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0; cards.length = 0
  for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
  __resetEffectiveDefaultGuard()
  // The founder's setting: default + MAX2, threshold 95, policy accepted; the default is over it.
  store.setAutoSwitch({ enabled: true, profileIds: [DEFAULT_CLAUDE_ACCOUNT_ID, max2], thresholdPercent: 95, acceptPolicy: true }, NOW)
  registerAutoSwitchHandlers({ handle: () => {} })
  // The Orchestrator's conversation on the default account's config dir.
  const proj = join(dir, 'accounts', 'default', 'projects', '-proj')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, 'conv-1.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  writeFileSync(join(proj, 'conv-2.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  panes.push({ paneId: 'p1', sessionId: 'pty-1', kind: 'claude', claudeSessionId: 'conv-1', displayName: 'Orchestrator', cwd: '/proj' })
  quotas.set('conv-1', { usedPercent: 97, observedAt: NOW - 60_000 })
  live.set('pty-1', { state: 'working', draft: false })
})
afterEach(() => { stopMoveWhenIdle(); setNewAgentRouter(null); setAccountStoreForTests(null) })

describe('"Move to account…" with auto-switch enabled (recursion-fixed base)', () => {
  it('254-r2 B2: the queued host classifies a suspended pane as dormant before checking live subagents', async () => {
    live.set('pty-1', { state: 'idle', draft: false, suspended: true })
    vi.mocked(readSubagentTree).mockClear()
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: max2, caller: null })
    expect(r.ok && !r.queued).toBe(true)
    // The switch host independently prevents the downstream wake. This
    // assertion isolates the queued host's own dormant boundary classification.
    expect(readSubagentTree).not.toHaveBeenCalled()
    expect(panes[0].accountProfileId).toBe(max2)
    expect(released).toEqual([])
    expect(queued).toEqual([])
  })
  it('an idle agent moves at once through the real switch path: released, copied, relaunched; chips and the routed default still answer', async () => {
    live.set('pty-1', { state: 'idle', draft: false })
    const r = await moveAgentToAccount({ paneId: 'p1', account: 'MAX2' })
    expect(r).toMatchObject({ ok: true, paneId: 'p1', toId: max2, to: 'MAX2', fromId: DEFAULT_CLAUDE_ACCOUNT_ID })
    expect(released).toEqual(['pty-1'])
    expect(panes[0].relaunched).toEqual([max2])
    expect(existsSync(join(dir, `accounts-${n}`, max2, 'projects', '-proj', 'conv-1.jsonl')) || existsSync(join(store.claudeDirFor(store.get(max2)!), 'projects', '-proj', 'conv-1.jsonl'))).toBe(true)
    // The paths that overflowed on 147 still return, and nothing re-entered the guard.
    expect(accountChipsSnapshot().chips.map((c) => c.id)).toEqual([DEFAULT_CLAUDE_ACCOUNT_ID, max2])
    expect([DEFAULT_CLAUDE_ACCOUNT_ID, max2]).toContain(effectiveDefaultId())
    expect(warnings.filter((w) => /re-entered|Maximum call stack/.test(w))).toEqual([])
    // 263: announced through the batch announcer (one toast for the moment), named by the pane.
    flushMoveAnnouncements()
    expect(toasts.map((t) => t.title)).toEqual(['Orchestrator moved to MAX2'])
  })

  it('a working agent is refused with `busy` (never released); "when idle" queues it, the poll moves it at its idle boundary, and the agent is typed the re-arm notice', async () => {
    const refused = await moveAgentToAccount({ paneId: 'p1', account: max2 })
    expect(refused).toMatchObject({ ok: false, busy: true })
    expect(released).toEqual([])

    const q = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: null })
    expect(q.ok && q.queued && q.pending.status).toBe('pending')
    expect(moveWhenIdle().get('p1')?.waitingOn).toMatch(/working/)
    await moveWhenIdle().tick()
    expect(released).toEqual([])

    // Its turn ends with monitors armed (the Orchestrator's usual resting state).
    live.set('pty-1', { state: 'monitoring', draft: false })
    await moveWhenIdle().tick()
    expect(released).toEqual(['pty-1'])
    expect(panes[0].accountProfileId).toBe(max2)
    expect(moveWhenIdle().list()).toEqual([])
    // 263: its Monitor died with the restart, so ONE short line goes to the RELAUNCHED session through the draft-safe inbox.
    expect(queued).toEqual([expect.objectContaining({ sessionId: 'pty-1-r', source: MOVE_NOTICE_SOURCE })])
    expect(queued[0].text).toBe('[Workspace] account-move: resumed on "MAX2". The restart stopped your Monitor; re-arm what you still need.')
    // One announcement (the queued move's own), not the manual-move toast on top.
    flushMoveAnnouncements()
    expect(toasts.map((t) => t.title)).toEqual(['Orchestrator moved to MAX2'])
    // Auto-switch treats it as the human's placement: evaluating MAX2 later never moves it back.
    expect(await autoSwitch().evaluate(max2)).toBeNull()
    expect(warnings.filter((w) => /re-entered|Maximum call stack/.test(w))).toEqual([])
  })

  it('a draft typed during the wait keeps the move parked; cancel withdraws it', async () => {
    await queueMoveWhenIdle({ paneId: 'p1', account: max2, caller: null })
    live.set('pty-1', { state: 'idle', draft: true })
    await moveWhenIdle().tick()
    expect(released).toEqual([])
    expect(moveWhenIdle().get('p1')?.waitingOn).toBe('unsent typed text')
    expect(moveWhenIdle().cancel('p1')).toBe('cancelled')
    live.set('pty-1', { state: 'idle', draft: false })
    await moveWhenIdle().tick()
    expect(released).toEqual([])
  })

  it('M1: an AGENT\'s request (API caller) is not armed until the founder approves it on a card; approve → pending → moved; reject → dropped; the human\'s IPC path needs no card', async () => {
    panes.push({ paneId: 'p2', sessionId: 'pty-2', kind: 'claude', claudeSessionId: 'conv-2', displayName: 'Worker', cwd: '/proj' })
    live.set('pty-2', { state: 'idle', draft: false })
    // The Orchestrator (p1) asks to move itself.
    const r = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    expect(r.ok && r.queued && r.pending.status).toBe('awaiting-confirm')
    expect(r.ok && r.queued && r.notice).toMatch(/founder has to confirm first \(card card-1\)/)
    expect(cards).toHaveLength(1)
    expect(cards[0].raw.title).toBe('Orchestrator needs a decision: move itself to MAX2')
    expect(cards[0].raw.key).toBe('move-when-idle:p1')
    expect(cards[0].raw.artifacts[0].kind).toBe('markdown')
    expect(cards[0].caller.paneId).toBe('p1')
    // Idle now, ticking: nothing moves while the card is open.
    live.set('pty-1', { state: 'idle', draft: false })
    await moveWhenIdle().tick()
    expect(released).toEqual([])
    // The founder approves: pending, and the idle agent moves.
    cards[0].decide('approved')
    await new Promise((res) => setTimeout(res, 10))
    expect(released).toEqual(['pty-1'])
    expect(panes[0].accountProfileId).toBe(max2)
    // 263: idle with nothing armed: nothing typed (its [judge] line already told it the answer).
    expect(queued).toEqual([])
    flushMoveAnnouncements()
    expect(toasts.map((t) => t.title)).toEqual(['Orchestrator moved to MAX2'])
    // An agent asking to move ANOTHER pane: the card names both; reject drops it with the reason.
    const r2 = await queueMoveWhenIdle({ paneId: 'p2', account: 'MAX2', caller: { paneId: 'p1' } })
    expect(r2.ok && r2.queued && r2.pending).toMatchObject({ status: 'awaiting-confirm', requestedBy: 'agent', requestedByTitle: 'Orchestrator' })
    expect(cards[1].raw.title).toBe('Orchestrator needs a decision: move Worker to MAX2')
    cards[1].decide('rejected')
    await new Promise((res) => setTimeout(res, 10))
    expect(moveWhenIdle().get('p2')).toBeNull()
    expect(released).toEqual(['pty-1'])
    flushMoveAnnouncements()
    expect(toasts.at(-1)?.title).toBe("Worker couldn't move: the founder declined it")
    // The human's own request (IPC, no caller): pending at once, and idle → moved without a card.
    const r3 = await queueMoveWhenIdle({ paneId: 'p2', account: 'MAX2', caller: null })
    expect(r3.ok && !r3.queued).toBe(true)
    expect(cards).toHaveLength(2)
    expect(released).toEqual(['pty-1', 'pty-2'])
  })

  it('M1: a repeat request supersedes the earlier card and its decision no longer touches the entry; M2: cancel is too-late while moving', async () => {
    const a = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    const b = await queueMoveWhenIdle({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'p1' } })
    expect(a.ok && b.ok).toBe(true)
    expect(cards.map((c) => c.state)).toEqual(['superseded', 'pending'])
    await new Promise((res) => setTimeout(res, 10))
    expect(moveWhenIdle().get('p1')?.cardId).toBe('card-2') // the superseded card's settlement did not drop it
    expect(cancelPendingMove('p1')).toEqual({ ok: true, paneId: 'p1' })
    expect(cancelPendingMove('p1')).toMatchObject({ ok: false, state: 'none' })
  })

  it('158/193: a dropped move is a sticky status notice with Retry, never an agent ask; Retry queues the same move again and clears the item', async () => {
    const { dispatchToastAction } = await import('../toast-actions')
    registerMoveWhenIdleHandlers({ handle: () => {} })
    // 263: earlier tests' moves resolve their own raised failure notices; count only this test's.
    resolved.length = 0
    // The Worker's conversation file is gone: the move cannot copy, so the queued move is dropped.
    panes.push({ paneId: 'p3', sessionId: 'pty-3', kind: 'claude', claudeSessionId: 'conv-missing', displayName: 'Worker', cwd: '/proj' })
    live.set('pty-3', { state: 'idle', draft: false })
    const r = await queueMoveWhenIdle({ paneId: 'p3', account: 'MAX2', caller: null })
    expect(r.ok).toBe(false)
    flushMoveAnnouncements()
    const dropped = toasts.find((t) => t.title.startsWith('Worker couldn\'t move'))
    expect(dropped).toBeDefined()
    expect(dropped!.ttlMs).toBe(0)
    // 193: Workspace's status for the founder, not the agent asking: an agentNotice with an
    // explicit-escalation request rendered as "Worker asks: The move to …" with "Open to answer".
    expect(dropped!.agentNotice).toBeUndefined()
    expect(dropped!.actions?.[0]).toMatchObject({ label: 'Retry when idle', action: `move-when-idle:retry:p3:${max2}` })
    // The agent was never restarted for a copy that could not happen.
    expect(released).not.toContain('pty-3')
    // Retry: the item is cleared and the move queued again (dropped again here, the file is still gone).
    expect(dispatchToastAction(dropped!.actions![0].action, 'toast-x')).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(resolved).toEqual([`p3->${max2}`])
    flushMoveAnnouncements()
    expect(toasts.filter((t) => t.title.startsWith('Worker couldn\'t move')).length).toBeGreaterThanOrEqual(2)
  })

  it('toast headlines carry no arrows (§16.4)', async () => {
    live.set('pty-1', { state: 'idle', draft: false })
    await queueMoveWhenIdle({ paneId: 'p1', account: max2, caller: null })
    flushMoveAnnouncements()
    expect(toasts.length).toBeGreaterThan(0)
    for (const t of toasts) expect(`${t.title} ${t.detail ?? ''}`).not.toMatch(/[⇄→←]/)
  })
})

it('254: a mixed fleet moves two live agents at their idle boundary and wakes zero sleeping agents', async () => {
  panes.length = 0
  live.clear()
  for (const [i, state] of ['working', 'idle', 'suspended', 'archived'].entries()) {
    const p: Pane = { paneId: `mixed-${state}`, sessionId: `pty-${state}`, kind: 'claude', claudeSessionId: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`, cwd: '/proj', displayName: state, archived: state === 'archived' }
    panes.push(p)
    writeFileSync(join(dir, 'accounts', 'default', 'projects', '-proj', `${p.claudeSessionId}.jsonl`), '{"type":"user"}\n')
    if (!p.archived) live.set(p.sessionId, { state: state === 'suspended' ? 'idle' : state, draft: false, suspended: state === 'suspended' })
    expect((await queueMoveWhenIdle({ paneId: p.paneId, account: max2, caller: null })).ok).toBe(true)
  }
  expect(panes[0].relaunched).toBeUndefined()
  expect(panes.slice(2).map(p => p.accountProfileId)).toEqual([max2, max2])
  expect(panes.slice(2).flatMap(p => p.relaunched ?? [])).toEqual([])
  // 263: nothing armed on any of them: no line typed into anyone.
  expect(queued).toEqual([])
  live.set('pty-working', { state: 'idle', draft: false })
  await moveWhenIdle().tick()
  expect(panes.flatMap(p => p.relaunched ?? [])).toHaveLength(2)
  expect(released).toEqual(['pty-idle', 'pty-working'])
  expect(queued).toEqual([])
})
