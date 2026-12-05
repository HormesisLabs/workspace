import { trackTempDir } from '../../test-support/temp-dirs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ClaudeMessageUsage } from '../resources/token-usage'

/** 576: the Fable share on the capacity snapshot, from the provider row or, without one, from the transcripts. */
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-capacity-fable-')))
const H = 3600_000, M = 60_000, D = 24 * H
const NOW = 1_800_000_000_000
const ledger = vi.hoisted(() => ({ messages: new Map<string, unknown[]>(), asked: [] as number[], fp: '', weekFails: false, history: null as unknown }))

vi.mock('./codex-capacity', () => ({ codexCapacity: { read: async () => ({ id: 'codex', provider: 'codex', label: 'Codex', profileIds: [], weekLeftPercent: null, fiveHourLeftPercent: null, gauge: { observedAt: null, stale: true, weekResetsAt: null, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: null, error: null }, samples: 0, budget: { tokens: null, low: null, high: null, intervals: 0, r2: null, confidence: 'none' }, budget5h: { tokens: null, low: null, high: null, intervals: 0, confidence: 'none' }, burn: { pctPerHour15: null, pctPerHour60: null, tokensPerMinute15: null, tokensPerMinute60: null }, wallAt: null, fiveHourFillsAt: null, tokensLeft: null, checks: [], text: '' }) } }))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(dir, 'home', '.claude.json') }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: () => ({ claudeMessagesByAccount: async (sinceMs: number) => { ledger.asked.push(sinceMs); if (ledger.weekFails && sinceMs > 24 * 3600_000) throw new Error('scan failed'); return ledger.messages } }) }))
vi.mock('./history-host', async () => { const { AccountHistory } = await import('./history'); return { accountHistory: () => (ledger.history ??= new AccountHistory({ now: () => 1_800_000_000_000 })) } })
vi.mock('./identity', () => ({ IdentityReader: class { read() { return { state: 'signed-in', fp: ledger.fp, orgFp: null } } } }))

import { AccountStore, setAccountStoreForTests } from './profiles'
import { accountHistory } from './history-host'
import { computeCapacity, FABLE_ESTIMATE_REFRESH_MS, forgetFableEstimate } from './capacity-host'

const ID = 'acct_default_claude'
const msg = (id: string, at: number, model: string): ClaudeMessageUsage => ({ id, at, freshIn: 0, cacheWrite: 0, cacheRead: 0, out: 1000, model })
let run = 0

/** 12 h of samples, 10 % → 40 % of the week, 144 Opus messages of 5,000 weighted tokens each: a budget of 2.4M. */
function aWeek(fp: string, resetsAt: number): void {
  ledger.fp = fp
  const list: ClaudeMessageUsage[] = []
  const h = accountHistory()
  for (let i = 0; i <= 144; i++) {
    const at = NOW - 12 * H + i * 5 * M
    h.observe(ID, { at, fp, sevenDayUsed: 10 + (i * 30) / 144, fiveHourUsed: null, sevenDayResetsAt: resetsAt, fiveHourResetsAt: null })
    if (i) list.push(msg(`${fp}-o${i}`, at - M, 'claude-opus-5-5'))
  }
  ledger.messages.set(ID, list)
}
const account = async (now = NOW) => (await computeCapacity(now)).accounts.find((a) => a.id === ID)!

beforeEach(() => {
  setAccountStoreForTests(new AccountStore({ file: () => join(dir, `profiles-${Math.random()}.json`), accountsRoot: () => join(dir, 'accounts') }))
  ledger.messages.clear(); ledger.asked = []; ledger.weekFails = false; ledger.history = null; forgetFableEstimate(); run++
})

describe('576 capacity: the Fable share', () => {
  it('reports the provider row in the shape the brief names, and asks the ledger for no wider window', async () => {
    const fp = `row${run}`
    aWeek(fp, NOW + 3 * D)
    accountHistory().observe(ID, { at: NOW - M, fp, source: 'idle-poll', sevenDayUsed: 40, fiveHourUsed: null, fableUsed: 30, fableResetsAt: NOW + 3 * D })
    const a = await account()
    expect(a.fable).toMatchObject({ fableSharePercent: 15, fableCapPercent: 50, limitUsedPercent: 30, confidence: 'provider', source: 'provider', resetsAt: NOW + 3 * D, stale: false })
    expect(ledger.asked.every((ms) => ms <= D)).toBe(true)
  })

  it('without a row, estimates from this week’s Fable messages over the budget', async () => {
    const fp = `est${run}`
    aWeek(fp, NOW + 3 * D)
    const list = ledger.messages.get(ID) as ClaudeMessageUsage[]
    for (let i = 0; i < 20; i++) list.push(msg(`${fp}-f${i}`, NOW - 2 * H + i * M, 'claude-fable-5-1'))
    const a = await account()
    expect(a.budget.tokens).toBeGreaterThan(2_000_000)
    expect(a.fable).toMatchObject({ source: 'estimate', confidence: 'low', fableCapPercent: 50, limitUsedPercent: null })
    expect(a.fable!.fableSharePercent).toBeCloseTo(100 * 100_000 / a.budget.tokens!, 1)
    expect(ledger.asked.some((ms) => ms === 7 * D)).toBe(true)
  })

  it('counts nothing from before the week began, and no other model', async () => {
    const fp = `old${run}`
    aWeek(fp, NOW + 6 * D) // the week began a day ago
    const list = ledger.messages.get(ID) as ClaudeMessageUsage[]
    list.push(msg(`${fp}-before`, NOW - 2 * D, 'claude-fable-5-1'))
    expect((await account()).fable).toMatchObject({ source: 'estimate', fableSharePercent: 0 })
  })

  it('has no estimate without a budget', async () => {
    ledger.fp = `none${run}`
    expect((await account()).fable).toMatchObject({ fableSharePercent: null, confidence: 'none', source: null })
    expect(ledger.asked.every((ms) => ms <= D)).toBe(true)
  })

  it('never reads a row another sign-in left on the directory', async () => {
    const other = `other${run}`, fp = `mine${run}`
    aWeek(fp, NOW + 3 * D)
    accountHistory().observe(ID, { at: NOW - M, fp: other, sevenDayUsed: 40, fiveHourUsed: null, fableUsed: 90, fableResetsAt: NOW + D })
    expect((await account()).fable?.source).toBe('estimate')
  })

  it('re-reads the week at most every half hour', async () => {
    aWeek(`cache${run}`, NOW + 3 * D)
    await account()
    await account(NOW + M)
    expect(ledger.asked.filter((ms) => ms === 7 * D)).toHaveLength(1)
    await account(NOW + FABLE_ESTIMATE_REFRESH_MS + 1)
    expect(ledger.asked.filter((ms) => ms === 7 * D)).toHaveLength(2)
  })

  it('a failed week read is unknown, never 0 %, and is tried again', async () => {
    aWeek(`fail${run}`, NOW + 3 * D)
    ledger.weekFails = true
    const a = await account()
    expect(a.budget.tokens).not.toBeNull()
    expect(a.fable).toMatchObject({ fableSharePercent: null, source: null, confidence: 'none' })
    ledger.weekFails = false
    expect((await account(NOW + M)).fable?.source).toBe('estimate')
  })
})
