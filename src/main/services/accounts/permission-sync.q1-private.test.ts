import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { BACKUP_SUFFIX, PermissionSync, mergeAllowIntoProfile } from './permission-sync'

/**
 * Q1 round 2 (REVIEW-Q1-C3-CODEX.md item 1): the founder's permission sync (207) copied a profile's settings.json to
 * `settings.json.hw-permsync.bak` with the source's mode, and rewrote settings.json at its old mode. A 0644 profile
 * settings.json holding `env.HORMESIS_API_KEY` therefore left a 0644 copy of the key beside it. Now the copy is private
 * from its first byte (RC F1's `writePrivateCopy`), the replacement takes the one writer's key-aware mode
 * (`finalModeFor`: owner-only when it holds the key, its own mode otherwise), and a keyed backup an earlier version left
 * is made owner-only when the sync starts. Real files in temp dirs only; the key is synthetic.
 */

const KEY = `hw-q1-synthetic-key-${process.pid}`
let root: string
let source: string
let profile: string

const mode = (f: string): number => statSync(f).mode & 0o777
const settings = (): string => join(profile, 'settings.json')
const bak = (): string => settings() + BACKUP_SUFFIX

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-q1-permsync-'))
  mkdirSync(join(root, 'src'))
  source = join(root, 'src', 'settings.json')
  writeFileSync(source, JSON.stringify({ permissions: { allow: ['Bash(ls:*)', 'Read'] } }))
  profile = join(root, 'profile')
  mkdirSync(profile)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe.skipIf(process.platform === 'win32')('Q1: permission-sync copies of a keyed profile settings.json are private', () => {
  it('a 0644 keyed profile: the backup is 0600 with the original bytes, the replacement is owner-only, the rule is added', () => {
    const original = JSON.stringify({ env: { HORMESIS_API_KEY: KEY }, permissions: { allow: ['Read'] } }, null, 2)
    writeFileSync(settings(), original)
    chmodSync(settings(), 0o644)

    const r = mergeAllowIntoProfile(settings(), ['Bash(ls:*)', 'Read'], { homeDir: root })

    expect(r.status).toBe('updated')
    expect(readFileSync(bak(), 'utf8')).toBe(original)
    expect(mode(bak())).toBe(0o600)
    expect(mode(settings())).toBe(0o600)
    const after = JSON.parse(readFileSync(settings(), 'utf8')) as { env: Record<string, string>; permissions: { allow: string[] } }
    expect(after.permissions.allow).toEqual(['Read', 'Bash(ls:*)'])
    expect(after.env.HORMESIS_API_KEY).toBe(KEY)
  })

  it('a key-free profile keeps its own mode (permission sync otherwise as before); its backup is private', () => {
    writeFileSync(settings(), JSON.stringify({ permissions: { allow: [] } }))
    chmodSync(settings(), 0o644)

    expect(mergeAllowIntoProfile(settings(), ['Read'], { homeDir: root }).status).toBe('updated')
    expect(mode(settings())).toBe(0o644)
    expect(mode(bak())).toBe(0o600)
  })

  it('at start, a keyed 0644 backup an earlier version left is made owner-only; a key-free one keeps its mode', () => {
    writeFileSync(settings(), JSON.stringify({ permissions: { allow: ['Bash(ls:*)', 'Read'] } }))
    writeFileSync(bak(), JSON.stringify({ env: { HORMESIS_API_KEY: KEY } }))
    chmodSync(bak(), 0o644)
    const other = join(root, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls:*)', 'Read'] } }))
    writeFileSync(join(other, 'settings.json' + BACKUP_SUFFIX), JSON.stringify({ permissions: { allow: [] } }))
    chmodSync(join(other, 'settings.json' + BACKUP_SUFFIX), 0o644)

    const sync = new PermissionSync({ sourcePath: () => source, profileDirs: () => [profile, other], allowed: () => true, homeDir: () => root })
    try {
      expect(sync.start()).toBe(true)
    } finally {
      sync.stop()
    }
    expect(mode(bak())).toBe(0o600)
    expect(mode(join(other, 'settings.json' + BACKUP_SUFFIX))).toBe(0o644)
  })

  it('not allowed (secondary instance, E2E): nothing is read, written or tightened', () => {
    writeFileSync(bak(), JSON.stringify({ env: { HORMESIS_API_KEY: KEY } }))
    chmodSync(bak(), 0o644)
    const sync = new PermissionSync({ sourcePath: () => source, profileDirs: () => [profile], allowed: () => false })
    expect(sync.start()).toBe(false)
    expect(mode(bak())).toBe(0o644)
  })
})
