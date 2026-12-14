import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const env = vi.hoisted(() => ({
  home: '',
  userData: '',
  appPath: '',
  secondary: false,
  agyAvailable: true,
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'userData' ? env.userData : env.home),
    getAppPath: () => env.appPath,
  },
}))

vi.mock('./instance', () => ({
  apiPort: () => 7020,
  isSecondaryInstance: () => env.secondary,
  assertPrimaryForGlobalWrite: (action: string) => {
    if (env.secondary) throw new Error(`Blocked secondary write: ${action}`)
  },
}))

vi.mock('./agent-adapters', () => ({
  getAvailability: async () => [{ name: 'antigravity', available: env.agyAvailable }],
  probeAvailability: async () => [{ name: 'antigravity', available: env.agyAvailable }],
}))

vi.mock('./api-auth', () => ({
  getApiKey: () => 'synthetic-test-api-key-0123456789abcdef',
  getApiKeyPath: () => join(env.userData, 'api-key'),
}))

import {
  antigravityConfigTargets,
  getAntigravityInstallStatus,
  installIntoAntigravity,
  isAntigravityPresent,
  removeFromAntigravity,
} from './antigravity-config'
import { _resetNodeRuntimeForTests, nodeMissingSince, noteSetupOutcome, setupProblems } from './node-runtime'

describe('antigravity-config', () => {
  let root: string
  let origHome: string | undefined

  beforeEach(() => {
    origHome = process.env.HOME
    root = mkdtempSync(join(tmpdir(), 'hw-agy-cfg-'))
    env.home = join(root, 'home')
    process.env.HOME = env.home
    env.userData = join(root, 'userData')
    env.appPath = join(root, 'app')
    env.secondary = false
    env.agyAvailable = true
    mkdirSync(env.home, { recursive: true })
    mkdirSync(env.userData, { recursive: true })
    mkdirSync(join(env.appPath, 'resources', 'skill'), { recursive: true })
    mkdirSync(join(env.appPath, 'dist', 'mcp-server'), { recursive: true })
    writeFileSync(join(env.appPath, 'resources', 'skill', 'SKILL.md'), '# Synthetic Workspace Skill\n')
    writeFileSync(join(env.appPath, 'dist', 'mcp-server', 'server.js'), '// synthetic mcp server\n')
  })

  afterEach(() => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(root, { recursive: true, force: true })
  })

  it('installs MCP entry with 0600 permissions, installs shared skill, and is idempotent', async () => {
    expect(await isAntigravityPresent()).toBe(true)
    const targets = antigravityConfigTargets()
    expect(targets.mcpConfig).toBe(join(env.home, '.gemini', 'config', 'mcp_config.json'))
    expect(targets.skill).toBe(join(env.home, '.agents', 'skills', 'hormesis-workspace'))

    const first = await installIntoAntigravity()
    expect(first.mcp.status).toBe('installed')
    expect(first.skill?.status).toBe('installed')

    const parsed = JSON.parse(readFileSync(targets.mcpConfig, 'utf8'))
    expect(parsed.mcpServers['hormesis-workspace']).toMatchObject({
      command: expect.any(String),
      args: [join(env.appPath, 'dist', 'mcp-server', 'server.js')],
      env: expect.objectContaining({ HORMESIS_API_KEY: 'synthetic-test-api-key-0123456789abcdef' }),
      disabled: false,
    })
    expect(statSync(targets.mcpConfig).mode & 0o777).toBe(0o600)
    expect(existsSync(join(targets.skill, 'SKILL.md'))).toBe(true)

    const status = await getAntigravityInstallStatus()
    expect(status).toEqual({ present: true, mcpConfigured: true, skillConfigured: true })

    const second = await installIntoAntigravity()
    expect(second.mcp.status).toBe('unchanged')
    expect(second.skill?.status).toBe('unchanged')
  })

  it('preserves unrelated MCP servers and top-level keys on install and remove', async () => {
    const targets = antigravityConfigTargets()
    mkdirSync(join(env.home, '.gemini', 'config'), { recursive: true })
    const initial = {
      customTopLevel: { keep: true },
      mcpServers: {
        otherServer: { command: '/usr/bin/echo', args: ['hello'], disabled: false },
      },
    }
    writeFileSync(targets.mcpConfig, JSON.stringify(initial, null, 2) + '\n')

    const installed = await installIntoAntigravity()
    expect(installed.mcp.status).toBe('installed')
    const afterInstall = JSON.parse(readFileSync(targets.mcpConfig, 'utf8'))
    expect(afterInstall.customTopLevel).toEqual({ keep: true })
    expect(afterInstall.mcpServers.otherServer).toEqual(initial.mcpServers.otherServer)
    expect(afterInstall.mcpServers['hormesis-workspace']).toBeDefined()

    const removed = await removeFromAntigravity()
    expect(removed.mcp.status).toBe('removed')
    const afterRemove = JSON.parse(readFileSync(targets.mcpConfig, 'utf8'))
    expect(afterRemove.customTopLevel).toEqual({ keep: true })
    expect(afterRemove.mcpServers.otherServer).toEqual(initial.mcpServers.otherServer)
    expect(afterRemove.mcpServers['hormesis-workspace']).toBeUndefined()
    expect(existsSync(join(targets.skill, 'SKILL.md'))).toBe(false)
  })

  it('keeps shared skill when keepSharedSkill is true', async () => {
    await installIntoAntigravity()
    const targets = antigravityConfigTargets()

    const removed = await removeFromAntigravity({ keepSharedSkill: true })
    expect(removed.mcp.status).toBe('removed')
    expect(removed.skill?.status).toBe('skipped')
    expect(existsSync(join(targets.skill, 'SKILL.md'))).toBe(true)
  })

  it('returns error without clobbering malformed JSON or non-object mcpServers', async () => {
    const targets = antigravityConfigTargets()
    mkdirSync(join(env.home, '.gemini', 'config'), { recursive: true })

    writeFileSync(targets.mcpConfig, '{ not valid json')
    const badJson = await installIntoAntigravity()
    expect(badJson.mcp.status).toBe('error')
    expect(readFileSync(targets.mcpConfig, 'utf8')).toBe('{ not valid json')

    writeFileSync(targets.mcpConfig, JSON.stringify({ mcpServers: ['bad'] }))
    const badServers = await installIntoAntigravity()
    expect(badServers.mcp.status).toBe('error')
    expect(readFileSync(targets.mcpConfig, 'utf8')).toBe(JSON.stringify({ mcpServers: ['bad'] }))
  })

  it('blocks writes from a secondary instance', async () => {
    env.secondary = true
    await expect(installIntoAntigravity()).rejects.toThrow(/Blocked secondary write/)
    await expect(removeFromAntigravity()).rejects.toThrow(/Blocked secondary write/)
  })

  it('records setup problems on error and clears nodeMissing/problems on success', async () => {
    _resetNodeRuntimeForTests()
    noteSetupOutcome('antigravity', { nodeMissing: true, problem: 'missing node' })
    expect(nodeMissingSince()).not.toBeNull()

    const targets = antigravityConfigTargets()
    mkdirSync(join(env.home, '.gemini', 'config'), { recursive: true })
    writeFileSync(targets.mcpConfig, '{ broken json')
    const failed = await installIntoAntigravity()
    expect(failed.mcp.status).toBe('error')
    expect(setupProblems().some((p) => p.startsWith('Antigravity:'))).toBe(true)

    writeFileSync(targets.mcpConfig, '{}\n')
    const ok = await installIntoAntigravity()
    expect(ok.mcp.status).toBe('installed')
    expect(nodeMissingSince()).toBeNull()
    expect(setupProblems()).toEqual([])
  })
})
