import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 373 (founder: "we must handle codex as well"): onboarding's "Check again" after installing Codex. Codex's installers
 * (npm with a user prefix, Homebrew on a Mac that just got it) put `codex` in a folder the shell finds through a PATH line
 * the installer added to the shell's startup file. The app captured the login PATH once at boot, before that line
 * existed, and "Check again" probed with that stale PATH: Codex stayed "Not found on this computer" until a restart.
 * (Claude's native installer is also probed at ~/.local/bin directly, which is why 369 never saw this for Claude.)
 *
 * Driven through the REAL login-env and agent-adapters modules with a fake login shell (named zsh) whose answer changes
 * once the "installer" has run; only electron's userData path is stubbed.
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-avail373-'))
  userData = join(root, 'userData'); mkdirSync(userData)
  process.env.HOME = join(root, 'home'); mkdirSync(process.env.HOME)
  process.env.PATH = '/usr/bin:/bin' // opened from the Dock
})
afterEach(() => {
  process.env.PATH = saved.PATH; process.env.SHELL = saved.SHELL; process.env.HOME = saved.HOME
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('373: "Check again" finds a Codex installed after the app started', () => {
  it('re-reads the login PATH, so the installer\'s new PATH line counts without a restart', async () => {
    const npmBin = join(root, 'home', '.npm-global', 'bin')
    // The login shell reads a startup file; the "installer" appends its PATH line to it later.
    const rc = join(root, 'home', '.zshrc'); writeFileSync(rc, '')
    process.env.SHELL = executable(join(root, 'shells', 'zsh'), `#!/bin/sh\nP=/usr/bin:/bin\n. "${rc}"\nprintf 'PATH=%s\\0HOME=%s\\0' "$P" "$HOME"\n`)
    vi.resetModules()
    const loginEnv = await import('../login-env')
    const adapters = await import('./index')
    loginEnv.refreshLoginEnvCache() // boot
    await vi.waitFor(() => expect(loginEnv.getCachedLoginEnv()?.PATH).toBe('/usr/bin:/bin'), { timeout: 5_000 })
    const codexOf = (rows: Array<{ name: string; available: boolean; binaryPath: string | null }>) => rows.find((r) => r.name === 'codex')!
    expect(codexOf(await adapters.getAvailability()).available).toBe(false) // onboarding: "Not found on this computer"

    // The user installs Codex the npm way: a binary in a user prefix and a PATH line in ~/.zshrc.
    const codex = executable(join(npmBin, 'codex'), '#!/bin/sh\necho codex-cli 0.159.2\n')
    writeFileSync(rc, `P="${npmBin}:$P"\n`)

    // "Check again" (handlers.ts AGENTS_LIST_ADAPTERS with refresh): today's handler clears the cache, then probes.
    adapters.clearAvailabilityCache()
    expect(codexOf(await adapters.getAvailability({ refresh: true }))).toMatchObject({ available: true, binaryPath: codex })
  }, 20_000)
})
