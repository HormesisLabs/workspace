/**
 * G2b round 2 (357, Codex review item 4): the real lookup behind Settings' "Connected" and behind "Codex has turned up".
 * `getAvailability` keeps its first answer for the life of the process; `probeAvailability` looks again every time, with
 * a real `which` against a scratch PATH, in a temp HOME. A lookup that fails is unknown (null), never "installed"; only
 * `which` saying "not found" with the login PATH is a "no". macOS/Linux only (`where` on Windows has its own exit codes).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const f = vi.hoisted(() => ({ login: null as Record<string, string> | null }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => tmpdir() } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../login-env', () => ({
  getCachedLoginEnv: () => f.login,
  whenLoginEnvReady: async () => f.login,
  recaptureLoginEnv: async () => f.login,
  refreshLoginEnvCache: () => {},
}))

const posix = process.platform !== 'win32'
const root = mkdtempSync(join(tmpdir(), 'hw-g2b2-probe-'))
const bin = join(root, 'bin')
const savedHome = process.env.HOME
process.env.HOME = join(root, 'home') // installedAt's fallback (~/.local/bin) finds nothing here
const install = (name: string) => {
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, name), 0o755)
}
const load = () => import('./index')
const answer = (list: Array<{ name: string; available: boolean | null }>, name: string) => list.find((a) => a.name === name)?.available

beforeEach(async () => {
  rmSync(bin, { recursive: true, force: true })
  f.login = { PATH: `${bin}:/usr/bin:/bin` }
  ;(await load()).clearAvailabilityCache()
})
afterAll(() => {
  process.env.HOME = savedHome
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!posix)('probeAvailability: a fresh lookup, and unknown when it cannot tell', () => {
  it('a Codex installed after the first look: the cache still says no, the fresh lookup says yes', async () => {
    const { getAvailability, probeAvailability } = await load()
    expect(answer(await getAvailability(), 'codex')).toBe(false)
    expect(answer(await probeAvailability(['codex']), 'codex')).toBe(false) // `which` said "not found", with the login PATH
    install('codex')
    expect(answer(await getAvailability(), 'codex')).toBe(false) // the process cache: its first answer
    const fresh = await probeAvailability(['codex'])
    expect(answer(fresh, 'codex')).toBe(true)
    expect(fresh.find((a) => a.name === 'codex')?.binaryPath).toBe(join(bin, 'codex'))
  })

  it('`which` itself cannot run: unknown, never installed and never "not installed"', async () => {
    install('codex')
    f.login = { PATH: join(root, 'nowhere') } // `which` is looked up on this PATH too: it is not there
    const { probeAvailability } = await load()
    const found = await probeAvailability(['claude', 'codex'])
    expect(answer(found, 'claude')).toBeNull()
    expect(answer(found, 'codex')).toBeNull()
  })

  it('a miss without the login PATH (first boot, not captured yet) is unknown', async () => {
    f.login = null
    const appPath = process.env.PATH
    process.env.PATH = '/usr/bin:/bin' // an app opened from the Dock: no Codex here, whatever this machine has
    try {
      const { probeAvailability } = await load()
      expect(answer(await probeAvailability(['codex']), 'codex')).toBeNull()
    } finally {
      process.env.PATH = appPath
    }
  })

  it('`names` limits the lookup to those CLIs', async () => {
    const { probeAvailability } = await load()
    expect((await probeAvailability(['codex'])).map((a) => a.name)).toEqual(['codex'])
  })
})
