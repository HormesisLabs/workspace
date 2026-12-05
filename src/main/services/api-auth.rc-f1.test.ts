import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, linkSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../test-support/temp-dirs'

// RC F1 (REVIEW-RC-106-R2-CODEX #1): the API key on upgrade. A 1.0.5 install left `userData/api-key` at whatever mode it
// had; 1.0.6 keeps the same userData. A valid key is made owner-only on its first read, before anyone is handed it, and
// keeps its value. A replacement key goes to disk through a fresh 0600 file, never into the file that is there.
// A throwaway userData only; umask 022 as a user's login has it.

const env = vi.hoisted(() => ({ userData: '', denyChmod: new Set<string>(), windows: false }))
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }))
/** RC F1 r2: a file whose mode this user can't change (another owner, a read-only mount): chmod refused, as the OS does. */
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const mocked = {
    ...real,
    chmodSync: (...args: Parameters<typeof real.chmodSync>) => {
      if (env.denyChmod.has(String(args[0]))) throw Object.assign(new Error(`EPERM: operation not permitted, chmod '${args[0]}'`), { code: 'EPERM' })
      if (env.windows) return // F1 r3: Windows' chmod sets only the read-only attribute; a writable file still stats 0666
      return real.chmodSync(...args)
    },
  }
  return { ...mocked, default: mocked }
})

const keyFile = () => join(env.userData, 'api-key')
const mode = (p: string): number => statSync(p).mode & 0o777
const previousUmask = process.umask(0o022)

async function load(): Promise<typeof import('./api-auth')> {
  vi.resetModules() // a fresh start: no key cached from an earlier test
  return import('./api-auth')
}
async function getApiKey(): Promise<string> {
  return (await load()).getApiKey()
}

beforeEach(() => {
  env.denyChmod.clear()
  env.windows = false
  env.userData = trackTempDir(realpathSync(mkdtempSync(join(tmpdir(), 'hw-rc-f1-key-'))))
})
afterAll(() => {
  process.umask(previousUmask)
})

describe('RC F1: the Workspace API key file is owner-only', () => {
  it('a valid key an earlier version left at 0644 is 0600 on its first read, with the same value', async () => {
    const key = 'a1'.repeat(32) // synthetic, 64 characters
    writeFileSync(keyFile(), key)
    chmodSync(keyFile(), 0o644)
    expect(await getApiKey()).toBe(key)
    expect(mode(keyFile())).toBe(0o600)
    expect(readFileSync(keyFile(), 'utf8')).toBe(key)
  })

  it('a stricter mode an earlier version left (0400) stays', async () => {
    const key = 'b2'.repeat(32)
    writeFileSync(keyFile(), key)
    chmodSync(keyFile(), 0o400)
    expect(await getApiKey()).toBe(key)
    expect(mode(keyFile())).toBe(0o400)
  })

  it('a short key: a new key in a fresh 0600 file; the file that was there is never written into', async () => {
    writeFileSync(keyFile(), 'short')
    chmodSync(keyFile(), 0o644)
    const before = statSync(keyFile()).ino
    linkSync(keyFile(), join(env.userData, 'other-link')) // another name for the old file, readable by others
    const key = await getApiKey()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(readFileSync(keyFile(), 'utf8')).toBe(key)
    expect(mode(keyFile())).toBe(0o600)
    expect(statSync(keyFile()).ino).not.toBe(before)
    expect(readFileSync(join(env.userData, 'other-link'), 'utf8')).toBe('short') // the new key never landed in it
  })

  it('an unreadable key: a new key in a fresh 0600 file', async () => {
    writeFileSync(keyFile(), 'c3'.repeat(32))
    chmodSync(keyFile(), 0o000)
    const key = await getApiKey()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(mode(keyFile())).toBe(0o600)
    expect(readFileSync(keyFile(), 'utf8')).toBe(key)
  })

  it('r2: a valid key whose file can\'t be made private, with another link to it, is never accepted: a new key in a fresh 0600 file', async () => {
    const old = 'e5'.repeat(32)
    writeFileSync(keyFile(), old)
    chmodSync(keyFile(), 0o644)
    linkSync(keyFile(), join(env.userData, 'other-link')) // still readable by others through this name, whatever replaces api-key
    env.denyChmod.add(keyFile())
    const auth = await load()
    const key = auth.getApiKey()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toBe(old)
    expect(readFileSync(keyFile(), 'utf8')).toBe(key)
    expect(mode(keyFile())).toBe(0o600)
    expect(auth.isAuthorized(`Bearer ${old}`)).toBe(false) // the value others could read opens nothing
    expect(auth.isAuthorized(`Bearer ${key}`)).toBe(true)
  })

  it('r3: on Windows a key whose file stats 0666 (its ACL is what keeps it private) stays the same across two launches', async () => {
    const key = 'f6'.repeat(32)
    writeFileSync(keyFile(), key)
    chmodSync(keyFile(), 0o666) // what Node's stat reports for any writable file on Windows
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    env.windows = true
    try {
      expect(await getApiKey()).toBe(key) // first launch
      expect(await getApiKey()).toBe(key) // second launch: a running MCP client's key still works
      expect(readFileSync(keyFile(), 'utf8')).toBe(key)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('no key yet: a new key in a 0600 file', async () => {
    const key = await getApiKey()
    expect(mode(keyFile())).toBe(0o600)
    expect(readFileSync(keyFile(), 'utf8')).toBe(key)
  })
})
