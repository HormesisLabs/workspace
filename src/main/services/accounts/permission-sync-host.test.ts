import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
// 207 is founder-only since G1b A4: these cases are the founder build's (public: permission-sync.public.g1b.test.ts).
vi.mock('../../../shared/feature-flags', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})

import { AccountsHost } from './accounts-ipc'
import { AccountStore, setAccountStoreForTests } from './profiles'
import { setPermissionSyncForTests, startPermissionSync, stopPermissionSync, syncProfilePermissions } from './permission-sync-host'
import type { AccountProfile } from '../../../shared/accounts'
import { GlobalConfigRefusedError } from '../instance'

/**
 * 207 wiring: the REAL AccountsHost + AccountStore + permission-sync host on
 * temp dirs. Every provisioning path ends with the sync; the boot start syncs
 * every profile; a secondary instance writes nothing.
 */

let root: string
let claudeDir: string
let store: AccountStore
const ALLOW = ['Bash(git status:*)', 'Read']

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

/** Stands in for provisionClaudeProfile: seeds settings.json only when missing, without any permissions. */
const provision = vi.fn(async (profile: AccountProfile) => {
  const file = join(profile.configDir as string, 'settings.json')
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ hooks: { Stop: [] }, seeded: true }), 'utf8')
  return { configDir: profile.configDir as string, linked: [], seededSettings: true, seededMcp: false, trustedAdded: 0, mcp: 'installed', hooks: 'installed', statusLine: 'skipped' as const, errors: [] }
})

function host(): AccountsHost {
  return new AccountsHost({ store: () => store, provision, openLoginPane: () => ({ tabId: 't', paneId: 'p' }), syncPermissions: syncProfilePermissions })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-permsync-host-'))
  claudeDir = join(root, 'claude')
  mkdirSync(claudeDir)
  writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ permissions: { allow: ALLOW, deny: ['Bash(rm:*)'], defaultMode: 'acceptEdits' }, env: { X: '1' } }), 'utf8')
  store = new AccountStore({ file: () => join(root, 'profiles.json'), accountsRoot: () => join(root, 'accounts'), defaultClaudeDir: () => claudeDir })
  setAccountStoreForTests(store)
  setPermissionSyncForTests(null)
  provision.mockClear()
})
afterEach(() => {
  stopPermissionSync()
  setPermissionSyncForTests(null)
  setAccountStoreForTests(null)
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  rmSync(root, { recursive: true, force: true })
})

describe('permission sync wiring', () => {
  it('a newly created account gets ONLY the allow rules, after its settings.json was seeded', async () => {
    const r = await host().create('Client B')
    expect(r.ok).toBe(true)
    const dir = (r as { profile: AccountProfile }).profile.configDir as string
    expect(json(join(dir, 'settings.json'))).toEqual({ hooks: { Stop: [] }, seeded: true, permissions: { allow: ALLOW } })
  })

  it('an imported account gets them through provisionOne (the discovery import path)', async () => {
    const own = join(root, 'imported')
    mkdirSync(own)
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ permissions: { allow: ['Own'] } }), 'utf8')
    const profile = store.importExisting('Imported', own)
    await host().provisionOne(profile)
    expect(json(join(own, 'settings.json'))).toEqual({ permissions: { allow: ['Own', ...ALLOW] } })
  })

  it('boot start syncs every existing profile, and the default profile (the source) is left alone', () => {
    const a = store.create('A')
    const b = store.create('B')
    writeFileSync(join(a.configDir as string, 'settings.json'), JSON.stringify({ model: 'sonnet' }), 'utf8')
    const before = readFileSync(join(claudeDir, 'settings.json'), 'utf8')
    expect(startPermissionSync()).toBe(true)
    expect(json(join(a.configDir as string, 'settings.json'))).toEqual({ model: 'sonnet', permissions: { allow: ALLOW } })
    expect(json(join(b.configDir as string, 'settings.json'))).toEqual({ permissions: { allow: ALLOW } })
    expect(readFileSync(join(claudeDir, 'settings.json'), 'utf8')).toBe(before)
  })

  it('a secondary (demo) instance writes nothing: not at boot, not on create', async () => {
    process.env.HORMESIS_SECONDARY_INSTANCE = '1'
    // F4-r3: a secondary cannot even create a profile (instance.ts gate), so
    // there is nothing for the sync to reach; the boot start stays off too.
    expect(() => store.create('A')).toThrow(GlobalConfigRefusedError)
    expect(startPermissionSync()).toBe(false)
    await host().create('B').catch(() => undefined)
    expect(existsSync(join(root, 'accounts'))).toBe(false)
    expect(provision).not.toHaveBeenCalled()
  })
})
