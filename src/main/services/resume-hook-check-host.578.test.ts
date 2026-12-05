import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// 578: the self-repair (509) took one Workspace hook anywhere in settings.json as "installed", so a folder holding only
// part of the set was never repaired. The REAL host, the REAL install, a real folder holding the shape measured on 5 Nov:
// nine events, ours missing from SessionStart and UserPromptSubmit, nothing on PreToolUse or PermissionRequest.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-home-'))
  process.env.HOME = HOME // claude-config resolves its default paths at module load
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-data-')) }
})
const NODE = join(USER_DATA, 'node')
const SCRIPT = join(USER_DATA, 'hook-toast.js')
const FOLDER = join(HOME, 'acct_partial')
const SETTINGS = join(FOLDER, 'settings.json')
const MARKER = 'hormesis-workspace-toast'
const told = vi.hoisted(() => [] as string[])
const listener = vi.hoisted(() => ({ fn: null as null | ((e: { id: string; accountProfileId: string | null; resumedForMs: number }) => void) }))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('./mcp-server-entry', () => ({ resolveNodeCommand: () => NODE, mcpServerCommand: () => ({ command: NODE, args: [NODE] }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ get: () => ({ configDir: FOLDER }) }) }))
vi.mock('./delivery-plumbing', () => ({ tellSender: async (e: { text: string }) => { told.push(e.text) } }))
vi.mock('./lead-ownership', () => ({ leadOfPane: () => ({ sessionId: 'lead' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { setResumeNoHookListener: (fn: typeof listener.fn) => { listener.fn = fn } } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ tabId: 't', leaf: { id: 'pane-1', userTitle: 'Nora C.' } }), getTabDisplayName: () => null } }))

import { applyWorkspaceHooks } from './claude-config'
import { startResumeHookCheck, stopResumeHookCheck } from './resume-hook-check-host'

const FOREIGN = { type: 'command', command: '/Users/me/.claude/report.sh' }
const foreign = (matcher = '*') => ({ matcher, hooks: [FOREIGN] })

/** Workspace's full set, cut down to the 5 Nov shape, beside the user's own hooks. */
function writePartial(): void {
  const hooks = applyWorkspaceHooks({}, NODE, SCRIPT, { permissionDenied: true }) as Record<string, unknown>
  delete hooks.PreToolUse
  delete hooks.PermissionRequest
  delete hooks.PermissionDenied
  hooks.SessionStart = [foreign()]
  hooks.UserPromptSubmit = [foreign()]
  hooks.SessionEnd = [foreign()]
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks }, null, 2))
}
const ours = (event: string) => {
  const blocks = (JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks?.[event] ?? []) as Array<{ hooks: Array<{ command: string }> }>
  return blocks.flatMap((b) => b.hooks).filter((h) => h.command.includes(MARKER)).length
}
const settle = async () => { for (let i = 0; i < 40 && told.length === 0; i++) await new Promise((r) => setTimeout(r, 5)) }

describe('578: a resumed pane on a folder holding part of the hook set', () => {
  beforeEach(() => {
    rmSync(FOLDER, { recursive: true, force: true })
    mkdirSync(FOLDER, { recursive: true })
    writeFileSync(NODE, '#!/bin/sh\n')
    chmodSync(NODE, 0o755)
    writeFileSync(SCRIPT, '// hook\n')
    told.length = 0
    startResumeHookCheck()
  })
  afterAll(() => { stopResumeHookCheck(); rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

  it('sees the set is partial, reinstalls the missing entries, keeps the user\'s hooks, and tells the lead', async () => {
    writePartial()
    listener.fn!({ id: 's1', accountProfileId: 'acct_x', resumedForMs: 91_000 })
    await settle()
    // 725: SessionStart holds two of ours (the wake poll and the /clear hand-off).
    for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest']) expect(ours(event), event).toBe(event === 'SessionStart' ? 2 : 1)
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8')) as { permissions: unknown; hooks: Record<string, Array<{ hooks: unknown[] }>> }
    for (const event of ['SessionStart', 'UserPromptSubmit', 'SessionEnd']) expect(after.hooks[event].flatMap((b) => b.hooks), event).toContainEqual(FOREIGN)
    expect(after.permissions).toEqual({ allow: ['Bash(ls)'] })
    expect(told[0]).toMatch(/missing from its account folder .* reinstalled/)
  })

  it('a full set is left alone: nothing written, and the lead hears the hooks are there', async () => {
    writeFileSync(SETTINGS, JSON.stringify({ hooks: applyWorkspaceHooks({}, NODE, SCRIPT) }, null, 2))
    const before = readFileSync(SETTINGS, 'utf8')
    listener.fn!({ id: 's1', accountProfileId: 'acct_x', resumedForMs: 91_000 })
    await settle()
    expect(readFileSync(SETTINGS, 'utf8')).toBe(before)
    expect(told[0]).toMatch(/hooks are installed in its account folder/)
  })
})
