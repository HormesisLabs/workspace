import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { spawnSync } from 'child_process'
import { join } from 'path'

/**
 * 411: a Mac with no Node.js. The REAL resolver, the REAL Claude and Codex installers and the REAL consent module,
 * packaged mode, a temp HOME and userData, a PATH with no node, and every file named `node` reported absent (this
 * Mac has one in /usr/local/bin). `env.nodeDir` then makes one appear on the LOGIN path only, as an installer does.
 */
const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-411-home-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-411-ud-'))
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-411-bin-'))
  process.env.HOME = home
  process.env.PATH = '/usr/bin:/bin'
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData, bin, fs, codex: false, nodeDir: null as string | null, loginHasNode: true, recaptures: 0 }
})

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const existsSync = (p: import('fs').PathLike): boolean => {
    const s = String(p)
    if (/(^|[\\/])node(\.exe)?$/.test(s)) return env.nodeDir !== null && s.startsWith(env.nodeDir) && real.existsSync(p)
    return real.existsSync(p)
  }
  return { ...real, existsSync, default: { ...real, existsSync } }
})
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => env.userData, getAppPath: () => join(env.userData, 'app.asar') },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key'), getApiKey: () => 'k' }))
vi.mock('./agent-adapters', () => ({
  getAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []),
  probeAvailability: async () => (env.codex ? [{ name: 'codex', available: true }] : []), // G2b r2: the fresh lookup
}))
// The login PATH: what a login shell started NOW would have. Empty until a Node is "installed".
vi.mock('./login-env', () => {
  const login = () => (env.nodeDir && env.loginHasNode ? { PATH: `/usr/bin:/bin:${env.nodeDir}` } : { PATH: '/usr/bin:/bin' })
  return {
    getCachedLoginEnv: login,
    getLoginPath: () => login().PATH,
    whenLoginEnvReady: async () => login(),
    recaptureLoginEnv: async () => { env.recaptures++; return login() },
  }
})
vi.mock('./accounts/accounts-ipc', () => ({ accountsHost: { provisionAll: async () => {} } }))

import { findNodeCommand, resolveNodeCommand, mcpServerCommand } from './mcp-server-entry'
import { installIntoClaude, enableClaudeStatusLine } from './claude-config'
import { installIntoCodex } from './codex-config'
import { nodeMissingSince, _resetNodeRuntimeForTests } from './node-runtime'
import {
  allowGlobalConfig, globalConfigConsentState, installGlobalConfigConsentGate, recheckNodeRuntime, removeWorkspaceConfig, _resetConsentCacheForTests,
} from './global-config-consent'
import { setGlobalConfigConsentProvider } from './instance'
import { NODE_MISSING_NOTICE } from '../../shared/global-config-consent'

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const codexToml = () => join(env.home, '.codex', 'config.toml')
const read = (p: string) => env.fs.readFileSync(p, 'utf8')
const there = (p: string) => env.fs.existsSync(p)

/** "The user installed Node": an executable `node` in a folder that only the login PATH names. */
function installNode(): string {
  const node = join(env.bin, 'node')
  env.fs.writeFileSync(node, '#!/bin/sh\nexit 0\n')
  env.fs.chmodSync(node, 0o755)
  env.nodeDir = env.bin
  return node
}

beforeEach(() => {
  env.codex = false
  env.nodeDir = null
  env.loginHasNode = true
  env.recaptures = 0
  env.fs.rmSync(env.home, { recursive: true, force: true })
  env.fs.mkdirSync(env.home, { recursive: true })
  env.fs.rmSync(join(env.userData, 'global-config-consent.json'), { force: true })
  _resetConsentCacheForTests()
  _resetNodeRuntimeForTests()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  setGlobalConfigConsentProvider(null)
  env.fs.rmSync(env.home, { recursive: true, force: true })
  env.fs.rmSync(env.userData, { recursive: true, force: true })
  env.fs.rmSync(env.bin, { recursive: true, force: true })
})

describe('411: the resolver on a machine with no Node.js', () => {
  it.skipIf(process.platform === 'win32')('the machine under test really has none on its PATH', () => {
    // An empty directory as PATH: distributions differ in whether /usr/bin has a node, so name no real directory.
    const empty = env.fs.mkdtempSync(join(env.home, 'empty-path-'))
    try {
      expect(spawnSync('/bin/sh', ['-c', 'command -v node'], { encoding: 'utf8', env: { PATH: empty, HOME: env.home } }).status).not.toBe(0)
    } finally { env.fs.rmSync(empty, { recursive: true, force: true }) }
  })

  it('finds nothing and says so (null), instead of only falling back to a bare `node`', () => {
    expect(findNodeCommand()).toBeNull()
    expect(resolveNodeCommand()).toBe('node')
    expect(mcpServerCommand().command).toBe('node')
  })

  it('finds a Node that only the login PATH names (an app opened from the Dock has /usr/bin:/bin)', () => {
    const node = installNode()
    expect(process.env.PATH).toBe('/usr/bin:/bin')
    expect(findNodeCommand()).toBe(node)
    expect(resolveNodeCommand()).toBe(node)
  })
})

describe('411: nothing that needs Node is written without it', () => {
  it('Allow: no hook, no MCP entry, no bare `node` anywhere in HOME; the answer names what is missing', async () => {
    const r = await allowGlobalConfig()
    expect(r.ok).toBe(false)
    expect(r.nodeMissing).toBe(true)
    expect(r.message).toBe(NODE_MISSING_NOTICE)
    expect(there(settingsJson())).toBe(false)
    expect(there(claudeJson())).toBe(false)
    expect(nodeMissingSince()).toBeTypeOf('number')
    const state = await globalConfigConsentState()
    expect(state.answer).toBe('allowed')
    expect(state.nodeMissing).toBe(true)
  })

  it('the install report says error with the notice for both parts, not "installed"', async () => {
    await allowGlobalConfig()
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.nodeMissing).toBe(true)
    expect(report.mcp).toEqual({ status: 'error', message: NODE_MISSING_NOTICE })
    expect(report.hooks).toEqual({ status: 'error', message: NODE_MISSING_NOTICE })
    expect(there(settingsJson())).toBe(false)
  })

  it('the user\'s own settings are left byte for byte as they were', async () => {
    env.fs.mkdirSync(join(env.home, '.claude'), { recursive: true })
    const mine = JSON.stringify({ model: 'x', hooks: { Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'say done' }] }] } })
    const mcp = JSON.stringify({ theme: 'dark', mcpServers: { mine: { command: '/bin/mine' } } })
    env.fs.writeFileSync(settingsJson(), mine)
    env.fs.writeFileSync(claudeJson(), mcp)
    await allowGlobalConfig()
    expect(read(settingsJson())).toBe(mine)
    expect(read(claudeJson())).toBe(mcp)
    expect(there(`${settingsJson()}.bak`)).toBe(false)
    expect(there(`${claudeJson()}.bak`)).toBe(false)
  })

  it('before Allow the consent state already says Node is missing', async () => {
    const state = await globalConfigConsentState()
    expect(state.answer).toBe('unasked')
    expect(state.nodeMissing).toBe(true)
    expect(env.fs.readdirSync(env.home)).toEqual([])
  })

  it('Codex: no notify, hooks or MCP entry either', async () => {
    env.codex = true
    await allowGlobalConfig()
    const report = await installIntoCodex()
    expect(report.nodeMissing).toBe(true)
    expect(report.mcp).toEqual({ status: 'error', message: NODE_MISSING_NOTICE })
    expect(there(codexToml())).toBe(false)
    expect(there(join(env.home, '.codex', 'hooks.json'))).toBe(false)
  })

  it('the statusLine is not pointed at a command that cannot run', async () => {
    await allowGlobalConfig()
    env.fs.mkdirSync(join(env.home, '.claude'), { recursive: true })
    const mine = JSON.stringify({ statusLine: { type: 'command', command: 'my-status' } })
    env.fs.writeFileSync(settingsJson(), mine)
    expect(await enableClaudeStatusLine()).toEqual({ outcome: 'unchanged', chained: false })
    expect(read(settingsJson())).toBe(mine)
  })

  it('an install whose own entries still run is not called blocked, and is not overwritten', async () => {
    // A working install made while Node was on the login PATH; then its folder leaves the PATH (the file stays).
    const server = join(env.userData, 'app.asar.unpacked', 'dist', 'mcp-server', 'server.js')
    env.fs.mkdirSync(join(server, '..'), { recursive: true })
    env.fs.writeFileSync(server, '// server')
    const node = installNode()
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    const before = { settings: read(settingsJson()), mcp: read(claudeJson()) }
    expect(before.settings).toContain(JSON.stringify(node).slice(1, -1))
    env.loginHasNode = false
    expect(findNodeCommand()).toBeNull()
    for (const opts of [{ withHooks: true, onlyInstallIfMissing: true }, { withHooks: true }]) {
      const report = await installIntoClaude(opts)
      expect(report.nodeMissing).toBeUndefined()
      expect(report.mcp.status).toBe('unchanged')
      expect(report.hooks.status).toBe('unchanged')
    }
    expect(read(settingsJson())).toBe(before.settings)
    expect(read(claudeJson())).toBe(before.mcp)
    expect(nodeMissingSince()).toBeNull()
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
  })
})

describe('411: Check again repairs', () => {
  it('still no Node: says not found, writes nothing, stays blocked', async () => {
    await allowGlobalConfig()
    expect(await recheckNodeRuntime()).toEqual({ found: false, repaired: false, problems: [] })
    expect(env.recaptures).toBe(1)
    expect(there(settingsJson())).toBe(false)
    expect((await globalConfigConsentState()).nodeMissing).toBe(true)
  })

  it('after Node is installed: the login PATH is read again, the hooks and the MCP entry are written with its absolute path, and the notice clears', async () => {
    await allowGlobalConfig()
    expect(there(settingsJson())).toBe(false)
    const node = installNode()
    expect(await recheckNodeRuntime()).toEqual({ found: true, repaired: true, problems: [] })
    expect(env.recaptures).toBe(1)
    const settings = JSON.parse(read(settingsJson()))
    const stop = settings.hooks.Stop[0].hooks[0].command as string
    expect(stop.startsWith(`${JSON.stringify(node)} `)).toBe(true)
    expect(stop).not.toMatch(/^"node"/)
    for (const event of ['Notification', 'Stop', 'PostToolUse', 'PermissionRequest', 'UserPromptSubmit', 'SessionStart', 'PreToolUse']) {
      expect(JSON.stringify(settings.hooks[event]), event).toContain(JSON.stringify(node).slice(1, -1))
    }
    expect(JSON.parse(read(claudeJson())).mcpServers['hormesis-workspace'].command).toBe(node)
    expect(nodeMissingSince()).toBeNull()
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
    // The written hook runs: exit 0 from the very command Claude would run.
    if (process.platform !== 'win32') {
      const run = spawnSync('/bin/sh', ['-c', stop], { encoding: 'utf8', input: '{}', env: { PATH: '/usr/bin:/bin', HOME: env.home } })
      expect(run.status).toBe(0)
    }
  })

  it('a later Allow (Node installed in between) writes everything and reports ok', async () => {
    expect((await allowGlobalConfig()).nodeMissing).toBe(true)
    installNode()
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    expect(read(settingsJson())).toContain('hormesis-workspace-toast')
    expect(nodeMissingSince()).toBeNull()
  })

  it('without consent a check never writes, Node or not', async () => {
    installNode()
    expect(await recheckNodeRuntime()).toEqual({ found: true, repaired: false, problems: [] })
    expect(env.fs.readdirSync(env.home)).toEqual([])
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
  })
})

/** r2: the reviewer's four failing cases (REVIEW-codex.md, reviewer-evidence/uma411.test.ts.txt) as regressions. */
describe('411 r2: the state is reconciled for both CLIs on every check', () => {
  const server = () => {
    const p = join(env.userData, 'app.asar.unpacked', 'dist', 'mcp-server', 'server.js')
    env.fs.mkdirSync(join(p, '..'), { recursive: true })
    env.fs.writeFileSync(p, '// HORMESIS_PANE_KEY_PATH\n')
  }

  it('Node disappears after a successful Allow: Check again brings the notice back (fix 1)', async () => {
    const node = installNode()
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
    const before = read(settingsJson())
    env.fs.unlinkSync(node)
    env.nodeDir = null
    expect(await recheckNodeRuntime()).toMatchObject({ found: false, repaired: false })
    expect((await globalConfigConsentState()).nodeMissing).toBe(true)
    expect(nodeMissingSince()).not.toBeNull()
    // The user's bytes stay; no bare `node` replaces the vanished path.
    expect(read(settingsJson())).toBe(before)
  })

  it('working Claude entries do not hide a Codex that got none (fix 1)', async () => {
    server()
    installNode()
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    env.loginHasNode = false // Node still exists, but no lookup finds it
    env.codex = true
    // A8 (357 G2b): that Allow listed no Codex files; the user allows Codex's in Settings once it turns up.
    await allowGlobalConfig({ shown: [codexToml()] })
    expect(there(codexToml())).toBe(false)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).mcp.status).toBe('unchanged')
    expect((await installIntoCodex({ onlyInstallIfMissing: true })).nodeMissing).toBe(true)
    expect(there(codexToml())).toBe(false)
    const state = await globalConfigConsentState()
    expect(state.nodeMissing).toBe(true)
    expect(state.codexPresent).toBe(true)
    // And it clears when Codex is repaired.
    env.loginHasNode = true
    expect(await recheckNodeRuntime()).toEqual({ found: true, repaired: true, problems: [] })
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
  })

  it('Check again never says repaired while Codex failed, and the failure reaches the panel (fix 2)', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).nodeMissing).toBe(true)
    env.fs.mkdirSync(join(env.home, '.codex'), { recursive: true })
    env.fs.writeFileSync(codexToml(), 'this = [invalid')
    installNode()
    const r = await recheckNodeRuntime()
    expect(r.found).toBe(true)
    expect(r.repaired).toBe(false)
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatch(/^Codex: ~\/\.codex\/config\.toml is not valid TOML/)
    const state = await globalConfigConsentState()
    expect(state.nodeMissing).toBe(false) // Node is there now; the Claude side is written
    expect(state.problems).toEqual(r.problems)
    expect(read(settingsJson())).toContain('hormesis-workspace-toast')
    expect(read(codexToml())).toBe('this = [invalid')
    // Fixed by the user: the next check is clean.
    env.fs.writeFileSync(codexToml(), '')
    expect(await recheckNodeRuntime()).toEqual({ found: true, repaired: true, problems: [] })
    expect((await globalConfigConsentState()).problems).toBeUndefined()
  })

  it('no Node and an unreadable Codex config: both are said (fix 2)', async () => {
    env.codex = true
    env.fs.mkdirSync(join(env.home, '.codex'), { recursive: true })
    env.fs.writeFileSync(codexToml(), 'this = [invalid')
    const allow = await allowGlobalConfig()
    expect(allow.nodeMissing).toBe(true)
    const state = await globalConfigConsentState()
    expect(state.nodeMissing).toBe(true)
    expect(state.problems?.[0]).toMatch(/^Codex: ~\/\.codex\/config\.toml is not valid TOML/)
  })

  it('a working Codex install whose Node is off every PATH stays a working install (fix 3)', async () => {
    server()
    env.codex = true
    installNode()
    expect(await allowGlobalConfig()).toEqual({ ok: true })
    const before = read(codexToml())
    expect(before).toContain(join(env.bin, 'node'))
    env.loginHasNode = false
    expect(findNodeCommand()).toBeNull()
    for (const opts of [{ onlyInstallIfMissing: true }, {}]) {
      const report = await installIntoCodex(opts)
      expect(report.mcp.status).toBe('unchanged')
      expect(report.nodeMissing).toBeUndefined()
    }
    expect(read(codexToml())).toBe(before)
    expect(there(`${codexToml()}.bak`)).toBe(false)
    expect(nodeMissingSince()).toBeNull()
    expect((await globalConfigConsentState()).nodeMissing).toBe(false)
  })

  // r3 (r2/REVIEW-codex.md, finding 1): a failed hook step is a failed install, not only a failed MCP entry.
  it('Codex hooks that cannot be installed keep Check again from saying repaired, and the reason is shown (r3)', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).nodeMissing).toBe(true)
    env.fs.mkdirSync(join(env.home, '.codex'), { recursive: true })
    env.fs.writeFileSync(join(env.home, '.codex', 'hooks.json'), '{ not json')
    installNode()
    const r = await recheckNodeRuntime()
    expect(r.found).toBe(true)
    expect(r.repaired).toBe(false)
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatch(/^Codex: hooks: /)
    const state = await globalConfigConsentState()
    expect(state.nodeMissing).toBe(false)
    expect(state.problems).toEqual(r.problems)
    // The real installer said so too, and the user's file is as they left it.
    expect((await installIntoCodex({ onlyInstallIfMissing: true })).hooks?.status).toBe('error')
    expect(read(join(env.home, '.codex', 'hooks.json'))).toBe('{ not json')
    // The MCP entry itself was written: the problem names only the step that failed.
    expect(read(codexToml())).toContain(join(env.bin, 'node'))
    expect(r.problems[0]).not.toMatch(/MCP entry/)
    // Fixed by the user: clean.
    env.fs.writeFileSync(join(env.home, '.codex', 'hooks.json'), '{}')
    expect(await recheckNodeRuntime()).toEqual({ found: true, repaired: true, problems: [] })
  })

  it('Claude hooks that cannot be installed keep Check again from saying repaired (r3)', async () => {
    expect((await allowGlobalConfig()).nodeMissing).toBe(true)
    env.fs.mkdirSync(join(env.home, '.claude'), { recursive: true })
    env.fs.writeFileSync(settingsJson(), '{ not json')
    installNode()
    const r = await recheckNodeRuntime()
    expect(r).toMatchObject({ found: true, repaired: false })
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatch(/^Claude: .*settings\.json is not valid JSON/)
    expect((await globalConfigConsentState()).problems).toEqual(r.problems)
    expect(read(settingsJson())).toBe('{ not json')
  })

  it('Remove clears what was recorded', async () => {
    env.codex = true
    expect((await allowGlobalConfig()).nodeMissing).toBe(true)
    expect(nodeMissingSince()).not.toBeNull()
    await removeWorkspaceConfig()
    expect(nodeMissingSince()).toBeNull()
  })
})
