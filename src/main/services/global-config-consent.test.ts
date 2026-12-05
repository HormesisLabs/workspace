import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, statSync } from 'fs'
import { join, resolve } from 'path'

// First run F1: a primary boot used to write the user's Claude/Codex config
// without asking (tmp/launch/first-run/FINDINGS.md). These tests run the real
// writers against a throwaway HOME and measure the files themselves.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-f1-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-f1-ud-'))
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
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k' } }),
}))
vi.mock('./agent-adapters', () => ({
  getAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []),
  probeAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []), // G2b r2: the fresh lookup
}))

import {
  adoptExistingInstall, allowGlobalConfig, declineGlobalConfig, describeGlobalConfigChanges,
  globalConfigConsentState, hasGlobalConfigConsent, installGlobalConfigConsentGate, removeWorkspaceConfig,
  _resetConsentCacheForTests,
} from './global-config-consent'
import { installIntoClaude, withoutWorkspaceHooks } from './claude-config'
import { GlobalConfigConsentRequiredError, setGlobalConfigConsentProvider } from './instance'
import { removeFromCodexConfig } from './codex-config'
import { unmergeCodexHooks, mergeCodexHooks } from './codex-hooks'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const skill = () => join(env.home, '.claude', 'skills', 'hormesis-workspace', 'SKILL.md')
const listHome = () => readdirSync(env.home)

beforeEach(() => {
  env.codex = false
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  rmSync(join(env.userData, 'global-config-consent.json'), { force: true })
  _resetConsentCacheForTests()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  setGlobalConfigConsentProvider(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

describe('F1: nothing is written to the user’s CLI config without consent', () => {
  it('a writer refuses before the user has answered, and HOME stays untouched', async () => {
    expect(hasGlobalConfigConsent()).toBe(false)
    await expect(installIntoClaude({ withHooks: true })).rejects.toBeInstanceOf(GlobalConfigConsentRequiredError)
    expect(listHome()).toEqual([])
  })

  it('"Not now" keeps it that way', async () => {
    declineGlobalConfig()
    expect((await globalConfigConsentState()).answer).toBe('declined')
    await expect(installIntoClaude({ withHooks: false })).rejects.toBeInstanceOf(GlobalConfigConsentRequiredError)
    expect(listHome()).toEqual([])
  })

  it('the consent screen lists every file "Allow" writes — and Allow writes exactly those', async () => {
    const listed = (await describeGlobalConfigChanges()).map((c) => resolve(c.path)).sort()
    const r = await allowGlobalConfig()
    expect(r).toEqual({ ok: true })
    expect((await globalConfigConsentState()).answer).toBe('allowed')
    const written = [claudeJson(), settingsJson(), skill()].filter(existsSync).map((p) => resolve(p)).sort()
    expect(written).toEqual(listed)
    expect(JSON.parse(readFileSync(claudeJson(), 'utf8')).mcpServers['hormesis-workspace']).toBeTruthy()
    expect(readFileSync(settingsJson(), 'utf8')).toContain('hormesis-workspace-toast')
  })

  it('Remove takes back only Workspace’s entries, keeps the user’s, and records "no"', async () => {
    env.codex = false
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(claudeJson(), JSON.stringify({ theme: 'dark', mcpServers: { mine: { command: '/bin/mine' } } }))
    writeFileSync(settingsJson(), JSON.stringify({ model: 'x', hooks: { Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'say done' }] }] } }))
    await allowGlobalConfig()
    const r = await removeWorkspaceConfig()
    expect(r).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(claudeJson(), 'utf8'))).toEqual({ theme: 'dark', mcpServers: { mine: { command: '/bin/mine' } } })
    expect(JSON.parse(readFileSync(settingsJson(), 'utf8'))).toEqual({ model: 'x', hooks: { Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'say done' }] }] } })
    expect(existsSync(skill())).toBe(false)
    expect(existsSync(`${claudeJson()}.bak`)).toBe(false)
    expect((await globalConfigConsentState()).answer).toBe('declined')
    expect(hasGlobalConfigConsent()).toBe(false)
  })

  it('an install from before this screen existed is adopted as agreed; a clean HOME is not', async () => {
    expect(await adoptExistingInstall()).toBe(false)
    expect(hasGlobalConfigConsent()).toBe(false)
    writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { 'hormesis-workspace': { type: 'stdio', command: '/x', args: [] } } }))
    expect(await adoptExistingInstall()).toBe(true)
    expect(hasGlobalConfigConsent()).toBe(true)
  })
})

describe('F1 undo helpers are exact', () => {
  it('withoutWorkspaceHooks keeps other hooks in a shared block', () => {
    const ours = { type: 'command', command: '"/n" "/s" stop # hormesis-workspace-toast' }
    const theirs = { type: 'command', command: 'say hi' }
    expect(withoutWorkspaceHooks({ hooks: { Stop: [{ matcher: '*', hooks: [theirs, ours] }], Notification: [{ matcher: '*', hooks: [ours] }] } }))
      .toEqual({ hooks: { Stop: [{ matcher: '*', hooks: [theirs] }] } })
    expect(withoutWorkspaceHooks({ hooks: { Stop: [{ hooks: [theirs] }] } })).toBeNull()
  })

  it('removeFromCodexConfig drops our block and notify, keeping comments and the rest', () => {
    const raw = [
      '# my codex',
      'model = "o5"',
      'notify = ["/usr/bin/node", "/ud/codex-notify.js"]',
      '',
      '[profiles.fast]',
      'model = "mini"',
      '',
      '[mcp_servers.hormesis-workspace]',
      'command = "/n"',
      'args = ["/s"]',
      '',
      '[mcp_servers.hormesis-workspace.env]',
      'X = "1"',
      '',
      '[mcp_servers.mine] # keep',
      'command = "/m"',
      '',
    ].join('\n')
    expect(removeFromCodexConfig(raw)).toBe([
      '# my codex',
      'model = "o5"',
      '',
      '[profiles.fast]',
      'model = "mini"',
      '',
      '[mcp_servers.mine] # keep',
      'command = "/m"',
      '',
    ].join('\n'))
    expect(removeFromCodexConfig('model = "o5"\n')).toBeNull()
  })

  it('unmergeCodexHooks reverses mergeCodexHooks and keeps the user’s handlers', () => {
    const mine = JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'mine' }] }] } })
    const merged = mergeCodexHooks(mine, "'/n' '/ud/hormesis-codex-state.cjs'")
    expect(JSON.parse(unmergeCodexHooks(merged)!)).toEqual(JSON.parse(mine))
    expect(unmergeCodexHooks(mine)).toBeNull()
  })
})

describe('F1 boot wiring (source guard)', () => {
  const src = readFileSync(resolve('src/main/index.ts'), 'utf8')
  it('arms the consent gate first thing in whenReady, and the boot refresh runs only behind consent', () => {
    const ready = src.indexOf('app.whenReady().then(async () => {')
    const gate = src.indexOf('installGlobalConfigConsentGate()', ready)
    expect(ready).toBeGreaterThan(-1)
    // Present after whenReady opens (indexOf's -1 must not pass the bounds below) and within its first lines.
    expect(gate).toBeGreaterThan(ready)
    expect(gate - ready).toBeLessThan(250)
    const firstInstall = Math.min(
      ...['installIntoClaude(', 'installIntoCodex(', 'provisionAll(', 'syncClaudeSkill({ appPath: app.getAppPath() })']
        .map((s) => src.indexOf(s, ready)).filter((i) => i >= 0),
    )
    expect(gate).toBeLessThan(firstInstall)
    const call = src.indexOf('refreshGlobalConfigAtBoot()', ready)
    expect(src.slice(src.lastIndexOf('if (!hasGlobalConfigConsent())', call), call)).toContain('return')
  })
})

/** Every file and folder under HOME with its bytes: the whole tree, so a leftover .bak or empty folder shows. */
function tree(dir = env.home, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { out[`${p}/`] = 'dir'; tree(p, out) } else out[p] = readFileSync(p, 'utf8')
  }
  return out
}

describe('r2 B2: Remove returns HOME to exactly its state before Allow', () => {
  it('a fresh HOME (Claude and Codex both installed as CLIs) is empty again — no shells, no .bak, no folders', async () => {
    env.codex = true
    const before = tree()
    expect(before).toEqual({})
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(existsSync(join(env.home, '.codex', 'config.toml'))).toBe(true)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(tree()).toEqual(before)
  })

  it('an existing user gets their files back byte for byte, with no .bak added', async () => {
    env.codex = true
    mkdirSync(join(env.home, '.claude', 'skills', 'mine'), { recursive: true })
    mkdirSync(join(env.home, '.codex'), { recursive: true })
    writeFileSync(claudeJson(), '{\n\t"theme": "dark",\n\t"mcpServers": { "mine": { "command": "/bin/mine" } }\n}\n')
    writeFileSync(settingsJson(), '{ "model": "x", "hooks": { "Stop": [ { "matcher": "*", "hooks": [ { "type": "command", "command": "say done" } ] } ] } }')
    writeFileSync(join(env.home, '.claude', 'skills', 'mine', 'SKILL.md'), '# mine\n')
    writeFileSync(join(env.home, '.codex', 'config.toml'), '# my codex\nmodel = "o5"   # keep this spacing\n')
    writeFileSync(`${claudeJson()}.bak`, '{"an":"old backup of mine"}')
    const before = tree()
    await allowGlobalConfig()
    expect(readFileSync(claudeJson(), 'utf8')).toContain('hormesis-workspace')
    await removeWorkspaceConfig()
    expect(tree()).toEqual(before)
  })

  it('what Claude itself wrote into a file Allow created is kept', async () => {
    await allowGlobalConfig()
    const j = JSON.parse(readFileSync(claudeJson(), 'utf8'))
    writeFileSync(claudeJson(), JSON.stringify({ ...j, numStartups: 3 }))
    await removeWorkspaceConfig()
    expect(JSON.parse(readFileSync(claudeJson(), 'utf8'))).toEqual({ mcpServers: {}, numStartups: 3 })
  })
})
