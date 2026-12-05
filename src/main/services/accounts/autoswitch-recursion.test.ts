import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'node:crypto'

// Installed founder.147: the founder enabled auto-switch and every path that
// asked for the default account overflowed the stack —
//   buildChips → effectiveDefaultId → routeNewAgent → exhausted → quota →
//   quotaMap → accountChipsSnapshot → buildChips → …
// This test wires the REAL host modules the way index.ts/handlers.ts do
// (registerAutoSwitchHandlers installs the router; chips, the accounts list,
// the spawn default and the evaluation loop all run against it) with the app
// surfaces mocked, and asserts none of them recurses.

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-autoswitch-recursion-')))
const panes: Array<{ paneId: string; sessionId: string; kind: 'claude'; claudeSessionId: string; accountProfileId?: string; displayName: string }> = []
const quotas = new Map<string, { usedPercent: number; observedAt: number }>()
const NOW = 1_800_000_000_000
const toasts: unknown[] = []

vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: (m: string) => warnings.push(m), error: () => {}, debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../toast', () => ({ pushToast: (t: unknown) => toasts.push(t) }))
vi.mock('../conversation-tail', () => ({ readConversationTail: async () => ({ lines: [] }), resolveConversationPath: async () => null }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('../tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => panes.map((p) => ({ ...p, tabId: `t-${p.paneId}` })),
    findPaneById: (id: string) => { const p = panes.find((x) => x.paneId === id); return p ? { tabId: `t-${id}`, leaf: { id, sessionId: p.sessionId, claudeSessionId: p.claudeSessionId, cwd: '/proj' } } : null },
  },
}))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    getAgentStates: () => Object.fromEntries(panes.map((p) => [p.sessionId, 'idle'])),
    // 688: p1 is stopped at its usage limit while it is on the default (the only kind of pane auto-switch moves).
    getMoveSnapshot: (sid: string) => { const p = panes.find((x) => x.sessionId === sid); return { state: 'idle', draft: false, ...((p?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) === DEFAULT_CLAUDE_ACCOUNT_ID ? { capacityStop: { kind: 'usage', at: 1 } } : {}) } },
    typeSubmit: async () => {},
  },
}))
vi.mock('../agent-activity/claude-plan-usage', () => ({
  claudePlanUsageQuota: (sid: string | null) => {
    const q = sid ? quotas.get(sid) : null
    return q ? { accountKey: createHash('sha256').update(resolve(store.claudeDirFor(store.get(panes.find(p => p.claudeSessionId === sid)?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)!))).digest('hex'), source: 'claude-statusline', sessionId: sid, observedAt: q.observedAt, stale: false, windows: [{ kind: 'five_hour', windowMinutes: 300, usedPercent: q.usedPercent, resetsAt: Math.floor(NOW / 1000) + 3600, expired: false }] } : null
  },
}))
// Every profile is signed in as its own account: the fingerprint is the directory.
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { return { state: 'signed-in', fp: path.replace(/[\\/]\.claude\.json$/, '').replace(/[^a-z0-9]/gi, '').slice(-10).padStart(10, 'x'), orgFp: null } } },
}))
vi.mock('./switch-host', () => ({ moveAgentToAccount: async (r: { paneId: string; account: string }) => { moves.push(r); const p = panes.find((x) => x.paneId === r.paneId); if (p) p.accountProfileId = r.account; return { ok: true, toId: r.account } } }))

const warnings: string[] = []
const moves: Array<{ paneId: string; account: string }> = []

import { AccountStore, setAccountStoreForTests } from './profiles'
import { registerAutoSwitchHandlers, autoSwitch, scheduleAutoSwitchEvaluation } from './autoswitch-host'
import { accountChipsSnapshot } from './chips-host'
import { accountsHost } from './accounts-ipc'
import { effectiveDefaultId, storedDefaultId, setNewAgentRouter, __resetEffectiveDefaultGuard } from './identity-host'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let store: AccountStore
let max2: string
let n = 0

beforeEach(() => {
  n++
  store = new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`) })
  setAccountStoreForTests(store)
  max2 = store.create('MAX2').id
  panes.length = 0
  quotas.clear()
  toasts.length = 0
  moves.length = 0
  warnings.length = 0
  __resetEffectiveDefaultGuard()
  // The founder's setting at 18:38: default + MAX2, threshold 95, policy accepted.
  store.setAutoSwitch({ enabled: true, profileIds: [DEFAULT_CLAUDE_ACCOUNT_ID, max2], thresholdPercent: 95, acceptPolicy: true }, NOW)
  // As handlers.ts does at boot: install the router.
  registerAutoSwitchHandlers({ handle: () => {} })
})
afterEach(() => { setNewAgentRouter(null); setAccountStoreForTests(null) })

function fleet(defaultUsed: number, max2Used: number) {
  panes.push({ paneId: 'p1', sessionId: 'pty-1', kind: 'claude', claudeSessionId: 'conv-1', displayName: 'A' })
  panes.push({ paneId: 'p2', sessionId: 'pty-2', kind: 'claude', claudeSessionId: 'conv-2', accountProfileId: max2, displayName: 'B' })
  quotas.set('conv-1', { usedPercent: defaultUsed, observedAt: NOW - 60_000 })
  quotas.set('conv-2', { usedPercent: max2Used, observedAt: NOW - 60_000 })
}

describe('auto-switch on, chips + routing wired together (the 147 cycle)', () => {
  it('chips, the accounts list, the spawn default and the evaluation loop all return; the default is exhausted, MAX2 has headroom', async () => {
    fleet(97, 40)
    // Chips: the STORED default marks the chip; where auto-switch routes is a separate field.
    const chips = accountChipsSnapshot()
    expect(chips.chips.map((c) => [c.id, c.isDefault, c.quota?.binding?.usedPercent])).toEqual([[DEFAULT_CLAUDE_ACCOUNT_ID, true, 97], [max2, false, 40]])
    expect(chips.autoSwitchTarget).toBe(max2)
    // A new agent goes to MAX2; the stored default is unchanged.
    expect(storedDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(effectiveDefaultId()).toBe(max2)
    // The accounts list (/api/accounts and the Accounts UI go through the same default).
    const list = accountsHost.list()
    expect(list.ok && list.snapshot.defaultId).toBe(max2)
    expect(list.ok && list.snapshot.pendingDefaultId).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    // The evaluation loop (what main.log showed failing 18×).
    const batches = await autoSwitch().onReadings()
    expect(batches.map((b) => [b.fromId, b.toId, b.paneIds])).toEqual([[DEFAULT_CLAUDE_ACCOUNT_ID, max2, ['p1']]])
    expect(moves).toEqual([{ paneId: 'p1', account: max2, reason: 'auto-limit' }])
    // Nothing re-entered the guard.
    expect(warnings.filter((w) => /re-entered/.test(w))).toEqual([])
    // Chips again after the move: still no recursion, the target field clears once the default recovers.
    quotas.set('conv-1', { usedPercent: 20, observedAt: NOW })
    await new Promise((r) => setTimeout(r, 1100)) // the router's readings cache
    expect(accountChipsSnapshot().autoSwitchTarget).toBeUndefined()
    expect(effectiveDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
  })

  it('with both accounts under the threshold nothing routes and the chips show no target', () => {
    fleet(50, 40)
    expect(accountChipsSnapshot().autoSwitchTarget).toBeUndefined()
    expect(effectiveDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
  })

  it('the debounced evaluation timer resolves without throwing', async () => {
    vi.useFakeTimers()
    try {
      fleet(97, 40)
      await vi.advanceTimersByTimeAsync(1100) // past the router's 1 s readings cache from the previous case
      scheduleAutoSwitchEvaluation(10)
      await vi.advanceTimersByTimeAsync(50)
      expect(warnings.filter((w) => /evaluation failed/.test(w))).toEqual([])
      expect(moves).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('defense in depth: a router that asks for the effective default again gets the stored default, one warning, no throw', () => {
    fleet(97, 40)
    let depth = 0
    setNewAgentRouter((id) => { depth++; return depth > 3 ? id : effectiveDefaultId() })
    expect(effectiveDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(depth).toBe(1)
    expect(effectiveDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(warnings.filter((w) => /re-entered/.test(w))).toHaveLength(1)
    // And a router that throws never breaks the caller.
    setNewAgentRouter(() => { throw new Error('boom') })
    expect(effectiveDefaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(accountChipsSnapshot().chips).toHaveLength(2)
  })
})
