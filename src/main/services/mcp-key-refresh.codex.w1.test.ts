import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import TOML from '@iarna/toml'
import { PANE_ROUTE_ENV_VARS } from './pane-route'
// Dynamic import through a variable, as mcp-route.test.ts does: mcp-server/ is its own tsc project. The REAL resolver.
const routePath = '../../../mcp-server/route'
const { resolveApiRoute } = (await import(routePath)) as {
  resolveApiRoute: (env: Record<string, string | undefined>, readKey: (p: string) => string | null, defaultKey: () => string) => { base: string; key: string }
}

/**
 * W1 #3 (REVIEW-RC357-INTERACTION-CODEX.md, required fix 3), Codex side: the boot install kept a working, pane-routing
 * `[mcp_servers.hormesis-workspace]` entry on the key F1 had just retired (`codex-config.ts` mergeCodexConfig), so a
 * Codex outside a Workspace pane sent the old key. Now a kept entry gets the new credential, and only that: its command,
 * server, settings and the bytes around it stay. Synthetic old/new keys; CODEX_HOME is a temp folder.
 */

const t = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-w1-key-codex-')))
  const dir = path.join(root, '.codex')
  fs.mkdirSync(dir)
  // codex-config reads this at load, so nothing here can reach a real ~/.codex.
  process.env.CODEX_HOME = dir
  return { root, dir, file: path.join(dir, 'config.toml'), OLD: 'c'.repeat(64), NEW: 'd'.repeat(64), nodeFound: true,
    duringBackup: null as null | (() => void), afterFirstRead: null as null | (() => void) }
})
const SERVER = join(t.root, 'hand-tuned-server.js')
const OTHER_SERVER = join(t.root, 'another-server.js')
const KEY_FILE = join(t.root, 'api-key')

vi.mock('os', async (original) => ({ ...(await original<typeof import('os')>()), homedir: () => t.root }))
vi.mock('electron', () => ({ app: { getPath: () => t.root, getAppPath: () => t.root, isPackaged: false } }))
vi.mock('./instance', () => ({ assertPrimaryForGlobalWrite: () => {}, apiPort: () => 1 }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => KEY_FILE }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./mcp-server-entry', () => ({
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: ['/app/bundled/server.js'], env: { HORMESIS_API_KEY: t.NEW } }),
  reclaimsDevServerEntry: () => false,
}))
vi.mock('./node-runtime', () => ({ isUsableNode: () => t.nodeFound, noteSetupOutcome: () => {} }))
vi.mock('./claude-skill-sync', () => ({ syncClaudeSkill: () => ({ status: 'skipped' }), removeClaudeSkill: () => {} }))
vi.mock('./codex-hooks', () => ({ CODEX_HOOK_SCRIPT: 'hook.js', codexStateScript: () => '', installCodexHooks: async () => {}, removeCodexHooks: async () => {} }))
// W1 r3 (REVIEW-W1-R2-CODEX): another writer may save right after the installer's first read of config.toml.
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('fs/promises')>()
  const readFile = (async (...args: Parameters<typeof real.readFile>) => {
    const out = await real.readFile(...args)
    if (t.afterFirstRead && String(args[0]) === t.file) { const f = t.afterFirstRead; t.afterFirstRead = null; f() }
    return out
  }) as typeof real.readFile
  return { ...real, default: { ...real, readFile }, readFile }
})
// W1 r2: another writer may change the entry while the backup is awaited.
vi.mock('./config-backup', async (original) => {
  const real = await original<typeof import('./config-backup')>()
  return { ...real, backupConfigFile: async (file: string) => { await real.backupConfigFile(file); t.duringBackup?.() } }
})

import { installIntoCodex, mergeCodexConfig } from './codex-config'

writeFileSync(SERVER, 'const k = process.env.HORMESIS_API_KEY_PATH\n')
writeFileSync(OTHER_SERVER, 'const k = process.env.HORMESIS_API_KEY_PATH\n')
writeFileSync(KEY_FILE, t.NEW)
afterAll(() => rmSync(t.root, { recursive: true, force: true }))

const q = JSON.stringify
const ENV_VARS = `env_vars = [${PANE_ROUTE_ENV_VARS.map((v) => q(v)).join(', ')}]`
/** A hand-written config with a kept, working entry on `key`; a comment and a setting of its own inside our block. */
const configWith = (key: string, extra = ''): string => [
  '# my codex config',
  'model = "gpt-5"',
  // Workspace's own notify program, already current, so the boot install has nothing else to write.
  `notify = [${q(process.execPath)}, ${q(join(t.root, 'codex-notify.js'))}]`,
  '',
  '[mcp_servers.hormesis-workspace]',
  '# pinned on purpose',
  `command = ${q(process.execPath)}`,
  `args = [${q(SERVER)}]`,
  `env = { HORMESIS_API_KEY = ${q(key)}${extra} }`,
  ENV_VARS,
  'startup_timeout_sec = 30',
  '',
  '[profiles.fast]',
  'model = "gpt-5-mini"',
  '',
].join('\n')

type Entry = { command: string; args: string[]; env: Record<string, string>; env_vars: string[]; startup_timeout_sec: number }
const entryOf = (raw: string): Entry => (TOML.parse(raw) as { mcp_servers: Record<string, Entry> }).mcp_servers['hormesis-workspace']
const standaloneKey = (e: Entry): string => resolveApiRoute({ ...e.env }, () => null, () => 'default-file-key').key
// A pane passes HORMESIS_API_PORT and HORMESIS_API_KEY_PATH through `env_vars`; the server then reads the key file.
const routedPaneKey = (e: Entry): string => resolveApiRoute({ ...e.env, HORMESIS_API_PORT: '7020', HORMESIS_API_KEY_PATH: KEY_FILE }, (p) => readFileSync(p, 'utf8').trim(), () => 'x').key

beforeEach(() => { t.nodeFound = true; t.duringBackup = null; t.afterFirstRead = null })
const DESIRED = { command: process.execPath, args: ['/app/bundled/server.js'], env: { HORMESIS_API_KEY: 'd'.repeat(64) }, env_vars: [...PANE_ROUTE_ENV_VARS] }
const keep = { onlyInstallIfMissing: true, fileExists: () => true }

describe('W1 #3: the boot install refreshes the credential of a Codex MCP entry it keeps', () => {
  it('pure merge: only the key changes; command, server, comments, settings and every other byte stay', () => {
    const raw = configWith(t.OLD)
    expect(standaloneKey(entryOf(raw))).toBe(t.OLD) // before W1 a standalone Codex sent the retired key

    const r = mergeCodexConfig(raw, { command: process.execPath, args: ['/app/bundled/server.js'], env: { HORMESIS_API_KEY: t.NEW }, env_vars: [...PANE_ROUTE_ENV_VARS] }, null, {
      onlyInstallIfMissing: true,
      fileExists: () => true,
    })

    expect(r.mcp).toBe('updated')
    expect(r.out).toBe(configWith(t.NEW))
    const e = entryOf(r.out!)
    expect(e.args).toEqual([SERVER])
    expect(e.command).toBe(process.execPath)
    expect(standaloneKey(e)).toBe(t.NEW)
    expect(routedPaneKey(e)).toBe(t.NEW)
  })

  it('r2 (REVIEW-W1-CODEX 1): the inline-table spelling under [mcp_servers] is refreshed too, every other byte kept', () => {
    const line = (key: string) => `hormesis-workspace = { command = ${q(process.execPath)}, args = [${q(SERVER)}], env = { HORMESIS_API_KEY = ${q(key)} }, ${ENV_VARS} }`
    const raw = (key: string) => [`notify = [${q(process.execPath)}, ${q(join(t.root, 'codex-notify.js'))}]`, '[mcp_servers]', line(key), ''].join('\n')

    const r = mergeCodexConfig(raw(t.OLD), DESIRED, null, keep)

    expect(r.mcp).toBe('updated')
    expect(r.out).toBe(raw(t.NEW))
    expect(standaloneKey(entryOf(r.out!))).toBe(t.NEW)
    expect(routedPaneKey(entryOf(r.out!))).toBe(t.NEW)
  })

  it('r2 (REVIEW-W1-CODEX 1): a comment in our block that quotes the old key keeps it; only the value changes', () => {
    const withNote = (key: string) => configWith(key).replace('# pinned on purpose', `# pinned on purpose; was "${t.OLD}" before the move`)

    const r = mergeCodexConfig(withNote(t.OLD), DESIRED, null, keep)

    expect(r.mcp).toBe('updated')
    expect(r.out).toBe(withNote(t.NEW))
    expect(r.out!.split(t.NEW).length - 1).toBe(1)
  })

  it('r2 (REVIEW-W1-CODEX 1): an env sub-table and dotted keys are refreshed in place too', () => {
    const subTable = (key: string) => configWith(key).replace(`env = { HORMESIS_API_KEY = ${q(key)} }\n${ENV_VARS}\nstartup_timeout_sec = 30\n`,
      `${ENV_VARS}\nstartup_timeout_sec = 30\n\n[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = ${q(key)}\n`)
    const dotted = (key: string) => configWith(key).replace(`env = { HORMESIS_API_KEY = ${q(key)} }`, `env.HORMESIS_API_KEY = '${key}'`)
    for (const form of [subTable, dotted]) {
      expect(entryOf(form(t.OLD)).env.HORMESIS_API_KEY).toBe(t.OLD)
      const r = mergeCodexConfig(form(t.OLD), DESIRED, null, keep)
      expect(r.mcp).toBe('updated')
      expect(r.out).toBe(form(t.NEW))
    }
  })

  it('r2 (REVIEW-W1-CODEX 2): a valid 64-bit integer elsewhere does not stop the refresh, and its table keeps its bytes', () => {
    const withBig = (key: string) => configWith(key) + '[projects.big]\nn = 9007199254740993\n'

    const r = mergeCodexConfig(withBig(t.OLD), DESIRED, null, keep)

    expect(r.error).toBeUndefined()
    expect(r.mcp).toBe('updated')
    expect(r.out).toBe(withBig(t.NEW))
  })

  it('an old key written with escapes can\'t be replaced in place: reported, nothing written, no key in the words', () => {
    const escaped = configWith(t.OLD).replace(q(t.OLD), `"${t.OLD.replace(/c/g, '\\u0063')}"`)
    expect(entryOf(escaped).env.HORMESIS_API_KEY).toBe(t.OLD)

    const r = mergeCodexConfig(escaped, DESIRED, null, keep)

    expect(r.out).toBeNull()
    expect(r.mcp).toBe('error')
    expect(r.error).toMatch(/old key/)
    expect(r.error).not.toContain(t.OLD)
    expect(r.error).not.toContain(t.NEW)
  })

  it('r3 (REVIEW-W1-R2-CODEX): no Node found, and the entry is changed to run another server right after the read that found it working: left as it is', async () => {
    t.nodeFound = false
    writeFileSync(t.file, configWith(t.OLD))
    const other = configWith(t.OLD).replace(`args = [${q(SERVER)}]`, `args = [${q(OTHER_SERVER)}]`)
    t.afterFirstRead = () => writeFileSync(t.file, other)

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(t.afterFirstRead).toBeNull() // the save landed between the reads
    expect(report.mcp.status, JSON.stringify(report)).toBe('unchanged')
    expect(report.mcp.message).toMatch(/changed to run something else/)
    expect(readFileSync(t.file, 'utf8')).toBe(other)
  })

  it('r2 (REVIEW-W1-CODEX 3): no Node found, and the entry is changed to run another server during the backup: left as that writer left it', async () => {
    t.nodeFound = false
    writeFileSync(t.file, configWith(t.OLD))
    const other = configWith(t.OLD).replace(`args = [${q(SERVER)}]`, `args = [${q(OTHER_SERVER)}]`)
    t.duringBackup = () => writeFileSync(t.file, other)

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(report.mcp.status, JSON.stringify(report)).toBe('unchanged')
    expect(report.mcp.message).toMatch(/changed to run something else/)
    expect(readFileSync(t.file, 'utf8')).toBe(other)
  })

  it('RC358 W1b: Node found, the entry changed to run another server during the backup keeps its own key, as that writer left it', async () => {
    writeFileSync(t.file, configWith(t.OLD))
    const other = configWith(t.OLD).replace(`args = [${q(SERVER)}]`, `args = [${q(OTHER_SERVER)}]`)
    let fired = false
    t.duringBackup = () => { fired = true; writeFileSync(t.file, other) }

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(fired).toBe(true)
    expect(entryOf(readFileSync(t.file, 'utf8')).env.HORMESIS_API_KEY).toBe(t.OLD)
    expect(readFileSync(t.file, 'utf8')).toBe(other)
    expect(report.mcp.status, JSON.stringify(report)).toBe('unchanged')
    expect(report.mcp.message).toMatch(/changed to run something else/)
  })

  it('RC358 W1b: a write planned for notify alone, and the entry swapped for another (old key) during the backup: notify written, that entry keeps its key', async () => {
    const NOTIFY = `notify = [${q(process.execPath)}, ${q(join(t.root, 'codex-notify.js'))}]`
    const noNotify = (key: string, srv: string) => configWith(key).replace(`${NOTIFY}\n`, '').replace(`args = [${q(SERVER)}]`, `args = [${q(srv)}]`)
    writeFileSync(t.file, noNotify(t.NEW, SERVER)) // current key: only notify needs a write
    t.duringBackup = () => writeFileSync(t.file, noNotify(t.OLD, OTHER_SERVER))

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    const raw = readFileSync(t.file, 'utf8')
    expect(raw).toContain(NOTIFY)
    expect(entryOf(raw).args).toEqual([OTHER_SERVER])
    expect(entryOf(raw).env.HORMESIS_API_KEY).toBe(t.OLD)
    expect(report.mcp.status, JSON.stringify(report)).toBe('unchanged')
  })

  it('RC358 W1b control: the same entry with another setting saved during the backup still gets the key, the setting kept', async () => {
    writeFileSync(t.file, configWith(t.OLD))
    t.duringBackup = () => writeFileSync(t.file, configWith(t.OLD).replace('startup_timeout_sec = 30', 'startup_timeout_sec = 45'))

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(report.mcp.status, JSON.stringify(report)).toBe('updated')
    expect(readFileSync(t.file, 'utf8')).toBe(configWith(t.NEW).replace('startup_timeout_sec = 30', 'startup_timeout_sec = 45'))
  })

  it('installIntoCodex at boot writes the new key into config.toml and keeps the server', async () => {
    writeFileSync(t.file, configWith(t.OLD))

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(report.mcp.status, JSON.stringify(report)).toBe('updated')
    const raw = readFileSync(t.file, 'utf8')
    expect(raw).toContain('# pinned on purpose')
    const e = entryOf(raw)
    expect(e.env.HORMESIS_API_KEY).toBe(t.NEW)
    expect(e.args).toEqual([SERVER])
    expect(e.startup_timeout_sec).toBe(30)
  })

  it('no Node found by lookup: the entry still runs on its own Node, so its key is refreshed all the same', async () => {
    t.nodeFound = false
    writeFileSync(t.file, configWith(t.OLD))

    const report = await installIntoCodex({ onlyInstallIfMissing: true })

    expect(report.mcp.status, JSON.stringify(report)).toBe('updated')
    expect(readFileSync(t.file, 'utf8')).toBe(configWith(t.NEW))
  })

  it('an entry already on the current key stays byte-identical', async () => {
    writeFileSync(t.file, configWith(t.NEW))
    const report = await installIntoCodex({ onlyInstallIfMissing: true })
    expect(report.mcp.status).toBe('unchanged')
    expect(readFileSync(t.file, 'utf8')).toBe(configWith(t.NEW))
  })

  it('an entry pointed at another API (HORMESIS_WORKSPACE_API) keeps its own key', async () => {
    const raw = configWith(t.OLD, ', HORMESIS_WORKSPACE_API = "http://127.0.0.1:7999"')
    writeFileSync(t.file, raw)
    const report = await installIntoCodex({ onlyInstallIfMissing: true })
    expect(report.mcp.status).toBe('unchanged')
    expect(readFileSync(t.file, 'utf8')).toBe(raw)
  })
})
