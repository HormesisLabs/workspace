/**
 * 413 (alpha audit C-4): the Welcome wizard says Claude is "Found at ~/.local/bin/claude" and the first pane says it
 * "isn't installed". The availability resolver falls back to the native installer's location when the login PATH has
 * no `claude`; the pane types a bare `claude` into a shell whose PATH has no such directory.
 *
 * The real resolver (`getAvailability`), the real pane spawn (`ptyManager.create`, node-pty replaced by a recorder), and
 * then a REAL shell started with exactly the command, arguments and environment the pane would get, in a temp HOME.
 * macOS/Linux only (Windows has its own bin-dir rule in cleanChildEnv).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const f = vi.hoisted(() => ({
  login: null as Record<string, string> | null,
  spawns: [] as Array<{ cmd: string; args: string[]; env: Record<string, string> }>,
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: (cmd: string, args: string[], opts: { env: Record<string, string> }) => {
    f.spawns.push({ cmd, args, env: { ...opts.env } })
    return { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
  },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null), findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false), agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
// The login shell's captured environment (login-env.ts keeps it in the app's userData): what the rig's login shell gave.
vi.mock('./login-env', () => ({
  getCachedLoginEnv: () => f.login,
  whenLoginEnvReady: async () => f.login,
  recaptureLoginEnv: async () => f.login,
  refreshLoginEnvCache: () => {},
}))

const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const posix = process.platform !== 'win32'
const saved = { HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL, ZDOTDIR: process.env.ZDOTDIR }
let home = ''
const ids: string[] = []

/** An executable that says which one it is. */
const install = (path: string, says: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\necho ${says}\n`)
  chmodSync(path, 0o755)
}
const load = async () => ({ adapters: await import('./agent-adapters'), pty: (await import('./pty-manager')).ptyManager })
/** Open a pane and ask a real shell, started exactly as that pane's would be, where `binary` is. '' = not found. */
const paneFinds = (pty: Awaited<ReturnType<typeof load>>['pty'], binary: string, opts: { fastShell?: boolean; shell?: string } = {}): { where: string; path: string; args: string[] } => {
  f.spawns.length = 0
  ids.push(pty.create({ cwd: home, kind: 'shell', ...opts } as Parameters<typeof pty.create>[0]))
  const { cmd, args, env } = f.spawns[0]
  let where = ''
  try { where = execFileSync(cmd, [...args, '-c', `command -v ${binary}`], { env, cwd: home, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { /* not found */ }
  return { where, path: env.PATH, args }
}

beforeEach(() => {
  vi.resetModules()
  home = realpathSync(mkdtempSync(join(tmpdir(), 'hw 413 '))) // a space in HOME, on purpose
  process.env.HOME = home; process.env.PATH = SYSTEM_PATH; process.env.SHELL = '/bin/zsh'; delete process.env.ZDOTDIR
  f.login = { HOME: home, PATH: SYSTEM_PATH, SHELL: '/bin/zsh' }; f.spawns.length = 0
})
afterEach(async () => {
  const { ptyManager } = await import('./pty-manager')
  for (const id of ids.splice(0)) ptyManager.kill(id)
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  rmSync(home, { recursive: true, force: true })
})

describe.runIf(posix && existsSync('/bin/zsh'))('413: a CLI the wizard says is "Found" is found by the pane\'s shell too', () => {
  it('the audit\'s rig: claude only at ~/.local/bin, off the login PATH → the wizard finds it AND the pane\'s login shell does', async () => {
    install(join(home, '.local', 'bin', 'claude'), 'native')
    const { adapters, pty } = await load()
    const claude = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!
    expect(claude).toMatchObject({ available: true, binaryPath: join(home, '.local', 'bin', 'claude') })
    const pane = paneFinds(pty, 'claude')
    expect(pane.args).toEqual(['-l'])
    expect(pane.where, 'the wizard said Found; the pane\'s shell must find the same file').toBe(claude.binaryPath)
  })

  it('the same for a background (fast) shell, which carries the captured login environment and reads no profile', async () => {
    install(join(home, '.local', 'bin', 'claude'), 'native')
    const { adapters, pty } = await load()
    const claude = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!
    const pane = paneFinds(pty, 'claude', { fastShell: true })
    expect(pane.args).toEqual(['-f'])
    expect(pane.where).toBe(claude.binaryPath)
  })

  it.runIf(existsSync('/bin/bash'))('and for a bash pane', async () => {
    install(join(home, '.local', 'bin', 'claude'), 'native')
    const { adapters, pty } = await load()
    const claude = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!
    expect(paneFinds(pty, 'claude', { shell: '/bin/bash' }).where).toBe(claude.binaryPath)
  })

  it('before the login environment was captured (first boot): the pane still finds what the wizard finds', async () => {
    install(join(home, '.local', 'bin', 'claude'), 'native')
    f.login = null
    const { adapters, pty } = await load()
    const claude = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!
    expect(claude.available).toBe(true)
    expect(paneFinds(pty, 'claude').where).toBe(claude.binaryPath)
  })

  it('pinned: claude ON the login PATH → the pane\'s environment is untouched and the PATH one runs, even with a second copy at ~/.local/bin', async () => {
    install(join(home, 'bin', 'claude'), 'on-path')
    install(join(home, '.local', 'bin', 'claude'), 'native')
    writeFileSync(join(home, '.zprofile'), 'export PATH="$HOME/bin:$PATH"\n')
    f.login = { HOME: home, PATH: `${join(home, 'bin')}:${SYSTEM_PATH}`, SHELL: '/bin/zsh' }
    const { adapters, pty } = await load()
    const claude = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!
    expect(claude.binaryPath).toBe(join(home, 'bin', 'claude'))
    const pane = paneFinds(pty, 'claude')
    expect(pane.path, 'PATH handed to the pane is the app\'s own, byte for byte').toBe(SYSTEM_PATH)
    expect(pane.where).toBe(join(home, 'bin', 'claude'))
    const fast = paneFinds(pty, 'claude', { fastShell: true })
    expect(fast.path).toBe(`${join(home, 'bin')}:${SYSTEM_PATH}`)
    expect(fast.where).toBe(join(home, 'bin', 'claude'))
  })

  it('pinned: nothing installed anywhere → "Not found" and the pane\'s environment is untouched', async () => {
    const { adapters, pty } = await load()
    const all = await adapters.getAvailability({ refresh: true })
    expect(all.find((a) => a.name === 'claude')!.available).toBe(false)
    const pane = paneFinds(pty, 'claude')
    expect(pane.path).toBe(SYSTEM_PATH)
    expect(pane.where).toBe('')
  })

  it('a file at ~/.local/bin/claude that cannot be run is not "Found", and the pane gets nothing added', async () => {
    install(join(home, '.local', 'bin', 'claude'), 'native')
    chmodSync(join(home, '.local', 'bin', 'claude'), 0o644)
    const { adapters, pty } = await load()
    expect((await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'claude')!.available).toBe(false)
    expect(paneFinds(pty, 'claude').path).toBe(SYSTEM_PATH)
  })

  it('Codex has no install-location fallback: found only on the login PATH, where the pane\'s shell finds it too; off it, both say no', async () => {
    install(join(home, '.local', 'bin', 'codex'), 'stray') // not a location the resolver knows
    let { adapters, pty } = await load()
    expect((await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'codex')!.available).toBe(false)
    expect(paneFinds(pty, 'codex').where).toBe('')
    // installed where its installer's PATH line points (the user's profile)
    install(join(home, 'npm', 'bin', 'codex'), 'npm')
    writeFileSync(join(home, '.zprofile'), 'export PATH="$HOME/npm/bin:$PATH"\n')
    f.login = { HOME: home, PATH: `${join(home, 'npm', 'bin')}:${SYSTEM_PATH}`, SHELL: '/bin/zsh' }
    vi.resetModules()
    ;({ adapters, pty } = await load())
    const codex = (await adapters.getAvailability({ refresh: true })).find((a) => a.name === 'codex')!
    expect(codex).toMatchObject({ available: true, binaryPath: join(home, 'npm', 'bin', 'codex') })
    expect(paneFinds(pty, 'codex').where).toBe(codex.binaryPath)
    expect(paneFinds(pty, 'codex', { fastShell: true }).where).toBe(codex.binaryPath)
  })
})
