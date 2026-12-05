import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AccountProfile } from '../../../shared/accounts'

// 578: Claude reads its hooks when it starts, so a move into a folder holding part of the set starts an agent that can
// never be woken. The REAL switchAccount, the live hook step (liveSwitchDeps) and the REAL install, on real folders.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-move-'))
  process.env.HOME = HOME // claude-config resolves its default paths at module load
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-move-data-')) }
})
const NODE = join(USER_DATA, 'node')
const SCRIPT = join(USER_DATA, 'hook-toast.js')
const MARKER = 'hormesis-workspace-toast'
const A = join(HOME, 'acct_a')
const B = join(HOME, 'acct_b')
const SETTINGS = join(B, 'settings.json')
const SID = '11111111-2222-4333-8444-555555555555'
const CWD = '/Users/me/repo'

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('../mcp-server-entry', () => ({ resolveNodeCommand: () => NODE, mcpServerCommand: () => ({ command: NODE, args: [NODE] }) }))
vi.mock('../toast', () => ({ pushToast: () => {}, resolveMoveDroppedNotice: () => {}, resolveMoveDroppedBatchNotice: () => {} }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => false }))
vi.mock('../subagent-tree', () => ({ readSubagentTree: vi.fn(async () => ({ subagents: [] })) }))
vi.mock('../scrollback-journal', () => ({ appendScrollback: () => {} }))
vi.mock('../conversation-tail', () => ({ readConversationTail: async () => ({ lines: [] }), resolveConversationPath: async () => null }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))

import { applyWorkspaceHooks } from '../claude-config'
import { liveSwitchDeps } from './switch-host'
import { switchAccount, type SwitchDeps, type SwitchPane } from './switch'

const profA: AccountProfile = { id: 'acct_aaaaaaaa', label: 'Old', provider: 'claude', configDir: A, createdAt: 1 }
const profB: AccountProfile = { id: 'acct_bbbbbbbb', label: 'New', provider: 'claude', configDir: B, createdAt: 2 }

function seedConversation(): string {
  const dir = join(A, 'projects', '-Users-me-repo')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${SID}.jsonl`)
  writeFileSync(file, '{"type":"user"}\n')
  return file
}

function writePartial(): void {
  const hooks = applyWorkspaceHooks({}, NODE, SCRIPT, { permissionDenied: true }) as Record<string, unknown>
  delete hooks.PreToolUse
  delete hooks.PermissionRequest
  hooks.SessionStart = [{ matcher: '*', hooks: [{ type: 'command', command: '/Users/me/.claude/report.sh' }] }]
  writeFileSync(SETTINGS, JSON.stringify({ hooks }, null, 2))
}

const pollOnSessionStart = () => {
  const blocks = (JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks?.SessionStart ?? []) as Array<{ hooks: Array<{ command: string }> }>
  return blocks.flatMap((b) => b.hooks).some((h) => h.command.includes(MARKER) && h.command.includes(' poll '))
}

/** The live deps with the world around the hook step replaced: what is left of liveSwitchDeps is that step. */
function deps(over: Partial<SwitchDeps> = {}) {
  const calls: string[] = []
  const transcript = seedConversation()
  const pane: SwitchPane = { tabId: 't', paneId: 'pane-1', sessionId: 'pty-1', cwd: CWD, claudeSessionId: SID, accountProfileId: profA.id, dormant: false }
  const d: SwitchDeps = {
    ...liveSwitchDeps(),
    findPane: () => pane,
    resolveAccount: (r) => [profA, profB].find((p) => p.id === r) ?? null,
    getAccount: (id) => [profA, profB].find((p) => p.id === id) ?? null,
    claudeDirFor: (p) => p.configDir!,
    targetProblem: () => null,
    prepareTarget: () => {},
    live: () => ({ state: 'idle', draft: false }),
    subagentsRunning: async () => false,
    resolveTranscript: async () => transcript,
    releaseAndWait: async () => { calls.push(`release:poll=${pollOnSessionStart()}`) },
    relaunch: () => { calls.push(`relaunch:poll=${pollOnSessionStart()}`); return { ok: true, sessionId: 'pty-2' } },
    remapGraph: () => {},
    journal: () => {},
    log: () => {},
    headroom: () => null,
    sameAccount: () => false,
    liveClaudeSessionId: async () => null,
    conversationOnDisk: () => true,
    agentTurnSeen: () => true,
    recordClaudeSessionId: () => {},
    ...over,
  }
  return { d, calls }
}

describe('578: a move into a folder holding part of the hook set', () => {
  beforeEach(() => {
    rmSync(A, { recursive: true, force: true })
    rmSync(B, { recursive: true, force: true })
    mkdirSync(A, { recursive: true })
    mkdirSync(B, { recursive: true })
    writeFileSync(NODE, '#!/bin/sh\n')
    chmodSync(NODE, 0o755)
    writeFileSync(SCRIPT, '// hook\n')
  })
  afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

  it('repairs the folder before anything is released, so the agent starts with its wake hook', async () => {
    writePartial()
    const { d, calls } = deps()
    const r = await switchAccount({ paneId: 'pane-1', account: profB.id }, d)
    expect(r.ok).toBe(true)
    expect(calls).toEqual(['release:poll=true', 'relaunch:poll=true'])
    const sessionStart = JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks.SessionStart as Array<{ hooks: Array<{ command: string }> }>
    expect(sessionStart.flatMap((b) => b.hooks).map((h) => h.command), 'the user\'s own hook stays').toContain('/Users/me/.claude/report.sh')
  })

  it('a folder that cannot be repaired refuses the move: the agent is not released, and stays where it was', async () => {
    writeFileSync(SETTINGS, '{ not json')
    const { d, calls } = deps()
    const r = await switchAccount({ paneId: 'pane-1', account: profB.id }, d)
    if (r.ok) throw new Error('moved into a folder it could not repair')
    expect(r.error).toMatch(/not moved: .*hooks/)
    expect(r.error).toMatch(/stays on "Old"/)
    expect(calls).toEqual([])
    expect(readFileSync(SETTINGS, 'utf8'), 'an unreadable file is never overwritten').toBe('{ not json')
    expect(existsSync(join(B, 'projects')), 'no conversation copied').toBe(false)
  })
})
