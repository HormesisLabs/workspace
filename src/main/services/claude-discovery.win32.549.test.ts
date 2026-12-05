import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

/**
 * 549 (#99): on Windows, Claude panes restored as bare shells. Workspace learns which conversation a pane holds by
 * walking from the pane's shell down to its claude process, then reading claude's own `sessions/<pid>.json`. The walk
 * read `ps` (absent on Windows), so it found nothing, ever. Windows here is emulated: no `ps`, no `lsof`, and
 * PowerShell answering the Win32_Process CIM query with the table below.
 */
const spawned = vi.hoisted(() => ({ cmds: [] as string[], table: '' }))
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: (cmd: string, args: string[]) => {
      spawned.cmds.push(cmd)
      if (cmd.endsWith('powershell.exe') && args.includes('-EncodedCommand')) {
        const rows = JSON.parse(spawned.table).map((r: Record<string, unknown>) =>
          ({ p: r.ProcessId, pp: r.ParentProcessId, n: r.Name, c: r.CommandLine }))
        return Promise.resolve({ stdout: JSON.stringify([{ p: process.pid }, ...rows]), stderr: '' })
      }
      return Promise.reject(Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' }))
    },
  })
  return { ...real, execFile, default: { ...real, execFile } }
})
const ROOT = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs'); const os = require('os') as typeof import('os'); const path = require('path') as typeof import('path')
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-549-claude-'))
  return ROOT
})
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => [`${ROOT}/projects`] }) }))

import { findClaudeDescendantPid, isSameProjectTree, resolveSessionIdForPid } from './claude-discovery'
import { claudeAdapter } from './agent-adapters/claude'
import { parseWin32Processes, win32AgentComm } from './win-process-table'

const SESSION = '0f0e0d0c-0b0a-4908-8706-050403020100'
// Workspace main (10) → ConPTY → cmd.exe, the pane's shell (100) → claude.exe (300). A second pane's shell (101)
// runs node + Claude Code's cli.js (an npm install, 301). 400 is an unrelated claude elsewhere.
const TABLE = JSON.stringify([
  { ProcessId: 10, ParentProcessId: 1, Name: 'electron.exe', CommandLine: '"C:\\Program Files\\Hormesis\\Hormesis Workspace.exe"' },
  { ProcessId: 100, ParentProcessId: 10, Name: 'cmd.exe', CommandLine: 'C:\\Windows\\System32\\cmd.exe' },
  { ProcessId: 300, ParentProcessId: 100, Name: 'claude.exe', CommandLine: `"C:\\Users\\ada\\.local\\bin\\claude.exe" --session-id ${SESSION}` },
  { ProcessId: 101, ParentProcessId: 10, Name: 'cmd.exe', CommandLine: 'C:\\Windows\\System32\\cmd.exe' },
  { ProcessId: 301, ParentProcessId: 101, Name: 'node.exe', CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\ada\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js' },
  { ProcessId: 400, ParentProcessId: 1, Name: 'claude.exe', CommandLine: null },
])

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  spawned.cmds = []
  spawned.table = TABLE
})
afterEach(() => { Object.defineProperty(process, 'platform', realPlatform) })
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

describe('549 #99: a Windows pane\'s conversation is found without ps or lsof', () => {
  it('walks the pane\'s shell down to claude.exe, and to Node running Claude Code\'s cli.js', async () => {
    expect(await findClaudeDescendantPid(100)).toBe(300)
    expect(await findClaudeDescendantPid(101)).toBe(301)
    expect(await findClaudeDescendantPid(10)).not.toBe(400)
  })

  it('names the conversation from claude\'s own sessions/<pid>.json, and never spawns lsof', async () => {
    mkdirSync(join(ROOT, 'sessions'), { recursive: true })
    writeFileSync(join(ROOT, 'sessions', '300.json'), JSON.stringify({ pid: 300, sessionId: SESSION }))
    expect(await resolveSessionIdForPid(300, 'C:\\Work\\proj')).toBe(SESSION)
    expect(await resolveSessionIdForPid(301, 'C:\\Work\\proj')).toBeNull()
    expect(spawned.cmds).not.toContain('lsof')
  })

  it('the agents list knows claude.exe by its Windows command line', () => {
    expect(claudeAdapter.matchProcess(`"C:\\Users\\ada\\.local\\bin\\claude.exe" --resume ${SESSION}`)).toBe(true)
    expect(claudeAdapter.matchProcess('C:\\tools\\claude.exe')).toBe(true)
    expect(claudeAdapter.matchProcess('"C:\\nodejs\\node.exe" C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js')).toBe(true)
    expect(claudeAdapter.matchProcess('notepad.exe C:\\notes\\claude.txt')).toBe(false)
    // The Claude desktop app is a claude.exe as well, and so are its Electron children: not Claude Code.
    expect(claudeAdapter.matchProcess('"C:\\Users\\ada\\AppData\\Local\\AnthropicClaude\\app-0.14.10\\claude.exe"')).toBe(false)
    expect(claudeAdapter.matchProcess('"C:\\Program Files\\WindowsApps\\Claude_1.0_x64__pzs8\\app\\claude.exe"')).toBe(false)
    expect(claudeAdapter.matchProcess('"C:\\Users\\ada\\.local\\bin\\claude.exe" --type=renderer')).toBe(false)
  })
})

describe('549 #99: Windows project paths compare as Windows does', () => {
  it('a worktree under the project, any case, either separator, is the same project; a sibling name is not', () => {
    expect(isSameProjectTree('C:\\Work\\proj\\.claude\\worktrees\\x', 'C:\\Work\\proj')).toBe(true)
    expect(isSameProjectTree('c:\\work\\proj\\src', 'C:\\Work\\proj\\')).toBe(true)
    expect(isSameProjectTree('C:/Work/proj', 'C:\\Work\\proj')).toBe(true)
    expect(isSameProjectTree('C:\\Work\\proj2', 'C:\\Work\\proj')).toBe(false)
  })

  it('a sibling worktree matches its repo when git spells the main root in another case (C:/ vs c:\\)', () => {
    const base = mkdtempSync(join(tmpdir(), 'hw-549-wt-'))
    try {
      const main = join(base, 'repo')
      const wt = join(base, 'repo-wt')
      mkdirSync(join(main, '.git', 'worktrees', 'repo-wt'), { recursive: true })
      mkdirSync(wt, { recursive: true })
      // What git writes on Windows: forward slashes, the drive letter in its own case.
      writeFileSync(join(wt, '.git'), `gitdir: ${main.toUpperCase()}/.git/worktrees/repo-wt\n`)
      expect(isSameProjectTree(wt, main)).toBe(true)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

describe('win-process-table', () => {
  it('parses one row or many, and names agents the way the ps walk does', () => {
    const rows = parseWin32Processes(TABLE)
    expect(rows.map((r) => win32AgentComm(r))).toEqual(['electron', 'cmd', 'claude', 'cmd', 'claude', 'claude'])
    expect(parseWin32Processes(JSON.stringify({ ProcessId: 5, ParentProcessId: 4, Name: 'codex.exe', CommandLine: null })))
      .toEqual([{ pid: 5, ppid: 4, name: 'codex.exe', command: '' }])
    expect(() => parseWin32Processes('[]')).toThrow()
  })
})

// 549 r2 (review FAIL r1): a rejected Claude desktop process must not come back as an agent through the image-name
// fallback, and POSIX paths keep a backslash as a filename character.
describe('549 r2: the walk never takes the Claude desktop app for Claude Code', () => {
  it('a pane whose only descendants are the desktop app (and its Electron children) has no claude', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000) // past the table's memo beat
    spawned.table = JSON.stringify([
      { ProcessId: 900, ParentProcessId: 1, Name: 'cmd.exe', CommandLine: 'cmd.exe' },
      { ProcessId: 901, ParentProcessId: 900, Name: 'claude.exe', CommandLine: '"C:\\Users\\ada\\AppData\\Local\\AnthropicClaude\\app-0.14.10\\claude.exe"' },
      { ProcessId: 902, ParentProcessId: 901, Name: 'claude.exe', CommandLine: '"C:\\Users\\ada\\AppData\\Local\\AnthropicClaude\\app-0.14.10\\claude.exe" --type=renderer' },
      { ProcessId: 903, ParentProcessId: 900, Name: 'claude.exe', CommandLine: '"C:\\Program Files\\WindowsApps\\Claude_1.0_x64__pzs8\\app\\claude.exe"' },
    ])
    try {
      expect(await findClaudeDescendantPid(900)).toBeNull()
      expect(parseWin32Processes(spawned.table).map((r) => win32AgentComm(r))).not.toContain('claude')
    } finally { clock.mockRestore() }
  })
})

describe('549 r2: POSIX project paths are compared as before', () => {
  it('a backslash is a filename character there, not a separator, and not a trailing one', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(isSameProjectTree('/tmp/549-project\\other', '/tmp/549-project/other')).toBe(false)
    expect(isSameProjectTree('/tmp/549-project\\', '/tmp/549-project')).toBe(false)
    expect(isSameProjectTree('/tmp/549-project/', '/tmp/549-project')).toBe(true)
  })
})
