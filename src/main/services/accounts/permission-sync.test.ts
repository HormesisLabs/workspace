import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  BACKUP_SUFFIX,
  PermissionSync,
  mergeAllowIntoProfile,
  permissionSyncAllowed,
  readAllowRules,
} from './permission-sync'

/**
 * 207: every account profile gets the founder's `permissions.allow`. Real files
 * in temp dirs only — never the real ~/.claude or ~/.claude-accounts.
 */

let root: string
let sourceDir: string
let sourcePath: string
let profiles: string[]

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8')
}
function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}
function profileSettings(i: number): string {
  return join(profiles[i], 'settings.json')
}
function allowOf(path: string): unknown {
  return (readJson(path).permissions as Record<string, unknown> | undefined)?.allow
}
function sync(extra: Partial<ConstructorParameters<typeof PermissionSync>[0]> = {}): PermissionSync {
  return new PermissionSync({ sourcePath: () => sourcePath, profileDirs: () => profiles, allowed: () => true, ...extra })
}
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const SOURCE = {
  permissions: {
    allow: ['Bash(git status:*)', 'Bash(ls:*)', 'Read'],
    deny: ['Bash(rm -rf:*)'],
    defaultMode: 'acceptEdits',
    additionalDirectories: ['/founder/extra'],
  },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'founder-hook' }] }] },
  env: { FOUNDER_ONLY: '1' },
  model: 'opus',
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-permsync-'))
  sourceDir = join(root, 'claude')
  mkdirSync(sourceDir)
  sourcePath = join(sourceDir, 'settings.json')
  writeJson(sourcePath, SOURCE)
  profiles = [join(root, 'acct_a'), join(root, 'acct_b')]
  for (const p of profiles) mkdirSync(p)
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('readAllowRules', () => {
  it('returns only the allow list of the source', () => {
    expect(readAllowRules(sourcePath)).toEqual(['Bash(git status:*)', 'Bash(ls:*)', 'Read'])
  })
  it('is null for a missing or half-written source (nothing is synced from it)', () => {
    expect(readAllowRules(join(root, 'nope.json'))).toBeNull()
    writeFileSync(sourcePath, '{"permissions": {"allow": [', 'utf8')
    expect(readAllowRules(sourcePath)).toBeNull()
  })
  it('drops non-string and empty entries', () => {
    writeJson(sourcePath, { permissions: { allow: ['Read', 3, '', null, 'Bash(ls:*)'] } })
    expect(readAllowRules(sourcePath)).toEqual(['Read', 'Bash(ls:*)'])
  })
})

describe('mergeAllowIntoProfile', () => {
  it('merges the allow rules into a profile that has none', () => {
    writeJson(profileSettings(0), { model: 'sonnet' })
    const r = mergeAllowIntoProfile(profileSettings(0), ['Read', 'Bash(ls:*)'])
    expect(r).toEqual({ status: 'updated', added: ['Read', 'Bash(ls:*)'] })
    expect(allowOf(profileSettings(0))).toEqual(['Read', 'Bash(ls:*)'])
  })

  it('keeps the profile\'s own rules first and in order (union, never removes)', () => {
    writeJson(profileSettings(0), { permissions: { allow: ['Bash(npm test:*)', 'Read'] } })
    mergeAllowIntoProfile(profileSettings(0), ['Read', 'Bash(ls:*)'])
    expect(allowOf(profileSettings(0))).toEqual(['Bash(npm test:*)', 'Read', 'Bash(ls:*)'])
  })

  it('leaves every other key byte-for-byte equal in value (deny, defaultMode, hooks, env, model)', () => {
    const own = {
      permissions: { allow: ['Own'], deny: ['Bash(curl:*)'], defaultMode: 'default', ask: ['WebFetch'] },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'profile-hook' }] }] },
      env: { PROFILE: 'b' },
      model: 'sonnet',
      statusLine: { type: 'command', command: 'x' },
    }
    writeJson(profileSettings(0), own)
    mergeAllowIntoProfile(profileSettings(0), ['Read'])
    const after = readJson(profileSettings(0))
    expect(after).toEqual({ ...own, permissions: { ...own.permissions, allow: ['Own', 'Read'] } })
  })

  it('is idempotent: a second run adds nothing and does not rewrite the file', () => {
    writeJson(profileSettings(0), { permissions: { allow: ['Own'] } })
    mergeAllowIntoProfile(profileSettings(0), ['Read'])
    const first = readFileSync(profileSettings(0), 'utf8')
    const mtime = statSync(profileSettings(0)).mtimeMs
    const r = mergeAllowIntoProfile(profileSettings(0), ['Read'])
    expect(r).toEqual({ status: 'unchanged', added: [] })
    expect(readFileSync(profileSettings(0), 'utf8')).toBe(first)
    expect(statSync(profileSettings(0)).mtimeMs).toBe(mtime)
  })

  it('keeps a one-time backup of the original, never overwritten by later merges', () => {
    const original = JSON.stringify({ permissions: { allow: ['Own'] } }, null, 2)
    writeFileSync(profileSettings(0), original, 'utf8')
    mergeAllowIntoProfile(profileSettings(0), ['Read'])
    mergeAllowIntoProfile(profileSettings(0), ['Read', 'Bash(ls:*)'])
    expect(readFileSync(profileSettings(0) + BACKUP_SUFFIX, 'utf8')).toBe(original)
    expect(allowOf(profileSettings(0))).toEqual(['Own', 'Read', 'Bash(ls:*)'])
  })

  it('writes atomically: no temp file is left behind', () => {
    writeJson(profileSettings(0), {})
    mergeAllowIntoProfile(profileSettings(0), ['Read'])
    expect(existsSync(profileSettings(0) + '.hw-permsync.tmp')).toBe(false)
  })

  it('creates settings.json holding only permissions.allow when the profile has none', () => {
    const r = mergeAllowIntoProfile(profileSettings(0), ['Read'])
    expect(r.status).toBe('updated')
    expect(readJson(profileSettings(0))).toEqual({ permissions: { allow: ['Read'] } })
    expect(existsSync(profileSettings(0) + BACKUP_SUFFIX)).toBe(false)
  })

  it('never replaces an unreadable settings.json or a malformed permissions block', () => {
    writeFileSync(profileSettings(0), '{ broken', 'utf8')
    expect(mergeAllowIntoProfile(profileSettings(0), ['Read']).status).toBe('skipped')
    expect(readFileSync(profileSettings(0), 'utf8')).toBe('{ broken')
    writeJson(profileSettings(1), { permissions: { allow: 'Read' } })
    expect(mergeAllowIntoProfile(profileSettings(1), ['Bash(ls:*)']).status).toBe('skipped')
    expect(readJson(profileSettings(1))).toEqual({ permissions: { allow: 'Read' } })
    writeFileSync(profileSettings(1), '["Read"]', 'utf8')
    expect(mergeAllowIntoProfile(profileSettings(1), ['Bash(ls:*)']).status).toBe('skipped')
    expect(readFileSync(profileSettings(1), 'utf8')).toBe('["Read"]')
  })

  it('keeps an existing file\'s mode; 0600 only on a file it creates', () => {
    writeJson(profileSettings(0), {})
    chmodSync(profileSettings(0), 0o644)
    mergeAllowIntoProfile(profileSettings(0), ['Read'])
    expect(statSync(profileSettings(0)).mode & 0o777).toBe(0o644)
    mergeAllowIntoProfile(profileSettings(1), ['Read'])
    expect(statSync(profileSettings(1)).mode & 0o777).toBe(0o600)
  })
})

describe('mergeAllowIntoProfile — symlinked settings.json (VERDICT-207 finding 1)', () => {
  it('writes through a symlink: the link survives and points at the updated file', () => {
    const real = join(root, 'dotfiles', 'claude-settings.json')
    mkdirSync(join(root, 'dotfiles'))
    writeFileSync(real, JSON.stringify({ permissions: { allow: ['Own'] } }), 'utf8')
    chmodSync(real, 0o644)
    symlinkSync(real, profileSettings(0))
    const r = mergeAllowIntoProfile(profileSettings(0), ['Read'], { homeDir: root })
    expect(r.status).toBe('updated')
    expect(lstatSync(profileSettings(0)).isSymbolicLink()).toBe(true)
    expect(readlinkSync(profileSettings(0))).toBe(real)
    expect(readJson(real)).toEqual({ permissions: { allow: ['Own', 'Read'] } })
    expect(statSync(real).mode & 0o777).toBe(0o644)
    expect(readdirSync(join(root, 'dotfiles'))).toEqual(['claude-settings.json'])
  })

  it('follows a chain of links to the real file and keeps every link', () => {
    const real = join(root, 'real.json')
    writeFileSync(real, JSON.stringify({ model: 'x' }), 'utf8')
    const mid = join(root, 'mid.json')
    symlinkSync(real, mid)
    symlinkSync(mid, profileSettings(0))
    expect(mergeAllowIntoProfile(profileSettings(0), ['Read'], { homeDir: root }).status).toBe('updated')
    expect(lstatSync(profileSettings(0)).isSymbolicLink()).toBe(true)
    expect(lstatSync(mid).isSymbolicLink()).toBe(true)
    expect(readJson(real)).toEqual({ model: 'x', permissions: { allow: ['Read'] } })
  })

  it('skips and reports a dangling link, never writing (no file created at either end)', () => {
    const gone = join(root, 'gone.json')
    symlinkSync(gone, profileSettings(0))
    const r = mergeAllowIntoProfile(profileSettings(0), ['Read'], { homeDir: root })
    expect(r.status).toBe('skipped')
    expect(r.reason).toMatch(/dangling/)
    expect(existsSync(gone)).toBe(false)
    expect(lstatSync(profileSettings(0)).isSymbolicLink()).toBe(true)
    expect(existsSync(profileSettings(0) + BACKUP_SUFFIX)).toBe(false)
  })

  it('skips and reports a link whose target is outside HOME, never writing', () => {
    const home = join(root, 'home')
    mkdirSync(home)
    const outside = join(root, 'outside.json')
    const before = JSON.stringify({ permissions: { allow: ['Own'] } })
    writeFileSync(outside, before, 'utf8')
    const settings = join(home, 'settings.json')
    symlinkSync(outside, settings)
    const r = mergeAllowIntoProfile(settings, ['Read'], { homeDir: home })
    expect(r.status).toBe('skipped')
    expect(r.reason).toMatch(/outside HOME/)
    expect(readFileSync(outside, 'utf8')).toBe(before)
    expect(lstatSync(settings).isSymbolicLink()).toBe(true)
  })

  it('PermissionSync passes its homeDir through (a link inside it is written through)', () => {
    const real = join(root, 'real.json')
    writeFileSync(real, '{}', 'utf8')
    symlinkSync(real, profileSettings(0))
    const r = sync({ homeDir: () => root }).syncAll()
    expect(r[0].status).toBe('updated')
    expect(lstatSync(profileSettings(0)).isSymbolicLink()).toBe(true)
    expect(allowOf(real)).toEqual(SOURCE.permissions.allow)
  })
})

describe('PermissionSync', () => {
  it('syncs every profile on start, copying ONLY permissions.allow', () => {
    writeJson(profileSettings(0), { model: 'sonnet' })
    writeJson(profileSettings(1), { permissions: { allow: ['Own'] } })
    const s = sync()
    s.start()
    s.stop()
    expect(readJson(profileSettings(0))).toEqual({ model: 'sonnet', permissions: { allow: SOURCE.permissions.allow } })
    expect(readJson(profileSettings(1))).toEqual({ permissions: { allow: ['Own', ...SOURCE.permissions.allow] } })
  })

  it('skips a missing profile folder instead of recreating it, and the source folder itself', () => {
    rmSync(profiles[1], { recursive: true })
    profiles.push(sourceDir)
    const before = readFileSync(sourcePath, 'utf8')
    const report = sync().syncAll()
    expect(existsSync(profiles[1])).toBe(false)
    expect(readFileSync(sourcePath, 'utf8')).toBe(before)
    expect(report.map((r) => r.status)).toEqual(['updated', 'missing', 'source'])
  })

  it('re-syncs when the source changes (watcher), including an atomic rename-over', async () => {
    writeJson(profileSettings(0), {})
    let passes = 0
    const s = sync({ watchIntervalMs: 25, onResult: () => { passes++ } })
    s.start()
    try {
      // fs.watchFile takes its baseline stat asynchronously after start(). A
      // replace that lands first IS the baseline and never fires (687: a busy
      // CI runner). Touch the source until the real watcher reports a change,
      // so the rename-over below is measured against a baseline taken before it.
      const startPasses = passes
      const end = Date.now() + 6000
      for (let k = 1; passes === startPasses; k++) {
        if (Date.now() > end) throw new Error('the watcher never reported a change')
        const t = new Date(Date.now() + k * 1000)
        utimesSync(sourcePath, t, t)
        await new Promise((r) => setTimeout(r, 25))
      }
      const tmp = sourcePath + '.tmp'
      writeJson(tmp, { permissions: { allow: [...SOURCE.permissions.allow, 'Bash(npx vitest:*)'] } })
      renameSync(tmp, sourcePath)
      await until(() => (allowOf(profileSettings(0)) as string[] | undefined)?.includes('Bash(npx vitest:*)') === true, 6000)
      expect(allowOf(profileSettings(1))).toContain('Bash(npx vitest:*)')
    } finally {
      s.stop()
    }
  })

  it('stops watching on stop()', async () => {
    writeJson(profileSettings(0), {})
    const s = sync({ watchIntervalMs: 25 })
    s.start()
    s.stop()
    writeJson(sourcePath, { permissions: { allow: ['After-stop'] } })
    await new Promise((r) => setTimeout(r, 200))
    expect(allowOf(profileSettings(0))).not.toContain('After-stop')
  })

  it('a newly created profile gets the rules through syncProfile', () => {
    const s = sync()
    const fresh = join(root, 'acct_new')
    mkdirSync(fresh)
    writeJson(join(fresh, 'settings.json'), { hooks: {} })
    expect(s.syncProfile(fresh).status).toBe('updated')
    expect(readJson(join(fresh, 'settings.json'))).toEqual({ hooks: {}, permissions: { allow: SOURCE.permissions.allow } })
  })

  it('does nothing at all in a secondary/demo instance: no write, no watcher', async () => {
    writeJson(profileSettings(0), { model: 'sonnet' })
    const before = readFileSync(profileSettings(0), 'utf8')
    const s = sync({ allowed: () => false, watchIntervalMs: 25 })
    expect(s.start()).toBe(false)
    expect(s.syncAll()).toEqual([])
    expect(s.syncProfile(profiles[0]).status).toBe('disabled')
    writeJson(sourcePath, { permissions: { allow: ['Changed'] } })
    await new Promise((r) => setTimeout(r, 200))
    s.stop()
    expect(readFileSync(profileSettings(0), 'utf8')).toBe(before)
    expect(existsSync(profileSettings(1))).toBe(false)
  })
})

describe('permissionSyncAllowed', () => {
  it('in a founder build: false in a secondary instance and under E2E, true otherwise', () => {
    expect(permissionSyncAllowed({}, true)).toBe(true)
    expect(permissionSyncAllowed({ HORMESIS_SECONDARY_INSTANCE: '1' }, true)).toBe(false)
    expect(permissionSyncAllowed({ HORMESIS_E2E: '1' }, true)).toBe(false)
  })

  it('G1b A4: never in a public build (the flags as the public build ships them)', () => {
    expect(permissionSyncAllowed({}, false)).toBe(false)
    expect(permissionSyncAllowed({})).toBe(false)
  })
})
