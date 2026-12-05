import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

// G2b round 2 (357 pre-release; Codex review REVIEW-G2B-CODEX.md, items 1-4, and Sonnet n1/n2). The real consent
// module, installers, removers and chokepoint against a throwaway HOME and userData; nothing here reads or writes the
// developer's own ~/.claude, ~/.claude.json or ~/.codex.
//  1: snapshot, undo and retries reach only what the grant covered (a Codex file the user made later is never touched;
//     a Codex allowed later gets its "before" taken then; a grant for another CODEX_HOME's paths does not cover this one).
//  2: Remove's status-line undo and the snapshot restore keep a preference another writer saved meanwhile, and a failed
//     cleanup is reported.
//  3: the first .claude.json appears whole or not at all; a lock left by a run that died does not block Allow for ever.
//  4: "Connected" and late Codex discovery look again (never the process cache); a failed lookup is unknown.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-g2b2-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-g2b2-ud-'))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData }
})

/** Which CLI programs a fresh lookup finds now (`null`: the lookup failed), and what the process cache answered first. */
const clis = vi.hoisted(() => ({
  now: { claude: true as boolean | null, codex: false as boolean | null },
  cached: null as null | { claude: boolean; codex: boolean },
  cacheFails: false,
  probeFails: false,
}))
/** Ways in between Workspace's steps, as another process would write: before a file write, after a rename, at a mkdir,
 *  at an unlink. */
const hooks = vi.hoisted(() => ({
  write: null as null | ((path: string, data: unknown) => void),
  rename: null as null | ((from: string, to: string) => void),
  mkdir: null as null | ((path: string) => Promise<void> | void),
  unlink: null as null | ((path: string) => void),
}))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const mocked = {
    ...real,
    writeFileSync: (path: Parameters<typeof real.writeFileSync>[0], data: Parameters<typeof real.writeFileSync>[1], opts?: Parameters<typeof real.writeFileSync>[2]) => {
      hooks.write?.(String(path), data)
      return real.writeFileSync(path, data, opts)
    },
    renameSync: (from: Parameters<typeof real.renameSync>[0], to: Parameters<typeof real.renameSync>[1]) => {
      real.renameSync(from, to)
      hooks.rename?.(String(from), String(to))
    },
    unlinkSync: (path: Parameters<typeof real.unlinkSync>[0]) => {
      hooks.unlink?.(String(path))
      return real.unlinkSync(path)
    },
  }
  return { ...mocked, default: mocked }
})
vi.mock('fs/promises', async (orig) => {
  const real = await orig<typeof import('fs/promises')>()
  const mocked = {
    ...real,
    mkdir: async (path: Parameters<typeof real.mkdir>[0], opts?: Parameters<typeof real.mkdir>[1]) => {
      await hooks.mkdir?.(String(path))
      return real.mkdir(path, opts)
    },
    unlink: async (path: Parameters<typeof real.unlink>[0]) => {
      hooks.unlink?.(String(path))
      return real.unlink(path)
    },
  }
  return { ...mocked, default: mocked }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key') }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k' } }),
}))
// As agent-adapters behaves: `getAvailability` answers from a cache kept for the life of the process (its first answer);
// `probeAvailability` looks again every time (G2b r2), `null` where the lookup failed.
vi.mock('./agent-adapters', () => {
  const list = (v: { claude: boolean | null; codex: boolean | null }) => [
    { name: 'claude', displayName: 'Claude', available: v.claude, binaryPath: v.claude ? '/usr/local/bin/claude' : null },
    { name: 'codex', displayName: 'Codex', available: v.codex, binaryPath: v.codex ? '/usr/local/bin/codex' : null },
  ]
  return {
    getAvailability: async () => {
      if (clis.cacheFails) throw new Error('which: spawn failed')
      clis.cached ??= { claude: clis.now.claude === true, codex: clis.now.codex === true }
      return list(clis.cached)
    },
    probeAvailability: async () => {
      if (clis.probeFails) throw new Error('which: spawn failed')
      return list(clis.now)
    },
  }
})

import * as consent from './global-config-consent'
import { installIntoCodex } from './codex-config'
import { enableClaudeStatusLine, removeFromClaude } from './claude-config'
import { runAsGlobalCleanup } from './instance'
import { _setClaudeVersionProbeForTests } from './claude-capabilities'

const {
  allowGlobalConfig, claimConsentUpdate, globalConfigConsentState, hasGlobalConfigConsent, installGlobalConfigConsentGate,
  removeWorkspaceConfig, recheckNodeRuntime, _resetConsentCacheForTests, adoptExistingInstall,
} = consent

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const codexDir = () => join(env.home, '.codex')
const codexToml = () => join(codexDir(), 'config.toml')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const record = () => JSON.parse(readFileSync(recordFile(), 'utf8')) as Record<string, unknown>
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
const ourMcp = () => (existsSync(claudeJson()) ? (readJson(claudeJson()).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace'] : undefined)
const lockOf = (file: string) => `${join(realpathSync(dirname(file)), file.split('/').pop()!)}.lock`
const relaunch = () => _resetConsentCacheForTests()
const restart = async () => { relaunch(); await adoptExistingInstall() }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The first-run screen as the user saw it, then Allow: the answer names the paths the screen listed. */
async function allowWhatIsShown(answer: { update?: number } = {}): Promise<Awaited<ReturnType<typeof allowGlobalConfig>>> {
  const shown = (await globalConfigConsentState()).changes.map((c) => c.path)
  return allowGlobalConfig({ ...answer, shown })
}

beforeEach(() => {
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  clis.now = { claude: true, codex: false }
  clis.cached = null
  clis.cacheFails = false
  clis.probeFails = false
  hooks.write = hooks.rename = hooks.mkdir = hooks.unlink = null
  _setClaudeVersionProbeForTests(async () => null)
  relaunch()
  installGlobalConfigConsentGate()
})
afterAll(() => {
  _setClaudeVersionProbeForTests(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

describe('1: undo, retries and later writes reach only what the grant covered', () => {
  it('Claude-only Allow, then the user makes an (empty) Codex config.toml, then Remove: the file stays', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    const snap = record().snapshot as { files: Array<{ path: string }> }
    expect(snap.files.map((f) => f.path).filter((p) => p.includes('.codex') || p.includes('.agents'))).toEqual([])
    mkdirSync(codexDir(), { recursive: true })
    writeFileSync(codexToml(), '') // valid TOML: the user's, made after the Allow
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toBe('')
  })

  it('a Remove retried after a quit keeps the same reach: the Codex file the user made meanwhile stays', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    let atQuit = ''
    hooks.rename = (_from, to) => { if (!atQuit && to.endsWith('.claude.json')) atQuit = readFileSync(recordFile(), 'utf8') }
    await removeWorkspaceConfig()
    hooks.rename = null
    expect(JSON.parse(atQuit)).toMatchObject({ granted: false, removeUnfinished: true }) // as a quit mid-Remove leaves it
    writeFileSync(recordFile(), atQuit)
    mkdirSync(codexDir(), { recursive: true })
    writeFileSync(codexToml(), '')
    relaunch()
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toBe('')
  })

  it('Codex allowed later: its "before" is taken at that Allow, so Remove gives the user\'s empty config.toml back', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    mkdirSync(codexDir(), { recursive: true })
    writeFileSync(codexToml(), '') // the user's, before Codex was allowed
    clis.now.codex = true
    await restart()
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toContain('hormesis-workspace')
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toBe('')
  })

  /** The record as a build before r2 left it: its snapshot listed Codex's paths whatever the list said, with no owner. */
  const asBeforeR2 = () => {
    const r = record() as { snapshot: { files: Array<Record<string, unknown>>; dirs: Array<Record<string, unknown>> } }
    for (const e of [...r.snapshot.files, ...r.snapshot.dirs]) delete e.provider
    r.snapshot.files.push({ path: codexToml(), existed: false }, { path: join(codexDir(), 'hooks.json'), existed: false })
    r.snapshot.dirs.push({ path: codexDir(), existed: false })
    writeFileSync(recordFile(), JSON.stringify(r))
    relaunch()
  }

  it('a snapshot from before r2 (it listed Codex\'s paths), Claude-only Allow: Remove leaves the user\'s later config.toml', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    asBeforeR2()
    mkdirSync(codexDir(), { recursive: true })
    writeFileSync(codexToml(), '')
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(true)
  })

  it('a snapshot from before r2, then Codex allowed: its "before" is retaken, so the user\'s empty config.toml comes back', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    asBeforeR2()
    mkdirSync(codexDir(), { recursive: true })
    writeFileSync(codexToml(), '')
    clis.now.codex = true
    await restart()
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toContain('hormesis-workspace')
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(true)
    expect(readFileSync(codexToml(), 'utf8')).toBe('')
  })

  it('Codex allowed later into a ~/.codex with no config.toml: Remove takes away the config.toml Workspace made', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    mkdirSync(codexDir(), { recursive: true })
    clis.now.codex = true
    await restart()
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(true)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(codexToml())).toBe(false)
    expect(existsSync(codexDir())).toBe(true) // the user's folder stays
  })

  it('a grant that listed another CODEX_HOME\'s files does not cover this one: no boot refresh, no Check again', async () => {
    mkdirSync(codexDir(), { recursive: true })
    clis.now.codex = true
    const claude = [claudeJson(), settingsJson(), join(env.home, '.claude', 'skills', 'hormesis-workspace', 'SKILL.md')]
    const elsewhere = ['/Volumes/old/.codex/config.toml', '/Volumes/old/.codex/hooks.json', join(env.home, '.agents', 'skills', 'hormesis-workspace', 'SKILL.md')]
    writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1, via: 'user', version: 2, providers: ['claude', 'codex'], shown: [...claude, ...elsewhere] }))
    await restart()
    expect(hasGlobalConfigConsent('codex')).toBe(false)
    expect(hasGlobalConfigConsent('claude')).toBe(true)
    expect((await globalConfigConsentState()).uncovered).toEqual(['codex'])
    if (hasGlobalConfigConsent('codex')) await installIntoCodex({ onlyInstallIfMissing: true }) // index.ts's boot refresh
    await recheckNodeRuntime()
    expect(existsSync(codexToml())).toBe(false)
  })
})

describe('2: Remove keeps what another writer saved meanwhile, and reports a cleanup that failed', () => {
  /** settings.json as the user keeps it (compact: Workspace's own writes are indented, so its restore is told apart). */
  const userSettings = '{"model":"opus","theme":"dark"}'

  it('the status-line undo: a preference saved while it waited is kept (Sonnet n1)', async () => {
    mkdirSync(dirname(settingsJson()), { recursive: true })
    writeFileSync(settingsJson(), userSettings)
    expect((await allowWhatIsShown()).ok).toBe(true)
    await runAsGlobalCleanup(() => enableClaudeStatusLine())
    expect(readFileSync(settingsJson(), 'utf8')).toContain('statusLine')
    let fired = false
    hooks.mkdir = (path) => {
      if (fired || path !== dirname(settingsJson())) return
      fired = true
      writeFileSync(settingsJson(), JSON.stringify({ ...readJson(settingsJson()), theme: 'light' }, null, 2))
    }
    hooks.write = (path, data) => { // and on the way to a write, if the undo takes that road
      if (fired || !String(path).startsWith(realpathSync(settingsJson())) || !String(data).includes('"model"')) return
      fired = true
      writeFileSync(settingsJson(), JSON.stringify({ ...readJson(settingsJson()), theme: 'light' }, null, 2))
    }
    await removeWorkspaceConfig()
    hooks.mkdir = hooks.write = null
    expect(fired).toBe(true)
    expect(readJson(settingsJson())).toMatchObject({ theme: 'light' })
    expect(readFileSync(settingsJson(), 'utf8')).not.toContain('statusLine')
  })

  it('the status-line undo that cannot delete the file it made says so (never "removed")', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    rmSync(settingsJson(), { force: true }) // only the status line in it, then: the undo deletes the file
    await runAsGlobalCleanup(() => enableClaudeStatusLine())
    hooks.unlink = (path) => {
      if (path.startsWith(realpathSync(dirname(settingsJson()))) && path.endsWith('settings.json')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    }
    const report = await runAsGlobalCleanup(() => removeFromClaude())
    hooks.unlink = null
    expect(report.statusLine).toBe('error')
    expect(report.message ?? '').toMatch(/EACCES/)
  })

  it('the restore of settings.json: a preference saved between its look and its write is kept', async () => {
    mkdirSync(dirname(settingsJson()), { recursive: true })
    writeFileSync(settingsJson(), userSettings)
    expect((await allowWhatIsShown()).ok).toBe(true)
    let fired = false
    hooks.write = (path, data) => {
      if (fired || !String(path).startsWith(realpathSync(settingsJson())) || Buffer.from(data as string | Buffer).toString('utf8') !== userSettings) return
      fired = true // the restore is about to put the user's bytes back: another writer saves first
      writeFileSync(settingsJson(), '{"model":"opus","theme":"light"}')
    }
    await removeWorkspaceConfig()
    hooks.write = null
    expect(fired).toBe(true)
    expect(readJson(settingsJson())).toMatchObject({ theme: 'light' })
  })

  it('the restore of .claude.json waits while Claude holds its lock', async () => {
    writeFileSync(claudeJson(), '{"numStartups":3,"theme":"dark"}')
    expect((await allowWhatIsShown()).ok).toBe(true)
    let afterRemoval = ''
    let atRelease = ''
    hooks.rename = (_from, to) => {
      if (afterRemoval || to !== realpathSync(claudeJson())) return
      afterRemoval = readFileSync(claudeJson(), 'utf8') // Workspace's entry is out
      queueMicrotask(() => { // the moment Workspace lets go of the lock, Claude starts a save and holds it
        mkdirSync(lockOf(claudeJson()))
        setTimeout(() => { atRelease = readFileSync(claudeJson(), 'utf8'); rmdirSync(lockOf(claudeJson())) }, 400)
      })
    }
    const removal = removeWorkspaceConfig()
    await removal
    hooks.rename = null
    await sleep(450)
    expect(afterRemoval).not.toBe('')
    expect(atRelease).toBe(afterRemoval) // nothing was written while Claude held the lock
    expect(readFileSync(claudeJson(), 'utf8')).toBe('{"numStartups":3,"theme":"dark"}') // then the restore ran
  })
})

describe('3: the first .claude.json appears whole or not at all; a dead run\'s lock is taken over', () => {
  it('a run that dies after making the file and before writing it leaves no empty .claude.json', async () => {
    let fired = false
    hooks.write = (path) => {
      if (fired || !path.includes('.claude.json') || path.includes('.lock')) return
      fired = true
      closeSync(openSync(path, 'w')) // the file is there, empty: the run dies before its first byte
      throw new Error('simulated crash')
    }
    await allowWhatIsShown()
    hooks.write = null
    expect(fired).toBe(true)
    if (existsSync(claudeJson())) expect(() => readJson(claudeJson())).not.toThrow()
  })

  it('a lock left by a run that died (older than Claude\'s own 10 s rule) does not block Allow', async () => {
    writeFileSync(claudeJson(), '{"numStartups":3}')
    mkdirSync(lockOf(claudeJson()))
    utimesSync(lockOf(claudeJson()), new Date(0), new Date(0))
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(ourMcp()).toBeTruthy()
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 3 })
    expect(existsSync(lockOf(claudeJson()))).toBe(false)
  })

  it('a live lock (younger than 10 s) is never taken: Allow waits for Claude to let go', async () => {
    writeFileSync(claudeJson(), '{"numStartups":3}')
    mkdirSync(lockOf(claudeJson()))
    const five = new Date(Date.now() - 5_000)
    utimesSync(lockOf(claudeJson()), five, five)
    let heldAt300 = false
    setTimeout(() => { heldAt300 = existsSync(lockOf(claudeJson())) && ourMcp() === undefined }, 300)
    setTimeout(() => { writeFileSync(claudeJson(), '{"numStartups":4}'); rmdirSync(lockOf(claudeJson())) }, 500)
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(heldAt300).toBe(true)
    expect(readJson(claudeJson())).toMatchObject({ numStartups: 4 })
    expect(ourMcp()).toBeTruthy()
  })
})

describe('the temp-file rule (PM, from the G1b review): exclusive, private until flushed, the final mode, no temp left', () => {
  it('.claude.json (it holds the key) ends 0600; settings.json (no key) keeps the user\'s 0640; temps are new each time', async () => {
    writeFileSync(claudeJson(), '{"numStartups":3}', { mode: 0o644 })
    mkdirSync(dirname(settingsJson()), { recursive: true })
    writeFileSync(settingsJson(), '{"model":"opus"}', { mode: 0o640 })
    const temps: Array<{ path: string; existed: boolean }> = []
    hooks.write = (path) => { if (path.endsWith('.tmp')) temps.push({ path, existed: existsSync(path) }) }
    expect((await allowWhatIsShown()).ok).toBe(true)
    hooks.write = null
    expect(statSync(claudeJson()).mode & 0o777).toBe(0o600)
    expect(readFileSync(claudeJson(), 'utf8')).toContain('HORMESIS_API_KEY')
    expect(statSync(settingsJson()).mode & 0o777).toBe(0o640)
    expect(temps.length).toBeGreaterThan(0)
    expect(temps.every((t) => !t.existed)).toBe(true) // never a path that was already there
    expect(new Set(temps.map((t) => t.path)).size).toBe(temps.length) // never a reused name
    const left = [...readdirSync(env.home), ...readdirSync(dirname(settingsJson()))].filter((n) => n.endsWith('.tmp'))
    expect(left).toEqual([])
  })
})

describe('4: "Connected" and a late Codex come from a fresh lookup; a failed one is unknown', () => {
  it('a CLI installed after the first look reads as installed at the next look (not the process cache)', async () => {
    expect((await globalConfigConsentState()).cli).toMatchObject({ claude: true, codex: false })
    clis.now.codex = true
    expect((await globalConfigConsentState()).cli).toMatchObject({ claude: true, codex: true })
    clis.now.claude = false
    expect((await globalConfigConsentState()).cli).toMatchObject({ claude: false })
  })

  it('a Codex program (no settings folder) installed while Workspace runs is found and asked about, once', async () => {
    expect((await allowWhatIsShown()).ok).toBe(true)
    expect(await claimConsentUpdate()).toBe(false) // nothing to ask yet; the process cache now says "no Codex"
    clis.now.codex = true
    expect(await claimConsentUpdate()).toBe(true)
    expect(await claimConsentUpdate()).toBe(false)
  })

  it('a lookup that throws is unknown too', async () => {
    clis.probeFails = true
    expect((await globalConfigConsentState()).cli).toMatchObject({ claude: null, codex: null })
  })

  it('a lookup that fails is unknown, never "installed"', async () => {
    clis.cacheFails = true
    clis.now = { claude: null, codex: null }
    const cli = (await globalConfigConsentState()).cli as Record<string, unknown> | undefined
    expect(cli?.claude).not.toBe(true)
    expect(cli?.codex).not.toBe(true)
    expect(cli).toMatchObject({ claude: null, codex: null })
  })
})

describe('the source keeps the asking once-only when Codex turns up in an open window (Codex 4)', () => {
  it('App asks main again when the window comes back to the front, through the same once-only claim', () => {
    const app = readFileSync(join(__dirname, '..', '..', 'renderer', 'App.tsx'), 'utf8')
    expect(app).toMatch(/addEventListener\('focus'/)
    expect((app.match(/claimConsentUpdate\?\.\(\)/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect(statSync(join(__dirname, '..', '..', 'renderer', 'App.tsx')).isFile()).toBe(true)
  })
})
