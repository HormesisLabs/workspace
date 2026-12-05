import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, chmodSync } from 'fs'
import { join } from 'path'

// Same isolation as claude-config.install.test.ts: CLAUDE_SETTINGS is resolved
// at module load from os.homedir(), so $HOME must be a temp dir BEFORE import.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-claude-statusline-home-'))
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-statusline-userdata-')) }
})
const SETTINGS = join(HOME, '.claude', 'settings.json')
const FAKE_NODE = join(USER_DATA, 'node')
let resolvedNode = FAKE_NODE

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('./mcp-server-entry', () => ({
  resolveNodeCommand: () => resolvedNode,
  mcpServerCommand: () => ({ command: FAKE_NODE, args: [FAKE_NODE] }),
}))

import {
  enableClaudeStatusLine, disableClaudeStatusLine, getClaudeStatusLineStatus, claudeStatusLinePaths,
  buildStatusLineCommand, statusLineCommandWorks,
} from './claude-config'

afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

const USER_SETTINGS = '{\n  "model": "opus",\n  "statusLine": {\n    "type": "command",\n    "command": "bash ~/.claude/my-line.sh",\n    "padding": 1\n  }\n}\n'

describe('claude-config statusLine region', () => {
  it('writes into the temp HOME only', () => {
    expect(claudeStatusLinePaths().settingsPath).toBe(SETTINGS)
    expect(SETTINGS.startsWith(HOME)).toBe(true)
  })

  it('enable chains the existing line, writes the script; disable restores bytes and removes the script', async () => {
    mkdirSync(join(HOME, '.claude'), { recursive: true })
    writeFileSync(SETTINGS, USER_SETTINGS)
    writeFileSync(FAKE_NODE, '#!/bin/sh\n'); chmodSync(FAKE_NODE, 0o755)
    const paths = claudeStatusLinePaths()

    expect(await enableClaudeStatusLine()).toEqual({ outcome: 'installed', chained: true })
    const installed = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(installed.statusLine).toEqual({ type: 'command', command: buildStatusLineCommand(FAKE_NODE, paths.scriptPath), padding: 1 })
    expect(readFileSync(paths.scriptPath, 'utf8')).toContain('/api/claude-plan-usage')
    expect(JSON.parse(readFileSync(paths.statePath, 'utf8')).chainCommand).toBe('bash ~/.claude/my-line.sh')
    expect(await getClaudeStatusLineStatus()).toEqual({ installed: true, chained: true })

    // A later boot where node resolution degrades keeps the working command.
    resolvedNode = 'node'
    expect((await enableClaudeStatusLine()).outcome).toBe('unchanged')
    resolvedNode = FAKE_NODE

    expect(await disableClaudeStatusLine()).toEqual({ outcome: 'restored' })
    expect(readFileSync(SETTINGS, 'utf8')).toBe(USER_SETTINGS)
    expect(existsSync(paths.scriptPath)).toBe(false)
    expect(existsSync(paths.statePath)).toBe(false)
    expect(await getClaudeStatusLineStatus()).toEqual({ installed: false, chained: false })
  })

  it('statusLineCommandWorks requires an absolute executable node and an existing script', () => {
    const script = join(USER_DATA, 'exists.js')
    writeFileSync(script, '')
    expect(statusLineCommandWorks(buildStatusLineCommand(FAKE_NODE, script))).toBe(true)
    expect(statusLineCommandWorks(buildStatusLineCommand('node', script))).toBe(false)
    expect(statusLineCommandWorks(buildStatusLineCommand(FAKE_NODE, join(USER_DATA, 'missing.js')))).toBe(false)
    expect(statusLineCommandWorks(buildStatusLineCommand(FAKE_NODE, script), () => true, () => false)).toBe(false)
  })

  it('R2: each account directory gets its own script and state, so every chain resolves to its own line', async () => {
    const dirs = { default: join(HOME, '.claude'), b: join(HOME, 'acct-b'), c: join(HOME, 'acct-c') }
    const lines = { default: 'bash default-line.sh', b: 'bash b-line.sh', c: 'bash c-line.sh' }
    for (const [k, d] of Object.entries(dirs)) {
      mkdirSync(d, { recursive: true })
      writeFileSync(join(d, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: lines[k as keyof typeof lines] } }))
    }
    writeFileSync(FAKE_NODE, '#!/bin/sh\n'); chmodSync(FAKE_NODE, 0o755)
    const targets = {
      default: undefined,
      b: { settingsPath: join(dirs.b, 'settings.json'), stateKey: 'acct_bbbbbbbb' },
      c: { settingsPath: join(dirs.c, 'settings.json'), stateKey: 'acct_cccccccc' },
    }
    // Order matters for the bug: default first, then each profile.
    for (const t of Object.values(targets)) await enableClaudeStatusLine(t)
    const scripts = new Set<string>()
    for (const [k, t] of Object.entries(targets)) {
      const paths = claudeStatusLinePaths(t)
      const command = JSON.parse(readFileSync(paths.settingsPath, 'utf8')).statusLine.command as string
      expect(command).toBe(buildStatusLineCommand(FAKE_NODE, paths.scriptPath))
      const embedded = /var STATE_PATH = (".*?");/.exec(readFileSync(paths.scriptPath, 'utf8'))![1]
      expect(JSON.parse(embedded)).toBe(paths.statePath)
      expect(JSON.parse(readFileSync(paths.statePath, 'utf8')).chainCommand).toBe(lines[k as keyof typeof lines])
      scripts.add(paths.scriptPath)
    }
    expect(scripts.size).toBe(3)
    // Turning one profile off leaves the others' scripts and chains intact.
    expect((await disableClaudeStatusLine(targets.b)).outcome).toBe('restored')
    expect(existsSync(claudeStatusLinePaths(targets.b).scriptPath)).toBe(false)
    expect(existsSync(claudeStatusLinePaths(targets.c).scriptPath)).toBe(true)
    expect(existsSync(claudeStatusLinePaths().scriptPath)).toBe(true)
    expect(JSON.parse(readFileSync(claudeStatusLinePaths(targets.c).statePath, 'utf8')).chainCommand).toBe(lines.c)
    await disableClaudeStatusLine(targets.c)
    await disableClaudeStatusLine()
  })
})
