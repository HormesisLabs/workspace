import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

// G1b round 3 (REVIEW-G1B-R2-CODEX items 1-3, PM rule shared with G2b): a Claude or Codex config, or a backup of one,
// that Workspace writes under HOME goes through a fresh temp created exclusively at 0600, flushed, given its final mode
// (0600 when it holds the Workspace key), then renamed. Same harness as global-config-consent.g2a-r2-357.test.ts: the
// real consent module, installers, removers and config writers on a throwaway HOME and userData, umask 022. Nothing here
// reads or writes the developer's own ~/.claude, ~/.claude.json, ~/.codex or ~/.agents.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g1b-r3-home-')))
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g1b-r3-ud-')))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData, codex: false, key: 'c'.repeat(64) }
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
vi.mock('./agent-adapters', () => {
  const availability = async () => (env.codex ? [{ name: 'codex', available: true }] : [])
  return { getAvailability: availability, probeAvailability: availability } // G2b r2: isCodexPresent looks afresh
})

import { installGlobalConfigConsentGate, removeWorkspaceConfig, _resetConsentCacheForTests } from './global-config-consent'
import { installIntoClaude } from './claude-config'
import { installIntoCodex } from './codex-config'
import { replaceFile } from './accounts/claude-config-file'
import { rewriteCodexConfig } from './codex-config-file'
import { setGlobalConfigConsentProvider } from './instance'
import { GLOBAL_CONFIG_CONSENT_VERSION } from '../../shared/global-config-consent'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const codexConfig = () => join(env.home, '.codex', 'config.toml')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const mode = (p: string): number => statSync(p).mode & 0o777
const keyed = (extra: Record<string, unknown> = {}) => JSON.stringify({
  ...extra, mcpServers: { 'hormesis-workspace': { type: 'stdio', command: '/old/node', args: ['/old/server.js'], env: { HORMESIS_API_KEY: env.key } } },
}, null, 2)
const previousUmask = process.umask(0o022)

beforeEach(() => {
  env.codex = false
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  writeFileSync(join(env.userData, 'server.js'), 'const k = process.env.HORMESIS_API_KEY_PATH\n')
  _resetConsentCacheForTests()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  process.umask(previousUmask)
  setGlobalConfigConsentProvider(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

/** An Allow an earlier version recorded: its snapshot holds `files` (path → the bytes and mode it had before). */
function earlierAllow(files: Array<{ path: string; bytes: string; mode: number }>, record: Record<string, unknown> = {}): void {
  const snap = join(env.userData, 'global-config-snapshot')
  mkdirSync(snap, { recursive: true })
  const entries = files.map((f, i) => {
    writeFileSync(join(snap, `f${i}`), f.bytes, { mode: f.mode })
    chmodSync(join(snap, `f${i}`), f.mode)
    return { path: f.path, existed: true, saved: `f${i}` }
  })
  writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'user', version: 2, snapshot: { files: entries, dirs: [] }, ...record }))
  _resetConsentCacheForTests()
}

/** The user pressed Allow (the current list): installs and config writes may run. G2b: an Allow covers Codex only when
 *  its record names it (`providers`; no `shown` list: Codex where it is now). */
function allowed(): void {
  writeFileSync(recordFile(), JSON.stringify({ granted: true, at: Date.now(), via: 'user', version: GLOBAL_CONFIG_CONSENT_VERSION, providers: ['claude', 'codex'] }))
  _resetConsentCacheForTests()
}

/** Read what a descriptor opened on a path before a write now sees (the bytes a reader holding it could take). */
function readThrough(fd: number): string {
  const buf = Buffer.alloc(64 * 1024)
  const n = readSync(fd, buf, 0, buf.length, 0)
  return buf.subarray(0, n).toString('utf8')
}

const temps = (dir: string): string[] => readdirSync(dir).filter((n) => n.includes('.hw-') && n.endsWith('.tmp'))

describe('G1b r3 item 1: Remove restores a key-holding config into HOME owner-only, from the first byte', () => {
  it('a restored .claude.json that holds the key is 0600, with the bytes it had before Allow', async () => {
    const before = keyed({ numStartups: 7 })
    earlierAllow([{ path: claudeJson(), bytes: before, mode: 0o644 }]) // an older install had put the entry in, 0644
    expect(existsSync(claudeJson())).toBe(false) // gone since: Remove puts it back
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(claudeJson(), 'utf8')).toBe(before)
    expect(mode(claudeJson())).toBe(0o600)
    expect(temps(env.home)).toEqual([])
  })

  it('a restored file without the key gets back the mode it had before Allow', async () => {
    mkdirSync(dirname(settingsJson()), { recursive: true })
    earlierAllow([{ path: settingsJson(), bytes: '{"theme":"dark"}', mode: 0o640 }])
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(settingsJson(), 'utf8')).toBe('{"theme":"dark"}')
    expect(mode(settingsJson())).toBe(0o640)
  })
})

// G1b r6 (REVIEW-G1B-R5-CODEX): the shared writer missed a key in a TOML multi-line string, so Remove put such a config back
// with the mode it had before Allow (0644). Through the real Remove: a Codex home the Allow covered, its config.toml gone since.
describe('G1b r6: Remove puts back a Codex config.toml owner-only whatever TOML string holds the key', () => {
  const Q3 = '"'.repeat(3)
  const L3 = "'".repeat(3)
  const putBack = async (bytes: string): Promise<void> => {
    mkdirSync(dirname(codexConfig()), { recursive: true }) // the home is there; its config.toml is gone
    earlierAllow([{ path: codexConfig(), bytes, mode: 0o644 }], { providers: ['claude', 'codex'] }) // Codex where it is now
    expect(await removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(codexConfig(), 'utf8')).toBe(bytes)
  }
  const forms: Array<[string, string]> = [
    ['a multi-line basic string', `${Q3}${env.key}${Q3}`],
    ['a multi-line literal string', `${L3}${env.key}${L3}`],
    ['a multi-line basic string over two lines', `${Q3}\n${env.key}${Q3}`],
  ]
  for (const [form, value] of forms) {
    it(`HORMESIS_API_KEY in ${form}: put back 0600, byte for byte`, async () => {
      await putBack(`model = "o4"\n\n[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\nenv_vars = ["HORMESIS_API_PORT", "HORMESIS_API_KEY_PATH"]\n\n[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = ${value}\n`)
      expect(mode(codexConfig())).toBe(0o600)
    })
  }

  it('a config.toml that names only the key path gets back its 0644', async () => {
    await putBack('model = "o4"\nenv_vars = ["HORMESIS_API_KEY", "HORMESIS_API_KEY_PATH"]\n')
    expect(mode(codexConfig())).toBe(0o644)
  })
})

describe('G1b r3 item 2: a consented install or refresh tightens an older keyed backup beside the config', () => {
  beforeEach(allowed)
  it('~/.claude.json: entry unchanged, config already 0600, the 0644 .bak an earlier installer left becomes 0600', async () => {
    await installIntoClaude({ withHooks: false })
    expect(mode(claudeJson())).toBe(0o600)
    const bak = `${claudeJson()}.bak`
    writeFileSync(bak, readFileSync(claudeJson()), { mode: 0o644 })
    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })
    expect(r.mcp.status).toBe('unchanged')
    expect(mode(bak)).toBe(0o600)
    expect(readFileSync(bak, 'utf8')).toBe(readFileSync(claudeJson(), 'utf8')) // tightened, never rewritten
  })

  // r4 (REVIEW-G1B-R3-CODEX): the backup is checked on its own, not only when the live config is there.
  it('the config is gone but its keyed 0644 .bak stays: install makes the .bak 0600, default folder and a profile', async () => {
    const dir = join(env.home, '.claude-accounts', 'acct_r4')
    mkdirSync(dir, { recursive: true })
    const paths = { mcpJson: join(dir, '.claude.json'), settings: join(dir, 'settings.json') }
    for (const bak of [`${claudeJson()}.bak`, `${paths.mcpJson}.bak`]) writeFileSync(bak, keyed(), { mode: 0o644 })
    expect(existsSync(claudeJson())).toBe(false)
    expect(existsSync(paths.mcpJson)).toBe(false)
    await installIntoClaude({ withHooks: false })
    await installIntoClaude({ withHooks: false, paths })
    for (const bak of [`${claudeJson()}.bak`, `${paths.mcpJson}.bak`]) {
      expect(mode(bak), bak).toBe(0o600)
      expect(readFileSync(bak, 'utf8'), bak).toBe(keyed()) // tightened, never rewritten
    }
    expect(mode(claudeJson())).toBe(0o600)
    expect(mode(paths.mcpJson)).toBe(0o600)
  })

  it('an account profile folder too; a key-free .bak of the user\'s keeps its mode', async () => {
    const dir = join(env.home, '.claude-accounts', 'acct_r3')
    mkdirSync(dir, { recursive: true })
    const paths = { mcpJson: join(dir, '.claude.json'), settings: join(dir, 'settings.json') }
    await installIntoClaude({ withHooks: false, paths })
    writeFileSync(`${paths.mcpJson}.bak`, readFileSync(paths.mcpJson), { mode: 0o644 })
    writeFileSync(`${paths.settings}.bak`, '{"model":"opus"}', { mode: 0o644 })
    writeFileSync(`${claudeJson()}.bak`, '{"numStartups":1}', { mode: 0o644 })
    await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true, paths })
    await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })
    expect(mode(`${paths.mcpJson}.bak`)).toBe(0o600)
    expect(mode(`${paths.settings}.bak`)).toBe(0o644)
    expect(mode(`${claudeJson()}.bak`)).toBe(0o644)
  })

  it('~/.codex/config.toml: entry unchanged, the 0644 .bak that holds the key becomes 0600', async () => {
    env.codex = true
    await installIntoCodex({})
    expect(readFileSync(codexConfig(), 'utf8')).toContain(env.key)
    const bak = `${codexConfig()}.bak`
    writeFileSync(bak, readFileSync(codexConfig()), { mode: 0o644 })
    await installIntoCodex({ onlyInstallIfMissing: true })
    expect(mode(codexConfig())).toBe(0o600)
    expect(mode(bak)).toBe(0o600)
  })
})

describe('G1b r3 item 3: the replacement helpers never write the key into a reusable temp', () => {
  beforeEach(allowed)
  it('replaceFile: a stale, wider temp under the old fixed name never receives the bytes', () => {
    writeFileSync(claudeJson(), '{}', { mode: 0o644 })
    const stale = `${realpathSync(claudeJson())}.hw-folder-trust.${process.pid}.tmp`
    writeFileSync(stale, 'stale', { mode: 0o644 })
    const reader = openSync(stale, 'r') // another account holding it open
    try {
      replaceFile(claudeJson(), keyed())
      expect(readThrough(reader)).toBe('stale')
    } finally {
      closeSync(reader)
    }
    expect(readFileSync(claudeJson(), 'utf8')).toBe(keyed())
    expect(mode(claudeJson())).toBe(0o600)
    expect(temps(env.home)).toEqual([`.claude.json.hw-folder-trust.${process.pid}.tmp`])
  })

  it('rewriteCodexConfig: the same, for config.toml', () => {
    mkdirSync(dirname(codexConfig()), { recursive: true })
    writeFileSync(codexConfig(), 'model = "o4"\n', { mode: 0o644 })
    const stale = `${codexConfig()}.hw-folder-trust.${process.pid}.tmp`
    writeFileSync(stale, 'stale', { mode: 0o644 })
    const reader = openSync(stale, 'r')
    const out = `model = "o4"\n\n[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\nenv = { HORMESIS_API_KEY = "${env.key}" }\n`
    try {
      expect(rewriteCodexConfig(codexConfig(), () => ({ out, outcome: 'w' }))).toBe('w')
      expect(readThrough(reader)).toBe('stale')
    } finally {
      closeSync(reader)
    }
    expect(readFileSync(codexConfig(), 'utf8')).toBe(out)
    expect(mode(codexConfig())).toBe(0o600)
    expect(temps(dirname(codexConfig()))).toEqual([`config.toml.hw-folder-trust.${process.pid}.tmp`])
  })
})
