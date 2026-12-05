import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

import { candidateDirs, discoverAccounts, parseProcessEnv, type DiscoverDeps } from './discover'
import { parseProcessEnvLines, readClaudeProcessEnvs } from './process-env'
import { IdentityReader } from './identity'
import { canonicalDir } from './profiles'
import type { AccountProfile } from '../../../shared/accounts'

const root = mkdtempSync(join(tmpdir(), 'hw-discover-'))
const HOME = join(root, 'home')
const U1 = '11111111-aaaa-bbbb-cccc-000000000001'
const U2 = '22222222-aaaa-bbbb-cccc-000000000002'
const signedIn = (uuid: string) => JSON.stringify({ oauthAccount: { accountUuid: uuid, emailAddress: 'me@example.com' } })

function dir(rel: string, claudeJson?: string, extra: Record<string, string> = {}): string {
  const d = join(HOME, rel)
  mkdirSync(d, { recursive: true })
  if (claudeJson !== undefined) writeFileSync(join(d, '.claude.json'), claudeJson)
  for (const [f, body] of Object.entries(extra)) writeFileSync(join(d, f), body)
  return d
}

let deps: DiscoverDeps
beforeAll(() => {
  dir('.claude', '')
  writeFileSync(join(HOME, '.claude.json'), signedIn(U2))
  dir('.claude-work', signedIn(U1), { '.credentials.json': '{"secret":"never"}' }) // found, signed in
  dir('.claude-copy', signedIn(U1)) // same account as claude-work
  dir('.claude-old', '{}') // signed out
  dir('.config/claude-team', '{ half written') // Claude mid-write
  dir('.claude-accounts/acct_bbbbbbbb', signedIn(U2)) // Workspace's own root
  const profiled = dir('.claude-profiled', signedIn(U2)) // already a profile
  symlinkSync(profiled, join(HOME, '.claude-link')) // same folder through a symlink
  dir('.claude-notclaude') // no .claude.json: not a Claude folder
  dir('.claude-personal', signedIn(U2)) // same account as the default profile
  writeFileSync(join(HOME, '.claude-file'), 'not a dir')
  const procDir = join(root, 'elsewhere', 'proc-config')
  mkdirSync(procDir, { recursive: true })

  const profiles: AccountProfile[] = [
    { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: 'acct_cccccccc', label: 'Profiled', provider: 'claude', configDir: profiled, createdAt: 1 },
  ]
  const reader = new IdentityReader(() => join(root, 'secret.key'))
  deps = {
    home: HOME,
    accountsRoot: join(HOME, '.claude-accounts'),
    profiles,
    claudeDirFor: (p) => p.configDir ?? join(HOME, '.claude'),
    claudeJsonFor: (p) => (p.configDir ? join(p.configDir, '.claude.json') : join(HOME, '.claude.json')),
    identity: (path) => reader.read(path),
    processDirs: [procDir, join(HOME, '.claude-work')],
  }
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('discoverAccounts', () => {
  it('finds signed-in, signed-out and unreadable Claude folders that are not accounts yet', () => {
    const found = discoverAccounts(deps)
    const byName = Object.fromEntries(found.map((f) => [f.name, f]))
    expect(Object.keys(byName).sort()).toEqual(['claude-copy', 'claude-old', 'claude-personal', 'claude-team', 'claude-work', 'proc-config'])
    expect(byName['claude-work']).toMatchObject({ state: 'signed-in', fpShort: expect.stringMatching(/^[a-z2-7]{4}$/), source: 'home', sameAs: null })
    expect(byName['claude-old']).toMatchObject({ state: 'signed-out', fpShort: null })
    expect(byName['claude-team']).toMatchObject({ state: 'unknown' })
    expect(byName['proc-config']).toMatchObject({ state: 'signed-out', source: 'running-process' })
  })

  it('flags duplicates: the same account as another find, or as an existing account', () => {
    const byName = Object.fromEntries(discoverAccounts(deps).map((f) => [f.name, f]))
    // Same account in two folders: exactly one is flagged, pointing at the other.
    expect(byName['claude-copy'].fpShort).toBe(byName['claude-work'].fpShort)
    expect([byName['claude-copy'].duplicateOfFound, byName['claude-work'].duplicateOfFound].sort()).toEqual(['claude-copy', null].sort())
    expect(byName['claude-personal']).toMatchObject({ sameAs: 'Default Claude' })
  })

  it("skips Workspace's own account root, existing accounts (also via symlink), non-Claude folders and files", () => {
    const dirs = discoverAccounts(deps).map((f) => f.dir)
    expect(dirs).not.toContain(canonicalDir(join(HOME, '.claude-accounts')))
    expect(dirs).not.toContain(canonicalDir(join(HOME, '.claude-profiled')))
    expect(dirs.some((d) => d.endsWith('.claude-link'))).toBe(false)
    expect(dirs.some((d) => d.endsWith('.claude-notclaude') || d.endsWith('.claude-file'))).toBe(false)
    expect(dirs).not.toContain(canonicalDir(join(HOME, '.claude')))
  })

  it('never exposes an id or email, and a folder seen twice (home + process) is listed once', () => {
    const found = discoverAccounts(deps)
    const out = JSON.stringify(found)
    expect(out).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)
    expect(found.filter((f) => f.name === 'claude-work')).toHaveLength(1)
    expect(candidateDirs(deps).filter((c) => c.dir.endsWith('.claude-work'))).toEqual([{ dir: canonicalDir(join(HOME, '.claude-work')), source: 'home' }])
  })
})

describe('running processes', () => {
  it('keeps only CLAUDE_CONFIG_DIR and HORMESIS_PANE_ID from a process environment', () => {
    const line = 'claude --resume x TERM=xterm ANTHROPIC_API_KEY=sk-ant-SECRET CLAUDE_CONFIG_DIR=/Users/me/.claude-work HORMESIS_PANE_ID=0f0e0d0c-1111-2222-3333-444455556666 PATH=/bin'
    const env = parseProcessEnv(line)
    expect(env).toEqual({ configDir: '/Users/me/.claude-work', paneId: '0f0e0d0c-1111-2222-3333-444455556666' })
    expect(JSON.stringify(env)).not.toContain('sk-ant')
    expect(parseProcessEnv('claude CLAUDE_CONFIG_DIR=relative/dir')).toEqual({ configDir: null, paneId: null })
  })

  it('R1: only the ENVIRONMENT part counts — argv (an agent brief) can never set the config dir or pane', () => {
    const pane = '0f0e0d0c-1111-2222-3333-444455556666'
    const argvSpoof = `claude "use CLAUDE_CONFIG_DIR=/a HORMESIS_PANE_ID=${pane} for the other account"`
    // argv holds both; the environment holds neither.
    expect(parseProcessEnvLines(` 12 ${argvSpoof} TERM=xterm PATH=/bin\n`, ` 12 ${argvSpoof}\n`)).toEqual([{ pid: 12, configDir: null, paneId: null }])
    // argv and environment hold different values: the environment wins.
    const argv = 'claude "CLAUDE_CONFIG_DIR=/from-argv"'
    expect(parseProcessEnvLines(` 13 ${argv} CLAUDE_CONFIG_DIR=/from-env HORMESIS_PANE_ID=${pane}\n`, ` 13 ${argv}\n`)).toEqual([{ pid: 13, configDir: '/from-env', paneId: pane }])
    // No plain command line to strip (process gone between the calls): nothing, not a guess.
    expect(parseProcessEnvLines(` 14 claude CLAUDE_CONFIG_DIR=/x\n`, '')).toEqual([{ pid: 14, configDir: null, paneId: null }])
  })

  it('reads only claude processes, in two ps calls, and degrades to nothing on error', async () => {
    const calls: string[][] = []
    const exec = vi.fn(async (_cmd: string, args: string[]) => {
      calls.push(args)
      if (args[0] === '-axo') return { stdout: '  1 /sbin/launchd\n 42 claude\n 43 /Users/me/.local/bin/claude\n 44 node\n', stderr: '' }
      if (args[0] === '-wwE') return { stdout: ' 42 claude CLAUDE_CONFIG_DIR=/a\n 43 claude\n', stderr: '' }
      return { stdout: ' 42 claude\n 43 claude\n', stderr: '' }
    })
    // The Unix path (`ps`); win32 reads the process table instead (process-env.win32.test.ts).
    const envs = await readClaudeProcessEnvs(exec as never, null, 'darwin')
    expect(calls.slice(1).sort()).toEqual([['-ww', '-o', 'pid=,command=', '-p', '42,43'], ['-wwE', '-o', 'pid=,command=', '-p', '42,43']])
    expect(envs).toEqual([{ pid: 42, configDir: '/a', paneId: null }, { pid: 43, configDir: null, paneId: null }])
    expect(await readClaudeProcessEnvs((async () => { throw new Error('ps denied') }) as never, null, 'darwin')).toEqual([])
  })
})
