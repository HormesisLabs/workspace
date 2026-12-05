import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * 577 r2, review of r1: a rename stops a torn file, not a lost update. Claude takes `<file>.lock` around every save of
 * `.claude.json`, so a Workspace write that skips it can land inside Claude's read-change-save and be overwritten, or
 * overwrite Claude. carryClaudeDefaults and the seeding of a new account now keep that lock like folder trust does.
 */

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  return { root: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-577-provision-'))), afterCheck: null as null | ((path: string) => void) }
})

vi.mock('electron', () => ({ app: { getPath: () => env.root } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
// The gap between "is there a file?" and the write, where another writer can land.
vi.mock('fs', async (original) => {
  const real = await original<typeof import('fs')>()
  const mocked = {
    ...real,
    lstatSync: (...args: Parameters<typeof real.lstatSync>) => {
      try { return real.lstatSync(...args) } finally { env.afterCheck?.(String(args[0])) }
    },
  }
  return { ...mocked, default: mocked }
})

import { carryClaudeDefaults, provisionClaudeProfile } from './provision'
import type { AccountProfile } from '../../../shared/accounts'
import { installCarriedTrustGate } from './carried-trust'

// R2 round 2: provisioning carries folder trust only under the folder-trust consent (`carried-trust.ts`); these suites
// test the carry itself, as under an Allow of the current list.
installCarriedTrustGate({ allowed: () => true, record: () => {} })

const dir = join(env.root, 'account')
const file = join(dir, '.claude.json')
const defaults = join(env.root, 'default.json')
const FOLDER = '/work/project'
const projects = (path = file): Record<string, { hasTrustDialogAccepted?: boolean }> => (JSON.parse(readFileSync(path, 'utf8')) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> }).projects ?? {}
const json = (path = file): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
const landed = (check: () => void) => vi.waitFor(check, { timeout: 1500, interval: 25 })

const profile: AccountProfile = { id: 'a', label: 'a', provider: 'claude', configDir: dir, createdAt: 1 }
const provision = () => provisionClaudeProfile(profile, {
  defaultClaudeDir: join(env.root, 'no-default-dir'),
  defaultMcpJson: defaults,
  install: async () => ({ mcp: { status: 'unchanged' }, hooks: { status: 'unchanged' } }),
})

afterAll(() => rmSync(env.root, { recursive: true, force: true }))

describe('carryClaudeDefaults keeps Claude\'s lock (577 r2)', () => {
  beforeEach(() => {
    env.afterCheck = null
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(defaults, JSON.stringify({ projects: { [FOLDER]: { hasTrustDialogAccepted: true } } }))
  })

  it('writes nothing while another writer holds the lock, then lands once it is free', async () => {
    const raw = JSON.stringify({ humanKey: 'keep' })
    writeFileSync(file, raw)
    mkdirSync(`${file}.lock`)
    carryClaudeDefaults(dir, defaults)
    expect(readFileSync(file, 'utf8')).toBe(raw)
    rmSync(`${file}.lock`, { recursive: true })
    await landed(() => expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true))
    expect(json().humanKey).toBe('keep')
  })

  it('reads again under the lock: what the holder saved stays', async () => {
    writeFileSync(file, JSON.stringify({ a: 1 }))
    mkdirSync(`${file}.lock`)
    carryClaudeDefaults(dir, defaults)
    writeFileSync(file, JSON.stringify({ a: 1, savedByClaude: true }))
    rmSync(`${file}.lock`, { recursive: true })
    await landed(() => expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true))
    expect(json().savedByClaude).toBe(true)
  })

  it('a lock on the real file stops it too, and a link stays a link', async () => {
    const real = join(env.root, 'real.claude.json')
    writeFileSync(real, JSON.stringify({ a: 1 }))
    symlinkSync(real, file)
    mkdirSync(`${real}.lock`)
    carryClaudeDefaults(dir, defaults)
    expect(projects(real)[FOLDER]).toBeUndefined()
    rmSync(`${real}.lock`, { recursive: true })
    await landed(() => expect(projects(real)[FOLDER]?.hasTrustDialogAccepted).toBe(true))
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(realpathSync(file)).toBe(real)
    rmSync(real)
  })

  it('a folder reached through a link: one lock, not the same one twice, which read as busy for ever', () => {
    const through = join(env.root, 'through')
    symlinkSync(dir, through)
    writeFileSync(file, '{}')
    expect(carryClaudeDefaults(through, defaults).trusted).toBe(1)
    expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true)
    expect(existsSync(`${file}.lock`)).toBe(false)
    rmSync(through)
  })

  it('a lock held under the other name of that folder still stops it', async () => {
    const through = join(env.root, 'through')
    symlinkSync(dir, through)
    writeFileSync(file, '{}')
    mkdirSync(`${file}.lock`)
    carryClaudeDefaults(through, defaults)
    expect(projects()[FOLDER]).toBeUndefined()
    rmSync(`${file}.lock`, { recursive: true })
    await landed(() => expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true))
    rmSync(through)
  })

  it('takes the lock itself while it writes, and gives it back', () => {
    writeFileSync(file, '{}')
    expect(carryClaudeDefaults(dir, defaults).trusted).toBe(1)
    expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true)
    expect(existsSync(`${file}.lock`)).toBe(false)
  })

  it('nothing to add: no write, and a held lock does not matter', () => {
    writeFileSync(file, JSON.stringify({ projects: { [FOLDER]: { hasTrustDialogAccepted: true } } }))
    utimesSync(file, 1000, 1000)
    mkdirSync(`${file}.lock`)
    expect(carryClaudeDefaults(dir, defaults)).toEqual({ trusted: 0, acks: [] })
    expect(statSync(file).mtimeMs).toBe(1000 * 1000)
    rmSync(`${file}.lock`, { recursive: true })
  })

  it('a file that turned unreadable during the wait is left to Claude', async () => {
    writeFileSync(file, '{}')
    mkdirSync(`${file}.lock`)
    carryClaudeDefaults(dir, defaults)
    writeFileSync(file, 'torn {')
    rmSync(`${file}.lock`, { recursive: true })
    await new Promise((r) => setTimeout(r, 200))
    expect(readFileSync(file, 'utf8')).toBe('torn {')
  })

  it('no file yet: it makes one, private, and never over another writer\'s', () => {
    expect(carryClaudeDefaults(dir, defaults).trusted).toBe(1)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true)
  })
})

describe('seeding a new account never overwrites a file another writer made (577 r2)', () => {
  beforeEach(() => {
    env.afterCheck = null
    rmSync(dir, { recursive: true, force: true })
    writeFileSync(defaults, JSON.stringify({ mcpServers: { s: { command: 'x' } }, projects: { [FOLDER]: { hasTrustDialogAccepted: true } } }))
  })

  it('a file that appears right after the check stays, and the trust goes on top of it', async () => {
    let once = true
    env.afterCheck = (path) => {
      if (!once || path !== file || !existsSync(dir)) return
      once = false
      writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'x' }, madeBy: 'claude' }))
    }
    const report = await provision()
    expect(json().madeBy).toBe('claude')
    expect(json().oauthAccount).toEqual({ accountUuid: 'x' })
    expect(report.seededMcp).toBe(false)
    await landed(() => expect(projects()[FOLDER]?.hasTrustDialogAccepted).toBe(true))
  })

  it('does not write under another writer\'s lock', async () => {
    mkdirSync(dir, { recursive: true })
    mkdirSync(`${file}.lock`)
    const report = await provision()
    expect(existsSync(file)).toBe(false)
    expect(report.seededMcp).toBe(false)
    rmSync(`${file}.lock`, { recursive: true })
  })

  it('with nobody else about, it seeds as before: private, servers and trust', async () => {
    const report = await provision()
    expect(report.seededMcp).toBe(true)
    expect(report.trustedAdded).toBe(1)
    expect(json().mcpServers).toEqual({ s: { command: 'x' } })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(existsSync(`${file}.lock`)).toBe(false)
  })
})
