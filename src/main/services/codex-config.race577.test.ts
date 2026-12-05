import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { hermeticEnv } from '../../shared/hermetic-env'

/**
 * 577 r2, review of r1: the installer read config.toml, awaited its backup, then wrote what it had read, so a key
 * written in that wait was lost. A lost human `untrusted` key is worse than a lost setting: the next spawn may then trust
 * that folder. The second writer here is a real second process, as Codex or an editor would be.
 */

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-577-codex-')))
  const dir = path.join(root, '.codex')
  fs.mkdirSync(dir)
  // codex-config reads this at load, so nothing here can reach a real ~/.codex.
  process.env.CODEX_HOME = dir
  return { root, dir, file: path.join(dir, 'config.toml'), duringBackup: null as null | (() => void) }
})

vi.mock('os', async (original) => ({ ...(await original<typeof import('os')>()), homedir: () => env.root }))
vi.mock('electron', () => ({ app: { getPath: () => env.root, getAppPath: () => env.root, isPackaged: false } }))
vi.mock('./instance', () => ({ assertPrimaryForGlobalWrite: () => {}, apiPort: () => 1 }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/fake/key' }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./mcp-server-entry', () => ({
  resolveNodeCommand: () => process.execPath,
  // G1b r5: the entry carries a key, as the real one does (mcp-server-entry.ts): a key VALUE is what makes the file private,
  // never the HORMESIS_API_KEY_PATH name in env_vars (one classifier, settings-atomic-write.ts holdsWorkspaceKey).
  mcpServerCommand: () => ({ command: process.execPath, args: ['/fake/server.js'], env: { HORMESIS_API_KEY: 'k'.repeat(64) } }),
  reclaimsDevServerEntry: () => false,
}))
vi.mock('./node-runtime', () => ({ isUsableNode: () => true, noteSetupOutcome: () => {} }))
vi.mock('./claude-skill-sync', () => ({ syncClaudeSkill: () => ({ status: 'skipped' }), removeClaudeSkill: () => {} }))
vi.mock('./codex-hooks', () => ({ CODEX_HOOK_SCRIPT: 'hook.js', codexStateScript: () => '', installCodexHooks: async () => {}, removeCodexHooks: async () => {} }))
// RC F1: the backup is config-backup's private copy (read, then a fresh 0600 file), no longer fs.copyFile; the second
// writer still comes right after it.
vi.mock('./config-backup', async (original) => {
  const real = await original<typeof import('./config-backup')>()
  return {
    ...real,
    backupConfigFile: async (file: string) => {
      await real.backupConfigFile(file)
      env.duringBackup?.()
    },
  }
})

import { installIntoCodex, removeFromCodex } from './codex-config'
import { configBackupPath } from './config-backup'
import { markCodexFolderTrusted } from './accounts/codex-folder-trust'

const HUMAN = '[projects."/human/project"]\ntrust_level = "untrusted"\n'

/** A second process, as Codex or an editor is: nothing in this one can order it. */
function secondWriter(text: string): void {
  const r = spawnSync(process.execPath, ['-e', 'require("fs").appendFileSync(process.argv[1], process.argv[2])', env.file, `\n${text}`], { env: hermeticEnv(process.env) })
  if (r.status !== 0) throw new Error(String(r.stderr))
}

const config = (): string => readFileSync(env.file, 'utf8')

describe('Codex config: a write landing while Workspace waits is kept (577 r2)', () => {
  beforeEach(() => {
    env.duringBackup = null
    rmSync(configBackupPath(env.file), { force: true })
    writeFileSync(env.file, 'model = "test"\n')
  })
  afterAll(() => rmSync(env.root, { recursive: true, force: true }))

  it('install keeps a human untrusted key written during its backup', async () => {
    env.duringBackup = () => secondWriter(HUMAN)
    const report = await installIntoCodex()
    expect(report.mcp.status, JSON.stringify(report)).not.toBe('error')
    expect(config()).toContain('[projects."/human/project"]\ntrust_level = "untrusted"')
    expect(config()).toContain('[mcp_servers.hormesis-workspace]')
    expect(config()).toContain('model = "test"')
  })

  it('install keeps a trust key Workspace itself writes during the backup', async () => {
    env.duringBackup = () => { expect(markCodexFolderTrusted(env.file, '/w/p')).toBe('added') }
    await installIntoCodex()
    expect(config()).toContain('[projects."/w/p"]\ntrust_level = "trusted"')
    expect(config()).toContain('[mcp_servers.hormesis-workspace]')
  })

  it('the remover keeps a human untrusted key written during its backup', async () => {
    await installIntoCodex()
    expect(config()).toContain('[mcp_servers.hormesis-workspace]')
    const result = await removeFromCodex({ backup: async () => secondWriter(HUMAN) })
    expect(result.config).toBe('removed')
    expect(config()).toContain('[projects."/human/project"]\ntrust_level = "untrusted"')
    expect(config()).not.toContain('[mcp_servers.hormesis-workspace]')
  })

  it('the backup holds the file as it stood, the file ends private (it holds the key), and no temp file is left', async () => {
    chmodSync(env.file, 0o640)
    await installIntoCodex()
    expect(readFileSync(configBackupPath(env.file), 'utf8')).toBe('model = "test"\n') // G2a A7: in userData
    expect(existsSync(`${env.file}.bak`)).toBe(false)
    // G2b r2 (PM rule from the G1b review): a file holding Workspace's key (the MCP entry's HORMESIS_API_KEY) ends 0600,
    // whatever its mode was; one without it keeps its own (global-config-consent.g2b-r2-357.test.ts).
    expect(statSync(env.file).mode & 0o777).toBe(0o600)
    expect(readdirSync(env.dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('a first install makes the file, with nothing to back up', async () => {
    rmSync(env.file)
    await installIntoCodex()
    expect(existsSync(configBackupPath(env.file))).toBe(false)
    expect(config()).toContain('[mcp_servers.hormesis-workspace]')
  })

  it('a config that is not TOML stays as it is and the report says so', async () => {
    writeFileSync(env.file, 'broken = = =')
    const report = await installIntoCodex()
    expect(report.mcp.status).toBe('error')
    expect(config()).toBe('broken = = =')
  })
})
