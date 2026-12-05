import { describe, it, expect, vi, afterAll, afterEach } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from 'fs'
import { join } from 'path'

/**
 * F4-r2, Verifier F B1: in a SECONDARY instance (a customer demo), no path —
 * boot, an IPC button, an API route, a timer — writes the founder's shared
 * Claude/Codex config. Each writer is driven here as its callers drive it,
 * with a real temp HOME, and must refuse AND leave the files untouched.
 */

const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4r2-home-'))
  process.env.HOME = HOME
  process.env.CODEX_HOME = path.join(HOME, '.codex')
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4r2-userdata-')) }
})

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, getAppPath: () => USER_DATA } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(USER_DATA, 'api-key'), getApiKey: () => 'k'.repeat(64) }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('./mcp-server-entry', () => ({
  resolveNodeCommand: () => '/usr/local/bin/node',
  mcpServerCommand: () => ({ command: '/usr/local/bin/node', args: ['/x/server.js'], env: { HORMESIS_API_KEY: 'demo-key' } }),
}))

import { installIntoClaude } from './claude-config'
import { installIntoCodex, mergeCodexConfig } from './codex-config'
import { enableStatusLine, disableStatusLine } from './claude-statusline'
import { installCodexHooks } from './codex-hooks'
import { syncClaudeSkill } from './claude-skill-sync'
import { ClaudePlanUsageControl, type ClaudePlanUsageDeps } from './claude-plan-usage-ipc'
import { AccountStore } from './accounts/profiles'
import { carryClaudeDefaults, provisionClaudeProfile } from './accounts/provision'
import { switchAccount } from './accounts/switch'
import { mergeAllowIntoProfile, PermissionSync } from './accounts/permission-sync'
import { GlobalConfigRefusedError } from './instance'

const SECONDARY = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: USER_DATA, HORMESIS_API_PORT: '7120' }
const asSecondary = () => Object.assign(process.env, SECONDARY)
afterEach(() => { for (const k of Object.keys(SECONDARY)) delete process.env[k] })
afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

/** Every file under HOME with its content: "nothing written" means this does not change. */
function snapshot(dir = HOME): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name)
    if (name.isDirectory()) Object.assign(out, snapshot(p))
    else out[p] = readFileSync(p, 'utf8')
  }
  return out
}

const FOUNDER_SETTINGS = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node /founder/hook-toast.js stop' }] }] }, statusLine: { type: 'command', command: 'node /founder/statusline.js # hormesis-workspace-statusline' } }, null, 2)
mkdirSync(join(HOME, '.claude'), { recursive: true })
writeFileSync(join(HOME, '.claude', 'settings.json'), FOUNDER_SETTINGS)
writeFileSync(join(HOME, '.claude.json'), JSON.stringify({ mcpServers: { 'hormesis-workspace': { command: 'node', args: ['/founder/server.js'], env: { HORMESIS_API_KEY: 'founder-key' } } } }))

describe('a secondary instance never writes the shared config (F4-r2 B1)', () => {
  it('"Install into Claude" (Settings/Onboarding → IPC) refuses and writes nothing', async () => {
    asSecondary()
    const before = snapshot()
    await expect(installIntoClaude({ withHooks: true })).rejects.toBeInstanceOf(GlobalConfigRefusedError)
    expect(snapshot()).toEqual(before)
  })

  it('"Install into Codex" refuses and writes nothing (no config.toml, hooks.json or ~/.agents skill)', async () => {
    asSecondary()
    const before = snapshot()
    await expect(installIntoCodex()).rejects.toBeInstanceOf(GlobalConfigRefusedError)
    await expect(installCodexHooks(join(HOME, '.codex'), '/x/state.cjs', '/usr/local/bin/node')).rejects.toBeInstanceOf(GlobalConfigRefusedError)
    expect(snapshot()).toEqual(before)
  })

  it('the statusLine is never enabled OR disabled from a secondary (disable used to delete the founder\'s line)', async () => {
    asSecondary()
    const paths = { settingsPath: join(HOME, '.claude', 'settings.json'), statePath: join(USER_DATA, 'statusline-state.json') }
    const before = snapshot()
    expect(() => disableStatusLine(paths)).toThrow(GlobalConfigRefusedError)
    expect(() => enableStatusLine(paths, 'node /demo/s.js # hormesis-workspace-statusline')).toThrow(GlobalConfigRefusedError)
    expect(snapshot()).toEqual(before)
  })

  it('the plan-usage toggle turned OFF in a secondary calls nothing and says why', async () => {
    asSecondary()
    const calls: string[] = []
    const deps: ClaudePlanUsageDeps = {
      isEnabled: () => true, persist: async (v) => { calls.push(`persist:${v}`) }, enable: async () => { calls.push('enable'); return { chained: false } },
      disable: async () => { calls.push('disable') }, installStatus: async () => ({ installed: true, chained: false }), clearReadings: async () => {},
      discardScript: async () => {}, hasPendingState: () => false,
    }
    const control = new ClaudePlanUsageControl(async () => deps, process.env)
    const off = await control.setEnabled(false)
    expect(off.ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('the global skill folder is refused; an explicit per-instance target is allowed', () => {
    asSecondary()
    expect(() => syncClaudeSkill({ appPath: USER_DATA })).toThrow(GlobalConfigRefusedError)
    expect(() => syncClaudeSkill({ appPath: USER_DATA, targetDirOverride: join(USER_DATA, 'skill') })).not.toThrow(GlobalConfigRefusedError)
  })

  it('accounts: create, provision, carry-defaults and move all refuse; no ~/.claude-accounts folder appears', async () => {
    asSecondary()
    const store = new AccountStore({ file: () => join(USER_DATA, 'accounts.json'), accountsRoot: () => join(HOME, '.claude-accounts') })
    expect(() => store.create('Demo')).toThrow(GlobalConfigRefusedError)
    const profile = { id: 'acct_x', label: 'x', provider: 'claude' as const, configDir: join(HOME, '.claude-accounts', 'acct_x'), createdAt: 0 }
    await expect(provisionClaudeProfile(profile, {} as never)).rejects.toBeInstanceOf(GlobalConfigRefusedError)
    expect(() => carryClaudeDefaults(profile.configDir, join(HOME, '.claude.json'))).toThrow(GlobalConfigRefusedError)
    // 686b r3 (the agent's r2 #3): the guard still refuses before anything is touched; the move returns it as a terminal
    // refusal (code `refused`, the guard's own words) instead of throwing, so a queued move drops it instead of retrying.
    await expect(switchAccount({ paneId: 'p', account: 'acct_x' }, {} as never)).resolves.toMatchObject({ ok: false, code: 'refused', error: expect.stringMatching(/refused in a secondary instance/) })
    expect(existsSync(join(HOME, '.claude-accounts'))).toBe(false)
  })

  it('208 permission sync: the writer refuses and the sync does not start in a secondary; the profile file is untouched', () => {
    asSecondary()
    const dir = join(HOME, '.claude-accounts-existing', 'acct_p')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), '{"permissions":{"allow":["Read"]}}\n')
    const before = snapshot()
    expect(() => mergeAllowIntoProfile(join(dir, 'settings.json'), ['Bash(ls:*)'], { homeDir: HOME })).toThrow(GlobalConfigRefusedError)
    const sync = new PermissionSync({ sourcePath: () => join(HOME, '.claude', 'settings.json'), profileDirs: () => [dir] })
    expect(sync.start()).toBe(false)
    expect(snapshot()).toEqual(before)
  })

  it('the primary is unchanged: Install into Claude still writes', async () => {
    await installIntoClaude({ withHooks: false })
    expect(JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8')).mcpServers['hormesis-workspace'].args).toEqual(['/x/server.js'])
  })
})

describe('Codex MCP passes the pane route through (F4-r2 B2)', () => {
  const desired = { command: '/usr/local/bin/node', args: ['/x/server.js'], env: { HORMESIS_API_KEY: 'k' }, env_vars: ['HORMESIS_API_PORT', 'HORMESIS_API_KEY_PATH', 'HORMESIS_PANE_ID'] }
  const exists = () => true

  it('renders env_vars, so Codex does not scrub the route from its MCP server', () => {
    const r = mergeCodexConfig('', desired, null, { fileExists: exists })
    expect(r.out).toContain('env_vars = ["HORMESIS_API_PORT", "HORMESIS_API_KEY_PATH", "HORMESIS_PANE_ID"]')
  })

  it('upgrades a working entry that predates the route, even on the boot-time "only if missing" install', () => {
    const old = '[mcp_servers.hormesis-workspace]\ncommand = "/usr/local/bin/node"\nargs = ["/x/server.js"]\nenv = { HORMESIS_API_KEY = "k" }\n'
    expect(mergeCodexConfig(old, desired, null, { onlyInstallIfMissing: true, fileExists: exists }).mcp).toBe('updated')
    const current = mergeCodexConfig(old, desired, null, { fileExists: exists }).out!
    expect(mergeCodexConfig(current, desired, null, { onlyInstallIfMissing: true, fileExists: exists }).mcp).toBe('unchanged')
  })
})
