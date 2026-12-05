import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

// G2a round 2 (357 pre-release): the Codex review's 5 required items, the Sonnet pass's 2, the PM's ruling on a disk
// that is not connected, and R2 round 3's N1/N2 (Allow, Remove and Finish removing one at a time). Each test was RED on
// the round-1 candidate 43f3acdb2. Same harness as global-config-consent.g2a-357.test.ts: The real consent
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
  allowGlobalConfig, globalConfigConsentState, installGlobalConfigConsentGate, removeWorkspaceConfig, _resetConsentCacheForTests,
} from './global-config-consent'
import { enableClaudeStatusLine, installIntoClaude, HOOK_MARKER } from './claude-config'
import { installIntoCodex } from './codex-config'
import { claudeSkillDir, syncClaudeSkill } from './claude-skill-sync'
import { setGlobalConfigConsentProvider } from './instance'
import { AccountStore, setAccountStoreForTests } from './accounts/profiles'
import { provisionClaudeProfile } from './accounts/provision'
import { STATUSLINE_MARKER } from './claude-statusline'
import { configBackupPath } from './config-backup'
import { _setVolumesRootForTests, pathReach } from './claude-destinations'
import type { AccountProfile } from '../../shared/accounts'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const claudeSkill = () => join(claudeSkillDir(), 'SKILL.md')
const codexSkillDir = () => join(env.home, '.agents', 'skills', 'hormesis-workspace')
const codexSkill = () => join(codexSkillDir(), 'SKILL.md')
const recordFile = () => join(env.userData, 'global-config-consent.json')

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

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
const destinationsFile = () => join(env.userData, 'claude-config-destinations.json')
const recorded = (): string[] => existsSync(destinationsFile())
  ? (readJson(destinationsFile()).destinations as Array<{ settings: string }>).map((d) => d.settings) : []
/** The default folder's MCP entry and hooks (what Allow writes there and Remove takes out). */
const defaultEntries = () => workspaceIn(claudeJson(), settingsJson()).filter((x) => x !== 'status line')

/** A Claude folder at `dir` imported as an account and provisioned as the app does (MCP entry, hooks; status line when
 *  asked). Its own `.claude.json` carries `userKey`; its settings.json is made unless the test made one (a link). */
async function importAt(dir: string, userKey: string, statusLine = true): Promise<{ profile: AccountProfile; mcpJson: string; settings: string }> {
  mkdirSync(dir, { recursive: true })
  const mcpJson = join(dir, '.claude.json')
  const settings = join(dir, 'settings.json')
  writeFileSync(mcpJson, JSON.stringify({ userKey, mcpServers: { mine: { command: '/bin/mine' } } }, null, 2))
  if (!existsSync(settings)) writeFileSync(settings, JSON.stringify({ model: 'opus' }, null, 2))
  const profile = store.importExisting(userKey, dir)
  await provisionClaudeProfile(profile, {
    defaultClaudeDir: join(env.home, '.claude'), defaultMcpJson: claudeJson(),
    install: (opts) => installIntoClaude(opts),
    ...(statusLine ? { statusLine: { enabled: () => true, enable: (t: Parameters<typeof enableClaudeStatusLine>[0]) => enableClaudeStatusLine(t) } } : {}),
  })
  expect(workspaceIn(mcpJson, settings)).toEqual(expect.arrayContaining(['mcp entry', 'api key', 'hooks']))
  return { profile, mcpJson, settings }
}

describe('G2a r2 (Codex 1, Sonnet 2, PM ruling): a folder Remove cannot reach keeps the mark and its place on the list', () => {
  // `?.`: on the round-1 candidate the seam does not exist, and each test fails on its own assertion instead.
  beforeEach(() => _setVolumesRootForTests?.(join(work, 'Volumes')))
  afterAll(() => _setVolumesRootForTests?.(null))

  it('a profile on a disk that is not connected is reported and kept, and cleaned once the disk is back', async () => {
    const disk = join(work, 'Volumes', 'Ext')
    expect((await allowGlobalConfig()).ok).toBe(true)
    const p = await importAt(join(disk, 'claude'), 'ext')
    store.remove(p.profile.id) // forgotten: only the record knows the folder now
    renameSync(disk, join(work, 'Ext-unplugged'))
    const first = await removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(join(disk, 'claude'))
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(recorded()).toContain(p.settings)
    renameSync(join(work, 'Ext-unplugged'), disk)
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
    expect(recorded()).not.toContain(p.settings)
  })

  it('a profile folder the user deleted (not on a missing disk) holds nothing of Workspace: Remove finishes', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const p = await importAt(join(work, 'deleted'), 'deleted')
    store.remove(p.profile.id)
    rmSync(join(work, 'deleted'), { recursive: true, force: true })
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(recorded()).not.toContain(p.settings)
  })

  it('a profile folder Workspace cannot open is reported, not counted as clean, and cleaned by the next Remove', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const dir = join(work, 'closed')
    const p = await importAt(dir, 'closed')
    chmodSync(dir, 0o000)
    let first
    try {
      first = await removeWorkspaceConfig()
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(first.ok).toBe(false)
    expect(first.message).toContain(dir)
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(workspaceIn(p.mcpJson, p.settings)).toContain('api key')
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
  })

  it('a forgotten profile whose parent folder cannot be opened is reported and stays on the list', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const parent = join(work, 'parent')
    const p = await importAt(join(parent, 'claude'), 'parent')
    store.remove(p.profile.id)
    chmodSync(parent, 0o000)
    let first
    try {
      first = await removeWorkspaceConfig()
    } finally {
      chmodSync(parent, 0o700)
    }
    expect(first.ok).toBe(false)
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(recorded()).toContain(p.settings)
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
  })

  it('an unreadable list of folders is reported and left as it is; nothing new is written while it is unreadable', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const p = await importAt(join(work, 'listed'), 'listed')
    store.remove(p.profile.id)
    writeFileSync(destinationsFile(), '{"destinations": [ {"mcpJson": ') // a cut-short save
    const damaged = readFileSync(destinationsFile())
    const r = await removeWorkspaceConfig()
    expect(r.ok).toBe(false)
    expect(r.message).toContain(destinationsFile())
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(readFileSync(destinationsFile()).equals(damaged)).toBe(true)
    // Allow again, then a new account folder: Workspace refuses to write where Remove could not find it later.
    expect((await allowGlobalConfig()).ok).toBe(true)
    const fresh = join(work, 'fresh')
    mkdirSync(fresh)
    await expect(installIntoClaude({ withHooks: true, paths: { mcpJson: join(fresh, '.claude.json'), settings: join(fresh, 'settings.json') } })).rejects.toThrow(/claude-config-destinations\.json/)
    expect(existsSync(join(fresh, '.claude.json'))).toBe(false)
    expect(readFileSync(destinationsFile()).equals(damaged)).toBe(true)
  })
})

describe('G2a r2 (Sonnet 1): each file of a profile is cleaned, also when it is shared with another folder', () => {
  it('a profile whose settings.json links to the default one still has its own .claude.json cleaned', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const dir = join(work, 'linked')
    mkdirSync(dir)
    symlinkSync(settingsJson(), join(dir, 'settings.json'))
    const p = await importAt(dir, 'linked', false)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(p.mcpJson, p.settings)).toEqual([])
    expect(lstatSync(p.settings).isSymbolicLink()).toBe(true)
    expect(readJson(p.mcpJson).userKey).toBe('linked')
  })

  it('two profiles sharing one settings.json both have their own .claude.json cleaned', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const shared = join(work, 'shared-settings.json')
    writeFileSync(shared, JSON.stringify({ model: 'opus' }))
    for (const name of ['one', 'two']) {
      mkdirSync(join(work, name))
      symlinkSync(shared, join(work, name, 'settings.json'))
    }
    const one = await importAt(join(work, 'one'), 'one', false)
    const two = await importAt(join(work, 'two'), 'two', false)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(one.mcpJson, one.settings)).toEqual([])
    expect(workspaceIn(two.mcpJson, two.settings)).toEqual([])
  })
})

describe('G2a r2 (Codex 2): a skill write never takes a file beside it', () => {
  it('a SKILL.md.tmp of the user\'s survives the install and a refresh, for Claude and for Codex', async () => {
    env.codex = true
    for (const dir of [claudeSkillDir(), codexSkillDir()]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'SKILL.md.tmp'), 'my draft\n')
    }
    expect((await allowGlobalConfig()).ok).toBe(true)
    for (const dir of [claudeSkillDir(), codexSkillDir()]) {
      expect(readFileSync(join(dir, 'SKILL.md.tmp'), 'utf8')).toBe('my draft\n')
      rmSync(join(dir, 'SKILL.md')) // so the refresh writes again
    }
    expect(syncClaudeSkill({ appPath: process.cwd() }).status).toBe('wrote')
    await installIntoCodex({ onlyInstallIfMissing: true })
    for (const dir of [claudeSkillDir(), codexSkillDir()]) {
      expect(readdirSync(dir).sort()).toEqual(['SKILL.md', 'SKILL.md.tmp'])
      expect(readFileSync(join(dir, 'SKILL.md.tmp'), 'utf8')).toBe('my draft\n')
    }
  })
})

describe('G2a r2 (Codex 3): the decision on the skill holds through the whole undo', () => {
  it('a SKILL.md the user edited down to a blank line survives the snapshot restore, for Claude and for Codex', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).ok).toBe(true)
    writeFileSync(claudeSkill(), '\n')
    writeFileSync(codexSkill(), '\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(claudeSkill(), 'utf8')).toBe('\n')
    expect(readFileSync(codexSkill(), 'utf8')).toBe('\n')
  })

  it('with no record of a skill write, Remove deletes no folder: an empty skill folder the user had stays', async () => {
    mkdirSync(claudeSkillDir(), { recursive: true })
    writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { 'hormesis-workspace': { type: 'stdio', command: '/x', args: [] } } }))
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'existing-install' })) // adopted, no snapshot
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(claudeSkillDir())).toBe(true)
  })
})

describe('G2a r2 (Codex 4): a .bak whose history an earlier snapshot cannot tell stays as it is', () => {
  /** As 1.0.4 to R2 left it: Allow's snapshot lists settings.json and its .bak; the installer copied the file to .bak. */
  async function earlierAllow(bakBefore: string | null): Promise<string> {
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
    return s0
  }

  it('a copy the user made after that Allow, with the bytes Allow wrote, stays', async () => {
    const s0 = await earlierAllow(null)
    writeFileSync(`${settingsJson()}.bak`, s0) // the user's own fresh copy of their settings: the same bytes
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe(s0)
  })

  it('the .bak stays as it is, and the older one that Allow overwrote is kept in Workspace\'s data folder', async () => {
    const s0 = await earlierAllow('my backup from before\n')
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(`${settingsJson()}.bak`, 'utf8')).toBe(s0)
    expect(readFileSync(configBackupPath(`${settingsJson()}.bak`), 'utf8')).toBe('my backup from before\n')
  })
})

describe('G2a r2 (Codex 5): distinct files get distinct backups', () => {
  it('two profile paths that differ only in where an underscore sits keep two copies, at install and at Remove', async () => {
    const a = join(work, 'a_b', 'profile')
    const b = join(work, 'a', 'b_profile')
    expect(configBackupPath(join(a, '.claude.json'))).not.toBe(configBackupPath(join(b, '.claude.json')))
    expect((await allowGlobalConfig()).ok).toBe(true)
    const pa = await importAt(a, 'A', false)
    const pb = await importAt(b, 'B', false)
    expect(readFileSync(configBackupPath(pa.mcpJson), 'utf8')).toMatch(/"userKey":\s*"A"/)
    expect(readFileSync(configBackupPath(pb.mcpJson), 'utf8')).toMatch(/"userKey":\s*"B"/)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    const removed = join(env.userData, 'global-config-removed')
    const copies = readdirSync(removed).flatMap((ts) => readdirSync(join(removed, ts)).map((f) => readFileSync(join(removed, ts, f), 'utf8')))
    expect(copies.some((c) => /"userKey":\s*"A"/.test(c))).toBe(true)
    expect(copies.some((c) => /"userKey":\s*"B"/.test(c))).toBe(true)
  })
})

describe('G2a r2 (R2 round 3 N1, N2): Allow, Remove and Finish removing run one at a time', () => {
  it('Allow pressed while a Remove runs: the answer on record matches what is in HOME', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    mkdirSync(`${claudeJson()}.lock`) // Claude saving: the Remove waits on its lock
    const removal = removeWorkspaceConfig()
    await tick(150)
    const allow = allowGlobalConfig()
    await tick(100)
    rmdirSync(`${claudeJson()}.lock`)
    const [r, a] = await Promise.all([removal, allow])
    expect(r.ok).toBe(true)
    expect(a.ok).toBe(true)
    // One at a time, in the order pressed: Remove ends, then Allow runs. The last answer is on record, and HOME agrees.
    const st = await globalConfigConsentState()
    expect(st.answer).toBe('allowed')
    expect(st.removeUnfinished).toBeUndefined()
    expect(defaultEntries()).toEqual(['mcp entry', 'api key', 'hooks'])
  })

  it('Finish removing pressed while the first Remove runs: Remove finishes, and the mark goes', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), '{"theme":"dark"}')
    expect((await allowGlobalConfig()).ok).toBe(true)
    mkdirSync(`${claudeJson()}.lock`)
    const one = removeWorkspaceConfig()
    await tick(150)
    const two = removeWorkspaceConfig()
    await tick(100)
    rmdirSync(`${claudeJson()}.lock`)
    expect(await Promise.all([one, two])).toEqual([{ ok: true }, { ok: true }])
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
    expect(defaultEntries()).toEqual([])
    expect(readFileSync(settingsJson(), 'utf8')).toBe('{"theme":"dark"}')
  })
})

describe('G2a r3 (Codex r2 1): a file that links to a disk that is not connected is unreachable, not gone', () => {
  beforeEach(() => _setVolumesRootForTests?.(join(work, 'Volumes')))
  afterAll(() => _setVolumesRootForTests?.(null))

  it('a profile whose .claude.json links to the disk keeps its place and the mark; cleaned once the disk is back', async () => {
    const disk = join(work, 'Volumes', 'External')
    mkdirSync(disk, { recursive: true })
    const onDisk = join(disk, 'claude.json')
    writeFileSync(onDisk, JSON.stringify({ userKey: 'ext' }, null, 2))
    const dir = join(work, 'local')
    mkdirSync(dir)
    expect((await allowGlobalConfig()).ok).toBe(true)
    symlinkSync(onDisk, join(dir, '.claude.json'))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus' }, null, 2))
    const profile = store.importExisting('local', dir)
    await provisionClaudeProfile(profile, { defaultClaudeDir: join(env.home, '.claude'), defaultMcpJson: claudeJson(), install: (o) => installIntoClaude(o) })
    expect(workspaceIn(onDisk, join(dir, 'settings.json'))).toEqual(expect.arrayContaining(['mcp entry', 'api key']))
    store.remove(profile.id)
    renameSync(disk, join(work, 'External-unplugged'))
    const first = await removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(join(dir, '.claude.json'))
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(recorded()).toContain(join(dir, 'settings.json'))
    renameSync(join(work, 'External-unplugged'), disk)
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(onDisk, join(dir, 'settings.json'))).toEqual([])
    expect(lstatSync(join(dir, '.claude.json')).isSymbolicLink()).toBe(true)
  })
})

describe('G2a r3 (Codex r2 2): a skill the removers kept is never restored over', () => {
  it('a SKILL.md of the user\'s from before Allow, edited with meaningful whitespace, keeps its exact bytes (Claude, Codex)', async () => {
    env.codex = true
    for (const dir of [claudeSkillDir(), codexSkillDir()]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'SKILL.md'), 'Always answer in French.\n')
    }
    expect((await allowGlobalConfig()).ok).toBe(true)
    for (const f of [claudeSkill(), codexSkill()]) {
      expect(readFileSync(f, 'utf8')).toBe('Always answer in French.\n') // kept at install
      writeFileSync(f, '    Always answer in French.\n') // now a Markdown code block
    }
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    for (const f of [claudeSkill(), codexSkill()]) expect(readFileSync(f, 'utf8')).toBe('    Always answer in French.\n')
  })
})

describe('G2a r3 (Codex r2 3): a shared settings.json gets the user\'s status line back', () => {
  async function linkedProfileWithStatusLine(): Promise<void> {
    const dir = join(work, 'linked-sl')
    mkdirSync(dir)
    symlinkSync(settingsJson(), join(dir, 'settings.json'))
    await importAt(dir, 'linked-sl', true)
    expect(readFileSync(settingsJson(), 'utf8')).toContain(STATUSLINE_MARKER)
  }

  it('a command set before Allow comes back when the profile\'s status line went in through a link', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ statusLine: { type: 'command', command: 'my-command' } }, null, 2))
    expect((await allowGlobalConfig()).ok).toBe(true)
    await linkedProfileWithStatusLine()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readJson(settingsJson()).statusLine).toEqual({ type: 'command', command: 'my-command' })
  })

  it('a command set after Allow, before the profile was set up, comes back too', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const now = readJson(settingsJson())
    writeFileSync(settingsJson(), JSON.stringify({ ...now, statusLine: { type: 'command', command: 'my-command' } }, null, 2))
    await linkedProfileWithStatusLine()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readJson(settingsJson()).statusLine).toEqual({ type: 'command', command: 'my-command' })
  })

  it('two profiles sharing one settings.json, status line on: the user\'s command comes back', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const shared = join(work, 'shared-sl.json')
    writeFileSync(shared, JSON.stringify({ statusLine: { type: 'command', command: 'my-command' } }, null, 2))
    for (const name of ['sl-one', 'sl-two']) {
      mkdirSync(join(work, name))
      symlinkSync(shared, join(work, name, 'settings.json'))
    }
    await importAt(join(work, 'sl-one'), 'sl-one', true)
    await importAt(join(work, 'sl-two'), 'sl-two', true)
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readJson(shared).statusLine).toEqual({ type: 'command', command: 'my-command' })
  })
})

describe('G2a r4 (Codex r3 3): a link chain that is not followed to its end is unreachable, never gone', () => {
  beforeEach(() => _setVolumesRootForTests?.(join(work, 'Volumes')))
  afterAll(() => _setVolumesRootForTests?.(null))

  it('ten links, then one into a disk that is not connected: reported and kept; cleaned once the disk is back', async () => {
    const disk = join(work, 'Volumes', 'External')
    mkdirSync(disk, { recursive: true })
    const onDisk = join(disk, 'claude.json')
    writeFileSync(onDisk, JSON.stringify({ userKey: 'ext' }, null, 2))
    const hops = join(work, 'hops')
    mkdirSync(hops)
    for (let i = 10; i >= 1; i--) symlinkSync(i === 10 ? onDisk : join(hops, `h${i + 1}`), join(hops, `h${i}`))
    const dir = join(work, 'chained')
    mkdirSync(dir)
    symlinkSync(join(hops, 'h1'), join(dir, '.claude.json'))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus' }, null, 2))
    expect((await allowGlobalConfig()).ok).toBe(true)
    const profile = store.importExisting('chained', dir)
    await provisionClaudeProfile(profile, { defaultClaudeDir: join(env.home, '.claude'), defaultMcpJson: claudeJson(), install: (o) => installIntoClaude(o) })
    expect(workspaceIn(onDisk, join(dir, 'settings.json'))).toEqual(expect.arrayContaining(['mcp entry', 'api key']))
    store.remove(profile.id)
    renameSync(disk, join(work, 'External-unplugged'))
    const first = await removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(join(dir, '.claude.json'))
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(recorded()).toContain(join(dir, 'settings.json'))
    renameSync(join(work, 'External-unplugged'), disk)
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(workspaceIn(onDisk, join(dir, 'settings.json'))).toEqual([])
  })
})

describe('G2a r4 (Codex r3 3): other chains with no definite end are unreachable too', () => {
  it('a loop, more links than macOS follows, and a folder part-way that can\'t be entered', () => {
    symlinkSync(join(work, 'loop-b'), join(work, 'loop-a'))
    symlinkSync(join(work, 'loop-a'), join(work, 'loop-b'))
    expect(pathReach(join(work, 'loop-a', 'settings.json')).reach).toBe('unreachable')
    const long = join(work, 'long')
    mkdirSync(long)
    for (let i = 40; i >= 1; i--) symlinkSync(i === 40 ? join(work, 'nowhere') : join(long, `l${i + 1}`), join(long, `l${i}`))
    expect(pathReach(join(long, 'l1')).reach).toBe('unreachable')
    const shut = join(work, 'shut')
    mkdirSync(join(shut, 'inner'), { recursive: true })
    chmodSync(shut, 0o000)
    try {
      expect(pathReach(join(shut, 'inner', 'settings.json')).reach).toBe('unreachable')
    } finally {
      chmodSync(shut, 0o700)
    }
    expect(pathReach(join(work, 'nowhere', 'settings.json')).reach).toBe('gone') // control
  })
})

describe('G2a r4 (Codex r3 1, 2): a shared settings.json keeps its undo state until it is done, and gets the latest command back', () => {
  /** A profile whose settings.json links to the user's own, its status line put in through the link. */
  async function linkedProfile(name: string): Promise<AccountProfile> {
    const dir = join(work, name)
    mkdirSync(dir)
    symlinkSync(settingsJson(), join(dir, 'settings.json'))
    return (await importAt(dir, name, true)).profile
  }
  const liveCommand = () => (readJson(settingsJson()).statusLine as { command?: string } | undefined)?.command

  it('the shared file can\'t be read: the forgotten profile that holds the user\'s command stays listed, and the retry restores it', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ statusLine: { type: 'command', command: 'my-command' } }, null, 2))
    expect((await allowGlobalConfig()).ok).toBe(true)
    const profile = await linkedProfile('shares-default')
    store.remove(profile.id)
    chmodSync(settingsJson(), 0o000)
    let first
    try {
      first = await removeWorkspaceConfig()
    } finally {
      chmodSync(settingsJson(), 0o600)
    }
    expect(first.ok).toBe(false)
    expect(recorded()).toContain(join(work, 'shares-default', 'settings.json'))
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(liveCommand()).toBe('my-command')
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
  })

  it('two saved commands: the one the user had live when Workspace last put its status line in comes back', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ statusLine: { type: 'command', command: 'old-command' } }, null, 2))
    expect((await allowGlobalConfig()).ok).toBe(true)
    await enableClaudeStatusLine() // the user's own folder: old-command saved
    writeFileSync(settingsJson(), JSON.stringify({ ...readJson(settingsJson()), statusLine: { type: 'command', command: 'new-command' } }, null, 2))
    await tick(5)
    await linkedProfile('later') // through the link: new-command saved
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(liveCommand()).toBe('new-command')
  })

  it('two saved commands and no way to tell which came last: the live setting stays and Remove says so', async () => {
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ statusLine: { type: 'command', command: 'old-command' } }, null, 2))
    expect((await allowGlobalConfig()).ok).toBe(true)
    await enableClaudeStatusLine()
    writeFileSync(settingsJson(), JSON.stringify({ ...readJson(settingsJson()), statusLine: { type: 'command', command: 'new-command' } }, null, 2))
    const profile = await linkedProfile('undated')
    for (const f of readdirSync(env.userData).filter((n) => /^claude-statusline-state.*\.json$/.test(n))) {
      const st = readJson(join(env.userData, f))
      delete st.displacedAt // as a state saved before Workspace recorded when
      writeFileSync(join(env.userData, f), JSON.stringify(st))
    }
    const live = readFileSync(settingsJson(), 'utf8')
    const r = await removeWorkspaceConfig()
    expect(r.ok).toBe(false)
    expect(r.message).toContain(settingsJson())
    expect(readJson(settingsJson()).statusLine).toEqual(JSON.parse(live).statusLine)
    expect((await globalConfigConsentState()).removeUnfinished).toBe(true)
    expect(profile.id).toBeTruthy()
    // As the message asks: the user sets their own line; the retry leaves it and finishes.
    writeFileSync(settingsJson(), JSON.stringify({ ...readJson(settingsJson()), statusLine: { type: 'command', command: 'chosen-command' } }, null, 2))
    relaunch()
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(liveCommand()).toBe('chosen-command')
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
  })
})
