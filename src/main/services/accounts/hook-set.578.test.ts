import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AccountProfile } from '../../../shared/accounts'

// 578: every account folder holds the whole hook set. Real install, real provisioning, real folders. A profile's folder
// need not carry its id: a re-sign adopts a new folder and leaves the old one behind, which is how a folder with no
// profile was taken for an account on 5 Nov.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-set-'))
  process.env.HOME = HOME // claude-config resolves its default paths at module load
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-set-data-')) }
})
const NODE = join(USER_DATA, 'node')
const SCRIPT = join(USER_DATA, 'hook-toast.js')
const ROOT = join(HOME, 'accounts')
const DEFAULT_DIR = join(HOME, '.claude')
const MARKER = 'hormesis-workspace-toast'

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('../mcp-server-entry', () => ({ resolveNodeCommand: () => NODE, mcpServerCommand: () => ({ command: NODE, args: [NODE] }) }))

import { applyWorkspaceHooks, installIntoClaude, settingsHooksCurrent } from '../claude-config'
import { configBackupPath } from '../config-backup'
import { _setClaudeVersionProbeForTests, PERMISSION_DENIED_MIN } from '../claude-capabilities'
import { AccountsHost } from './accounts-ipc'
import { provisionClaudeProfile } from './provision'
import type { AccountStore } from './profiles'

type Hooks = Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>
const full = (opts: { permissionDenied?: boolean | null } = {}) => applyWorkspaceHooks({}, NODE, SCRIPT, opts) as Hooks
const FOREIGN = { type: 'command', command: '/Users/me/.claude/report.sh' }
const write = (path: string, hooks: unknown, extra: Record<string, unknown> = {}) => writeFileSync(path, JSON.stringify({ ...extra, hooks }, null, 2))
const withoutOurs = (hooks: Hooks, event: string): Hooks => ({
  ...hooks,
  [event]: hooks[event].map((b) => ({ ...b, hooks: b.hooks.filter((h) => !h.command.includes(MARKER)) })).filter((b) => b.hooks.length),
})

function folder(name: string): { dir: string; settings: string } {
  const dir = join(ROOT, name)
  mkdirSync(dir, { recursive: true })
  return { dir, settings: join(dir, 'settings.json') }
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(ROOT, { recursive: true })
  mkdirSync(DEFAULT_DIR, { recursive: true })
  writeFileSync(NODE, '#!/bin/sh\n')
  chmodSync(NODE, 0o755)
  writeFileSync(SCRIPT, '// hook\n')
})
afterAll(() => { _setClaudeVersionProbeForTests(null); rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

describe('578: settingsHooksCurrent sees every event of the set', () => {
  const SET = Object.keys(full())

  it('the whole set is current', () => {
    const { settings } = folder('a')
    write(settings, full())
    expect(settingsHooksCurrent(settings)).toBe(true)
  })

  it.each(SET)('without ours on %s it is not, even with the user\'s own hook there', (event) => {
    const { settings } = folder('a')
    const hooks = withoutOurs(full(), event)
    hooks[event] = [...(hooks[event] ?? []), { matcher: '*', hooks: [FOREIGN] }]
    write(settings, hooks)
    expect(settingsHooksCurrent(settings)).toBe(false)
  })

  it('a hook whose Node has gone is not current', () => {
    const { settings } = folder('a')
    write(settings, applyWorkspaceHooks({}, join(USER_DATA, 'gone'), SCRIPT))
    expect(settingsHooksCurrent(settings)).toBe(false)
  })

  it('a missing file, or one that is not JSON, is not current', () => {
    const { settings } = folder('a')
    expect(settingsHooksCurrent(settings)).toBe(false)
    writeFileSync(settings, '{ not json')
    expect(settingsHooksCurrent(settings)).toBe(false)
  })

  it('PermissionDenied counts once an install has learned this Claude Code accepts it, with no process started by the check', async () => {
    const { dir, settings } = folder('a')
    const probe = vi.fn(async () => PERMISSION_DENIED_MIN)
    _setClaudeVersionProbeForTests(probe)
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths: { mcpJson: join(dir, '.claude.json'), settings } })
    expect(settingsHooksCurrent(settings)).toBe(true)
    const hooks = JSON.parse(readFileSync(settings, 'utf8')).hooks as Hooks
    delete hooks.PermissionDenied
    write(settings, hooks)
    const asked = probe.mock.calls.length
    expect(settingsHooksCurrent(settings)).toBe(false)
    expect(probe.mock.calls.length, 'the check starts no process').toBe(asked)
    _setClaudeVersionProbeForTests(async () => null)
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths: { mcpJson: join(dir, '.claude.json'), settings } })
  })
})

describe('578: a partial folder is merged, never replaced', () => {
  it('keeps the user\'s hooks, a block shared with ours, and every other key; backs the old file up; ends whole', async () => {
    const { dir, settings } = folder('a')
    const hooks = full()
    delete (hooks as Partial<Hooks>).PreToolUse
    hooks.SessionStart = [{ matcher: '*', hooks: [FOREIGN] }]
    hooks.Stop = [{ matcher: '*', hooks: [...hooks.Stop[0].hooks, FOREIGN] }, ...hooks.Stop.slice(1)]
    hooks.SessionEnd = [{ matcher: '*', hooks: [FOREIGN] }]
    write(settings, hooks, { model: 'opus', permissions: { allow: ['Bash(ls)'] } })
    const before = readFileSync(settings, 'utf8')
    const r = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths: { mcpJson: join(dir, '.claude.json'), settings } })
    expect(r.hooks.status).toBe('updated')
    const after = JSON.parse(readFileSync(settings, 'utf8')) as { model: string; permissions: unknown; hooks: Hooks }
    expect(after.model).toBe('opus')
    expect(after.permissions).toEqual({ allow: ['Bash(ls)'] })
    for (const event of ['SessionStart', 'Stop', 'SessionEnd']) expect(after.hooks[event].flatMap((b) => b.hooks), event).toContainEqual(FOREIGN)
    expect(settingsHooksCurrent(settings)).toBe(true)
    // G2a A7: Workspace's copy is in userData, never a .bak beside the file.
    expect(readFileSync(configBackupPath(settings), 'utf8'), 'the file as it was').toBe(before)
    expect(existsSync(`${settings}.bak`)).toBe(false)
  })

  it('a second install writes nothing', async () => {
    const { dir, settings } = folder('a')
    const paths = { mcpJson: join(dir, '.claude.json'), settings }
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths })
    const once = readFileSync(settings, 'utf8')
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths })).hooks.status).toBe('unchanged')
    expect(readFileSync(settings, 'utf8')).toBe(once)
  })

  it('two installs at once end with one whole, valid file', async () => {
    const { dir, settings } = folder('a')
    write(settings, withoutOurs(full(), 'SessionStart'), { permissions: { allow: ['Bash(ls)'] } })
    const paths = { mcpJson: join(dir, '.claude.json'), settings }
    await Promise.all([installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths }), installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths })])
    expect(settingsHooksCurrent(settings)).toBe(true)
    expect(JSON.parse(readFileSync(settings, 'utf8')).permissions).toEqual({ allow: ['Bash(ls)'] })
  })
})

describe('578: every account folder, and only those', () => {
  const profile = (id: string, dir: string): AccountProfile => ({ id, label: id, provider: 'claude', configDir: dir, createdAt: 1 })

  it('boot gives every profile\'s folder the whole set, whatever the folder is called, and leaves a folder with no profile alone', async () => {
    const adopted = folder('acct_h6t3r9bk') // profile acct_w4n8c2pd took this folder at a re-sign
    const plain = folder('acct_q7m2k9xz')
    const orphan = folder('acct_w4n8c2pd')
    write(adopted.settings, withoutOurs(full(), 'SessionStart'))
    write(plain.settings, withoutOurs(full(), 'PreToolUse'))
    write(orphan.settings, withoutOurs(full(), 'SessionStart'))
    const orphanBefore = readFileSync(orphan.settings, 'utf8')
    const gone = join(ROOT, 'acct_gone')
    const profiles = [profile('acct_w4n8c2pd', adopted.dir), profile('acct_q7m2k9xz', plain.dir), profile('acct_gone', gone), { ...profile('acct_default_claude', ''), configDir: undefined }]
    const host = new AccountsHost({
      store: () => ({ snapshot: () => ({ profiles }) }) as unknown as AccountStore,
      provision: (p) => provisionClaudeProfile(p, { defaultClaudeDir: DEFAULT_DIR, defaultMcpJson: join(HOME, '.claude.json'), install: (o) => installIntoClaude(o) }),
      openLoginPane: () => ({ tabId: 't', paneId: 'p' }),
    })
    await host.provisionAll()
    expect(settingsHooksCurrent(adopted.settings)).toBe(true)
    expect(settingsHooksCurrent(plain.settings)).toBe(true)
    expect(readFileSync(orphan.settings, 'utf8'), 'no profile: untouched').toBe(orphanBefore)
    expect(existsSync(gone), 'a deleted folder stays deleted (T4.3)').toBe(false)
  })
})
