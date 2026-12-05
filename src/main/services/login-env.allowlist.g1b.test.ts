import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * G1b A11 (public 1.0.6 pre-release audit): the login-shell capture holds
 * whatever the user's shell exports. With the flags as the public build ships
 * them, only PATH and launch metadata reach `<userData>/login-env.json`, and any
 * other cache (older, truncated, or with an extra field) is deleted at the first
 * read, capture or not. Programs Workspace starts get the saved PATH at once. A real login shell is
 * started on a throwaway HOME whose startup files export a synthetic sentinel.
 * The module is re-imported per test (no test-only export), so the same file
 * runs against the base for the RED proof.
 */

const { state, warn } = vi.hoisted(() => ({ state: { userData: '' }, warn: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn, error: () => {}, debug: () => {} }) }))
// The public flags, pinned: founder-build.mjs turns founderTools on in the tree before the suite, and a founder build
// keeps its full cache by design (login-env.ts savesFullEnv; Q1 r2's test covers that). This file proves the public build.
vi.mock('../../shared/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/feature-flags')>()
  return { ...actual, FEATURES: { ...actual.FEATURES, founderTools: false } }
})

const SENTINEL = `hw-g1b-sentinel-${process.pid}-${Date.now()}`
const SAVED = { SHELL: process.env.SHELL, HOME: process.env.HOME, ZDOTDIR: process.env.ZDOTDIR }
let home: string

async function loginEnv(): Promise<typeof import('./login-env')> {
  vi.resetModules()
  return import('./login-env')
}

const cacheFile = (): string => join(state.userData, 'login-env.json')
const shell = ['/bin/zsh', '/bin/bash'].find((s) => existsSync(s))

beforeEach(() => {
  warn.mockClear()
  state.userData = mkdtempSync(join(tmpdir(), 'hw-g1b-a11-ud-'))
  home = mkdtempSync(join(tmpdir(), 'hw-g1b-a11-home-'))
})
afterEach(() => {
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(state.userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe('G1b A11: the cached login environment keeps an allowlist only', () => {
  it.skipIf(process.platform === 'win32' || !shell)('a sentinel exported in shell init is not in the cache file (this run still has it in memory)', async () => {
    const line = `export HW_G1B_SENTINEL=${SENTINEL}\nexport OPENAI_API_KEY=${SENTINEL}\n`
    for (const rc of ['.zshenv', '.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile']) writeFileSync(join(home, rc), line)
    process.env.SHELL = shell!
    process.env.HOME = home
    process.env.ZDOTDIR = home
    const m = await loginEnv()

    const env = await m.recaptureLoginEnv(15_000)
    expect(env?.PATH).toBeTruthy()

    const text = readFileSync(cacheFile(), 'utf8')
    expect(text).not.toContain(SENTINEL)
    expect(text).not.toContain('OPENAI_API_KEY')
    expect(text).toContain('PATH')
    expect(statSync(cacheFile()).mode & 0o777).toBe(0o600)
    // The fast shells of THIS run still carry what the user exported: memory only.
    expect(m.getCachedLoginEnv()?.HW_G1B_SENTINEL).toBe(SENTINEL)
  }, 30_000)

  it('an older full cache is deleted on upgrade, nothing taken from it', async () => {
    writeFileSync(cacheFile(), JSON.stringify({ PATH: '/opt/homebrew/bin:/usr/bin:/bin', OPENAI_API_KEY: SENTINEL, GH_TOKEN: SENTINEL }), { mode: 0o644 })
    const m = await loginEnv()
    // Nothing full to carry into a fast shell until this run captures again.
    expect(m.getCachedLoginEnv()).toBeNull()
    expect(existsSync(cacheFile())).toBe(false)
  })

  // Round 2 (REVIEW-G1B-CODEX item 1): cleanup does not wait for, or depend on, a capture.
  it('a truncated older cache is deleted at boot even when no capture can run', async () => {
    writeFileSync(cacheFile(), `{"PATH":"/usr/bin:/bin","OPENAI_API_KEY":"${SENTINEL}","GH_TO`, { mode: 0o644 })
    process.env.SHELL = '/usr/local/bin/fish' // a shell Workspace does not capture
    ;(await loginEnv()).refreshLoginEnvCache()
    expect(existsSync(cacheFile())).toBe(false)
  })

  it('a labeled record with anything beyond the allowlist is deleted, not filtered in memory', async () => {
    for (const record of [
      { format: 'hw-login-env-allowlist-v1', env: { PATH: '/usr/bin:/bin', OPENAI_API_KEY: SENTINEL } },
      { format: 'hw-login-env-allowlist-v1', env: { PATH: '/usr/bin:/bin' }, extra: { GH_TOKEN: SENTINEL } },
      { format: 'hw-login-env-allowlist-v1', env: { PATH: '/usr/bin:/bin', LANG: 7 } },
    ]) {
      writeFileSync(cacheFile(), JSON.stringify(record), { mode: 0o600 })
      const m = await loginEnv()
      m.getCachedLoginEnv()
      expect(existsSync(cacheFile()), JSON.stringify(record)).toBe(false)
    }
  })

  it('an exact allowlist record is kept, made private, and survives the next start byte for byte', async () => {
    const text = JSON.stringify({ format: 'hw-login-env-allowlist-v1', env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'en_GB.UTF-8' } })
    writeFileSync(cacheFile(), text, { mode: 0o644 })
    const m = await loginEnv()
    expect((await m.whenLoginEnvReady(10))?.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
    expect(statSync(cacheFile()).mode & 0o777).toBe(0o600)
    const again = await loginEnv()
    expect((await again.whenLoginEnvReady(10))?.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
    expect(readFileSync(cacheFile(), 'utf8')).toBe(text)
  })

  it.skipIf(process.platform === 'win32')('a delete that fails is reported as a failure', async () => {
    writeFileSync(cacheFile(), `{"PATH":"/usr/bin","OPENAI_API_KEY":"${SENTINEL}`, { mode: 0o600 })
    chmodSync(state.userData, 0o500) // the folder refuses the unlink
    try {
      ;(await loginEnv()).getCachedLoginEnv()
    } finally {
      chmodSync(state.userData, 0o700)
    }
    expect(existsSync(cacheFile())).toBe(true)
    const said = warn.mock.calls.map((c) => String(c[0])).join('\n')
    expect(said).toMatch(/could not delete the older login-env cache/)
    expect(said).toContain(cacheFile())
    expect(said).not.toContain(SENTINEL)
  })

  // Round 2 (REVIEW-G1B-CODEX item 2): programs Workspace starts itself get the saved PATH at a cold start.
  it.skipIf(process.platform === 'win32')('a cold start finds codex on the saved login PATH only; a fast shell still has no full env', async () => {
    const bin = join(home, 'custom-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n', { mode: 0o755 })
    expect((process.env.PATH ?? '').split(':')).not.toContain(bin)
    writeFileSync(cacheFile(), JSON.stringify({ format: 'hw-login-env-allowlist-v1', env: { PATH: `${bin}:/usr/bin:/bin` } }), { mode: 0o600 })
    vi.resetModules()
    const m = await import('./login-env')
    const { runCodexLoginStatus } = await import('./codex-login')
    const r = await runCodexLoginStatus(join(home, '.codex'))
    expect(r.code).toBe(0)
    expect(r.text).toContain('Logged in using ChatGPT')
    expect(m.getCachedLoginEnv()).toBeNull()
  })
})
