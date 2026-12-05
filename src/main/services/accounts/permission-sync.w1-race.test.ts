import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * W1 #1 (REVIEW-RC357-INTERACTION-CODEX.md, required fix 1): the permission sync read a profile's settings.json, wrote its
 * replacement to a temp and renamed it over the file without looking again, so a setting another program saved after the
 * read was erased. The reviewer's probe, as a test: a second PROCESS saves `"model": "new-choice"` at the publish
 * boundary (the replacement temp written and flushed, not yet renamed). The merge now goes through the compare-and-retry
 * writer (`rewriteSettingsAtomic`), which reads the file again and starts over on what the other writer saved.
 * Real files in a temp HOME only; no real ~/.claude.
 */

const race = vi.hoisted(() => ({ atPublish: null as null | ((tmp: string) => void), times: 0 }))

// The publish boundary: `exclusiveTemp` has written and flushed the replacement of a settings.json (`<file>.hw-<hex>.tmp`,
// beside the real file: `claude-settings.json.hw-<hex>.tmp` for a link). The backup's temp (`settings.json.hw-permsync.bak.hw-<hex>.tmp`) does not match.
vi.mock('../durable-fs', async (original) => {
  const real = await original<typeof import('../durable-fs')>()
  return {
    ...real,
    fsyncFile: (p: string): void => {
      real.fsyncFile(p)
      if (race.atPublish && /settings\.json\.hw-[0-9a-f]{16}\.tmp$/.test(p)) {
        race.times++
        race.atPublish(p)
      }
    },
  }
})

import { BACKUP_SUFFIX, mergeAllowIntoProfile } from './permission-sync'

let home: string
let profile: string
const settings = (): string => join(profile, 'settings.json')

/** A second process saves one preference into the file, as Claude or an editor would: nothing in this one orders it. */
function secondWriter(file: string, key: string, value: unknown): void {
  const script = 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));j[process.argv[2]]=JSON.parse(process.argv[3]);fs.writeFileSync(p,JSON.stringify(j,null,2))'
  const r = spawnSync(process.execPath, ['-e', script, file, key, JSON.stringify(value)], { env: hermeticEnv(process.env) })
  if (r.status !== 0) throw new Error(String(r.stderr))
}

const read = (file: string): Record<string, unknown> & { permissions: { allow: string[] } } => JSON.parse(readFileSync(file, 'utf8'))

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'hw-w1-permsync-')))
  profile = join(home, 'profile')
  mkdirSync(profile)
  race.atPublish = null
  race.times = 0
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('W1 #1: the permission sync keeps a setting saved while it merged', () => {
  it('a preference saved at the publish boundary survives, and the missing rule is still added', () => {
    writeFileSync(settings(), JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2))
    const original = readFileSync(settings())
    race.atPublish = () => { race.atPublish = null; secondWriter(settings(), 'model', 'new-choice') }

    const r = mergeAllowIntoProfile(settings(), ['Read', 'Bash(ls:*)'], { homeDir: home })

    expect(r).toEqual({ status: 'updated', added: ['Bash(ls:*)'] })
    expect(race.times).toBe(1)
    const after = read(settings())
    expect(after.model).toBe('new-choice')
    expect(after.permissions.allow).toEqual(['Read', 'Bash(ls:*)'])
    // Q1 r2's private backup stays: the file as it was before the first merge, owner-only.
    expect(readFileSync(settings() + BACKUP_SUFFIX)).toEqual(original)
    if (process.platform !== 'win32') expect(statSync(settings() + BACKUP_SUFFIX).mode & 0o777).toBe(0o600)
    expect(readdirSync(profile).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('a symlinked settings.json is still written through: the link stays and the concurrent save survives', () => {
    const dotfiles = join(home, 'dotfiles')
    mkdirSync(dotfiles)
    const real = join(dotfiles, 'claude-settings.json')
    writeFileSync(real, JSON.stringify({ permissions: { allow: [] } }, null, 2))
    symlinkSync(real, settings())
    race.atPublish = () => { race.atPublish = null; secondWriter(real, 'theme', 'dark') }

    expect(mergeAllowIntoProfile(settings(), ['Read'], { homeDir: home }).status).toBe('updated')

    expect(race.times).toBe(1)
    expect(lstatSync(settings()).isSymbolicLink()).toBe(true)
    const after = read(real)
    expect(after.theme).toBe('dark')
    expect(after.permissions.allow).toEqual(['Read'])
    expect(readdirSync(dotfiles).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('r2 (REVIEW-W1-CODEX 4): the profile link moved from file A to file B at the publish boundary: neither is written, skipped', () => {
    const dotfiles = join(home, 'dotfiles')
    mkdirSync(dotfiles)
    const a = join(dotfiles, 'claude-settings.json')
    const b = join(dotfiles, 'other-settings.json')
    writeFileSync(a, JSON.stringify({ permissions: { allow: [] }, file: 'A' }, null, 2))
    writeFileSync(b, JSON.stringify({ permissions: { allow: [] }, file: 'B' }, null, 2))
    const aBefore = readFileSync(a, 'utf8')
    const bBefore = readFileSync(b, 'utf8')
    symlinkSync(a, settings())
    // A's bytes stay the same; only where the profile's settings.json leads changes (as a dotfiles tool would re-link it).
    race.atPublish = () => {
      race.atPublish = null
      rmSync(settings())
      symlinkSync(b, settings())
    }

    const r = mergeAllowIntoProfile(settings(), ['Read'], { homeDir: home })

    expect(race.times).toBe(1)
    expect(r.status).toBe('skipped')
    expect(r.reason).toMatch(/changed where it leads/)
    expect(readFileSync(a, 'utf8')).toBe(aBefore)
    expect(readFileSync(b, 'utf8')).toBe(bBefore)
    expect(realpathSync(settings())).toBe(b)
    expect(readdirSync(dotfiles).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('a file that changes at every try is left to the other writer: nothing published, no temp left, reported', () => {
    writeFileSync(settings(), JSON.stringify({ permissions: { allow: [] } }, null, 2))
    let n = 0
    race.atPublish = () => secondWriter(settings(), 'counter', ++n)

    const r = mergeAllowIntoProfile(settings(), ['Read'], { homeDir: home })

    expect(race.times).toBe(3) // every try met a new save
    expect(r.status).toBe('skipped')
    expect(r.added).toEqual([])
    const after = read(settings())
    expect(after.counter).toBe(n)
    expect(after.permissions.allow).toEqual([])
    expect(readdirSync(profile).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('the merge is built on the file as it is at the retry: a rule the other writer added is not added twice', () => {
    writeFileSync(settings(), JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2))
    race.atPublish = () => {
      race.atPublish = null
      secondWriter(settings(), 'permissions', { allow: ['Read', 'Bash(ls:*)', 'Edit'] })
    }

    const r = mergeAllowIntoProfile(settings(), ['Read', 'Bash(ls:*)', 'Grep'], { homeDir: home })

    expect(race.times).toBe(1)
    expect(r).toEqual({ status: 'updated', added: ['Grep'] })
    expect(read(settings()).permissions.allow).toEqual(['Read', 'Bash(ls:*)', 'Edit', 'Grep'])
  })
})
