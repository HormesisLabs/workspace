import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hw-agy-consent-home-')))
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'hw-agy-consent-ud-')))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData, codex: false, antigravity: false }
})

vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({
  getApiKey: () => 'synthetic-key-0123456789abcdef012345',
  getApiKeyPath: () => join(env.userData, 'api-key'),
}))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'synthetic-key-0123456789abcdef012345' } }),
}))
vi.mock('./agent-adapters', () => ({
  getAvailability: async () => [
    ...(env.codex ? [{ name: 'codex', available: true }] : []),
    ...(env.antigravity ? [{ name: 'antigravity', available: true }] : []),
  ],
  probeAvailability: async () => [
    { name: 'claude', available: false },
    { name: 'codex', available: env.codex },
    { name: 'antigravity', available: env.antigravity },
  ],
}))

import {
  allowGlobalConfig,
  claimConsentUpdate,
  describeGlobalConfigChanges,
  globalConfigConsentState,
  installGlobalConfigConsentGate,
  removeWorkspaceConfig,
  _resetConsentCacheForTests,
} from './global-config-consent'

const agyMcp = () => join(env.home, '.gemini', 'config', 'mcp_config.json')
const sharedSkill = () => join(env.home, '.agents', 'skills', 'hormesis-workspace', 'SKILL.md')

describe('global-config-consent for Antigravity', () => {
  beforeEach(() => {
    for (const dir of [env.home, env.userData]) {
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(env.userData, 'server.js'), '// synthetic\n')
    env.codex = false
    env.antigravity = false
    _resetConsentCacheForTests()
    installGlobalConfigConsentGate()
  })

  afterAll(() => {
    rmSync(env.home, { recursive: true, force: true })
    rmSync(env.userData, { recursive: true, force: true })
  })

  it('lists Antigravity MCP config and shared skill without writing before Allow, installs on Allow, and restores on Remove', async () => {
    env.antigravity = true

    const changes = await describeGlobalConfigChanges()
    expect(changes.map((c) => c.path)).toContain(agyMcp())
    expect(changes.map((c) => c.path)).toContain(sharedSkill())
    expect(existsSync(agyMcp())).toBe(false)
    expect(existsSync(sharedSkill())).toBe(false)

    const allowed = await allowGlobalConfig()
    expect(allowed).toEqual({ ok: true })
    expect(existsSync(agyMcp())).toBe(true)
    expect(existsSync(sharedSkill())).toBe(true)

    const parsed = JSON.parse(readFileSync(agyMcp(), 'utf8'))
    expect(parsed.mcpServers['hormesis-workspace']).toBeDefined()

    const removed = await removeWorkspaceConfig()
    expect(removed.ok).toBe(true)
    expect(existsSync(agyMcp())).toBe(false)
    expect(existsSync(sharedSkill())).toBe(false)
  })

  it('reports antigravity as uncovered when installed after a Claude-only Allow', async () => {
    env.antigravity = false
    expect((await allowGlobalConfig()).ok).toBe(true)

    env.antigravity = true
    expect(await claimConsentUpdate()).toBe(true)
    const state = await globalConfigConsentState()
    expect(state.antigravityPresent).toBe(true)
    expect(state.uncovered).toContain('antigravity')
    expect(state.askUpdate).toBe(true)
    expect(existsSync(agyMcp())).toBe(false)
  })

  it('lists the shared skill once when both Codex and Antigravity are present', async () => {
    env.codex = true
    env.antigravity = true
    const changes = await describeGlobalConfigChanges()
    const skillRows = changes.filter((c) => c.path === sharedSkill())
    expect(skillRows).toHaveLength(1)
  })

  it('preserves Antigravity pre-Allow snapshot of shared skill when Codex is allowed later, so Remove deletes it', async () => {
    env.antigravity = true
    env.codex = false
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    expect(existsSync(sharedSkill())).toBe(true)

    env.codex = true
    expect(await claimConsentUpdate()).toBe(true)
    expect((await allowGlobalConfig()).ok).toBe(true)

    const removed = await removeWorkspaceConfig()
    expect(removed.ok).toBe(true)
    expect(existsSync(agyMcp())).toBe(false)
    expect(existsSync(sharedSkill())).toBe(false)
  })
})
