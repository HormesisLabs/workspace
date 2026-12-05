import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, existsSync, statSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-userdata' } }))

import { AccountStore, accountSpawnSettings, newAccountId, shellQuote } from './profiles'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

let dir: string
let store: AccountStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw-accounts-'))
  store = new AccountStore({
    file: () => join(dir, 'account-profiles.json'),
    accountsRoot: () => join(dir, 'claude-accounts'),
    defaultClaudeDir: () => join(dir, 'dot-claude'),
    now: () => 1000,
  })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('AccountStore', () => {
  it('always has the implicit default profile, which uses Claude’s own directory', () => {
    const snap = store.snapshot()
    expect(snap.profiles).toEqual([{ id: DEFAULT_CLAUDE_ACCOUNT_ID, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }])
    expect(snap.defaultId).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(store.projectsDirFor(undefined)).toBe(join(dir, 'dot-claude', 'projects'))
  })

  it('creates a profile with its own private config dir and persists only references', () => {
    const p = store.create('  Personal   Max ')
    expect(p.id).toMatch(/^acct_[a-z2-7]{8}$/)
    expect(p.label).toBe('Personal Max')
    expect(p.configDir).toBe(join(dir, 'claude-accounts', p.id))
    expect(statSync(p.configDir!).mode & 0o777).toBe(0o700)
    const raw = readFileSync(join(dir, 'account-profiles.json'), 'utf8')
    expect(Object.keys(JSON.parse(raw).profiles[1]).sort()).toEqual(['configDir', 'createdAt', 'id', 'label', 'provider'])
    // A fresh store reads the same thing back.
    const again = new AccountStore({ file: () => join(dir, 'account-profiles.json') })
    expect(again.get(p.id)?.label).toBe('Personal Max')
  })

  it('refuses duplicate or empty labels', () => {
    store.create('Work')
    expect(() => store.create('work')).toThrow(/already exists/)
    expect(() => store.create('   ')).toThrow(/1–40/)
    expect(() => store.create('x'.repeat(41))).toThrow(/1–40/)
  })

  it('resolves by id or unique label, and nothing else', () => {
    const p = store.create('Client Max')
    expect(store.resolve(p.id)?.id).toBe(p.id)
    expect(store.resolve('client max')?.id).toBe(p.id)
    expect(store.resolve('Client')).toBeNull()
    expect(store.resolve('')).toBeNull()
  })

  it('sets and falls back the default for new agents', () => {
    const p = store.create('B')
    store.setDefault(p.id)
    expect(store.defaultId()).toBe(p.id)
    expect(() => store.setDefault('acct_zzzzzzzz')).toThrow(/not found/)
    writeFileSync(join(dir, 'account-profiles.json'), JSON.stringify({ version: 1, defaultId: 'acct_gone2345', profiles: [] }))
    store.reload()
    expect(store.defaultId()).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
  })

  it('renames without touching the directory binding', () => {
    const p = store.create('Old')
    const r = store.rename(p.id, 'New')
    expect(r.configDir).toBe(p.configDir)
    expect(store.resolve('New')?.id).toBe(p.id)
  })

  it('drops malformed profile records instead of trusting them', () => {
    writeFileSync(join(dir, 'account-profiles.json'), JSON.stringify({ version: 1, profiles: [
      { id: 'acct_../../x', label: 'bad', provider: 'claude', configDir: '/x', createdAt: 1 },
      { id: 'acct_abcdefgh', label: 'ok', provider: 'claude', configDir: '/ok', createdAt: 1 },
    ] }))
    store.reload()
    expect(store.snapshot().profiles.map((p) => p.id)).toEqual([DEFAULT_CLAUDE_ACCOUNT_ID, 'acct_abcdefgh'])
  })

  it('lists every transcript root, default first, and finds which one holds a session', () => {
    const b = store.create('B')
    expect(store.claudeProjectsRoots()).toEqual([join(dir, 'dot-claude', 'projects'), join(b.configDir!, 'projects')])
    const sid = '11111111-2222-3333-4444-555555555555'
    mkdirSync(join(b.configDir!, 'projects', '-repo'), { recursive: true })
    writeFileSync(join(b.configDir!, 'projects', '-repo', `${sid}.jsonl`), '{}\n')
    expect(store.profileForClaudeSession(sid)?.id).toBe(b.id)
    expect(store.profileForClaudeSession('99999999-2222-3333-4444-555555555555')).toBeNull()
    expect(store.profileForClaudeSession('../etc/passwd')).toBeNull()
  })

  it('after a move the conversation exists under both accounts: the live (newest) copy decides', () => {
    const b = store.create('B')
    const sid = '22222222-2222-3333-4444-555555555555'
    const onA = join(dir, 'dot-claude', 'projects', '-repo')
    const onB = join(b.configDir!, 'projects', '-repo')
    mkdirSync(onA, { recursive: true })
    mkdirSync(onB, { recursive: true })
    writeFileSync(join(onA, `${sid}.jsonl`), '{}\n')
    writeFileSync(join(onB, `${sid}.jsonl`), '{}\n{}\n')
    const old = new Date(Date.now() - 60_000)
    utimesSync(join(onA, `${sid}.jsonl`), old, old)
    expect(store.profileForClaudeSession(sid)?.id).toBe(b.id)
    // Moved back to A and written there since: A is live again.
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(onA, `${sid}.jsonl`), later, later)
    expect(store.profileForClaudeSession(sid)?.id).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
  })

  it('claudeSpawnTarget refuses a missing profile or a deleted folder, never the default', () => {
    expect(store.claudeSpawnTarget(undefined)).toMatchObject({ ok: true, projectsDir: join(dir, 'dot-claude', 'projects') })
    const b = store.create('B')
    expect(store.claudeSpawnTarget(b.id)).toMatchObject({ ok: true, projectsDir: join(b.configDir!, 'projects') })
    rmSync(b.configDir!, { recursive: true, force: true })
    expect(store.claudeSpawnTarget(b.id)).toMatchObject({ ok: false, error: expect.stringMatching(/folder for account "B" is missing/) })
    expect(store.claudeSpawnTarget('acct_zzzzzzzz')).toMatchObject({ ok: false, error: expect.stringMatching(/profile missing/) })
  })

  it('ids are acct_ + 8 base32 chars', () => {
    expect(newAccountId(() => Buffer.from([0, 1, 2, 3, 4, 5, 30, 31]))).toBe('acct_abcdef67')
  })
})

describe('accountSpawnSettings', () => {
  it('T4.2: the default profile sets no CLAUDE_CONFIG_DIR at all', () => {
    expect(accountSpawnSettings(null)).toEqual({ env: {}, commandPrefix: null })
    expect(accountSpawnSettings({ id: DEFAULT_CLAUDE_ACCOUNT_ID, label: 'd', provider: 'claude', configDir: null, createdAt: 0 })).toEqual({ env: {}, commandPrefix: null })
  })

  it('a profile sets the env AND an inline POSIX prefix so a shell rc cannot override it', () => {
    const p = { id: 'acct_abcdefgh', label: 'B', provider: 'claude' as const, configDir: "/Users/me/.claude-accounts/it's b", createdAt: 0 }
    const s = accountSpawnSettings(p, 'darwin')
    expect(s.env).toEqual({ CLAUDE_CONFIG_DIR: p.configDir })
    expect(s.commandPrefix).toBe(`CLAUDE_CONFIG_DIR='/Users/me/.claude-accounts/it'\\''s b'`)
    expect(accountSpawnSettings(p, 'win32').commandPrefix).toBeNull()
  })

  // POSIX quoting is not used by Windows account launches.
  it.skipIf(process.platform === 'win32')('shellQuote round-trips through a real shell', async () => {
    const { execFileSync } = await import('child_process')
    const nasty = `a'b "c" $HOME \`x\``
    expect(execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(nasty)}`]).toString()).toBe(nasty)
    expect(existsSync('/bin/sh')).toBe(true)
  })
})

describe('automatic moves setting', () => {
  it('is off by default, and cannot be enabled before the usage-terms notice is accepted', () => {
    const a = store.create('A')
    const b = store.create('B')
    expect(store.autoSwitch()).toEqual({ enabled: false, policyAcceptedAt: null, profileIds: [], thresholdPercent: 95, routeNewAgentsByHeadroom: true, placement: 'default' })
    expect(() => store.setAutoSwitch({ enabled: true, profileIds: [a.id, b.id] })).toThrow(/usage-terms/)
    expect(store.autoSwitch().enabled).toBe(false)
    expect(() => store.setAutoSwitch({ enabled: true, acceptPolicy: true, profileIds: [a.id] })).toThrow(/two accounts/)
    const on = store.setAutoSwitch({ enabled: true, acceptPolicy: true, profileIds: [a.id, b.id] }, 5000)
    expect(on).toMatchObject({ enabled: true, policyAcceptedAt: 5000, profileIds: [a.id, b.id] })
    store.reload()
    expect(store.autoSwitch().enabled).toBe(true)
    expect(() => store.setAutoSwitch({ profileIds: [a.id, 'acct_nope0000'] })).toThrow(/unknown account/)
    expect(() => store.setAutoSwitch({ thresholdPercent: 20 })).toThrow(/between 50 and 100/)
    expect(store.setAutoSwitch({ enabled: false }).enabled).toBe(false)
  })
})

describe('Part 3 (statusbar-v2): accounts are added, never overwritten', () => {
  it('add account = a fresh dedicated folder; no existing folder is modified', () => {
    const a = store.create('alexmo')
    writeFileSync(join(a.configDir!, '.claude.json'), '{}')
    const before = readFileSync(join(a.configDir!, '.claude.json'), 'utf8')
    const stamp = statSync(a.configDir!).mtimeMs
    const b = store.create('moss')
    expect(b.configDir).not.toBe(a.configDir); expect(existsSync(b.configDir!)).toBe(true)
    expect(readFileSync(join(a.configDir!, '.claude.json'), 'utf8')).toBe(before)
    expect(statSync(a.configDir!).mtimeMs).toBe(stamp)
  })
  it('re-sign keeps the identity: adoptDir moves the profile to the fresh folder, the old folder stays on disk; a folder of another profile is refused', () => {
    const a = store.create('alexmo'); const old = a.configDir!
    store.observeFingerprint(a.id, 'fp-A')
    const fresh = store.create('alexmo (re-sign)')
    const adopted = store.adoptDir(a.id, fresh.id)
    expect(adopted.configDir).toBe(fresh.configDir); expect(adopted.fingerprint).toBe('fp-A')
    expect(existsSync(old)).toBe(true); expect(store.get(fresh.id)).toBeNull()
    expect(() => store.adoptDir(a.id, DEFAULT_CLAUDE_ACCOUNT_ID)).toThrow(/default/)
  })
  it('a profile never silently changes identity: a different fingerprint reports `changed` until accepted', () => {
    const a = store.create('alexmo')
    expect(store.observeFingerprint(a.id, 'fp-A')).toBe('verified')
    expect(store.observeFingerprint(a.id, 'fp-B')).toBe('changed')
    expect(store.get(a.id)!.fingerprint).toBe('fp-A')
  })
  it('remove forgets the record only (folder untouched); the default and the built-in profile are refused', () => {
    const a = store.create('alexmo')
    expect(() => store.remove(DEFAULT_CLAUDE_ACCOUNT_ID)).toThrow(/default/)
    store.setDefault(a.id)
    expect(() => store.remove(a.id)).toThrow(/default for new agents/)
    store.setDefault(DEFAULT_CLAUDE_ACCOUNT_ID)
    store.remove(a.id)
    expect(store.get(a.id)).toBeNull(); expect(existsSync(a.configDir!)).toBe(true)
  })
})
