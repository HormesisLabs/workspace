import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// G2b (357 pre-release, blockers A8, A12, A14). The real consent module, the real installers and removers and the real
// chokepoint (instance.ts), against a throwaway HOME and userData; nothing here reads or writes the developer's own
// ~/.claude, ~/.claude.json or ~/.codex.
//  A8:  a Claude-only Allow does not cover a Codex installed later; Codex's paths stay untouched until it is answered, once.
//  A12: a user preference saved while Workspace installs or removes its entries survives (.claude.json under Claude's
//       lock, settings.json by compare-and-retry).
//  A14: the state says which CLI programs are installed (the label itself: GlobalConfigConsent.g2b-357.test.tsx).

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-g2b-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-g2b-ud-'))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData }
})

/** Which CLI programs `which` finds (the agent-adapters availability). */
const clis = vi.hoisted(() => ({ claude: true, codex: false }))
/** A12's way in between Workspace's read and its write: called on every file copy (the backups), before it is made. */
const copies = vi.hoisted(() => ({ hook: null as null | ((src: string, dest: string) => void) }))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
// RC F1: every copy goes through config-backup's private copy (read, then a fresh 0600 file), no longer fs.copyFile;
// the hook sits on those helpers, at the same moment: before the copy is made.
vi.mock('./config-backup', async (orig) => {
  const real = await orig<typeof import('./config-backup')>()
  return {
    ...real,
    backupConfigFile: async (file: string) => { copies.hook?.(file, real.configBackupPath(file)); return real.backupConfigFile(file) },
    backupConfigFileSync: (file: string) => { copies.hook?.(file, real.configBackupPath(file)); return real.backupConfigFileSync(file) },
    copyPrivateSync: (from: string, to: string) => { copies.hook?.(from, to); return real.copyPrivateSync(from, to) },
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key') }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k' } }),
}))
vi.mock('./agent-adapters', () => {
  const found = () => [
    { name: 'claude', displayName: 'Claude', available: clis.claude, binaryPath: clis.claude ? '/usr/local/bin/claude' : null },
    { name: 'codex', displayName: 'Codex', available: clis.codex, binaryPath: clis.codex ? '/usr/local/bin/codex' : null },
  ]
  return { getAvailability: async () => found(), probeAvailability: async () => found() } // G2b r2: the fresh lookup
})

import * as consent from './global-config-consent'
import { installIntoCodex } from './codex-config'
import { removeFromClaude } from './claude-config'
import { claudeSkillDir } from './claude-skill-sync'
import { runAsGlobalCleanup, setGlobalConfigConsentProvider } from './instance'
import { _setClaudeVersionProbeForTests } from './claude-capabilities'
import { installFolderTrustSources, prepareFolderTrust } from './accounts/folder-trust'
import { rewriteSettingsAtomic } from './settings-atomic-write'

const {
  adoptExistingInstall, allowGlobalConfig, claimConsentUpdate, declineGlobalConfig, globalConfigConsentState,
  hasGlobalConfigConsent, installGlobalConfigConsentGate, recheckNodeRuntime, removeWorkspaceConfig, _resetConsentCacheForTests,
} = consent

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const codexDir = () => join(env.home, '.codex')
const codexToml = () => join(codexDir(), 'config.toml')
const codexHooks = () => join(codexDir(), 'hooks.json')
const codexSkill = () => join(env.home, '.agents', 'skills')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const record = () => JSON.parse(readFileSync(recordFile(), 'utf8')) as Record<string, unknown>
const readJson = (file: string): Record<string, unknown> => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : {})
const ourMcp = (file = claudeJson()) => (readJson(file).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace']
const ourHooks = () => existsSync(settingsJson()) && readFileSync(settingsJson(), 'utf8').includes('hormesis-workspace-toast')
/** Nothing of Workspace in any of Codex's three paths. */
const codexUntouched = () => !existsSync(codexToml()) && !existsSync(codexHooks()) && !existsSync(codexSkill())

let work = ''
let project = ''
const relaunch = () => _resetConsentCacheForTests()

/** "Install Codex": its home folder and its program appear. */
function installCodex(): void {
  mkdirSync(codexDir(), { recursive: true })
  clis.codex = true
}

/** The first-run screen as the user saw it, then Allow: the answer names the paths the screen listed. */
async function allowWhatIsShown(answer: { update?: number } = {}): Promise<Awaited<ReturnType<typeof allowGlobalConfig>>> {
  const shown = (await globalConfigConsentState()).changes.map((c) => c.path)
  return allowGlobalConfig({ ...answer, shown })
}

/** What a restart does before the boot refresh: the record read afresh, then adoption (A8: the grant settled). */
async function restart(): Promise<void> {
  relaunch()
  await adoptExistingInstall()
}

/** The boot refresh's Codex step and Check again, as the app runs them after a restart. */
async function bootRefreshCodex(): Promise<void> {
  // index.ts refreshGlobalConfigAtBoot: only under the Codex grant (A8). The writer's own gate is the backstop.
  if (hasGlobalConfigConsent('codex')) await installIntoCodex({ onlyInstallIfMissing: true })
  await installIntoCodex({ onlyInstallIfMissing: true }).catch(() => null) // a button or API route: refused at the chokepoint
  await recheckNodeRuntime()
}

beforeEach(() => {
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  if (work) rmSync(work, { recursive: true, force: true })
  work = realpathSync(mkdtempSync(join(env.userData, '..', 'hw-g2b-work-')))
  project = join(work, 'project')
  mkdirSync(project)
  writeFileSync(join(env.userData, 'folder-trust-human-projects.jsonl'), `${JSON.stringify({ path: project })}\n`)
  clis.claude = true
  clis.codex = false
  copies.hook = null
  _setClaudeVersionProbeForTests(async () => null)
  relaunch()
  installGlobalConfigConsentGate()
  installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project,
    humanProjectsFile: () => join(env.userData, 'folder-trust-human-projects.jsonl'),
    claudeConfigFiles: () => [claudeJson()], codexConfigFile: codexToml, ledgerFile: () => join(env.userData, 'folder-trust-written.jsonl'),
    madeFolder: () => null, tempRoots: () => [],
    // As folder-trust-host wires it: `consented: hasFolderTrustConsent` (each call passes the provider).
    consented: consent.hasFolderTrustConsent,
  })
})
afterAll(() => {
  installFolderTrustSources(null)
  setGlobalConfigConsentProvider(null)
  _setClaudeVersionProbeForTests(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
  if (work) rmSync(work, { recursive: true, force: true })
})

describe('A8: a Claude-only Allow does not cover a Codex installed later', () => {
  it('Claude-only Allow → install Codex → restart: Codex\'s paths stay untouched, and it is asked once', async () => {
    const before = await globalConfigConsentState()
    expect(before.changes.map((c) => c.path)).toEqual([claudeJson(), settingsJson(), join(claudeSkillDir(), 'SKILL.md')])
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(ourMcp()).toBeTruthy()
    installCodex()
    await restart()
    await bootRefreshCodex()
    prepareFolderTrust({ kind: 'codex', cwd: project })
    expect(codexUntouched()).toBe(true)
    // The Claude side keeps working, untouched by the question.
    expect(hasGlobalConfigConsent()).toBe(true)
    const state = await globalConfigConsentState()
    expect(state.changes.map((c) => c.path)).toContain(codexToml())
    expect(state.uncovered).toEqual(['codex'])
    // Asked once: the first window gets it, nothing else does, and a relaunch (Esc, a quit) does not ask again.
    expect(await claimConsentUpdate()).toBe(true)
    expect(await claimConsentUpdate()).toBe(false)
    await restart()
    expect(await claimConsentUpdate()).toBe(false)
    expect((await globalConfigConsentState()).askUpdate).toBe(true) // the dialog that is open still offers Not now
    await bootRefreshCodex()
    expect(codexUntouched()).toBe(true)
  })

  it('Allow in that dialog writes Codex\'s files, and nothing asks again', async () => {
    await allowWhatIsShown()
    installCodex()
    await restart()
    expect(await claimConsentUpdate()).toBe(true)
    expect((await allowWhatIsShown({ update: 2 })).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toContain('hormesis-workspace')
    expect(record().providers).toEqual(['claude', 'codex'])
    await restart()
    expect(await claimConsentUpdate()).toBe(false)
    expect((await globalConfigConsentState()).uncovered).toBeUndefined()
  })

  it('the wizard\'s Not now over a 1.0.4 Allow (Codex never claimed) settles Codex too, when its list showed Codex', async () => {
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1_700_000_000_000, via: 'user' })) // 1.0.4's Allow: no version
    installCodex()
    await restart()
    const wizard = await globalConfigConsentState()
    expect(wizard).toMatchObject({ answer: 'allowed', earlierAllow: true, uncovered: ['codex'], askUpdate: true })
    expect(declineGlobalConfig({ update: 2, shown: wizard.changes.map((c) => c.path) })).toEqual({ ok: true })
    await restart()
    expect(await claimConsentUpdate()).toBe(false)
    expect((await globalConfigConsentState()).askUpdate).toBe(false)
    await bootRefreshCodex()
    expect(codexUntouched()).toBe(true)
    expect(hasGlobalConfigConsent()).toBe(true)
  })

  it('a Not now whose list was drawn before Codex came answers the version question only: Codex is still asked once', async () => {
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1_700_000_000_000, via: 'user' })) // 1.0.4's Allow: no version
    await restart()
    const drawnBefore = (await globalConfigConsentState()).changes.map((c) => c.path)
    installCodex()
    await restart()
    expect(declineGlobalConfig({ update: 2, shown: drawnBefore })).toEqual({ ok: true })
    await restart()
    expect(await claimConsentUpdate()).toBe(true)
    expect(await claimConsentUpdate()).toBe(false)
    expect(codexUntouched()).toBe(true)
  })

  it('Not now in that dialog: Codex stays untouched for good, Claude keeps working, Settings can still allow', async () => {
    await allowWhatIsShown()
    installCodex()
    await restart()
    expect(await claimConsentUpdate()).toBe(true)
    expect(declineGlobalConfig({ update: 2 })).toEqual({ ok: true })
    await restart()
    expect(await claimConsentUpdate()).toBe(false)
    await bootRefreshCodex()
    prepareFolderTrust({ kind: 'codex', cwd: project })
    expect(codexUntouched()).toBe(true)
    expect(hasGlobalConfigConsent()).toBe(true)
    expect((await globalConfigConsentState()).uncovered).toEqual(['codex'])
    // A second Not now for the same question is stale; Settings' Allow (no update) still works.
    expect(declineGlobalConfig({ update: 2 })).toMatchObject({ ok: false, stale: true })
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toContain('hormesis-workspace')
  })

  it('an Allow whose screen listed Codex covers it at once; an answer with no list uses main\'s list then', async () => {
    installCodex()
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toContain('hormesis-workspace')
    expect(await claimConsentUpdate()).toBe(false)
    expect(record().shown).toContain(codexToml())
    rmSync(env.home, { recursive: true, force: true })
    mkdirSync(env.home)
    rmSync(recordFile())
    relaunch()
    installCodex()
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(record().providers).toEqual(['claude', 'codex'])
  })

  it('a Codex that turns up between the screen and the click is not covered by that click', async () => {
    const shown = (await globalConfigConsentState()).changes.map((c) => c.path)
    installCodex()
    expect((await allowGlobalConfig({ shown })).ok).toBe(true)
    expect(codexUntouched()).toBe(true)
    expect(record().providers).toEqual(['claude'])
  })

  it('a record from before G2b: Codex with Workspace\'s entry stays covered; Codex without one is asked once', async () => {
    // Covered: an earlier Allow (or its boot refresh) put Workspace's entry in Codex's config. It keeps working.
    installCodex()
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'user', version: 2 }))
    relaunch()
    setGlobalConfigConsentProvider(() => true)
    await installIntoCodex()
    installGlobalConfigConsentGate()
    await restart()
    expect(record().providers).toEqual(['claude', 'codex'])
    expect(await claimConsentUpdate()).toBe(false)
    // Not covered: Codex's config holds no entry of Workspace's.
    rmSync(codexToml())
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'user', version: 2 }))
    await restart()
    expect(record().providers).toEqual(['claude'])
    expect(await claimConsentUpdate()).toBe(true)
    await bootRefreshCodex()
    expect(existsSync(codexToml())).toBe(false)
  })
})

describe('A12: a preference saved while Workspace writes its entries survives, install and Remove', () => {
  /** The user's own files before Allow. */
  function userFiles(): void {
    writeFileSync(claudeJson(), JSON.stringify({ numStartups: 3, theme: 'dark' }, null, 2))
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ model: 'opus' }, null, 2))
  }
  /** Claude (or the user) saves `key` into `file` the moment Workspace starts a copy of it: between its read and its write. */
  function saveDuringCopyOf(file: string, key: string, when: (dest: string) => boolean): { fired: () => boolean } {
    let fired = false
    const prev = copies.hook
    copies.hook = (src, dest) => {
      prev?.(src, dest)
      if (fired || src !== file || !when(dest)) return
      fired = true
      writeFileSync(file, JSON.stringify({ ...readJson(file), [key]: true }, null, 2))
    }
    return { fired: () => fired }
  }

  it('install (Allow): a key saved during the .bak copy of .claude.json and of settings.json is kept', async () => {
    userFiles()
    // The copy Workspace takes before it writes: `<file>.bak` here; in userData `config-backups/` once G2a (A7) is merged.
    const claude = saveDuringCopyOf(claudeJson(), 'savedDuringInstall', (d) => d.endsWith('.claude.json.bak') || d.includes('config-backups'))
    const settings = saveDuringCopyOf(settingsJson(), 'savedDuringInstall', (d) => d.endsWith('settings.json.bak') || d.includes('config-backups'))
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(claude.fired() && settings.fired()).toBe(true)
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 3, theme: 'dark', savedDuringInstall: true })
    expect(ourMcp()).toBeTruthy()
    expect(readJson(settingsJson())).toMatchObject({ model: 'opus', savedDuringInstall: true })
    expect(ourHooks()).toBe(true)
  })

  it('Remove: a key saved during Remove\'s safety copy of .claude.json and of settings.json is kept', async () => {
    userFiles()
    await allowWhatIsShown()
    const removed = (d: string) => d.includes('global-config-removed') || d.includes('config-backups') // G2a's copy, once merged
    const claude = saveDuringCopyOf(claudeJson(), 'savedDuringRemove', removed)
    const settings = saveDuringCopyOf(settingsJson(), 'savedDuringRemove', removed)
    await removeWorkspaceConfig()
    expect(claude.fired() && settings.fired()).toBe(true)
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 3, theme: 'dark', savedDuringRemove: true })
    expect(ourMcp()).toBeUndefined()
    expect(readJson(settingsJson())).toMatchObject({ model: 'opus', savedDuringRemove: true })
    expect(ourHooks()).toBe(false)
  })

  it('install waits while Claude holds its .claude.json lock, and adds its entry to what Claude saved', async () => {
    userFiles()
    const lock = `${claudeJson()}.lock`
    mkdirSync(lock)
    const claudeRead = readJson(claudeJson()) // what Claude read under its lock
    const allow = allowWhatIsShown()
    await new Promise((r) => setTimeout(r, 300))
    writeFileSync(claudeJson(), JSON.stringify({ ...claudeRead, savedUnderLock: true }, null, 2)) // Claude's save
    rmdirSync(lock)
    expect((await allow).ok).toBe(true)
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 3, savedUnderLock: true })
    expect(ourMcp()).toBeTruthy()
  })

  it('Remove waits on the same lock, and takes only its entry out of what Claude saved', async () => {
    userFiles()
    await allowWhatIsShown()
    const lock = `${claudeJson()}.lock`
    mkdirSync(lock)
    const claudeRead = readJson(claudeJson())
    const removal = runAsGlobalCleanup(() => removeFromClaude({ backup: async () => {} }))
    await new Promise((r) => setTimeout(r, 300))
    writeFileSync(claudeJson(), JSON.stringify({ ...claudeRead, savedUnderLock: true }, null, 2))
    rmdirSync(lock)
    expect((await removal).mcp).toBe('removed')
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 3, savedUnderLock: true })
    expect(ourMcp()).toBeUndefined()
  })

  it('settings.json: a write between the read and the rename starts the edit over on what was written', () => {
    const file = settingsJson()
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(file, JSON.stringify({ model: 'opus' }))
    let once = false
    const outcome = rewriteSettingsAtomic(file, (raw) => {
      const json = JSON.parse(raw ?? '{}') as Record<string, unknown>
      return { out: JSON.stringify({ ...json, hooks: { Stop: [] } }), outcome: 'written' as const }
    }, () => {
      if (once) return
      once = true
      writeFileSync(file, JSON.stringify({ model: 'opus', effort: 'high' }))
    })
    expect(outcome).toBe('written')
    expect(readJson(file)).toEqual({ model: 'opus', effort: 'high', hooks: { Stop: [] } })
  })
})

describe('A14: the state says which CLI programs are installed', () => {
  it('Codex only: Claude Code is not installed, though Claude\'s files are in the list', async () => {
    clis.claude = false
    installCodex()
    await allowWhatIsShown()
    const state = await globalConfigConsentState()
    expect(state.cli).toEqual({ claude: false, codex: true })
    expect(state.changes.map((c) => c.path)).toContain(claudeJson())
  })

  it('a Codex settings folder with no Codex program: listed, and not installed', async () => {
    mkdirSync(codexDir(), { recursive: true })
    const state = await globalConfigConsentState()
    expect(state.codexPresent).toBe(true)
    expect(state.cli).toEqual({ claude: true, codex: false })
  })
})
