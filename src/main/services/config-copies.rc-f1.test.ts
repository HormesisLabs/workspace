import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

// RC F1 (REVIEW-RC-106-R2-CODEX #2 and #5's backup part, REVIEW-RC-106-R2-OPUS A1): Workspace's own copies of a user's
// Claude or Codex config (Allow's snapshot, Remove's safety copy, the config backup) hold what the config held, the
// Workspace key included. Each is private from its first byte, under umask 022: a fresh 0600 file, in a 0700 folder. The
// snapshot keeps the file's own mode beside its copy, so Remove still gives a key-free file its mode back. A copy that
// fails is seen by its caller. The real consent module, installers and removers on a throwaway HOME and userData; nothing
// here reads or writes the developer's own ~/.claude, ~/.claude.json, ~/.codex or ~/.agents.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hw-rc-f1-home-')))
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'hw-rc-f1-ud-')))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData, key: 'd'.repeat(64), exposed: [] as string[], deny: new Set<string>() }
})

/**
 * The probe: at every chmod and rename (the moments a copy is finished, before and after), anything in the copy folders
 * that others could read. The base copied (the source's mode, 0644) and only then made the copy private, or never did.
 */
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const folders = ['global-config-snapshot', 'global-config-removed', 'config-backups']
  const look = (path: string): void => {
    let st: import('fs').Stats
    try { st = real.lstatSync(path) } catch { return }
    if (st.mode & 0o077) env.exposed.push(`${path.slice(env.userData.length + 1)} ${(st.mode & 0o777).toString(8)}`)
    if (st.isDirectory()) for (const name of real.readdirSync(path)) look(join(path, name))
  }
  const probe = (): void => { for (const f of folders) look(join(env.userData, f)) }
  /** RC F1 r2: a folder this user may not change or list (another owner, a locked folder): refused, as the OS does. */
  const denied = (op: string, path: unknown): void => {
    if (env.deny.has(String(path))) throw Object.assign(new Error(`EACCES: permission denied, ${op} '${path}'`), { code: 'EACCES' })
  }
  const mocked = {
    ...real,
    chmodSync: (...args: Parameters<typeof real.chmodSync>) => { denied('chmod', args[0]); probe(); real.chmodSync(...args); probe() },
    readdirSync: ((...args: Parameters<typeof real.readdirSync>) => { denied('scandir', args[0]); return real.readdirSync(...args) }) as typeof real.readdirSync,
    renameSync: (...args: Parameters<typeof real.renameSync>) => { probe(); real.renameSync(...args); probe() },
  }
  return { ...mocked, default: mocked }
})
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key'), getApiKey: () => env.key }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: env.key } }),
}))
vi.mock('./agent-adapters', () => ({ getAvailability: async () => [], probeAvailability: async () => [] }))

import { allowGlobalConfig, installGlobalConfigConsentGate, removeWorkspaceConfig, _resetConsentCacheForTests } from './global-config-consent'
import { backupConfigFile, makeKeptCopiesPrivate } from './config-backup'
import { installFolderTrustSources } from './accounts/folder-trust'
import { setGlobalConfigConsentProvider } from './instance'
import { GLOBAL_CONFIG_CONSENT_VERSION } from '../../shared/global-config-consent'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const snapshotDir = () => join(env.userData, 'global-config-snapshot')
const removedDir = () => join(env.userData, 'global-config-removed')
const backupsDir = () => join(env.userData, 'config-backups')
const mode = (p: string): number => statSync(p).mode & 0o777
const keyed = (extra: Record<string, unknown> = {}) => JSON.stringify({
  ...extra, mcpServers: { 'hormesis-workspace': { type: 'stdio', command: '/old/node', args: ['/old/server.js'], env: { HORMESIS_API_KEY: env.key } } },
}, null, 2)
/** Every file under `dir`, with its mode. */
const filesIn = (dir: string): Array<[string, number]> => existsSync(dir)
  ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((n) => join(dir, n)).filter((p) => statSync(p).isFile()).map((p) => [p, mode(p)])
  : []
const previousUmask = process.umask(0o022)

beforeEach(() => {
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  writeFileSync(join(env.userData, 'server.js'), 'const k = process.env.HORMESIS_API_KEY_PATH\n')
  env.exposed.length = 0
  env.deny.clear()
  installFolderTrustSources(null)
  _resetConsentCacheForTests()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  process.umask(previousUmask)
  installFolderTrustSources(null)
  setGlobalConfigConsentProvider(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

/** What a 1.0.5 install left in HOME: its entry, with the key, in a 0644 .claude.json; the user's settings.json at 0640. */
function upgradedHome(): void {
  writeFileSync(claudeJson(), keyed({ numStartups: 3 }))
  chmodSync(claudeJson(), 0o644)
  mkdirSync(dirname(settingsJson()), { recursive: true })
  writeFileSync(settingsJson(), '{"theme":"dark"}')
  chmodSync(settingsJson(), 0o640)
}

describe('RC F1: Allow\'s snapshot and the config backups are private from the first byte', () => {
  it('every copy is 0600 in a 0700 folder, and never readable by others on the way; the file\'s mode is kept beside it', async () => {
    upgradedHome()
    expect((await allowGlobalConfig()).ok).toBe(true)
    const snaps = filesIn(snapshotDir())
    expect(snaps.length).toBeGreaterThanOrEqual(2)
    expect(snaps.filter(([, m]) => m !== 0o600)).toEqual([])
    expect(mode(snapshotDir())).toBe(0o700)
    expect(filesIn(backupsDir()).length).toBeGreaterThanOrEqual(1) // the installers' copy before they wrote
    expect(filesIn(backupsDir()).filter(([, m]) => m !== 0o600)).toEqual([])
    expect(mode(backupsDir())).toBe(0o700)
    expect(env.exposed).toEqual([])
    const files = JSON.parse(readFileSync(recordFile(), 'utf8')).snapshot.files as Array<{ path: string; mode?: number }>
    expect(files.find((f) => f.path === claudeJson())?.mode).toBe(0o644)
    expect(files.find((f) => f.path === settingsJson())?.mode).toBe(0o640)
  })

  it('Remove: its safety copies are 0600 in 0700 folders; a key-free file it puts back gets the mode it had', async () => {
    upgradedHome()
    expect((await allowGlobalConfig()).ok).toBe(true)
    rmSync(settingsJson()) // gone since Allow: Remove puts it back
    env.exposed.length = 0
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    const copies = filesIn(removedDir())
    expect(copies.length).toBeGreaterThanOrEqual(1) // .claude.json, holding the key, before its entry came out
    expect(copies.filter(([, m]) => m !== 0o600)).toEqual([])
    expect(mode(removedDir())).toBe(0o700)
    for (const ts of readdirSync(removedDir())) expect(mode(join(removedDir(), ts))).toBe(0o700)
    expect(env.exposed).toEqual([])
    expect(readFileSync(settingsJson(), 'utf8')).toBe('{"theme":"dark"}')
    expect(mode(settingsJson())).toBe(0o640)
  })
})

describe('RC F1: copies an earlier version kept', () => {
  it('at start, a keyed snapshot copy, Remove\'s copies and the backups become private; a key-free snapshot copy keeps its mode', () => {
    mkdirSync(snapshotDir(), { recursive: true, mode: 0o755 })
    writeFileSync(join(snapshotDir(), 'f0'), keyed(), { mode: 0o644 })
    writeFileSync(join(snapshotDir(), 'f1'), '{"theme":"dark"}', { mode: 0o644 })
    mkdirSync(join(removedDir(), '1700000000000'), { recursive: true, mode: 0o755 })
    writeFileSync(join(removedDir(), '1700000000000', 'x'), keyed(), { mode: 0o644 })
    mkdirSync(backupsDir(), { recursive: true, mode: 0o755 })
    writeFileSync(join(backupsDir(), 'y'), '{"model":"opus"}', { mode: 0o644 })
    expect(makeKeptCopiesPrivate()).toEqual([])
    expect(mode(join(snapshotDir(), 'f0'))).toBe(0o600)
    expect(mode(join(snapshotDir(), 'f1'))).toBe(0o644)
    expect(mode(join(removedDir(), '1700000000000', 'x'))).toBe(0o600)
    expect(mode(join(backupsDir(), 'y'))).toBe(0o600)
    for (const d of [snapshotDir(), removedDir(), join(removedDir(), '1700000000000'), backupsDir()]) expect(mode(d)).toBe(0o700)
  })

  it('a snapshot with no stored mode still restores as before: the key-free file with its copy\'s mode, the keyed one 0600', async () => {
    mkdirSync(snapshotDir(), { recursive: true })
    writeFileSync(join(snapshotDir(), 'f0'), keyed({ numStartups: 7 }), { mode: 0o644 })
    writeFileSync(join(snapshotDir(), 'f1'), '{"theme":"dark"}', { mode: 0o644 })
    mkdirSync(dirname(settingsJson()), { recursive: true })
    writeFileSync(recordFile(), JSON.stringify({
      granted: true, at: 1, via: 'user', version: 2,
      snapshot: { files: [{ path: claudeJson(), existed: true, saved: 'f0' }, { path: settingsJson(), existed: true, saved: 'f1' }], dirs: [] },
    }))
    _resetConsentCacheForTests()
    expect(makeKeptCopiesPrivate()).toEqual([])
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(claudeJson(), 'utf8')).toBe(keyed({ numStartups: 7 }))
    expect(mode(claudeJson())).toBe(0o600)
    expect(readFileSync(settingsJson(), 'utf8')).toBe('{"theme":"dark"}')
    expect(mode(settingsJson())).toBe(0o644)
  })
})

describe('RC F1 r2 (REVIEW-RC-FIX-F1-CODEX 2): a folder that can\'t be made private', () => {
  it('a backup is refused, and nothing is copied, when its folder can\'t be made 0700', async () => {
    mkdirSync(backupsDir(), { recursive: true, mode: 0o755 })
    chmodSync(backupsDir(), 0o755) // an earlier version's folder
    writeFileSync(claudeJson(), keyed())
    env.deny.add(backupsDir())
    await expect(backupConfigFile(claudeJson())).rejects.toThrow(/EACCES/)
    env.deny.clear()
    expect(readdirSync(backupsDir())).toEqual([])
  })

  it('the start-up pass reports a folder it can\'t tighten or list; a folder that is not there is no problem', () => {
    expect(makeKeptCopiesPrivate()).toEqual([]) // none of the three folders is there
    mkdirSync(snapshotDir(), { recursive: true, mode: 0o755 })
    chmodSync(snapshotDir(), 0o755)
    writeFileSync(join(snapshotDir(), 'f0'), keyed(), { mode: 0o644 })
    env.deny.add(snapshotDir())
    const problems = makeKeptCopiesPrivate()
    expect(problems.filter((p) => p.startsWith(`${snapshotDir()}: EACCES`) && p.includes('chmod'))).toHaveLength(1)
    expect(problems.filter((p) => p.startsWith(`${snapshotDir()}: EACCES`) && p.includes('scandir'))).toHaveLength(1)
    expect(problems).toHaveLength(2)
  })
})

describe('RC F1: Remove\'s copy reports a failure to its caller (REVIEW-RC-106-R2-CODEX #5, the backup part)', () => {
  it('folder trust: a copy that fails leaves the trust and its ledger row as they are, and Remove says so', async () => {
    const account = join(env.home, 'account', '.claude.json')
    const project = join(env.home, 'project')
    mkdirSync(dirname(account), { recursive: true })
    mkdirSync(project)
    const trusted = JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }, null, 2)
    writeFileSync(account, trusted)
    const ledger = join(env.userData, 'folder-trust-written.jsonl')
    writeFileSync(ledger, `${JSON.stringify({ file: account, folder: project })}\n`)
    installFolderTrustSources({
      projectRoots: () => [project], projectRootOf: () => project,
      humanProjectsFile: () => join(env.userData, 'folder-trust-human-projects.jsonl'),
      claudeConfigFiles: () => [account], codexConfigFile: () => join(env.home, '.codex', 'config.toml'), ledgerFile: () => ledger,
      madeFolder: () => null, tempRoots: () => [],
      consented: () => true,
    })
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: Date.now(), via: 'user', version: GLOBAL_CONFIG_CONSENT_VERSION, providers: ['claude'] }))
    _resetConsentCacheForTests()
    writeFileSync(removedDir(), 'not a folder') // Remove's copies can't be made
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown): void => { unhandled.push(err) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const result = await removeWorkspaceConfig()
      await new Promise((r) => setTimeout(r, 20))
      expect(result.ok).toBe(false)
      expect(result.message ?? '').toContain(account)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])
    expect(readFileSync(account, 'utf8')).toBe(trusted)
    expect(readFileSync(ledger, 'utf8')).toContain(project)
  })
})
