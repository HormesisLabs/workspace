import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Q1 round 2 (REVIEW-Q1-C2-CODEX.md item 2): a founder build keeps the whole login-shell capture on disk, and founder
 * 356 wrote `<userData>/login-env.json` at the umask's mode (0644), with whatever the shell exported in it. On the
 * first read the file is made owner-only, whatever its format and whether or not a capture follows (an unsupported
 * shell returns before capturing; a failed capture keeps the old file). The founder's cache itself is kept.
 */

const { state, warn } = vi.hoisted(() => ({ state: { userData: '' }, warn: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn, error: () => {}, debug: () => {} }) }))
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})

const SYNTHETIC = `hw-q1-synthetic-${process.pid}`
const FULL = JSON.stringify({ PATH: '/usr/bin:/bin', OPENAI_API_KEY: SYNTHETIC, HOME: '/Users/someone' })
const SAVED_SHELL = process.env.SHELL

async function loginEnv(): Promise<typeof import('./login-env')> {
  vi.resetModules()
  return import('./login-env')
}
const cacheFile = (): string => join(state.userData, 'login-env.json')
const mode = (f: string): number => statSync(f).mode & 0o777

beforeEach(() => {
  warn.mockClear()
  state.userData = mkdtempSync(join(tmpdir(), 'hw-q1-login-env-'))
})
afterEach(() => {
  if (SAVED_SHELL === undefined) delete process.env.SHELL
  else process.env.SHELL = SAVED_SHELL
  rmSync(state.userData, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('Q1: a founder build makes an existing full login-env cache owner-only on first load', () => {
  it('a 0644 full cache with a skipped capture (unsupported shell) is 0600 afterwards, its bytes and values kept', async () => {
    writeFileSync(cacheFile(), FULL)
    chmodSync(cacheFile(), 0o644)
    process.env.SHELL = '/usr/local/bin/fish'
    const m = await loginEnv()

    m.refreshLoginEnvCache()

    expect(mode(cacheFile())).toBe(0o600)
    expect(readFileSync(cacheFile(), 'utf8')).toBe(FULL)
    expect(m.getCachedLoginEnv()?.OPENAI_API_KEY).toBe(SYNTHETIC)
  })

  it('the first read through getCachedLoginEnv (no refresh) tightens it too', async () => {
    writeFileSync(cacheFile(), FULL)
    chmodSync(cacheFile(), 0o644)
    const m = await loginEnv()

    expect(m.getCachedLoginEnv()?.PATH).toBe('/usr/bin:/bin')
    expect(mode(cacheFile())).toBe(0o600)
  })

  it('a cache it cannot parse is made owner-only as well, and is not read for values', async () => {
    writeFileSync(cacheFile(), `{"PATH":"/usr/bin","OPENAI_API_KEY":"${SYNTHETIC}"`)
    chmodSync(cacheFile(), 0o644)
    const m = await loginEnv()

    expect(m.getCachedLoginEnv()).toBeNull()
    expect(mode(cacheFile())).toBe(0o600)
  })

  it('a stricter mode is kept (0400 stays 0400)', async () => {
    writeFileSync(cacheFile(), FULL)
    chmodSync(cacheFile(), 0o400)
    const m = await loginEnv()

    m.getCachedLoginEnv()
    expect(mode(cacheFile())).toBe(0o400)
  })
})
