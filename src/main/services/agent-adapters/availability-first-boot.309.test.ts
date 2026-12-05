import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 307 B3 (first boot): onboarding said "Claude Code — Not found on this computer" with claude installed in
 * ~/.local/bin and on the login PATH. The app was opened from the Dock (PATH=/usr/bin:/bin); the login-env
 * capture that knows the real PATH had not come back yet, and the miss was cached for the process's lifetime.
 *
 * Driven through the REAL login-env and agent-adapters modules: a fake login shell (named zsh, so
 * refreshLoginEnvCache accepts it) answers `env -0` late with a PATH holding a fake `claude`; only electron's
 * userData path is stubbed (an empty dir: a stranger's first boot has no login-env.json).
 */

let root: string
let userData: string
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false, getName: () => 'hw-test' } }))

const saved = { PATH: process.env.PATH, SHELL: process.env.SHELL, HOME: process.env.HOME }

function executable(path: string, body: string): string {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
  chmodSync(path, 0o755)
  return path
}

/** A login shell that prints its environment after `delaySec`, the way `zsh -l -i -c 'command env -0'` would. */
function fakeLoginShell(loginPath: string, delaySec: number): string {
  return executable(join(root, 'shells', `d${delaySec}`, 'zsh'), `#!/bin/sh\nsleep ${delaySec}\nprintf 'PATH=%s\\0HOME=%s\\0' '${loginPath}' "$HOME"\n`)
}

async function fresh() {
  vi.resetModules()
  const loginEnv = await import('../login-env')
  const adapters = await import('./index')
  return { loginEnv, adapters }
}

const claudeOf = (rows: Array<{ name: string; available: boolean; binaryPath: string | null }>) => rows.find((r) => r.name === 'claude')!

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-avail-'))
  userData = join(root, 'userData')
  mkdirSync(userData)
  process.env.HOME = join(root, 'home')
  mkdirSync(process.env.HOME)
  process.env.PATH = '/usr/bin:/bin' // opened from the Dock
})

afterEach(() => {
  process.env.PATH = saved.PATH
  process.env.SHELL = saved.SHELL
  process.env.HOME = saved.HOME
  rmSync(root, { recursive: true, force: true })
})

describe('first boot: Claude Code is found while the login-env capture is still running (307 B3)', () => {
  it('waits for the in-flight capture and finds claude on the login PATH', async () => {
    const claude = executable(join(root, 'login-bin', 'claude'), '#!/bin/sh\necho claude\n')
    process.env.SHELL = fakeLoginShell(`${join(root, 'login-bin')}:/usr/bin:/bin`, 0.4)
    const { loginEnv, adapters } = await fresh()
    loginEnv.refreshLoginEnvCache() // main/index.ts fires this at boot; onboarding asks right after
    const rows = await adapters.getAvailability()
    expect(claudeOf(rows)).toMatchObject({ available: true, binaryPath: claude })
  })

  it('never caches a miss made without the login PATH: the next ask finds it once the capture lands', async () => {
    executable(join(root, 'login-bin', 'claude'), '#!/bin/sh\necho claude\n')
    process.env.SHELL = executable(join(root, 'shells', 'broken', 'zsh'), '#!/bin/sh\nexit 1\n')
    const { loginEnv, adapters } = await fresh()
    loginEnv.refreshLoginEnvCache() // this capture fails: no login PATH at all
    expect(claudeOf(await adapters.getAvailability()).available).toBe(false)
    // A later capture succeeds (the next refresh); no "Check again" (refresh) is pressed.
    process.env.SHELL = fakeLoginShell(`${join(root, 'login-bin')}:/usr/bin:/bin`, 0)
    loginEnv.refreshLoginEnvCache()
    await vi.waitFor(() => expect(loginEnv.getCachedLoginEnv()?.PATH).toContain('login-bin'), { timeout: 5_000 })
    expect(claudeOf(await adapters.getAvailability())).toMatchObject({ available: true, binaryPath: join(root, 'login-bin', 'claude') })
  })

  it('finds the native installer\'s ~/.local/bin/claude even with no login env at all', async () => {
    const claude = executable(join(process.env.HOME!, '.local', 'bin', 'claude'), '#!/bin/sh\necho claude\n')
    process.env.SHELL = '/bin/sh' // a shell the capture does not run for: nothing is ever captured
    const { loginEnv, adapters } = await fresh()
    loginEnv.refreshLoginEnvCache()
    expect(claudeOf(await adapters.getAvailability())).toMatchObject({ available: true, binaryPath: claude })
  })

  it('a non-executable ~/.local/bin/claude is not "found"', async () => {
    const path = join(process.env.HOME!, '.local', 'bin', 'claude')
    executable(path, 'not a program')
    chmodSync(path, 0o644)
    process.env.SHELL = '/bin/sh'
    const { adapters } = await fresh()
    expect(claudeOf(await adapters.getAvailability()).available).toBe(false)
  })
})
