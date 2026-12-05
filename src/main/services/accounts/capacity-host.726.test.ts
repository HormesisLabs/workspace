import { trackTempDir } from '../../test-support/temp-dirs'
import { expect, it, vi, beforeEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ClaudeMessageUsage } from '../resources/token-usage'

/**
 * 726: the capacity view (workspace.accounts.capacity) names an account's folder whose own sign-in is known expired.
 * The founder's 30 Nov case: "Default Claude" (~/.claude) ran out while the same login worked in another folder, and
 * the view said nothing of it. Harness copied from capacity-host.test.ts.
 */
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-capacity-')))
const M = 60_000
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
import { computeCapacity } from './capacity-host'

let store: AccountStore
beforeEach(() => {
  store = new AccountStore({ file: () => join(dir, `profiles-${Math.random()}.json`), accountsRoot: () => join(dir, 'accounts') })
  setAccountStoreForTests(store)
  messages.clear()
})

it('an account row and the brief line say which of its folders has an expired sign-in; none once it works again', async () => {
  const max2 = store.create('MAX2')
  identities['acct_default_claude'] = 'bbbbbbbbbb'; identities[max2.id] = 'bbbbbbbbbb' // one login, two folders
  const before = await computeCapacity(NOW)
  expect(before.accounts[0].signInExpired).toBeUndefined()
  expect(before.line).not.toContain('sign-in expired')
  store.noteLogin('acct_default_claude', { dir: null, stopAt: NOW - M, reason: 'time-limit' })
  const snap = await computeCapacity(NOW + 1)
  const row = snap.accounts.find((a) => a.profileIds.includes('acct_default_claude'))!
  expect(row.signInExpired).toEqual(['Default Claude'])
  expect(row.text).toContain('sign-in expired: Default Claude')
  expect(snap.line).toContain('sign-in expired: Default Claude')
  store.noteLogin('acct_default_claude', { dir: null, stopAt: NOW - M, okAt: NOW })
  const after = await computeCapacity(NOW + 2)
  expect(after.accounts.find((a) => a.profileIds.includes('acct_default_claude'))!.signInExpired).toBeUndefined()
})
