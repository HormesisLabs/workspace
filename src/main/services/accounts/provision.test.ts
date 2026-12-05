import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * Provisioning an account's Claude config dir (S4), against real files.
 *
 * T4.1 is exercised end to end without a PTY: two profiles are provisioned by
 * the REAL installer, then a fake `claude` — a script that does what Claude
 * does on Stop, i.e. runs the Stop hook from `$CLAUDE_CONFIG_DIR/settings.json`
 * — is launched through the exact inline prefix a pane types, after a shell
 * "rc" exported a wrong directory. Each pane's Stop hook must fire from its
 * own directory carrying its own HORMESIS_PANE_ID, which is what advances its
 * graph node.
 */

const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-acct-home-'))
  // claude-config resolves its default paths at module load from homedir().
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-acct-ud-')) }
})

const FAKE_NODE = join(USER_DATA, 'fake-node.sh')
const HOOK_LOG = join(USER_DATA, 'hooks.log')

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('../mcp-server-entry', () => ({
  resolveNodeCommand: () => FAKE_NODE,
  mcpServerCommand: () => ({ command: FAKE_NODE, args: [FAKE_NODE], env: { HORMESIS_API_KEY: 'k' } }),
}))

import { carryClaudeDefaults, carryFolderTrust, FIRST_RUN_ACK_KEYS, mergeFirstRunAcks, provisionClaudeProfile, sanitizeSeedSettings, SHARED_CLAUDE_ASSETS, NEVER_SHARED, type ProvisionDeps } from './provision'
import { accountSpawnSettings } from './profiles'
import { installIntoClaude } from '../claude-config'
import type { AccountProfile } from '../../../shared/accounts'
import { installCarriedTrustGate } from './carried-trust'

// R2 round 2: provisioning carries folder trust only under the folder-trust consent (`carried-trust.ts`); these suites
// test the carry itself, as under an Allow of the current list.
installCarriedTrustGate({ allowed: () => true, record: () => {} })

const DEFAULT_DIR = join(HOME, '.claude')

function profile(id: string): AccountProfile {
  return { id, label: id, provider: 'claude', configDir: join(HOME, '.claude-accounts', id), createdAt: 1 }
}

function deps(over: Partial<ProvisionDeps> = {}): ProvisionDeps {
  return {
    defaultClaudeDir: DEFAULT_DIR,
    defaultMcpJson: join(HOME, '.claude.json'),
    install: (opts) => installIntoClaude(opts),
    ...over,
  }
}

beforeEach(() => {
  rmSync(join(HOME, '.claude-accounts'), { recursive: true, force: true })
  rmSync(DEFAULT_DIR, { recursive: true, force: true })
  rmSync(HOOK_LOG, { force: true })
  mkdirSync(join(DEFAULT_DIR, 'skills', 'mine'), { recursive: true })
  mkdirSync(join(DEFAULT_DIR, 'projects', '-repo'), { recursive: true })
  writeFileSync(join(DEFAULT_DIR, 'CLAUDE.md'), '# global rules\n')
  writeFileSync(join(DEFAULT_DIR, '.credentials.json'), '{"secret":"never-read"}')
  writeFileSync(join(DEFAULT_DIR, 'settings.json'), JSON.stringify({
    model: 'opus', apiKeyHelper: '/bin/get-key', env: { ANTHROPIC_API_KEY: 'sk-ant-x', FOO: 'bar', GH_TOKEN: 't' },
    permissions: { allow: ['Bash(ls)'] },
  }))
  writeFileSync(join(HOME, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: 'me@example.com', accountUuid: '01234567-89ab-cdef-0123-456789abcdef' },
    projects: {
      '/repo': {},
      '/Users/me/Work/Trusted': { hasTrustDialogAccepted: true, allowedTools: ['Bash'], lastCost: 12.5, history: ['secret prompt'] },
      '/Users/me/Work/Declined': { hasTrustDialogAccepted: false },
    },
    mcpServers: { domorbit: { type: 'stdio', command: '/x' } },
  }))
  // "node": a real executable that logs how the Stop hook was invoked.
  writeFileSync(FAKE_NODE, `#!/bin/sh\necho "$2 dir=$CLAUDE_CONFIG_DIR pane=$HORMESIS_PANE_ID" >> ${JSON.stringify(HOOK_LOG)}\n`)
  chmodSync(FAKE_NODE, 0o755)
})

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('sanitizeSeedSettings', () => {
  it('drops billing/auth overrides and Workspace’s own statusline, keeps the rest', () => {
    const out = sanitizeSeedSettings({
      model: 'opus', apiKeyHelper: 'x', env: { ANTHROPIC_API_KEY: 'k', MY_SECRET: 's', PASSWORD: 'p', FOO: 'bar' },
      statusLine: { type: 'command', command: '"n" "s" # hormesis-workspace-statusline' },
    })
    expect(out).toEqual({ model: 'opus', env: { FOO: 'bar' } })
    expect(sanitizeSeedSettings({ statusLine: { command: 'my-own-line' } })).toEqual({ statusLine: { command: 'my-own-line' } })
  })
})

describe('provisionClaudeProfile', () => {
  it('links the user’s shared assets, never per-account state or credentials', async () => {
    const p = profile('acct_bbbbbbbb')
    const report = await provisionClaudeProfile(p, deps())
    expect(report.linked.sort()).toEqual(['CLAUDE.md', 'skills'])
    expect(readlinkSync(join(p.configDir!, 'skills'))).toBe(join(DEFAULT_DIR, 'skills'))
    for (const name of NEVER_SHARED) expect(existsSync(join(p.configDir!, name)) && lstatSync(join(p.configDir!, name)).isSymbolicLink()).toBe(false)
    expect(existsSync(join(p.configDir!, '.credentials.json'))).toBe(false)
    expect(existsSync(join(p.configDir!, 'projects'))).toBe(false)
    expect(SHARED_CLAUDE_ASSETS.some((a) => (NEVER_SHARED as readonly string[]).includes(a))).toBe(false)
  })

  it('seeds settings without secrets and the MCP registry without account state', async () => {
    const p = profile('acct_bbbbbbbb')
    await provisionClaudeProfile(p, deps())
    const settings = JSON.parse(readFileSync(join(p.configDir!, 'settings.json'), 'utf8'))
    expect(settings.model).toBe('opus')
    expect(settings.apiKeyHelper).toBeUndefined()
    expect(settings.env).toEqual({ FOO: 'bar' })
    expect(JSON.stringify(settings)).not.toMatch(/sk-ant|GH_TOKEN/)
    const mcp = JSON.parse(readFileSync(join(p.configDir!, '.claude.json'), 'utf8'))
    expect(Object.keys(mcp).sort()).toEqual(['mcpServers', 'projects'])
    // R3: only the trust booleans for folders trusted on the default account.
    expect(mcp.projects).toEqual({ '/Users/me/Work/Trusted': { hasTrustDialogAccepted: true } })
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['domorbit', 'hormesis-workspace'])
    expect(JSON.stringify(mcp)).not.toMatch(/@|accountUuid|01234567-89ab/)
  })

  it('R3: later boots carry newly trusted folders into an existing profile file without touching anything else', async () => {
    const p = profile('acct_bbbbbbbb')
    await provisionClaudeProfile(p, deps())
    const file = join(p.configDir!, '.claude.json')
    // Claude on B has since written its own state, and the human declined one folder on B.
    const onB = JSON.parse(readFileSync(file, 'utf8'))
    onB.oauthAccount = { accountUuid: 'b-account' }
    onB.projects['/Users/me/Work/DeclinedOnB'] = { hasTrustDialogAccepted: false, allowedTools: ['Read'] }
    onB.projects['/Users/me/Work/Existing'] = { allowedTools: ['Edit'] }
    writeFileSync(file, JSON.stringify(onB))
    const defaults = JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8'))
    defaults.projects['/Users/me/Work/New'] = { hasTrustDialogAccepted: true, history: ['x'] }
    defaults.projects['/Users/me/Work/DeclinedOnB'] = { hasTrustDialogAccepted: true }
    defaults.projects['/Users/me/Work/Existing'] = { hasTrustDialogAccepted: true }
    writeFileSync(join(HOME, '.claude.json'), JSON.stringify(defaults))
    const r = await provisionClaudeProfile(p, deps())
    expect(r.trustedAdded).toBe(2)
    const after = JSON.parse(readFileSync(file, 'utf8'))
    expect(after.oauthAccount).toEqual({ accountUuid: 'b-account' })
    expect(after.projects['/Users/me/Work/New']).toEqual({ hasTrustDialogAccepted: true })
    expect(after.projects['/Users/me/Work/DeclinedOnB']).toEqual({ hasTrustDialogAccepted: false, allowedTools: ['Read'] })
    expect(after.projects['/Users/me/Work/Existing']).toEqual({ allowedTools: ['Edit'], hasTrustDialogAccepted: true })
    expect(JSON.stringify(after)).not.toMatch(/me@example\.com|history/)
    // Nothing new to carry: the file is not rewritten.
    expect((await provisionClaudeProfile(p, deps())).trustedAdded).toBe(0)
    // An unreadable file (Claude mid-write) is left alone.
    writeFileSync(file, '{ not json')
    defaults.projects['/Users/me/Work/Newer'] = { hasTrustDialogAccepted: true }
    writeFileSync(join(HOME, '.claude.json'), JSON.stringify(defaults))
    await provisionClaudeProfile(p, { ...deps(), install: async () => ({ mcp: { status: 'unchanged' }, hooks: { status: 'unchanged' } }) })
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })

  it('carryFolderTrust adds only trust booleans, right before a relaunch, even with no .claude.json yet', () => {
    const d = join(HOME, 'fresh-profile')
    mkdirSync(d, { recursive: true })
    expect(carryFolderTrust(d, join(HOME, '.claude.json'))).toBe(1)
    expect(JSON.parse(readFileSync(join(d, '.claude.json'), 'utf8'))).toEqual({ projects: { '/Users/me/Work/Trusted': { hasTrustDialogAccepted: true } } })
    expect(carryFolderTrust(d, join(HOME, '.claude.json'))).toBe(0)
  })

  it('D46: mergeFirstRunAcks copies only allowlisted acknowledgement flags, never overwrites, never account data', () => {
    const target: Record<string, unknown> = { lastReleaseNotesSeen: '2.0.0', oauthAccount: { accountUuid: 'b' } }
    const added = mergeFirstRunAcks(target, {
      hasCompletedOnboarding: true, lastReleaseNotesSeen: '2.1.272', hasCompletedClaudeInChromeOnboarding: true,
      claudeInChromeDefaultEnabled: 'yes', // wrong type: skipped
      oauthAccount: { accountUuid: 'a' }, userID: 'u', machineID: 'm', anonymousId: 'x', numStartups: 99, cachedStatsigGates: {}, projects: { '/p': {} }, s1mAccessCache: {},
      bypassPermissionsModeAccepted: true, // a safety warning: never pre-accepted on another account
    })
    expect(added.sort()).toEqual(['hasCompletedClaudeInChromeOnboarding', 'hasCompletedOnboarding'])
    expect(target).toEqual({ lastReleaseNotesSeen: '2.0.0', oauthAccount: { accountUuid: 'b' }, hasCompletedOnboarding: true, hasCompletedClaudeInChromeOnboarding: true })
    expect(Object.keys(FIRST_RUN_ACK_KEYS).some((k) => /oauth|account|user|machine|anonymous|token|apikey|secret|email|password|bypass|dangerous|permission/i.test(k))).toBe(false)
    expect(target).not.toHaveProperty('bypassPermissionsModeAccepted')
  })

  it('D46: provisioning carries acknowledgements only once the account is signed in (sign-in flow stays intact)', async () => {
    writeFileSync(join(HOME, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, lastOnboardingVersion: '2.1.272', mcpServers: {}, oauthAccount: { accountUuid: 'default' } }))
    const p = profile('acct_ffffffff')
    const created = await provisionClaudeProfile(p, deps())
    expect(created.firstRunAcks ?? []).toEqual([])
    expect(JSON.parse(readFileSync(join(p.configDir!, '.claude.json'), 'utf8')).hasCompletedOnboarding).toBeUndefined()
    // The human signs in; Claude writes oauthAccount. Next provisioning (boot) carries them.
    const cj = join(p.configDir!, '.claude.json')
    writeFileSync(cj, JSON.stringify({ ...JSON.parse(readFileSync(cj, 'utf8')), oauthAccount: { accountUuid: 'max2' } }))
    const after = await provisionClaudeProfile(p, deps())
    expect(after.firstRunAcks?.sort()).toEqual(['hasCompletedOnboarding', 'lastOnboardingVersion'])
    expect(JSON.parse(readFileSync(cj, 'utf8'))).toMatchObject({ hasCompletedOnboarding: true, oauthAccount: { accountUuid: 'max2' } })
    expect(carryClaudeDefaults(p.configDir!, join(HOME, '.claude.json'))).toEqual({ trusted: 0, acks: [] }) // idempotent
  })

  it('accounts-auto: an IMPORTED folder only gets Workspace hooks/MCP; nothing linked, seeded or merged, never created', async () => {
    const dir = join(HOME, 'my-existing-claude')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'x' }, mcpServers: { mine: { type: 'stdio', command: '/m' } } }))
    const p = { ...profile('acct_iiiiiiii'), configDir: dir, origin: 'imported' as const }
    const r = await provisionClaudeProfile(p, deps())
    expect(r).toMatchObject({ linked: [], seededSettings: false, seededMcp: false, trustedAdded: 0 })
    expect(r.firstRunAcks ?? []).toEqual([])
    for (const name of SHARED_CLAUDE_ASSETS) expect(existsSync(join(dir, name))).toBe(false)
    const mcp = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'))
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['hormesis-workspace', 'mine'])
    expect(mcp.projects).toBeUndefined() // no trust carried into the human's own folder
    expect(mcp.hasCompletedOnboarding).toBeUndefined() // nor acknowledgements
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).hooks.Stop).toBeTruthy()
    const gone = { ...p, configDir: join(HOME, 'deleted-folder') }
    await expect(provisionClaudeProfile(gone, deps())).rejects.toThrow(/missing/)
    expect(existsSync(join(HOME, 'deleted-folder'))).toBe(false)
  })

  it('is idempotent and never overwrites what is already in the directory', async () => {
    const p = profile('acct_bbbbbbbb')
    await provisionClaudeProfile(p, deps())
    writeFileSync(join(p.configDir!, 'settings.json'), JSON.stringify({ model: 'sonnet', hooks: JSON.parse(readFileSync(join(p.configDir!, 'settings.json'), 'utf8')).hooks }))
    const again = await provisionClaudeProfile(p, deps())
    expect(again.seededSettings).toBe(false)
    expect(again.linked).toEqual([])
    expect(JSON.parse(readFileSync(join(p.configDir!, 'settings.json'), 'utf8')).model).toBe('sonnet')
  })

  it('bridges the statusline only when the human enabled plan usage', async () => {
    const enable = vi.fn(async () => undefined)
    const off = await provisionClaudeProfile(profile('acct_bbbbbbbb'), deps({ statusLine: { enabled: () => false, enable } }))
    expect(off.statusLine).toBe('skipped')
    const p = profile('acct_cccccccc')
    const on = await provisionClaudeProfile(p, deps({ statusLine: { enabled: () => true, enable } }))
    expect(on.statusLine).toBe('enabled')
    expect(enable).toHaveBeenCalledWith({ settingsPath: join(p.configDir!, 'settings.json'), stateKey: p.id })
  })

  it('refuses the default profile (Claude’s own directory is installed by the normal path)', async () => {
    await expect(provisionClaudeProfile({ ...profile('acct_default_claude'), configDir: null }, deps())).rejects.toThrow()
  })

  // This exercises POSIX inline env precedence and a /bin/sh hook, not cmd.exe.
  it.skipIf(process.platform === 'win32')('T4.1: two panes on different accounts each fire their own Stop hook, even after an rc exports another dir', async () => {
    const a = profile('acct_aaaaaaaa')
    const b = profile('acct_bbbbbbbb')
    await provisionClaudeProfile(a, deps())
    await provisionClaudeProfile(b, deps())
    // A fake `claude`: on "Stop" it runs every Workspace Stop hook in the
    // settings.json of the config dir it was started with.
    const fakeClaude = join(USER_DATA, 'fake-claude.js')
    writeFileSync(fakeClaude, `
      const { execSync } = require('child_process')
      const s = JSON.parse(require('fs').readFileSync(process.env.CLAUDE_CONFIG_DIR + '/settings.json', 'utf8'))
      for (const block of s.hooks.Stop) for (const h of block.hooks) if (h.command.includes('hormesis-workspace-toast')) execSync(h.command, { shell: '/bin/sh', env: process.env /* hermetic-env: the fake claude hands its own env to its hook, by design */ })
    `)
    for (const [p, pane] of [[a, 'pane-a'], [b, 'pane-b']] as const) {
      const prefix = accountSpawnSettings(p, 'darwin').commandPrefix
      // The pane shell: its rc exported a WRONG dir; the typed command wins.
      execFileSync('/bin/sh', ['-c', `export CLAUDE_CONFIG_DIR=/wrong; ${prefix} HORMESIS_PANE_ID=${pane} ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeClaude)}`], { env: hermeticEnv(process.env) })
    }
    const log = readFileSync(HOOK_LOG, 'utf8').trim().split('\n')
    // 277: Stop holds two Workspace hooks (the handover and the async wake poll); both run in the pane's own dir.
    expect(log).toEqual([`stop dir=${a.configDir} pane=pane-a`, `poll dir=${a.configDir} pane=pane-a`, `stop dir=${b.configDir} pane=pane-b`, `poll dir=${b.configDir} pane=pane-b`])
  })
})
