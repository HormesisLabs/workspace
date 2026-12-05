import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

// RC 1.0.6 fix F2 (357; Kip Z.'s RC interaction review r2, REVIEW-RC-106-R2-CODEX.md, items 3, 4 and 5). The real
// consent module, installers and removers against a throwaway HOME and userData; nothing here reads or writes the
// developer's own ~/.claude, ~/.claude.json or ~/.codex.
//  3: a boot or repair refresh that waited (a backup, a presence check, a version probe) while Remove ran writes nothing
//     of Workspace's back: consent is asked again in the step that writes.
//  4: Allow keeps an unfinished cleanup's marks; the next Remove settles them before it reports success.
//  5: Remove's copy of a file it takes folder trust from is waited for: a copy that fails stops it before any change.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-f2-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-f2-ud-'))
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
    readFile: (async (path: Parameters<typeof real.readFile>[0], ...rest: unknown[]) => {
      if (pause.readOf?.(String(path))) {
        pause.readOf = null
        pause.reached?.()
        await pause.hold
      }
      return (real.readFile as (p: unknown, ...a: unknown[]) => Promise<unknown>)(path, ...rest)
    }) as typeof real.readFile,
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
  return {
    getAvailability: async () => list(),
    probeAvailability: async () => {
      if (pause.probe) {
        pause.probe = false
        pause.reached?.()
        await pause.hold
      }
      return list()
    },
  }
})

/** Ways to stop a refresh where it waits, as a slow disk or a slow CLI would. */
const pause = vi.hoisted(() => ({
  /** `backupConfigFile` of a path this accepts waits for `hold` (once). */
  backupOf: null as null | ((path: string) => boolean),
  /** The next `probeAvailability` waits for `hold` (once). */
  probe: false,
  /** An async read (`fs/promises` readFile) of a path this accepts waits for `hold` (once). */
  readOf: null as null | ((path: string) => boolean),
  hold: null as null | Promise<void>,
  reached: null as null | (() => void),
}))
vi.mock('./config-backup', async (orig) => {
  const real = await orig<typeof import('./config-backup')>()
  return {
    ...real,
    backupConfigFile: async (path: string) => {
      if (pause.backupOf?.(path)) {
        pause.backupOf = null
        pause.reached?.()
        await pause.hold
      }
      return real.backupConfigFile(path)
    },
  }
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
  pause.backupOf = null
  pause.probe = false
  pause.readOf = null
})
afterAll(async () => {
  ;(await import('./claude-capabilities'))._setClaudeVersionProbeForTests(null)
  delete process.env.CODEX_HOME
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
})

const codexDir = () => join(env.home, '.codex')
/** A stop for one refresh: `reached` settles when it is waiting, `release` lets it go on. */
function stopHere(): { reached: Promise<void>; release: () => void } {
  let release!: () => void
  pause.hold = new Promise<void>((r) => { release = r })
  const reached = new Promise<void>((r) => { pause.reached = r })
  return { reached, release }
}
/** The user's own Claude and Codex settings before the first Allow, so the folders stay through Remove's restore. */
function userConfigs(): void {
  mkdirSync(codexDir(), { recursive: true })
  writeFileSync(join(codexDir(), 'config.toml'), 'model = "x"\n')
  writeFileSync(join(codexDir(), 'hooks.json'), '{\n  "hooks": {}\n}\n')
  mkdirSync(join(env.home, '.claude'), { recursive: true })
  writeFileSync(join(env.home, '.claude', 'settings.json'), '{\n  "theme": "dark"\n}\n')
}

describe('Kip RC r2 3: a refresh that waited while Remove ran writes nothing of Workspace back', () => {
  it('Kip\'s probe: Codex\'s hooks.json, the refresh paused at its backup; revoked and cleaned meanwhile; resumed, no hook comes back', async () => {
    userConfigs()
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    const hooks = join(codexDir(), 'hooks.json')
    expect(ours(codexDir()).hooks).toBe(true)
    writeFileSync(hooks, '{\n  "hooks": {}\n}\n') // the hook taken out by hand: a boot refresh puts it back
    pause.backupOf = (path) => path === hooks
    const stop = stopHere()
    const { installIntoCodex } = await import('./codex-config')
    const refresh = installIntoCodex({ onlyInstallIfMissing: true })
    await stop.reached
    expect((await consent.removeWorkspaceConfig()).ok).toBe(true)
    expect(record().granted).toBe(false)
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
    stop.release()
    const report = await refresh
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
    expect(report.hooks?.status).toBe('error')
  })

  it('Codex\'s skill: the refresh paused at its presence check; Remove meanwhile; resumed, no skill is written', async () => {
    userConfigs()
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    const skill = join(env.home, '.agents', 'skills', 'hormesis-workspace', 'SKILL.md')
    expect(existsSync(skill)).toBe(true)
    rmSync(dirname(skill), { recursive: true }) // deleted by hand: a boot refresh writes it again
    rmSync(codexDir(), { recursive: true }) // and ~/.codex: Codex is found by the lookup (the presence check awaits it)
    pause.probe = true
    const stop = stopHere()
    const { installIntoCodex } = await import('./codex-config')
    const refresh = installIntoCodex({ onlyInstallIfMissing: true })
    await stop.reached
    expect((await consent.removeWorkspaceConfig()).ok).toBe(true)
    stop.release()
    await refresh
    expect(existsSync(skill)).toBe(false)
    expect(ours(codexDir())).toEqual({ mcp: false, hooks: false })
  })

  it('Claude\'s settings.json: the refresh paused at its version probe; Remove meanwhile; resumed, no hook is written', async () => {
    userConfigs()
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    const settings = join(env.home, '.claude', 'settings.json')
    expect(text(settings)).toContain('hook-toast.js')
    writeFileSync(settings, '{\n  "theme": "dark"\n}\n') // the hooks taken out by hand: a boot refresh puts them back
    const stop = stopHere()
    let once = true
    ;(await import('./claude-capabilities'))._setClaudeVersionProbeForTests(async () => {
      if (once) {
        once = false
        pause.reached?.()
        await pause.hold
      }
      return null
    })
    const { installIntoClaude } = await import('./claude-config')
    const refresh = installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    await stop.reached
    expect((await consent.removeWorkspaceConfig()).ok).toBe(true)
    stop.release()
    const report = await refresh
    expect(text(settings)).not.toContain('hook-toast.js')
    expect(JSON.parse(text(settings))).toEqual({ theme: 'dark' })
    expect(report.hooks?.status).toBe('error')
  })

  it('Isaac RC F2 r1: a profile\'s status-line enable paused after its check; Remove meanwhile; resumed, the user\'s own command stays', async () => {
    userConfigs()
    const profile = join(env.home, '.claude-accounts', 'acct_f2')
    mkdirSync(profile, { recursive: true })
    const settings = join(profile, 'settings.json')
    const own = { statusLine: { type: 'command', command: 'personal-command' } }
    writeFileSync(settings, JSON.stringify(own, null, 2))
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    // Provisioning records the folder before its first write, so Remove visits it (its status line: not there yet).
    ;(await import('./claude-destinations')).recordClaudeDestination({ mcpJson: join(profile, '.claude.json'), settings, stateKey: 'acct_f2' })
    pause.readOf = (path) => path === settings
    const stop = stopHere()
    const { enableStatusLine, STATUSLINE_MARKER } = await import('./claude-statusline')
    const enable = enableStatusLine({ settingsPath: settings, statePath: join(env.userData, 'statusline-acct_f2.json') }, `'${process.execPath}' '/ud/${STATUSLINE_MARKER}-acct_f2.js'`)
    await stop.reached
    expect((await consent.removeWorkspaceConfig()).ok).toBe(true)
    expect(record().granted).toBe(false)
    stop.release()
    await enable.catch(() => undefined)
    expect(JSON.parse(text(settings))).toEqual(own)
  })

  it('control: with the Allow still on record, the same paused refresh writes what it waited to write', async () => {
    userConfigs()
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    const hooks = join(codexDir(), 'hooks.json')
    writeFileSync(hooks, '{\n  "hooks": {}\n}\n')
    pause.backupOf = (path) => path === hooks
    const stop = stopHere()
    const { installIntoCodex } = await import('./codex-config')
    const refresh = installIntoCodex({ onlyInstallIfMissing: true })
    await stop.reached
    stop.release()
    await refresh
    expect(ours(codexDir()).hooks).toBe(true)
  })
})

describe('Kip RC r2 4: Allow keeps an unfinished cleanup; the next Remove settles it before it reports success', () => {
  /** Allow in home A, then the record as an R2 build left an unfinished Remove. */
  async function legacyUnfinishedIn(a: string): Promise<void> {
    mkdirSync(a, { recursive: true })
    expect((await allowWhatIsShown(await launch(a))).ok).toBe(true)
    expect(ours(a)).toEqual({ mcp: true, hooks: true })
    const r = record()
    for (const k of ['providers', 'shown', 'codexHomes', 'providersAsked', 'providersDeclined']) delete r[k]
    writeFileSync(recordFile(), JSON.stringify({ ...r, granted: false, removeUnfinished: true }))
  }

  it('Kip\'s sequence: A unreadable, restart in B, Allow there, Remove: not success while A is unknown; A\'s key goes once A can be read', async () => {
    const a = join(env.home, 'codex-a')
    await legacyUnfinishedIn(a)
    const config = join(a, 'config.toml')
    const b = join(env.home, 'codex-b')
    mkdirSync(b)
    writeFileSync(join(b, 'config.toml'), 'model = "x"\n')
    const before = readFileSync(join(b, 'config.toml'))
    chmodSync(config, 0)
    let second: Awaited<ReturnType<Consent['removeWorkspaceConfig']>>
    try {
      expect((await (await launch(a)).removeWorkspaceConfig()).ok).toBe(false)
      expect(record().codexUnresolved).toEqual([a])
      const inB = await launch(b) // a restart bound to B
      expect((await allowWhatIsShown(inB)).ok).toBe(true)
      expect(ours(b)).toEqual({ mcp: true, hooks: true })
      second = await inB.removeWorkspaceConfig()
    } finally {
      chmodSync(config, 0o600)
    }
    expect(second.ok).toBe(false)
    expect(second.message).toContain(`${config} can't be read`)
    expect(record()).toEqual(expect.objectContaining({ granted: false, removeUnfinished: true, codexUnresolved: [a] }))
    expect(ours(a)).toEqual({ mcp: true, hooks: true }) // A's key is still there, and so is its mark
    expect(ours(b)).toEqual({ mcp: false, hooks: false }) // B, which could be read, is done
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
    // A can be read again; the start is still bound to B.
    expect(await (await launch(b)).removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(readFileSync(join(b, 'config.toml')).equals(before)).toBe(true)
    expect(record().removeUnfinished).toBeUndefined()
    expect(record().codexUnresolved).toBeUndefined()
  })

  it('the mark stays through the Allow itself, and A readable at the next Remove is cleaned by it', async () => {
    const a = join(env.home, 'codex-a')
    await legacyUnfinishedIn(a)
    const config = join(a, 'config.toml')
    const b = join(env.home, 'codex-b')
    mkdirSync(b)
    chmodSync(config, 0)
    try {
      expect((await (await launch(a)).removeWorkspaceConfig()).ok).toBe(false)
    } finally {
      chmodSync(config, 0o600)
    }
    const inB = await launch(b)
    expect((await allowWhatIsShown(inB)).ok).toBe(true)
    expect(record()).toEqual(expect.objectContaining({ granted: true, codexUnresolved: [a] }))
    expect(await inB.removeWorkspaceConfig()).toEqual({ ok: true })
    expect(ours(a)).toEqual({ mcp: false, hooks: false })
    expect(ours(b)).toEqual({ mcp: false, hooks: false })
    expect(record().codexUnresolved).toBeUndefined()
  })
})

describe('Kip RC r2 5 (the caller): Remove waits for its copy of a file before it takes folder trust from it', () => {
  it('the copy fails: reported, and the trust and its ledger row stay for the next Remove', async () => {
    userConfigs()
    const consent = await launch()
    expect((await allowWhatIsShown(consent)).ok).toBe(true)
    const config = join(codexDir(), 'config.toml')
    const project = join(env.home, 'Work', 'P')
    writeFileSync(config, `${text(config)}\n[projects."${project}"]\ntrust_level = "trusted"\n`)
    const ledger = join(env.userData, 'folder-trust-writes.jsonl')
    writeFileSync(ledger, `${JSON.stringify({ file: config, folder: project, provider: 'codex' })}\n`)
    const trust = await import('./accounts/folder-trust')
    trust.installFolderTrustSources({
      projectRoots: () => [], projectRootOf: () => null, humanProjectsFile: () => join(env.userData, 'human-projects.jsonl'),
      claudeConfigFiles: () => [], codexConfigFile: () => config, ledgerFile: () => ledger, madeFolder: () => null, consented: () => true,
    })
    writeFileSync(join(env.userData, 'global-config-removed'), '') // a file where the copies' folder goes: every copy fails
    const removed = await consent.removeWorkspaceConfig()
    trust.installFolderTrustSources(null)
    expect(removed.ok).toBe(false)
    expect(text(config)).toContain('trust_level = "trusted"')
    expect(text(ledger)).toContain(project)
  })
})
