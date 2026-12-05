import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// G2a (357 pre-release, AUDIT-A-WRITES-CODEX.md A5–A7): Remove touches only what Workspace wrote. The real consent
// module, the real installers and removers, the real account store and provisioning, against a throwaway HOME and
// userData; nothing here reads or writes the developer's own ~/.claude, ~/.claude.json, ~/.codex or ~/.agents.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g2a-home-')))
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g2a-ud-')))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData, codex: false }
})

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key') }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k-secret' } }),
}))
vi.mock('./agent-adapters', () => ({
  getAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []),
  probeAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []), // G2b r2: the fresh lookup
}))

import {
  allowGlobalConfig, globalConfigConsentState, hasGlobalConfigConsent, installGlobalConfigConsentGate, removeWorkspaceConfig, _resetConsentCacheForTests,
} from './global-config-consent'
import { enableClaudeStatusLine, installIntoClaude, HOOK_MARKER } from './claude-config'
import { installIntoCodex } from './codex-config'
import { claudeSkillDir, syncClaudeSkill } from './claude-skill-sync'
import { setGlobalConfigConsentProvider } from './instance'
import { AccountStore, setAccountStoreForTests } from './accounts/profiles'
import { provisionClaudeProfile } from './accounts/provision'
import { STATUSLINE_MARKER } from './claude-statusline'
import { configBackupPath } from './config-backup'
import type { AccountProfile } from '../../shared/accounts'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const claudeSkill = () => join(claudeSkillDir(), 'SKILL.md')
const codexSkillDir = () => join(env.home, '.agents', 'skills', 'hormesis-workspace')
const codexSkill = () => join(codexSkillDir(), 'SKILL.md')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const bundled = () => readFileSync(join(process.cwd(), 'resources', 'skill', 'SKILL.md'))

/** A new launch: the record is read from disk again. */
const relaunch = () => _resetConsentCacheForTests()
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>

/** Anything of Workspace's in one Claude config folder: the MCP entry (it carries the API key), a hook, the status line. */
function workspaceIn(mcpJson: string, settings: string): string[] {
  const found: string[] = []
  if (existsSync(mcpJson)) {
    const text = readFileSync(mcpJson, 'utf8')
    if ((readJson(mcpJson).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace']) found.push('mcp entry')
    if (text.includes('k-secret')) found.push('api key')
  }
  if (existsSync(settings)) {
    const text = readFileSync(settings, 'utf8')
    if (text.includes(HOOK_MARKER)) found.push('hooks')
    if (text.includes(STATUSLINE_MARKER)) found.push('status line')
  }
  return found
}

let work = ''
let store: AccountStore

beforeEach(() => {
  env.codex = false
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  if (work) {
    try { chmodSync(join(work, 'imported', 'settings.json'), 0o600) } catch { /* not made in this test */ }
    rmSync(work, { recursive: true, force: true })
  }
  work = realpathSync(mkdtempSync(join(env.userData, '..', 'hw-g2a-work-')))
  store = new AccountStore({ file: () => join(env.userData, 'account-profiles.json') })
  setAccountStoreForTests(store)
  relaunch()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  setAccountStoreForTests(null)
  setGlobalConfigConsentProvider(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
  if (work) rmSync(work, { recursive: true, force: true })
})

/** The human's own Claude folder, imported as an account (Settings → Accounts → Import), and provisioned as the app does:
 *  the MCP entry and hooks, and the status line because "Show Claude plan usage" is on. */
async function importProfile(): Promise<{ profile: AccountProfile; mcpJson: string; settings: string }> {
  const dir = join(work, 'imported')
  mkdirSync(dir)
  const mcpJson = join(dir, '.claude.json')
  const settings = join(dir, 'settings.json')
  writeFileSync(mcpJson, JSON.stringify({ userKey: 'theirs', mcpServers: { mine: { command: '/bin/mine' } } }, null, 2))
  writeFileSync(settings, JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: 'my-status' } }, null, 2))
  const profile = store.importExisting('Imported', dir)
  await provisionClaudeProfile(profile, {
    defaultClaudeDir: join(env.home, '.claude'), defaultMcpJson: claudeJson(),
    install: (opts) => installIntoClaude(opts),
    statusLine: { enabled: () => true, enable: (t) => enableClaudeStatusLine(t) },
  })
  expect(workspaceIn(mcpJson, settings)).toEqual(['mcp entry', 'api key', 'hooks', 'status line'])
  return { profile, mcpJson, settings }
}

describe('G2a A5: Remove cleans every Claude folder Workspace installed into', () => {
  it('connect → import a profile → Remove: no Workspace entry in either folder, and the profile keeps its own keys', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    await enableClaudeStatusLine()
    expect(workspaceIn(claudeJson(), settingsJson())).toEqual(['mcp entry', 'api key', 'hooks', 'status line'])
    const p = await importProfile()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(claudeJson(), settingsJson())).toEqual([])
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
    expect(readJson(p.mcpJson)).toEqual({ userKey: 'theirs', mcpServers: { mine: { command: '/bin/mine' } } })
    expect(readJson(p.settings)).toEqual({ model: 'opus', statusLine: { type: 'command', command: 'my-status' } })
  })

  it('the same after the profile is forgotten (its folder stays on disk)', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const p = await importProfile()
    store.remove(p.profile.id)
    expect(store.snapshot().profiles.some((x) => x.id === p.profile.id)).toBe(false)
    expect(existsSync(p.mcpJson)).toBe(true)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
    expect(readJson(p.settings)).toEqual({ model: 'opus', statusLine: { type: 'command', command: 'my-status' } })
  })

  it('a folder it can\'t reach is reported and tried again by the next Remove', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const p = await importProfile()
    store.remove(p.profile.id)
    chmodSync(p.settings, 0o000)
    const first = await removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(join(work, 'imported'))
    expect(hasGlobalConfigConsent()).toBe(false)
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true) // R2 round 3: Settings offers to finish it
    chmodSync(p.settings, 0o600)
    expect(workspaceIn(p.mcpJson, p.settings)).toContain('hooks')
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined() // finished clean: the mark is cleared
  })
})

describe('G2a A6: skill refresh and Remove touch only the SKILL.md Workspace wrote', () => {
  it('Claude: a file beside the skill survives Remove; the folder stays while it holds something', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    writeFileSync(join(claudeSkillDir(), 'notes.md'), 'my notes\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(claudeSkill())).toBe(false)
    expect(readFileSync(join(claudeSkillDir(), 'notes.md'), 'utf8')).toBe('my notes\n')
  })

  it('Claude: an edited SKILL.md survives the boot refresh and Remove', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const edited = `${bundled().toString('utf8')}\n## My own rule\nAlways ask me first.\n`
    writeFileSync(claudeSkill(), edited)
    expect(syncClaudeSkill({ appPath: process.cwd() }).status).toBe('kept') // the boot refresh (index.ts refreshGlobalConfigAtBoot)
    expect(readFileSync(claudeSkill(), 'utf8')).toBe(edited)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(claudeSkill(), 'utf8')).toBe(edited)
  })

  it('Claude: a folder Workspace made is removed once empty; one the user had stays', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(claudeSkillDir())).toBe(false)
    relaunch()
    mkdirSync(claudeSkillDir(), { recursive: true }) // the user's own (empty) folder of that name
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(existsSync(claudeSkill())).toBe(true)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(claudeSkill())).toBe(false)
    expect(existsSync(claudeSkillDir())).toBe(true)
  })

  it('Codex: a file beside the skill survives Remove, and an edited SKILL.md survives the refresh and Remove', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(readFileSync(codexSkill()).equals(bundled())).toBe(true)
    writeFileSync(join(codexSkillDir(), 'notes.md'), 'codex notes\n')
    const edited = `${bundled().toString('utf8')}\nMy Codex rule.\n`
    writeFileSync(codexSkill(), edited)
    const refresh = await installIntoCodex({ onlyInstallIfMissing: true }) // the boot refresh
    expect(refresh.skill?.status).toBe('unchanged')
    expect(readFileSync(codexSkill(), 'utf8')).toBe(edited)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(codexSkill(), 'utf8')).toBe(edited)
    expect(readFileSync(join(codexSkillDir(), 'notes.md'), 'utf8')).toBe('codex notes\n')
  })

  it('Codex: an unedited skill goes, and with it the folders Workspace made for it', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(existsSync(codexSkill())).toBe(true)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(join(env.home, '.agents'))).toBe(false)
  })

  it('an install from before the ledger (bytes Workspace shipped) is still Workspace\'s: refreshed and removed', async () => {
    mkdirSync(claudeSkillDir(), { recursive: true })
    writeFileSync(claudeSkill(), bundled())
    writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { 'hormesis-workspace': { type: 'stdio', command: '/x', args: [] } } }))
    // An adopted install: the record says Allow (no version), and no skill ledger exists.
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'existing-install' }))
    relaunch()
    expect(existsSync(join(env.userData, 'workspace-skill-writes.json'))).toBe(false)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(claudeSkill())).toBe(false)
  })
})

/** Every `.bak` under HOME with its bytes. */
function bakFiles(dir = env.home, out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name)
    if (e.isDirectory()) bakFiles(path, out)
    else if (e.name.endsWith('.bak')) out[path] = readFileSync(path, 'utf8')
  }
  return out
}

describe('G2a A7: Workspace\'s backups live in userData; a .bak in HOME is the user\'s', () => {
  it('Allow writes no .bak in HOME and leaves the user\'s own .bak as it was; its copies are in userData', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(claudeJson(), JSON.stringify({ userKey: 'mine' }))
    writeFileSync(settingsJson(), JSON.stringify({ theme: 'dark' }))
    writeFileSync(`${claudeJson()}.bak`, 'my old backup\n')
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(bakFiles()).toEqual({ [`${claudeJson()}.bak`]: 'my old backup\n' })
    expect(readFileSync(configBackupPath(claudeJson()), 'utf8')).toBe(JSON.stringify({ userKey: 'mine' }))
    expect(readFileSync(configBackupPath(settingsJson()), 'utf8')).toBe(JSON.stringify({ theme: 'dark' }))
  })

  it('a backup the user makes after Allow survives Remove', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ theme: 'dark' }))
    expect((await allowGlobalConfig()).ok).toBe(true)
    writeFileSync(`${settingsJson()}.bak`, 'my copy made after Allow\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe('my copy made after Allow\n')
    expect(readFileSync(settingsJson(), 'utf8')).toBe(JSON.stringify({ theme: 'dark' }))
  })

  it('a pre-existing backup the user replaced after Allow keeps the newer copy', async () => {
    writeFileSync(claudeJson(), JSON.stringify({ userKey: 'mine' }))
    writeFileSync(`${claudeJson()}.bak`, 'older backup\n')
    expect((await allowGlobalConfig()).ok).toBe(true)
    writeFileSync(`${claudeJson()}.bak`, 'newer backup, made after Allow\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${claudeJson()}.bak`, 'utf8')).toBe('newer backup, made after Allow\n')
  })

  it('Remove gives back the original bytes, not text decoded and encoded again', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    // Latin-1 é (0xE9) inside a string: not UTF-8. Read as UTF-8 it becomes U+FFFD and is written back as EF BF BD.
    const original = Buffer.concat([Buffer.from('{"theme":"caf'), Buffer.from([0xe9]), Buffer.from('"}')])
    writeFileSync(settingsJson(), original)
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(readFileSync(settingsJson(), 'utf8')).toContain(HOOK_MARKER)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(settingsJson()).equals(original)).toBe(true)
  })
})

describe('G2a A7: a snapshot an earlier version took (its installers wrote .bak files in HOME)', () => {
  /** As 1.0.4 to R2 left it: Allow's snapshot lists the target and its .bak; the installer copied the target to .bak. */
  async function earlierAllow(bakBefore: string | null): Promise<void> {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    const s0 = JSON.stringify({ theme: 'dark' })
    writeFileSync(settingsJson(), s0)
    const snap = join(env.userData, 'global-config-snapshot')
    mkdirSync(snap, { recursive: true })
    writeFileSync(join(snap, 'f1'), s0)
    if (bakBefore !== null) writeFileSync(join(snap, 'f7'), bakBefore)
    const snapshot = {
      files: [
        { path: settingsJson(), existed: true, saved: 'f1' },
        { path: `${settingsJson()}.bak`, ...(bakBefore !== null ? { existed: true, saved: 'f7' } : { existed: false }) },
      ],
      dirs: [],
    }
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'user', version: 2, snapshot }))
    relaunch()
    await installIntoClaude({ withHooks: true })
    writeFileSync(`${settingsJson()}.bak`, s0) // what that version's installer wrote at Allow
  }

  it('a .bak with the bytes that Allow wrote stays: they can\'t be told from a copy the user made (r2, Codex 4)', async () => {
    await earlierAllow(null)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe(JSON.stringify({ theme: 'dark' }))
  })

  it('a .bak the user made after that Allow stays', async () => {
    await earlierAllow(null)
    writeFileSync(`${settingsJson()}.bak`, 'mine, after Allow\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe('mine, after Allow\n')
  })

  it('the user\'s older .bak that Allow overwrote is kept in userData (r2, Codex 4); one they replaced after Allow stays theirs', async () => {
    await earlierAllow('my backup from before\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe(JSON.stringify({ theme: 'dark' }))
    expect(readFileSync(configBackupPath(`${settingsJson()}.bak`), 'utf8')).toBe('my backup from before\n')

    rmSync(env.home, { recursive: true, force: true })
    mkdirSync(env.home, { recursive: true })
    for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
    await earlierAllow('my backup from before\n')
    writeFileSync(`${settingsJson()}.bak`, 'my newer backup\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe('my newer backup\n')
  })
})
