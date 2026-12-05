import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ClaudeMessageUsage } from '../resources/token-usage'

/**
 * Capacity host (R5a): trend samples by fingerprint + transcript messages by
 * root, attributed to the account each directory was signed in as at the time.
 * The founder's case: the default dir was account A until 10:35, then B.
 */
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-capacity-')))
const H = 3600_000, M = 60_000
const NOW = 1_800_000_000_000
const messages = new Map<string, ClaudeMessageUsage[]>()
const identities: Record<string, string> = {}

vi.mock('./codex-capacity', () => ({ codexCapacity: { read: async () => ({ id: 'codex', provider: 'codex', label: 'Codex', profileIds: [], weekLeftPercent: null, fiveHourLeftPercent: null, wallAt: null, burn: { pctPerHour60: null }, gauge: { stale: true, observedAt: null, weekResetSince: null, fiveHourResetSince: null } }) } }))

vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: () => ({ claudeMessagesByAccount: async () => messages }) }))
vi.mock('./identity', () => ({
  IdentityReader: class { read(path: string) { const id = path.includes('acct_max2') ? 'acct_max2' : 'acct_default_claude'; return { state: 'signed-in', fp: identities[id], orgFp: null } } },
}))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { accountHistory } from './history-host'
import { computeCapacity, fpAt, FP_SAMPLE_WINDOW_MS } from './capacity-host'

let store: AccountStore
beforeEach(() => {
  store = new AccountStore({ file: () => join(dir, `profiles-${Math.random()}.json`), accountsRoot: () => join(dir, 'accounts') })
  setAccountStoreForTests(store)
  messages.clear()
})

function msg(id: string, at: number, out: number): ClaudeMessageUsage { return { id, at, freshIn: 0, cacheWrite: 0, cacheRead: 0, out } }

describe('computeCapacity', () => {
  it('attributes samples and spend to ACCOUNTS by fingerprint over time (a re-signed directory never mixes two), estimates each, and writes the brief line', async () => {
    const max2 = store.create('MAX2'); const max2Id = max2.id
    // Fixture profile ids: the identity mock keys on the directory name.
    identities['acct_default_claude'] = 'bbbbbbbbbb'; identities[max2Id] = 'bbbbbbbbbb'
    const h = accountHistory()
    // 12 h of 5-minute samples on the default dir: account A until T+6h (35 % → 65 %), then B (5 % → 20 %).
    const T = NOW - 12 * H
    for (let i = 0; i <= 144; i++) {
      const at = T + i * 5 * M
      const onA = at < T + 6 * H
      h.observe('acct_default_claude', { at, fp: onA ? 'aaaaaaaaaa' : 'bbbbbbbbbb', sevenDayUsed: onA ? 35 + (i * 30) / 72 : 5 + ((i - 72) * 15) / 72, fiveHourUsed: 10 })
    }
    // Spend on the default root: 100k output tokens (500k weighted) every 5 min throughout.
    messages.set('acct_default_claude', [...Array(144)].map((_, i) => msg(`m${i}`, T + i * 5 * M + 2 * M, 100_000)))
    const snap = await computeCapacity(NOW)
    // The mock signs both directories in as B now: one account (MAX2 canonical? default first) with B's samples only.
    expect(snap.accounts).toHaveLength(2)
    expect(snap.accounts[1]).toMatchObject({ provider: 'codex', label: 'Codex' })
    const b = snap.accounts[0]
    expect(b.fpShort).toBe('bbbb')
    expect(b.profileIds.sort()).toEqual(['acct_default_claude', max2Id].sort())
    expect(b.weekLeftPercent).toBe(80)
    // B: 15 points for 72 × 500k = 36M weighted → 2.4M per % → ~240M per week; A's spend never counts for B.
    expect(b.budget.tokens!).toBeGreaterThan(200_000_000); expect(b.budget.tokens!).toBeLessThan(280_000_000)
    expect(b.budget.confidence).not.toBe('none')
    expect(b.burn.pctPerHour60!).toBeCloseTo(2.5, 0)
    expect(b.wallAt).not.toBeNull()
    expect(snap.line).toMatch(/^capacity: 80 % of the week left across 1 account, ~.* until the first wall/)
    expect(b.text).toMatch(/weighted tokens per week .* confidence · burn 2\.5 %\/h · wall in/)
  })
})

describe('fpAt (R5a r2): a directory re-signed after its last reading', () => {
  it('a sample within 30 min names the account; further away the current sign-in does; with neither, the nearest sample', () => {
    const t0 = 1_800_000_000_000
    const samples = [{ at: t0, fp: 'old' }, { at: t0 + 10 * 60_000, fp: 'old' }]
    expect(fpAt(samples, t0 + 5 * 60_000, 'new')).toBe('old')
    expect(fpAt(samples, t0 + 10 * 60_000 + FP_SAMPLE_WINDOW_MS, 'new')).toBe('old')
    expect(fpAt(samples, t0 + 4 * 3600_000, 'new')).toBe('new') // messages hours after the last reading belong to whoever is signed in now
    expect(fpAt(samples, t0 + 4 * 3600_000, null)).toBe('old')
    expect(fpAt([], t0, null)).toBeNull()
  })
})
