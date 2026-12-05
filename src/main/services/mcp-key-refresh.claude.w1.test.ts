import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
// Dynamic import through a variable, as mcp-route.test.ts does: mcp-server/ is its own tsc project. The REAL resolver.
const routePath = '../../../mcp-server/route'
const { resolveApiRoute } = (await import(routePath)) as {
  resolveApiRoute: (env: Record<string, string | undefined>, readKey: (p: string) => string | null, defaultKey: () => string) => { base: string; key: string }
}

/**
 * W1 #3 (REVIEW-RC357-INTERACTION-CODEX.md, required fix 3): when F1 replaces a 356 key it could not make private
 * (`api-auth.ts` getApiKey), the boot install saw the mismatch (`isSame` false) but kept the working, pane-routing entry
 * anyway, retired key and all. A Claude CLI outside a Workspace pane prefers that embedded key to the key file
 * (`mcp-server/route.ts`), so every authenticated call failed. Now a kept entry gets the new credential under the existing
 * grant; its command, server and other settings stay. Synthetic old/new keys; a temp HOME, never the real ~/.claude.
 */

const t = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-w1-key-home-')))
  process.env.HOME = HOME
  return {
    HOME,
    USER_DATA: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-w1-key-userdata-'))),
    OLD: 'a'.repeat(64), // the 356 key F1 retired (synthetic)
    NEW: 'b'.repeat(64), // the key F1 published (synthetic)
    nodeFound: true,
    duringBackup: null as null | (() => void),
  }
})
const FAKE_NODE = join(t.USER_DATA, 'node')
const BUNDLED = join(t.USER_DATA, 'bundled-server.js') // this app's server (routes by pane)
const HAND = join(t.USER_DATA, 'hand-tuned-server.js') // a current server the human chose: kept "only if missing"
const KEY_FILE = join(t.USER_DATA, 'api-key')

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => t.HOME }))
vi.mock('electron', () => ({ app: { getPath: () => t.USER_DATA, isPackaged: false } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => KEY_FILE, getApiKey: () => t.NEW }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(t.HOME, '.claude.json') }))
vi.mock('./node-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./node-runtime')>()),
  isUsableNode: () => t.nodeFound,
  noteSetupOutcome: () => {},
}))
// W1 r2: another writer may change the entry while the backup is awaited.
vi.mock('./config-backup', async (importOriginal) => {
  const real = await importOriginal<typeof import('./config-backup')>()
  return { ...real, backupConfigFile: async (file: string) => { await real.backupConfigFile(file); t.duringBackup?.() } }
})
vi.mock('./mcp-server-entry', () => ({
  reclaimsDevServerEntry: () => false,
  resolveNodeCommand: () => FAKE_NODE,
  mcpServerCommand: () => ({ command: FAKE_NODE, args: [BUNDLED], env: { HORMESIS_API_KEY: t.NEW } }),
}))

import { installIntoClaude } from './claude-config'

writeFileSync(FAKE_NODE, '#!/bin/sh\n')
writeFileSync(BUNDLED, 'const route = process.env.HORMESIS_API_KEY_PATH\n')
writeFileSync(HAND, '/* dev build */ const k = process.env.HORMESIS_API_KEY_PATH\n')
writeFileSync(KEY_FILE, t.NEW)
mkdirSync(join(t.HOME, '.claude'), { recursive: true })
afterAll(() => { rmSync(t.HOME, { recursive: true, force: true }); rmSync(t.USER_DATA, { recursive: true, force: true }) })

const MCP_JSON = join(t.HOME, '.claude.json')
type Entry = { type: string; command: string; args: string[]; env: Record<string, string>; timeout?: number }
const entry = (): Entry => JSON.parse(readFileSync(MCP_JSON, 'utf8')).mcpServers['hormesis-workspace']
function installed(e: Partial<Entry>, rest: Record<string, unknown> = {}): void {
  writeFileSync(MCP_JSON, JSON.stringify({ ...rest, mcpServers: { 'hormesis-workspace': { type: 'stdio', command: FAKE_NODE, args: [HAND], ...e } } }, null, 2))
}

/** What the MCP server started from this entry sends: a Claude CLI outside any pane, and one inside a routed pane. */
function standaloneKey(e: Entry): string {
  return resolveApiRoute({ ...e.env }, () => null, () => 'default-file-key').key
}
function routedPaneKey(e: Entry): string {
  return resolveApiRoute({ ...e.env, HORMESIS_API_PORT: '7020', HORMESIS_API_KEY_PATH: KEY_FILE }, (p) => readFileSync(p, 'utf8').trim(), () => 'x').key
}

beforeEach(() => { t.nodeFound = true; t.duringBackup = null })

describe('W1 #3: the boot install refreshes the credential of a Claude MCP entry it keeps', () => {
  it('a working, pane-routing entry on the retired key gets the new key; its server, command and settings stay', async () => {
    installed({ env: { HORMESIS_API_KEY: t.OLD, MY_SETTING: 'kept' }, timeout: 30 }, { theme: 'dark' })
    // Before W1 the retired key reached the server a standalone CLI starts:
    expect(standaloneKey(entry())).toBe(t.OLD)

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('updated')
    const e = entry()
    expect(e).toEqual({ type: 'stdio', command: FAKE_NODE, args: [HAND], env: { HORMESIS_API_KEY: t.NEW, MY_SETTING: 'kept' }, timeout: 30 })
    expect(JSON.parse(readFileSync(MCP_JSON, 'utf8')).theme).toBe('dark')
    expect(standaloneKey(e)).toBe(t.NEW)
    expect(routedPaneKey(e)).toBe(t.NEW)
  })

  it('the same when no Node is found by lookup: the entry still runs on its own Node, so only its key changes', async () => {
    t.nodeFound = false
    installed({ env: { HORMESIS_API_KEY: t.OLD } })

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('updated')
    expect(entry()).toEqual({ type: 'stdio', command: FAKE_NODE, args: [HAND], env: { HORMESIS_API_KEY: t.NEW } })
  })

  it('an entry already on the current key is not written (byte-identical)', async () => {
    installed({ env: { HORMESIS_API_KEY: t.NEW } })
    const before = readFileSync(MCP_JSON, 'utf8')

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('unchanged')
    expect(readFileSync(MCP_JSON, 'utf8')).toBe(before)
  })

  it('an entry pointed at another API (HORMESIS_WORKSPACE_API) keeps its own key: it is not this app\'s credential', async () => {
    installed({ env: { HORMESIS_API_KEY: t.OLD, HORMESIS_WORKSPACE_API: 'http://127.0.0.1:7999' } })
    const before = readFileSync(MCP_JSON, 'utf8')

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('unchanged')
    expect(readFileSync(MCP_JSON, 'utf8')).toBe(before)
  })

  it('an entry with no embedded key is left alone: its server reads the key file, which holds the new key', async () => {
    installed({ env: { OTHER: '1' } })
    const before = readFileSync(MCP_JSON, 'utf8')

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('unchanged')
    expect(readFileSync(MCP_JSON, 'utf8')).toBe(before)
  })

  it('r2 (REVIEW-W1-CODEX 3): the entry changed to run another server during the backup is not the one chosen: left as it is, said so', async () => {
    installed({ env: { HORMESIS_API_KEY: t.OLD } }, { theme: 'dark' })
    let saved = ''
    t.duringBackup = () => {
      installed({ args: [BUNDLED], env: { HORMESIS_API_KEY: t.OLD } }, { theme: 'light' })
      saved = readFileSync(MCP_JSON, 'utf8')
    }

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('unchanged')
    expect(r.mcp.message).toMatch(/changed to run something else/)
    expect(readFileSync(MCP_JSON, 'utf8')).toBe(saved)
  })

  it('r2: the chosen entry with only another setting changed during the backup still gets the key, the setting kept', async () => {
    installed({ env: { HORMESIS_API_KEY: t.OLD } })
    t.duringBackup = () => installed({ env: { HORMESIS_API_KEY: t.OLD }, timeout: 45 }, { theme: 'light' })

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })

    expect(r.mcp.status).toBe('updated')
    expect(entry()).toEqual({ type: 'stdio', command: FAKE_NODE, args: [HAND], env: { HORMESIS_API_KEY: t.NEW }, timeout: 45 })
    expect(JSON.parse(readFileSync(MCP_JSON, 'utf8')).theme).toBe('light')
  })

  it('an account profile\'s .claude.json gets the same refresh', async () => {
    const dir = join(t.HOME, '.claude-accounts', 'acct_w1')
    mkdirSync(dir, { recursive: true })
    const mcpJson = join(dir, '.claude.json')
    writeFileSync(mcpJson, JSON.stringify({ mcpServers: { 'hormesis-workspace': { type: 'stdio', command: FAKE_NODE, args: [HAND], env: { HORMESIS_API_KEY: t.OLD } } } }))

    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true, paths: { mcpJson, settings: join(dir, 'settings.json') } })

    expect(r.mcp.status).toBe('updated')
    const e = JSON.parse(readFileSync(mcpJson, 'utf8')).mcpServers['hormesis-workspace'] as Entry
    expect(e.env.HORMESIS_API_KEY).toBe(t.NEW)
    expect(e.args).toEqual([HAND])
  })
})
