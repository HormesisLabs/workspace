import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// A throwaway userData: provisioning records each folder it writes (G2a's claude-config-destinations.json).
const { USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  return { USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-g1b-a4-ud-')) }
})
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: {} }))

import { FEATURES } from '../../../shared/feature-flags'
import { AccountsHost } from './accounts-ipc'
import { AccountStore, setAccountStoreForTests } from './profiles'
import { PermissionSync } from './permission-sync'
import { setPermissionSyncForTests, startPermissionSync, stopPermissionSync, syncProfilePermissions } from './permission-sync-host'
import { provisionClaudeProfile, sanitizeSeedSettings } from './provision'
import type { AccountProfile } from '../../../shared/accounts'

/**
 * G1b A4 (public 1.0.6 pre-release audit): with the flags as the public build
 * ships them, no permission grant travels from the default Claude profile into
 * another one. Neither the 207 sync (boot, watcher, provisioning) nor the
 * settings seed of a new profile. Real AccountStore, AccountsHost, sync host
 * and provisioning, on temp folders only.
 */

let root: string
let claudeDir: string
let store: AccountStore
const DEFAULT_RULES = { allow: ['Bash(git status:*)', 'Read'], deny: ['Bash(rm:*)'], defaultMode: 'acceptEdits' }

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

const install = vi.fn(async () => ({ mcp: { status: 'installed' }, hooks: { status: 'installed' } }))

function host(): AccountsHost {
  return new AccountsHost({
    store: () => store,
    provision: (profile: AccountProfile) => provisionClaudeProfile(profile, { defaultClaudeDir: claudeDir, defaultMcpJson: join(root, '.claude.json'), install }),
    openLoginPane: () => ({ tabId: 't', paneId: 'p' }),
    syncPermissions: syncProfilePermissions,
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-g1b-a4-'))
  claudeDir = join(root, 'claude')
  mkdirSync(claudeDir)
  writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ permissions: DEFAULT_RULES, model: 'opus' }), 'utf8')
  store = new AccountStore({ file: () => join(root, 'profiles.json'), accountsRoot: () => join(root, 'accounts'), defaultClaudeDir: () => claudeDir })
  setAccountStoreForTests(store)
  // The sync the boot path starts, watching fast, with NO `allowed` override: the real gate decides.
  setPermissionSyncForTests(new PermissionSync({
    sourcePath: () => join(claudeDir, 'settings.json'),
    profileDirs: () => store.snapshot().profiles.flatMap((p) => (p.configDir ? [p.configDir] : [])),
    watchIntervalMs: 25,
  }))
  install.mockClear()
})
afterEach(() => {
  stopPermissionSync()
  setPermissionSyncForTests(null)
  setAccountStoreForTests(null)
  rmSync(root, { recursive: true, force: true })
})
afterAll(() => rmSync(USER_DATA, { recursive: true, force: true }))

describe('G1b A4: permission sync is off in a public build', () => {
  it('runs against the public flags', () => {
    expect(FEATURES.founderTools).toBe(false)
  })

  it('an edit to the default profile leaves a second profile’s rules alone (boot start + watcher)', async () => {
    const second = store.create('Second')
    const file = join(second.configDir as string, 'settings.json')
    writeFileSync(file, JSON.stringify({ permissions: { allow: ['Own'] } }), 'utf8')
    const before = readFileSync(file, 'utf8')

    expect(startPermissionSync()).toBe(false)
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ permissions: { ...DEFAULT_RULES, allow: [...DEFAULT_RULES.allow, 'Bash(curl:*)'] } }), 'utf8')
    await new Promise((r) => setTimeout(r, 300))

    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('a new profile’s seed carries no permission rules, and provisioning adds none', async () => {
    const r = await host().create('Client B')
    expect(r.ok).toBe(true)
    const dir = (r as { profile: AccountProfile }).profile.configDir as string
    const seeded = json(join(dir, 'settings.json'))
    expect(seeded.permissions).toBeUndefined()
    expect(seeded.model).toBe('opus') // the rest of the seed is unchanged
    expect(install).toHaveBeenCalled()
  })

  it('an imported profile keeps exactly its own rules', async () => {
    const own = join(root, 'imported')
    mkdirSync(own)
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ permissions: { allow: ['Own'] } }), 'utf8')
    const before = readFileSync(join(own, 'settings.json'), 'utf8')
    const imported = store.importExisting('Imported', own)
    await host().provisionOne(imported)
    expect(readFileSync(join(own, 'settings.json'), 'utf8')).toBe(before)
    expect(syncProfilePermissions(imported)?.status).toBe('disabled')
  })

  it('the founder build keeps today’s seed (behind its flag)', () => {
    expect(sanitizeSeedSettings({ permissions: DEFAULT_RULES }, { carryPermissions: true })).toEqual({ permissions: DEFAULT_RULES })
    expect(sanitizeSeedSettings({ permissions: DEFAULT_RULES, model: 'opus' })).toEqual({ model: 'opus' })
  })
})
