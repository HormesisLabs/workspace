import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'

/**
 * F4d: the Claude MCP entry must reach a server that routes by pane.
 *
 * Measured on the founder's machine after he installed release210 (25 Sep 16:19):
 * all four Claude configs (~/.claude.json and three account profiles) still
 * pointed hormesis-workspace at ~/Work/HormesisWorkspace/dist/mcp-server/server.js,
 * a 13 Sep build with no pane route. The boot install keeps any WORKING entry
 * ("only if missing"), so 210 never replaced it — and a demo agent's tool calls
 * (its "Your call" judge card included) would have gone to the founder's app
 * with his key. Codex's entry was already upgraded (env_vars), Claude's was not.
 */

const { HOME, USER_DATA, APP } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4d-home-'))
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4d-userdata-')), APP: { isPackaged: false } }
})
const FAKE_NODE = join(USER_DATA, 'node')
const BUNDLED = join(USER_DATA, 'bundled-server.js') // this app's own server (routes by pane)
const STALE = join(USER_DATA, 'stale-server.js') // an old build: no pane route
const HAND = join(USER_DATA, 'hand-tuned-server.js') // a current build the human pointed at on purpose

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, get isPackaged() { return APP.isPackaged } } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key', getApiKey: () => 'k'.repeat(64) }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
// 549: the real rule, except its temp-folder refusal: this fixture lives in the OS temp dir and stands for an app
// installed elsewhere (the temp rule has its own tests in mcp-server-entry.549.test.ts).
vi.mock('./mcp-server-entry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mcp-server-entry')>()
  return {
    reclaimsDevServerEntry: (existing: string, own: string, opts: { packaged: boolean; platform: NodeJS.Platform }) =>
      actual.reclaimsDevServerEntry(existing, own, { ...opts, tempDirs: [] }),
    resolveNodeCommand: () => FAKE_NODE,
    mcpServerCommand: () => ({ command: FAKE_NODE, args: [BUNDLED], env: { HORMESIS_API_KEY: 'k'.repeat(64) } }),
  }
})

import { installIntoClaude } from './claude-config'

writeFileSync(FAKE_NODE, '#!/bin/sh\n')
writeFileSync(BUNDLED, 'const route = process.env.HORMESIS_API_KEY_PATH\n')
writeFileSync(STALE, 'const API_BASE = process.env.HORMESIS_WORKSPACE_API ?? "http://127.0.0.1:7020"\n')
writeFileSync(HAND, '/* dev build */ const k = process.env.HORMESIS_API_KEY_PATH\n')
mkdirSync(join(HOME, '.claude'), { recursive: true })
afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

const MCP_JSON = join(HOME, '.claude.json')
function entryPointingAt(server: string) {
  writeFileSync(MCP_JSON, JSON.stringify({ mcpServers: { 'hormesis-workspace': { type: 'stdio', command: FAKE_NODE, args: [server], env: { HORMESIS_API_KEY: 'k'.repeat(64) } } } }))
}
const installedArgs = () => JSON.parse(readFileSync(MCP_JSON, 'utf8')).mcpServers['hormesis-workspace'].args

describe('boot install upgrades a Claude MCP entry whose server cannot route by pane (F4d)', () => {
  it('a working entry pointing at a stale server (no pane route) is replaced by this app\'s server, even "only if missing"', async () => {
    entryPointingAt(STALE)
    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })
    expect(r.mcp.status).toBe('updated')
    expect(installedArgs()).toEqual([BUNDLED])
  })

  it('a working entry pointing at a CURRENT server the human chose is left alone (hand-tuned configs survive)', async () => {
    entryPointingAt(HAND)
    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })
    expect(r.mcp.status).toBe('unchanged')
    expect(installedArgs()).toEqual([HAND])
  })

  it('an entry already on this app\'s server stays as it is', async () => {
    entryPointingAt(BUNDLED)
    const r = await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })
    expect(r.mcp.status).toBe('unchanged')
  })
})

describe('549 #129: an installed app takes a dev checkout\'s MCP entry back, and nothing else', () => {
  // What a dev run writes: <checkout>/dist/mcp-server/server.js, a current build (routes by pane).
  const DEV_DIR = join(USER_DATA, 'Work', 'HormesisWorkspace', 'dist', 'mcp-server')
  const DEV = join(DEV_DIR, 'server.js')
  mkdirSync(DEV_DIR, { recursive: true })
  writeFileSync(DEV, 'const k = process.env.HORMESIS_API_KEY_PATH\n')
  afterAll(() => { APP.isPackaged = false })
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const onWindows = async <T>(run: () => Promise<T>): Promise<T> => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try { return await run() } finally { Object.defineProperty(process, 'platform', realPlatform) }
  }

  it('packaged on Windows: a working entry on a dev checkout\'s server is re-pointed at this app\'s own', async () => {
    APP.isPackaged = true
    entryPointingAt(DEV)
    const r = await onWindows(() => installIntoClaude({ withHooks: false, onlyInstallIfMissing: true }))
    expect(r.mcp.status).toBe('updated')
    expect(installedArgs()).toEqual([BUNDLED])
  })

  it('549 r2: packaged on a Mac, the dev checkout\'s entry stays (a release rig under /private/tmp must not take it)', async () => {
    APP.isPackaged = true
    entryPointingAt(DEV)
    expect((await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })).mcp.status).toBe('unchanged')
    expect(installedArgs()).toEqual([DEV])
  })

  it('packaged: a hand-picked server still survives (F4d)', async () => {
    APP.isPackaged = true
    entryPointingAt(HAND)
    expect((await onWindows(() => installIntoClaude({ withHooks: false, onlyInstallIfMissing: true }))).mcp.status).toBe('unchanged')
    expect(installedArgs()).toEqual([HAND])
  })

  it('a dev run leaves the dev checkout\'s entry as it is', async () => {
    APP.isPackaged = false
    entryPointingAt(DEV)
    expect((await installIntoClaude({ withHooks: false, onlyInstallIfMissing: true })).mcp.status).toBe('unchanged')
    expect(installedArgs()).toEqual([DEV])
  })
})
