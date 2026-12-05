import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// G2b round 3 (357 pre-release; Kip Z.'s round-2 review, REVIEW-G2B-R2-CODEX.md, items 1, 2 and 4). The real consent
// module, installers and removers against a throwaway HOME and userData; nothing here reads or writes the developer's own
// ~/.claude, ~/.claude.json or ~/.codex. CODEX_HOME is a constant of codex-config.ts, read when it loads, so a launch with
// another CODEX_HOME is a fresh load of the modules (`launch`).
//  1: Remove finishes every Codex home an Allow covered, reports one it can't reach for the retry, never touches a home
//     no Allow covered, and a later Allow never replaces the "before" of a path Workspace already wrote (the shared skill).
//  2: an unfinished Remove from before G2b (no CLIs on record) writes down where Codex's entries are before it takes any
//     away, so a retry after a failure redoes what failed.
//  4: (round 4 replaced it: with no hard links nothing is made; global-config-consent.g2b-r4-357.test.ts)

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-g2b3-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-g2b3-ud-'))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData }
})

const clis = vi.hoisted(() => ({ now: { claude: true as boolean | null, codex: false as boolean | null } }))
const logs = vi.hoisted(() => [] as string[])
/** Faults and ways in between Workspace's steps, as another process would act. */
const faults = vi.hoisted(() => ({
  /** The volume has no hard links: `link` fails with ENOTSUP. */
  noLinks: false,
  /** The name the failed link was for: the next publish onto it runs `beforePublish` first (once). */
  linkFailedFor: null as string | null,
  beforePublish: null as null | ((path: string) => void),
  /** Before an async file write (Codex's hooks.json). */
  asyncWrite: null as null | ((path: string) => void),
  /** After a rename onto a name. */
  renamed: null as null | ((to: string) => void),
}))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const publishing = (path: string) => {
    if (faults.linkFailedFor !== path) return
    faults.linkFailedFor = null
    faults.beforePublish?.(path)
  }
  const mocked = {
    ...real,
    linkSync: (from: Parameters<typeof real.linkSync>[0], to: Parameters<typeof real.linkSync>[1]) => {
      if (faults.noLinks) {
        faults.linkFailedFor = String(to)
        throw Object.assign(new Error(`ENOTSUP: operation not supported on socket, link '${String(from)}' -> '${String(to)}'`), { code: 'ENOTSUP' })
      }
      return real.linkSync(from, to)
    },
    writeFileSync: (path: Parameters<typeof real.writeFileSync>[0], data: Parameters<typeof real.writeFileSync>[1], opts?: Parameters<typeof real.writeFileSync>[2]) => {
      publishing(String(path))
      return real.writeFileSync(path, data, opts)
    },
    openSync: (path: Parameters<typeof real.openSync>[0], flags?: Parameters<typeof real.openSync>[1], mode?: Parameters<typeof real.openSync>[2]) => {
      if (typeof flags === 'string' && flags.includes('x')) publishing(String(path))
      return real.openSync(path, flags ?? 'r', mode)
    },
    renameSync: (from: Parameters<typeof real.renameSync>[0], to: Parameters<typeof real.renameSync>[1]) => {
      publishing(String(to))
      faults.asyncWrite?.(String(to)) // W1: hooks.json is published by rename (rewriteSettingsAtomic), no longer fs/promises writeFile
      real.renameSync(from, to)
      faults.renamed?.(String(to))
    },
  }
  return { ...mocked, default: mocked }
})
vi.mock('fs/promises', async (orig) => {
  const real = await orig<typeof import('fs/promises')>()
  const mocked = {
    ...real,
    writeFile: async (path: Parameters<typeof real.writeFile>[0], data: Parameters<typeof real.writeFile>[1], opts?: Parameters<typeof real.writeFile>[2]) => {
      faults.asyncWrite?.(String(path))
      return real.writeFile(path, data, opts)
    },
  }
  return { ...mocked, default: mocked }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({
    info: (...a: unknown[]) => { logs.push(`info ${a.join(' ')}`) },
    warn: (...a: unknown[]) => { logs.push(`warn ${a.join(' ')}`) },
    error: (...a: unknown[]) => { logs.push(`error ${a.join(' ')}`) },
    debug: () => {},
  }),
}))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key') }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k' } }),
}))
vi.mock('./agent-adapters', () => {
  const list = () => [
    { name: 'claude', displayName: 'Claude', available: clis.now.claude, binaryPath: clis.now.claude ? '/usr/local/bin/claude' : null },
    { name: 'codex', displayName: 'Codex', available: clis.now.codex, binaryPath: clis.now.codex ? '/usr/local/bin/codex' : null },
  ]
  return { getAvailability: async () => list(), probeAvailability: async () => list() }
})

type Consent = typeof import('./global-config-consent')

/** One launch of Workspace with this CODEX_HOME (none: ~/.codex): the modules load afresh, as at a start. */
async function launch(codexHome?: string): Promise<Consent> {
  if (codexHome) process.env.CODEX_HOME = codexHome
  else delete process.env.CODEX_HOME
  vi.resetModules()
  const consent = await import('./global-config-consent')
  ;(await import('./claude-capabilities'))._setClaudeVersionProbeForTests(async () => null)
  ;(await import('./claude-destinations'))._setVolumesRootForTests(volumes())
  consent.installGlobalConfigConsentGate()
  await consent.adoptExistingInstall()
  return consent
}

/** The first-run screen as the user saw it, then Allow: the answer names the paths the screen listed. */
async function allowWhatIsShown(consent: Consent): Promise<Awaited<ReturnType<Consent['allowGlobalConfig']>>> {
  const shown = (await consent.globalConfigConsentState()).changes.map((c) => c.path)
  return consent.allowGlobalConfig({ shown })
}

const volumes = () => join(env.home, 'Volumes')
const skillFile = () => join(env.home, '.agents', 'skills', 'hormesis-workspace', 'SKILL.md')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const record = () => JSON.parse(readFileSync(recordFile(), 'utf8')) as Record<string, unknown>
const text = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
/** Workspace's entries in a Codex home: the MCP server in config.toml, the hook in hooks.json. */
const ours = (home: string) => ({
  mcp: text(join(home, 'config.toml')).includes('hormesis-workspace'),
  hooks: text(join(home, 'hooks.json')).includes('hormesis-codex-state.cjs'),
})

beforeEach(() => {
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(env.home, { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  clis.now = { claude: true, codex: true }
  logs.length = 0
  faults.noLinks = false
  faults.linkFailedFor = null
  faults.beforePublish = faults.asyncWrite = faults.renamed = null
})
afterAll(async () => {
  ;(await import('./claude-capabilities'))._setClaudeVersionProbeForTests(null)
  delete process.env.CODEX_HOME
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

describe('Reviewer r2 1: Remove finishes every Codex home an Allow covered', () => {
  it('Allow in home A, then in home B, Remove from a launch in an unapproved home C: A and B are clean, C untouched, the skill stays gone', async () => {
    const [a, b, c] = ['codex-a', 'codex-b', 'codex-c'].map((n) => join(env.home, n))
    mkdirSync(a)
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    expect(ours(a)).toEqual({ mcp: true, hooks: true })
    expect(existsSync(skillFile())).toBe(true)
    mkdirSync(b)
    expect((await allowWhatIsShown(await launch(b))).ok).toBe(true)
    expect(ours(b)).toEqual({ mcp: true, hooks: true })
    // C holds a copy of B's config the user made; no Allow ever listed C.
    mkdirSync(c)
    copyFileSync(join(b, 'config.toml'), join(c, 'config.toml'))
    const cBefore = readFileSync(join(c, 'config.toml'))
    const result = await (await launch(c)).removeWorkspaceConfig()
    expect(result).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(ours(b)).toEqual({ mcp: false, hooks: false })
    expect(readFileSync(join(c, 'config.toml')).equals(cBefore)).toBe(true)
    // There was no skill before the first Allow: the second one must not have made Workspace's copy the "before".
    expect(existsSync(skillFile())).toBe(false)
    expect(existsSync(join(env.home, '.agents'))).toBe(false)
    expect(record()).toEqual(expect.objectContaining({ granted: false }))
    expect(record().removeUnfinished).toBeUndefined()
  })

  it('a second Allow keeps the earliest "before" of a path Workspace already wrote, and takes one for the new home', async () => {
    const [a, b] = ['codex-a', 'codex-b'].map((n) => join(env.home, n))
    mkdirSync(a)
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    mkdirSync(b)
    writeFileSync(join(b, 'config.toml'), '') // the user's, before B was allowed
    expect((await allowWhatIsShown(await launch(b))).ok).toBe(true)
    const snap = record().snapshot as { files: Array<{ path: string; existed: boolean }> }
    expect(snap.files.find((f) => f.path === skillFile())).toEqual(expect.objectContaining({ existed: false }))
    expect(snap.files.find((f) => f.path === join(b, 'config.toml'))).toEqual(expect.objectContaining({ existed: true }))
    expect((await (await launch(b)).removeWorkspaceConfig()).ok).toBe(true)
    expect(readFileSync(join(b, 'config.toml'), 'utf8')).toBe('') // B's own "before"
    expect(existsSync(skillFile())).toBe(false)
  })

  it('a home on a disk that is not connected is reported and kept for the retry; once it is back, Remove finishes it', async () => {
    const a = join(volumes(), 'disk', '.codex')
    const b = join(env.home, 'codex-b')
    mkdirSync(a, { recursive: true })
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    mkdirSync(b)
    expect((await allowWhatIsShown(await launch(b))).ok).toBe(true)
    const aside = join(env.home, 'unplugged')
    renameSync(join(volumes(), 'disk'), aside) // the disk is not connected
    const first = await (await launch(b)).removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(`Codex (${a}): can't be reached`)
    expect(ours(b)).toEqual({ mcp: false, hooks: false })
    expect(record()).toEqual(expect.objectContaining({ granted: false, removeUnfinished: true }))
    renameSync(aside, join(volumes(), 'disk')) // connected again
    expect(ours(a)).toEqual({ mcp: true, hooks: true })
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(existsSync(skillFile())).toBe(false)
  })

  it('a record from round 2 (no list of homes; its list of files names both): Remove still finishes both', async () => {
    const [a, b] = ['codex-a', 'codex-b'].map((n) => join(env.home, n))
    mkdirSync(a)
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    mkdirSync(b)
    expect((await allowWhatIsShown(await launch(b))).ok).toBe(true)
    const r = record()
    delete r.codexHomes // as an r2 build wrote it
    writeFileSync(recordFile(), JSON.stringify(r))
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(ours(b)).toEqual({ mcp: false, hooks: false })
  })

  it('a home the user deleted since is gone: nothing of it is made again, and Remove finishes', async () => {
    const [a, b] = ['codex-a', 'codex-b'].map((n) => join(env.home, n))
    mkdirSync(a)
    writeFileSync(join(a, 'config.toml'), 'model = "x"\n') // the user's, before the Allow
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    mkdirSync(b)
    expect((await allowWhatIsShown(await launch(b))).ok).toBe(true)
    rmSync(a, { recursive: true }) // the user deleted that home
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(a)).toBe(false)
    expect(ours(b)).toEqual({ mcp: false, hooks: false })
  })
})

describe('Reviewer r2 2: an unfinished Remove from before G2b keeps where Codex\'s entries are', () => {
  it('the first try fails on hooks.json after taking the MCP entry; the retry redoes the hooks', async () => {
    const codex = join(env.home, '.codex')
    mkdirSync(codex)
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    expect(ours(codex)).toEqual({ mcp: true, hooks: true })
    // The record as an R2 build left an unfinished Remove: no CLIs, no list, no homes.
    const r = record()
    for (const k of ['providers', 'shown', 'codexHomes', 'providersAsked', 'providersDeclined']) delete r[k]
    writeFileSync(recordFile(), JSON.stringify({ ...r, granted: false, removeUnfinished: true }))
    let atFirstCodexWrite: Record<string, unknown> | null = null
    faults.renamed = (to) => { if (!atFirstCodexWrite && to.endsWith('/.codex/config.toml')) atFirstCodexWrite = record() } // the real path
    let failed = false
    faults.asyncWrite = (path) => {
      if (failed || !path.endsWith('/.codex/hooks.json')) return // the real path
      failed = true
      throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
    }
    const first = await (await launch()).removeWorkspaceConfig()
    faults.asyncWrite = null
    expect(failed).toBe(true)
    expect(first.ok).toBe(false)
    expect(ours(codex)).toEqual({ mcp: false, hooks: true }) // the evidence the first try read is gone
    // Written down before any of it was taken away (a quit here retries the same reach).
    expect(atFirstCodexWrite).toEqual(expect.objectContaining({ providers: ['claude', 'codex'] }))
    const second = await (await launch()).removeWorkspaceConfig()
    expect(second).toEqual({ ok: true })
    expect(ours(codex)).toEqual({ mcp: false, hooks: false })
  })

  it('no Codex entry when the Remove starts: Claude only is written down, and Codex is left alone', async () => {
    clis.now.codex = false
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    const r = record()
    for (const k of ['providers', 'shown', 'codexHomes']) delete r[k]
    writeFileSync(recordFile(), JSON.stringify({ ...r, granted: false, removeUnfinished: true }))
    const codex = join(env.home, '.codex')
    mkdirSync(codex)
    writeFileSync(join(codex, 'config.toml'), 'model = "x"\n') // the user's own
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(join(codex, 'config.toml'), 'utf8')).toBe('model = "x"\n')
  })
})

// Reviewer r2 4 (no hard links): round 4 (Reviewer r3 4) makes no .claude.json at all there; see global-config-consent.g2b-r4-357.test.ts.
