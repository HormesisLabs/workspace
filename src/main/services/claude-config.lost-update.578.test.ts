import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// 578: a read-merge-write of settings.json must not lose what another writer put there meanwhile. The install used to read
// the file, wait for `claude --version`, and write what it had read: a permission rule synced in that wait was gone.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-lost-'))
  process.env.HOME = HOME // claude-config resolves its default paths at module load
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-578-lost-data-')) }
})
const NODE = join(USER_DATA, 'node')
const FOLDER = join(HOME, 'acct_x')
const SETTINGS = join(FOLDER, 'settings.json')
const PATHS = { mcpJson: join(FOLDER, '.claude.json'), settings: SETTINGS }

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('./mcp-server-entry', () => ({ resolveNodeCommand: () => NODE, mcpServerCommand: () => ({ command: NODE, args: [NODE] }) }))

import { installIntoClaude } from './claude-config'
import { _setClaudeVersionProbeForTests } from './claude-capabilities'

const read = () => JSON.parse(readFileSync(SETTINGS, 'utf8')) as { permissions?: { allow?: string[] }; hooks?: Record<string, unknown> }

describe('578: the install keeps what another writer wrote while it waited', () => {
  beforeEach(() => {
    rmSync(FOLDER, { recursive: true, force: true })
    mkdirSync(FOLDER, { recursive: true })
    writeFileSync(NODE, '#!/bin/sh\n')
    chmodSync(NODE, 0o755)
  })
  afterAll(() => { _setClaudeVersionProbeForTests(null); rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

  it('a rule synced during the version probe survives the merge', async () => {
    writeFileSync(SETTINGS, JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }))
    _setClaudeVersionProbeForTests(async () => {
      writeFileSync(SETTINGS, JSON.stringify({ permissions: { allow: ['Bash(ls)', 'Bash(git status)'] } }))
      return null
    })
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths: PATHS })
    expect(read().permissions?.allow).toEqual(['Bash(ls)', 'Bash(git status)'])
    expect(Object.keys(read().hooks ?? {})).toContain('SessionStart')
  })
})
