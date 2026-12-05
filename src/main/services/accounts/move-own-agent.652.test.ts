import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// 652 (founder card 47ecd39f; PM ruling 652-now-path-ruling): `now` and `idle` follow one rule, through the REAL
// judge service and store. A proven lead moving its OWN agent (spawn record or delegation ledger) to an account with
// more than 10 % of its week left moves with no card and the agent names that lead; a non-owner, an unidentified or
// unproven (spoofed) caller, the lead itself, and a target at or under 10 % (or unknown) get the founder's card.
// Harness copied from move-when-idle-confirm.test.ts.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-652-own-move-')))
const NOW = 1_800_000_000_000
interface Pane { paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string; cwd: string; relaunched?: string[]; spawnedByPaneId?: string }
const placements: Array<{ paneId: string; via: string; why?: string }> = []
const delegations: Array<{ kind: string; status: string; source: { paneId?: string }; target: { paneId?: string; sessionId?: string } }> = []
const weekLeft = new Map<string, number | null>()
const panes: Pane[] = []
const quotas = new Map<string, { usedPercent: number; observedAt: number }>()
const live = new Map<string, { state: string; draft: boolean }>()
const released: string[] = []
const queued: Array<{ sessionId: string; text: string; source?: string }> = []
const toasts: Array<{ title: string; detail?: string }> = []
const warnings: string[] = []
/** 724b r3: every relaunch a move asked for, and whether it waits for its slot at the human's tier. */
const relaunches: Array<{ paneId: string; human?: boolean }> = []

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
      return p ? { tabId: `t-${id}`, leaf: { id, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName, ...(p.spawnedByPaneId ? { spawnedByPaneId: p.spawnedByPaneId } : {}) } } : null
    },
    setLeafAccountPlacement: (paneId: string, pl: { via: string; why?: string }) => { placements.push({ paneId, ...pl }) },
    // 652 item 1: the canonical pane of a provider root (one pane per conversation here).
    providerRootCandidates: (intent: { root: string }) => panes.filter((p) => p.claudeSessionId === intent.root).map((p) => ({ paneId: p.paneId, tabId: `t-${p.paneId}`, sessionId: p.sessionId, explicitIdentity: false, claimedRole: false, occupied: live.has(p.sessionId) })),
    findPaneBySessionId: (sid: string) => {
      const p = panes.find((x) => x.sessionId === sid)
      return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: p.cwd, accountProfileId: p.accountProfileId, title: p.displayName } } : null
    },
    get: (tabId: string) => ({ cwd: panes.find((p) => `t-${p.paneId}` === tabId)?.cwd }),
    getTabDomainId: () => 'proj',
    snapshot: () => ({ tabs: {} }),
    findLeafBySession: (sid: string) => { const p = panes.find((x) => x.sessionId === sid); return p ? { tabId: `t-${p.paneId}`, paneId: p.paneId } : null },
    relaunchOnAccount: (_tabId: string, paneId: string, profileId: string, opts?: { human?: boolean }) => {
      relaunches.push({ paneId, ...(opts?.human !== undefined ? { human: opts.human } : {}) })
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
vi.mock('../agent-interactions', () => ({
  interactions: () => ({ list: async (q: { target?: string; status?: string }) => delegations.filter((d) => (d.target.paneId ?? d.target.sessionId) === q.target && (!q.status || d.status === q.status)) }),
}))
// 652: the target's fresh week left, per account (null = unknown or stale), read by the rule and by the move's own gate.
vi.mock('./account-facts', async (orig) => ({
  ...(await orig<typeof import('./account-facts')>()),
  headroomFor: (id: string) => {
    const w = weekLeft.has(id) ? weekLeft.get(id)! : null
    return { weekLeftPercent: w, fiveHourLeftPercent: null, resetsAt: null, stale: false, observedAt: NOW }
  },
}))
const blockers = new Map<string, { code: string; words: string }>()
// 652 r2 (Codex): the history scope and the archive restore, observed (a secondary instance's scope is a folder-name rule).
const outOfScope = new Set<string>()
const restores: Array<{ root: string; sessionId: string; folders?: readonly string[] }> = []
vi.mock('../history-scope', async (orig) => ({ ...(await orig<typeof import('../history-scope')>()), claudeFolderMayBeInScope: (name: string) => !outOfScope.has(name) }))
vi.mock('../transcript-archive/core', async (orig) => {
  const real = await orig<typeof import('../transcript-archive/core')>()
  return { ...real, restoreSessionInRootSync: (root: string, sessionId: string, folders?: readonly string[]) => { restores.push({ root, sessionId, folders }); return real.restoreSessionInRootSync(root, sessionId, folders) } }
})
vi.mock('./routing-host', async (orig) => ({ ...(await orig<typeof import('./routing-host')>()), liveAccountBlockers: () => blockers }))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { registerAutoSwitchHandlers } from './autoswitch-host'
import { setNewAgentRouter, __resetEffectiveDefaultGuard } from './identity-host'
import { moveWhenIdle, requestAgentMove, stopMoveWhenIdle } from './move-when-idle-host'
import { prepareResumeAccount } from './resume-account-host'
import { registerAccountSwitchHandlers } from './switch-host'
import { ACCOUNT_SWITCH_IPC } from '../../../shared/accounts'
import { decideJudge, listJudge } from '../judge-service'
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
  panes.length = 0; quotas.clear(); live.clear(); released.length = 0; queued.length = 0; toasts.length = 0; warnings.length = 0; relaunches.length = 0
  for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
  __resetEffectiveDefaultGuard()
  __setJudgeStorePathsForTest(join(dir, `judge-cards-${n}.json`), join(dir, `judge-${n}`))
  store.setAutoSwitch({ enabled: true, profileIds: [DEFAULT_CLAUDE_ACCOUNT_ID, max2], thresholdPercent: 95, acceptPolicy: true }, NOW)
  registerAutoSwitchHandlers({ handle: () => {} })
  const proj = join(dir, 'accounts', 'default', 'projects', '-proj')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, 'conv-1.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  placements.length = 0; delegations.length = 0; weekLeft.clear(); blockers.clear(); outOfScope.clear(); restores.length = 0
  for (const c of ['conv-1', 'conv-2', 'conv-lead']) writeFileSync(join(proj, `${c}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  panes.push({ paneId: 'lead', sessionId: 'pty-lead', kind: 'claude', claudeSessionId: 'conv-lead', displayName: 'Lena T. (PM)', cwd: '/proj' })
  panes.push({ paneId: 'p1', sessionId: 'pty-1', kind: 'claude', claudeSessionId: 'conv-1', displayName: 'Builder', cwd: '/proj', spawnedByPaneId: 'lead' })
  panes.push({ paneId: 'p2', sessionId: 'pty-2', kind: 'claude', claudeSessionId: 'conv-2', displayName: 'Reviewer', cwd: '/proj' })
  panes.push({ paneId: 'other', sessionId: 'pty-other', kind: 'claude', claudeSessionId: 'conv-other', displayName: 'Other Lead', cwd: '/proj' })
  for (const p of panes) live.set(p.sessionId, { state: 'idle', draft: false })
  weekLeft.set(max2, 50)
})
afterEach(() => { stopMoveWhenIdle(); setNewAgentRouter(null); setAccountStoreForTests(null); __setJudgeStorePathsForTest(null, null) })


const LEAD = { paneId: 'lead', proven: true }
async function settle() { await new Promise((res) => setTimeout(res, 20)) }

describe('652 (card 47ecd39f): a lead moves its OWN agents with no card; everyone else still asks the founder', () => {
  it('own agent (spawn record), now: moved with no card, logged, and the agent names the lead that moved it', async () => {
    const r = await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller: LEAD })
    expect(r).toMatchObject({ ok: true, toId: max2 })
    expect(listJudge()).toEqual([])
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBe(max2)
    expect(placements.at(-1)).toMatchObject({ paneId: 'p1', via: 'moved', why: 'moved here by Lena T. (PM), which started it (no card: 50 % of the week left)' })
  })

  it('own agent (spawn record), when idle: queued with no card and moved at once (idle), with the same line', async () => {
    const r = await requestAgentMove({ paneId: 'p1', account: 'MAX2', when: 'idle', caller: LEAD })
    expect(r.ok).toBe(true)
    expect(listJudge()).toEqual([])
    await vi.waitFor(() => expect(released).toEqual(['pty-1']), { timeout: 5_000 })
    expect(placements.at(-1)?.why).toMatch(/^moved here by Lena T\. \(PM\), which started it/)
  })

  it("own agent by the delegation ledger (no spawn record): no card; a delegation from someone else doesn't count", async () => {
    delegations.push({ kind: 'delegation', status: 'delivered', source: { paneId: 'other' }, target: { paneId: 'p2' } })
    await requestAgentMove({ paneId: 'p2', account: 'MAX2', caller: LEAD })
    expect(listJudge()).toHaveLength(1) // not the lead's: a card
    await settle()
    for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
    delegations.push({ kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'p2' } })
    const r = await requestAgentMove({ paneId: 'p2', account: 'MAX2', caller: LEAD })
    expect(r).toMatchObject({ ok: true, toId: max2 })
    expect(placements.at(-1)?.why).toMatch(/which delegated to it/)
  })

  it.each([
    ['another lead (not its owner)', { paneId: 'other', proven: true }, 'the caller did not start this agent and never delegated to it'],
    ['an unidentified caller', { paneId: null, proven: false }, 'no workspace pane identified the caller'],
    ["a spoof: the lead's pane in the header, no matching token", { paneId: 'lead', proven: false }, "the caller's pane could not be proven"],
  ])('now from %s: NOT moved, the founder gets a card saying why', async (_name, caller, why) => {
    const r = await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller })
    expect(r).toMatchObject({ ok: true, queued: true, pending: { status: 'awaiting-confirm' } })
    expect((r as { notice: string }).notice).toMatch(/^Not moved yet: /)
    const [card] = listJudge()
    expect(card.key).toBe('move-when-idle:p1')
    expect(readFileSync((card.artifacts[0] as { snapshot: string }).snapshot, 'utf8')).toContain(why)
    await moveWhenIdle().tick()
    expect(released).toEqual([])
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBeUndefined()
  })

  it('the lead moving itself gets a card', async () => {
    await requestAgentMove({ paneId: 'lead', account: 'MAX2', caller: LEAD })
    expect(listJudge()[0].title).toBe('Lena T. (PM) needs a decision: move itself to MAX2')
    expect(released).toEqual([])
  })

  it('own agent to a target at or under 10 %: a card naming the number; the founder approves → it moves (his approval is the confirmation)', async () => {
    weekLeft.set(max2, 6)
    const r = await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller: LEAD })
    expect(r).toMatchObject({ ok: true, queued: true, pending: { status: 'awaiting-confirm', confirmLowQuota: 6 } })
    const [card] = listJudge()
    expect(readFileSync((card.artifacts[0] as { snapshot: string }).snapshot, 'utf8')).toContain('MAX2 has 6 % of its week left (10 % or less)')
    expect(released).toEqual([])
    await decideJudge(card.id, { choice: 'approve' }, 'api')
    await vi.waitFor(() => expect(released).toEqual(['pty-1']), { timeout: 5_000 })
  })

  it('own agent to exactly 10 %, or to an account with no fresh reading: a card', async () => {
    weekLeft.set(max2, 10)
    await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller: LEAD })
    expect(listJudge()).toHaveLength(1)
    await settle()
    for (const m of moveWhenIdle().list()) moveWhenIdle().cancel(m.paneId)
    weekLeft.set(max2, null)
    await requestAgentMove({ paneId: 'p1', account: 'MAX2', when: 'idle', caller: LEAD })
    expect(readFileSync((listJudge().find((c) => c.state === 'pending')!.artifacts[0] as { snapshot: string }).snapshot, 'utf8')).toContain('MAX2 has no fresh reading of its week')
    expect(released).toEqual([])
  })

  it("a non-owner's move that also changes the model is refused (a card can't carry a model change); the model alone still runs", async () => {
    const r = await requestAgentMove({ paneId: 'p1', account: 'MAX2', model: 'claude-fable-5-1', caller: { paneId: 'other', proven: true } })
    expect(r).toMatchObject({ ok: false })
    expect((r as { error: string }).error).toMatch(/^not moved: the caller did not start this agent/)
    expect(listJudge()).toEqual([])
    expect(released).toEqual([])
  })
})

// 724b r3 (Codex review, required fix 3): only a real human ask relaunches at the human's tier in the slot queue; an
// agent's move, with no card, waits behind spawns like any agent's start.
describe("724b r3: a move's origin reaches the relaunch", () => {
  it("the pane menu (the human's IPC): the human tier", async () => {
    const handlers = new Map<string, (e: unknown, input: unknown) => Promise<unknown>>()
    registerAccountSwitchHandlers({ handle: (ch: string, fn: (e: unknown, input: unknown) => Promise<unknown>) => { handlers.set(ch, fn) } } as never)
    expect(await handlers.get(ACCOUNT_SWITCH_IPC.switch)!({}, { paneId: 'p1', account: max2 })).toMatchObject({ ok: true })
    expect(relaunches).toEqual([{ paneId: 'p1', human: true }])
  })
  it('an agent moving its own agent now, with no card (move-when-idle-host requestAgentMove): not the human tier', async () => {
    expect(await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller: LEAD })).toMatchObject({ ok: true })
    expect(relaunches).toEqual([{ paneId: 'p1' }])
  })
  it('an agent moving its own agent when idle, with no card: not the human tier either', async () => {
    await requestAgentMove({ paneId: 'p1', account: 'MAX2', when: 'idle', caller: LEAD })
    await vi.waitFor(() => expect(relaunches).toHaveLength(1), { timeout: 5_000 })
    expect(relaunches).toEqual([{ paneId: 'p1' }])
  })
  it("an agent's request the founder approved on its card: the human tier", async () => {
    await requestAgentMove({ paneId: 'p1', account: 'MAX2', caller: { paneId: 'other', proven: true } })
    expect(relaunches).toEqual([])
    await decideJudge(listJudge()[0].id, { choice: 'approve' }, 'api')
    await vi.waitFor(() => expect(relaunches).toHaveLength(1), { timeout: 5_000 })
    expect(relaunches).toEqual([{ paneId: 'p1', human: true }])
  })
})

describe('652 item 1: openClaudePane({ resumeSessionId, account }) resumes on that account', () => {
  const intent = (root: string) => ({ provider: 'claude' as const, root })
  const asleep = (paneId: string) => { live.delete(panes.find((p) => p.paneId === paneId)!.sessionId) }

  it("the lead's pane named without its pane token (spoof-safe default): the founder's card, nothing moves or wakes", async () => {
    asleep('p1')
    const r = await prepareResumeAccount({ intent: intent('conv-1'), account: 'MAX2', callerPaneId: 'lead', token: undefined })
    expect(r.stop?.status).toBe(202)
    expect(listJudge()).toHaveLength(1)
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBeUndefined()
  })

  it('proven lead, named account: moved (copied + re-pinned) with no card, and the reply says where', async () => {
    asleep('p1')
    const { mintPaneToken } = await import('../pane-token')
    const { token } = mintPaneToken('pty-lead')
    const r = await prepareResumeAccount({ intent: intent('conv-1'), account: 'MAX2', callerPaneId: 'lead', token })
    expect(r.stop).toBeUndefined()
    expect(r).toMatchObject({ note: { id: max2, label: 'MAX2', chosen: 'named' } })
    expect(listJudge()).toEqual([])
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBe(max2)
    expect(existsSync(join(store.claudeDirFor(store.get(max2)!), 'projects', '-proj', 'conv-1.jsonl'))).toBe(true)
  })

  it("someone else's agent on a named account: the founder's card, and the pane stays asleep", async () => {
    asleep('p1')
    const { mintPaneToken } = await import('../pane-token')
    const r = await prepareResumeAccount({ intent: intent('conv-1'), account: 'MAX2', callerPaneId: 'other', token: mintPaneToken('pty-other').token })
    expect(r.stop).toMatchObject({ status: 202, body: { resumed: false } })
    expect(String(r.stop!.body.notice)).toMatch(/stays asleep/)
    expect(listJudge()).toHaveLength(1)
    expect(released).toEqual([])
  })

  it('no account named, its account at its limit: the lead\'s builder resumes on the account with the most room, and the reply says which and why', async () => {
    asleep('p1')
    blockers.set(DEFAULT_CLAUDE_ACCOUNT_ID, { code: 'limit-stop', words: 'hit its usage limit' })
    const { mintPaneToken } = await import('../pane-token')
    const r = await prepareResumeAccount({ intent: intent('conv-1'), callerPaneId: 'lead', token: mintPaneToken('pty-lead').token })
    expect(r).toMatchObject({ note: { id: max2, chosen: 'headroom', why: 'its account hit its usage limit; MAX2 has 50 % of its week left' } })
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBe(max2)
  })

  it("no account named, its account at its limit, not the caller's agent: resumes as before, told where the room is (no surprise card)", async () => {
    asleep('p1')
    blockers.set(DEFAULT_CLAUDE_ACCOUNT_ID, { code: 'zero-week', words: 'has 0 % of its week left' })
    const r = await prepareResumeAccount({ intent: intent('conv-1'), callerPaneId: null })
    expect(r).toMatchObject({ note: { chosen: 'pinned' } })
    expect((r as { note: { note: string } }).note.note).toMatch(/MAX2 has 50 % of its week left\. Not moved: unidentified/)
    expect(listJudge()).toEqual([])
    expect(panes.find((p) => p.paneId === 'p1')!.accountProfileId).toBeUndefined()
  })

  it('no pane holds the conversation: the new pane opens on the named account with the conversation copied there first', async () => {
    const max3 = store.create('MAX3')
    const uuid = '11111111-2222-3333-4444-555555555555'
    const from = join(store.claudeDirFor(max3), 'projects', '-elsewhere')
    mkdirSync(from, { recursive: true })
    writeFileSync(join(from, `${uuid}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
    const r = await prepareResumeAccount({ intent: intent(uuid), account: 'MAX2', callerPaneId: null })
    expect(r).toMatchObject({ account: max2, note: { id: max2, chosen: 'named', from: 'MAX3' } })
    expect(existsSync(join(store.claudeDirFor(store.get(max2)!), 'projects', '-elsewhere', `${uuid}.jsonl`))).toBe(true)
  })

  it('r2 (Codex): only the in-scope folder holding the conversation is restored; an out-of-scope one is never touched', async () => {
    const max3 = store.create('MAX3')
    const uuid = '22222222-3333-4444-5555-666666666666'
    const root = join(store.claudeDirFor(max3), 'projects')
    for (const f of ['-elsewhere', '-proj']) mkdirSync(join(root, f), { recursive: true })
    writeFileSync(join(root, '-elsewhere', `${uuid}.jsonl`), '{"type":"user","message":{"role":"user","content":"private"}}\n')
    // A secondary instance whose projects exclude -elsewhere: refused, and no restore ran anywhere.
    outOfScope.add('-elsewhere')
    const refused = await prepareResumeAccount({ intent: intent(uuid), account: 'MAX2', callerPaneId: null })
    expect(refused.stop?.status).toBe(409)
    expect(String(refused.stop?.body.error)).toMatch(/in this instance's projects/)
    expect(restores.filter((r) => r.sessionId === uuid)).toEqual([])
    expect(existsSync(join(store.claudeDirFor(store.get(max2)!), 'projects', '-elsewhere', `${uuid}.jsonl`))).toBe(false)
    // In scope: the restore is asked for that one folder only.
    outOfScope.clear()
    writeFileSync(join(root, '-proj', 'other.jsonl'), '{}\n')
    expect(await prepareResumeAccount({ intent: intent(uuid), account: 'MAX2', callerPaneId: null })).toMatchObject({ account: max2 })
    expect(restores.filter((r) => r.sessionId === uuid)).toEqual([{ root, sessionId: uuid, folders: ['-elsewhere'] }])
  })

  it('an unknown account is refused before anything wakes; the same account resumes as it is', async () => {
    expect((await prepareResumeAccount({ intent: intent('conv-1'), account: 'nope', callerPaneId: 'lead' })).stop?.status).toBe(400)
    expect(await prepareResumeAccount({ intent: intent('conv-1'), account: DEFAULT_CLAUDE_ACCOUNT_ID, callerPaneId: 'lead' })).toEqual({})
  })
})
