import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

// G2b round 4 (357 pre-release; Kip Z.'s round-3 review, REVIEW-G2B-R3-CODEX.md, items 1, 2 and 4). The real consent
// module, installers and removers against a throwaway HOME and userData; nothing here reads or writes the developer's own
// ~/.claude, ~/.claude.json or ~/.codex. A disk is a folder under a throwaway Volumes root; unplugging it is a rename.
//  1: a Codex file that is a link into a disk that is not connected can't be reached, never absent: Remove reports it,
//     keeps the home and the unfinished mark, and never puts a regular file in the link's place.
//  2: unknown is not absent. Codex's config that can't be read leaves Codex undecided (Remove, the settling of an Allow
//     from before G2b, an adopted install): reported, kept for the next try, never "not installed".
//  4: with no hard links on the volume, the first .claude.json is not made at all: no empty or partial file, ever.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-g2b4-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-g2b4-ud-'))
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
  /** Reviewer r3 4: an exclusive create of this name succeeds, then its first write fails (EIO). */
  failWriteAfterCreate: null as string | null,
}))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const failing = new Set<number>()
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
      const flag = typeof opts === 'object' && opts ? String(opts.flag ?? '') : ''
      if (faults.failWriteAfterCreate === String(path) && flag.includes('x')) {
        real.closeSync(real.openSync(String(path), 'wx', 0o600)) // the create succeeds
        throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }) // the write does not
      }
      return real.writeFileSync(path, data, opts)
    },
    openSync: (path: Parameters<typeof real.openSync>[0], flags?: Parameters<typeof real.openSync>[1], mode?: Parameters<typeof real.openSync>[2]) => {
      if (typeof flags === 'string' && flags.includes('x')) publishing(String(path))
      const fd = real.openSync(path, flags ?? 'r', mode)
      if (faults.failWriteAfterCreate === String(path) && typeof flags === 'string' && flags.includes('x')) failing.add(fd)
      return fd
    },
    writeSync: ((fd: number, ...rest: unknown[]) => {
      if (failing.has(fd)) throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
      return (real.writeSync as (fd: number, ...a: unknown[]) => number)(fd, ...rest)
    }) as typeof real.writeSync,
    renameSync: (from: Parameters<typeof real.renameSync>[0], to: Parameters<typeof real.renameSync>[1]) => {
      publishing(String(to))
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
const claudeJson = () => join(env.home, '.claude.json')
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
  faults.failWriteAfterCreate = null
})
afterAll(async () => {
  ;(await import('./claude-capabilities'))._setClaudeVersionProbeForTests(null)
  delete process.env.CODEX_HOME
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

const codexDir = () => join(env.home, '.codex')
/** The record as an R2 build left it: no CLIs, no list, no homes. */
const asBeforeG2b = (patch: Record<string, unknown> = {}) => {
  const r = record()
  for (const k of ['providers', 'shown', 'codexHomes', 'providersAsked', 'providersDeclined']) delete r[k]
  writeFileSync(recordFile(), JSON.stringify({ ...r, ...patch }))
}
/** `path` unreadable (mode 000) while `run` runs. */
async function unreadable<T>(path: string, run: () => Promise<T>): Promise<T> {
  const mode = lstatSync(path).mode & 0o777
  chmodSync(path, 0)
  try { return await run() } finally { chmodSync(path, mode) }
}
const isLink = (path: string) => lstatSync(path).isSymbolicLink()
const temps = (dir: string) => readdirSync(dir).filter((n) => n.includes('.hw-') && n.endsWith('.tmp'))

describe('Reviewer r3 1: a Codex file that is a link into a disk that is not connected', () => {
  it('config.toml: Remove reports it, keeps the home and the unfinished mark, and the link stays a link; once the disk is back it finishes', async () => {
    const disk = join(volumes(), 'disk')
    const target = join(disk, 'dotfiles', 'codex-config.toml')
    mkdirSync(join(disk, 'dotfiles'), { recursive: true })
    writeFileSync(target, 'model = "x"\n') // the user's own, on the external disk
    mkdirSync(codexDir())
    const link = join(codexDir(), 'config.toml')
    symlinkSync(target, link)
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    expect(isLink(link)).toBe(true)
    expect(text(target)).toContain('hormesis-workspace') // written through the link
    const aside = join(env.home, 'unplugged')
    renameSync(disk, aside) // the disk is not connected
    const first = await (await launch()).removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(`${link} can't be reached`)
    expect(isLink(link)).toBe(true) // never a regular file in its place
    expect(record()).toEqual(expect.objectContaining({ granted: false, removeUnfinished: true, codexHomes: [codexDir()] }))
    renameSync(aside, disk) // connected again
    expect(text(target)).toContain('hormesis-workspace') // still to remove: the first Remove did not say it was done
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(isLink(link)).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('model = "x"\n')
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
    expect(record().removeUnfinished).toBeUndefined()
  })

  it('hooks.json: the same', async () => {
    const disk = join(volumes(), 'disk')
    const target = join(disk, 'codex-hooks.json')
    mkdirSync(disk, { recursive: true })
    writeFileSync(target, '{}\n')
    mkdirSync(codexDir())
    const link = join(codexDir(), 'hooks.json')
    symlinkSync(target, link)
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    expect(text(target)).toContain('hormesis-codex-state.cjs')
    const aside = join(env.home, 'unplugged')
    renameSync(disk, aside)
    const first = await (await launch()).removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(first.message).toContain(`${link} can't be reached`)
    expect(isLink(link)).toBe(true)
    expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true, codexHomes: [codexDir()] }))
    renameSync(aside, disk)
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(isLink(link)).toBe(true)
    expect(text(target)).not.toContain('hormesis-codex-state.cjs')
  })

  it('an Allow into a config.toml linked into a disk that is not connected fails and leaves the link as it is', async () => {
    const disk = join(volumes(), 'disk')
    mkdirSync(codexDir())
    const link = join(codexDir(), 'config.toml')
    symlinkSync(join(disk, 'codex-config.toml'), link) // the disk is not connected from the start
    const result = await allowWhatIsShown(await launch())
    expect(result.ok).toBe(false)
    expect(isLink(link)).toBe(true)
    expect(temps(codexDir())).toEqual([])
  })
})

describe('Reviewer r3 2: unknown is not absent', () => {
  it('an unfinished Remove from before G2b with config.toml unreadable: Codex is left undecided and reported; once readable, the retry finishes it', async () => {
    mkdirSync(codexDir())
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    asBeforeG2b({ granted: false, removeUnfinished: true })
    const config = join(codexDir(), 'config.toml')
    const first = await unreadable(config, async () => (await launch()).removeWorkspaceConfig())
    expect(first.ok).toBe(false)
    expect(first.message).toMatch(/Codex: .*config\.toml can't be read/)
    expect(ours(codexDir())).toEqual({ mcp: true, hooks: true }) // nothing of Codex touched
    expect(record()).toEqual(expect.objectContaining({ granted: false, removeUnfinished: true }))
    expect(record().providers).toBeUndefined() // still undecided: the retry asks again
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
  })

  it('the same with the Codex folder itself unreadable (an unreachable config is never "not installed")', async () => {
    mkdirSync(codexDir())
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    asBeforeG2b({ granted: false, removeUnfinished: true })
    const first = await unreadable(codexDir(), async () => (await launch()).removeWorkspaceConfig())
    expect(first.ok).toBe(false)
    expect(first.message).toMatch(/Codex: .*can't be reached/)
    expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true }))
    expect(record().providers).toBeUndefined()
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
  })

  it('an Allow from before G2b stays unsettled while Codex\'s config can\'t be read, and is settled with Codex once it can', async () => {
    mkdirSync(codexDir())
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    asBeforeG2b()
    await unreadable(join(codexDir(), 'config.toml'), () => launch())
    expect(record()).toEqual(expect.objectContaining({ granted: true }))
    expect(record().providers).toBeUndefined()
    expect(logs.some((l) => l.startsWith('warn') && l.includes('unsettled'))).toBe(true)
    await launch()
    expect(record().providers).toEqual(['claude', 'codex'])
  })

  it('an existing install adopted while Codex\'s config can\'t be read: Codex is left unsettled, then settled once it can be read', async () => {
    mkdirSync(codexDir())
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    rmSync(recordFile()) // a build that kept no record: the entries are there, nothing says who agreed
    await unreadable(join(codexDir(), 'config.toml'), () => launch())
    expect(record()).toEqual(expect.objectContaining({ granted: true, via: 'existing-install' }))
    expect(record().providers).toBeUndefined()
    await launch()
    expect(record().providers).toEqual(['claude', 'codex'])
  })

  it('control: a readable config with no Workspace entry is "not installed" (Claude only, the user\'s config.toml untouched)', async () => {
    clis.now.codex = false
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    asBeforeG2b({ granted: false, removeUnfinished: true })
    mkdirSync(codexDir())
    writeFileSync(join(codexDir(), 'config.toml'), 'model = "x"\n')
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(readFileSync(join(codexDir(), 'config.toml'), 'utf8')).toBe('model = "x"\n')
  })
})

describe('Reviewer r3 4: with no hard links, no empty or partial .claude.json', () => {
  it('Kip\'s probe: an exclusive create of .claude.json whose first write fails leaves nothing there', async () => {
    clis.now.codex = false
    faults.noLinks = true
    faults.failWriteAfterCreate = claudeJson()
    await allowWhatIsShown(await launch())
    expect(existsSync(claudeJson())).toBe(false)
    expect(temps(env.home)).toEqual([])
  })

  it('the name is never made without a link: the Allow says why; once Claude made its file, the entry goes in by a rename', async () => {
    clis.now.codex = false
    faults.noLinks = true
    let createdName = false
    faults.beforePublish = () => { createdName = true } // any exclusive create or rename onto the name after the failed link
    const first = await allowWhatIsShown(await launch())
    expect(first.ok).toBe(false)
    expect(first.message).toContain('no hard links')
    expect(existsSync(claudeJson())).toBe(false)
    expect(createdName).toBe(false)
    expect(temps(env.home)).toEqual([])
    writeFileSync(claudeJson(), '{"theme":"dark"}') // Claude's first start makes its own
    expect((await allowWhatIsShown(await launch())).ok).toBe(true)
    const json = JSON.parse(readFileSync(claudeJson(), 'utf8')) as { theme?: string; mcpServers?: Record<string, unknown> }
    expect(json.theme).toBe('dark')
    expect(json.mcpServers?.['hormesis-workspace']).toBeTruthy()
    expect(temps(env.home)).toEqual([])
  })
})

// G2b round 5 (Kip's round-4 review, item 2): the home a Remove could not read is remembered, and every retry asks that
// home, whatever CODEX_HOME is at the next start. The mark clears only once that home is read clean, cleaned, or gone.
describe('Reviewer r4 2: an unresolved Codex home is asked again by name after a restart in another CODEX_HOME', () => {
  /** Allow in home A, then the record as an R2 build left an unfinished Remove. */
  async function legacyUnfinishedIn(a: string): Promise<void> {
    mkdirSync(a, { recursive: true })
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    expect(ours(a)).toEqual({ mcp: true, hooks: true })
    asBeforeG2b({ granted: false, removeUnfinished: true })
  }
  /** Home B, with a config of the user's own and nothing of Workspace. */
  const userHomeB = (): { b: string; before: Buffer } => {
    const b = join(env.home, 'codex-b')
    mkdirSync(b)
    writeFileSync(join(b, 'config.toml'), 'model = "x"\n')
    return { b, before: readFileSync(join(b, 'config.toml')) }
  }

  it('Kip\'s probe: A unreadable, then a start bound to B: the retry still asks A, keeps the mark while A is unknown, and cleans A once readable', async () => {
    const a = join(env.home, 'codex-a')
    await legacyUnfinishedIn(a)
    const config = join(a, 'config.toml')
    const { b, before } = userHomeB()
    chmodSync(config, 0)
    let retryInB: Awaited<ReturnType<Consent['removeWorkspaceConfig']>>
    try {
      const first = await (await launch(a)).removeWorkspaceConfig()
      expect(first.ok).toBe(false)
      expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true }))
      retryInB = await (await launch(b)).removeWorkspaceConfig() // a restart bound to B
    } finally {
      chmodSync(config, 0o600)
    }
    expect(retryInB.ok).toBe(false)
    expect(retryInB.message).toContain(`${config} can't be read`)
    expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true }))
    expect(ours(a)).toEqual({ mcp: true, hooks: true }) // the key is still there: the mark must be too
    expect(record().codexUnresolved).toEqual([a])
    expect(record().providers).toBeUndefined()
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
    // A readable again, the start still bound to B.
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
    expect(record().removeUnfinished).toBeUndefined()
    expect(record().codexUnresolved).toBeUndefined()
  })

  it('A on a disk that is not connected is unreachable, never gone: the mark stays across a start in B until A is back and cleaned', async () => {
    const disk = join(volumes(), 'disk')
    const a = join(disk, '.codex')
    await legacyUnfinishedIn(a)
    const aside = join(env.home, 'unplugged')
    renameSync(disk, aside) // the disk is not connected
    const first = await (await launch(a)).removeWorkspaceConfig()
    expect(first.ok).toBe(false)
    expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true }))
    const { b, before } = userHomeB()
    const retry = await (await launch(b)).removeWorkspaceConfig()
    expect(retry.ok).toBe(false)
    expect(retry.message).toContain(`${join(a, 'config.toml')} can't be reached`)
    expect(record()).toEqual(expect.objectContaining({ removeUnfinished: true, codexUnresolved: [a] }))
    renameSync(aside, disk) // connected again
    expect(ours(a)).toEqual({ mcp: true, hooks: true })
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
  })

  it('A deleted by the user since (gone, nothing of Workspace left): the retry from B finishes, and A is not made again', async () => {
    const a = join(env.home, 'codex-a')
    await legacyUnfinishedIn(a)
    const first = await unreadable(join(a, 'config.toml'), async () => (await launch(a)).removeWorkspaceConfig())
    expect(first.ok).toBe(false)
    rmSync(a, { recursive: true })
    const { b, before } = userHomeB()
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(existsSync(a)).toBe(false)
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
    expect(record().removeUnfinished).toBeUndefined()
  })

  it('an unfinished mark with no home on it (round 4\'s) keeps today\'s rule: the home in use is asked', async () => {
    await legacyUnfinishedIn(codexDir())
    const first = await unreadable(join(codexDir(), 'config.toml'), async () => (await launch()).removeWorkspaceConfig())
    expect(first.ok).toBe(false)
    const r = record()
    delete r.codexUnresolved // as round 4 wrote it
    writeFileSync(recordFile(), JSON.stringify(r))
    expect(await (await launch()).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
  })
})
