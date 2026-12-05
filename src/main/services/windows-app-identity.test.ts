import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Windows toast identity. The value under test is that a boot registers the
 * AUMID with the shell — without it Windows falls back to Electron's default
 * identity and every notification reads "Electron".
 */

/** Calls made through execFile, as [file, args]. */
let execCalls: Array<[string, string[]]> = []
/** stdout that `reg query` should return; null → simulate "key not found". */
let regQueryStdout: string | null = null

vi.mock('child_process', () => {
  const execFile = (
    file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, stdout: string) => void,
  ) => {
    execCalls.push([file, args])
    if (args[0] === 'query') {
      if (regQueryStdout === null) {
        cb(new Error('ERROR: The system was unable to find the specified registry key'), '')
      } else {
        cb(null, regQueryStdout)
      }
      return
    }
    cb(null, '')
  }
  return { execFile, default: { execFile } }
})

// 8 arbitrary bytes stand in for the resized PNG — the resize itself is
// Electron's, so the test only pins that we write *something* and reuse it.
const FAKE_PNG = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: () => ({
      isEmpty: () => false,
      resize: () => ({ toPNG: () => FAKE_PNG }),
    }),
  },
}))

import {
  APP_USER_MODEL_ID,
  TOAST_DISPLAY_NAME,
  ensureWindowsToastIdentity,
  parseRegQuery,
  toastIconPath,
} from './windows-app-identity'

let appPath = ''
let userDataPath = ''

beforeEach(() => {
  execCalls = []
  regQueryStdout = null
  appPath = mkdtempSync(join(tmpdir(), 'hw-app-'))
  userDataPath = mkdtempSync(join(tmpdir(), 'hw-data-'))
  mkdirSync(join(appPath, 'resources'), { recursive: true })
  writeFileSync(join(appPath, 'resources', 'icon.png'), Buffer.from([0]))
})

afterEach(() => {
  rmSync(appPath, { recursive: true, force: true })
  rmSync(userDataPath, { recursive: true, force: true })
})

const opts = () => ({ appPath, userDataPath, platform: 'win32' as NodeJS.Platform })

describe('ensureWindowsToastIdentity', () => {
  it('registers DisplayName + IconUri under our AUMID on first run', async () => {
    const result = await ensureWindowsToastIdentity(opts())

    expect(result.status).toBe('registered')
    const adds = execCalls.filter(([, args]) => args[0] === 'add')
    expect(adds).toHaveLength(2)
    // The key path is what ties the registration to the id we hand Electron
    // via app.setAppUserModelId — a mismatch here is the whole bug.
    for (const [file, args] of adds) {
      expect(file).toBe('reg')
      expect(args[1]).toBe(`HKCU\\Software\\Classes\\AppUserModelId\\${APP_USER_MODEL_ID}`)
    }
    expect(adds[0][1]).toContain('DisplayName')
    expect(adds[0][1]).toContain(TOAST_DISPLAY_NAME)
    expect(adds[1][1]).toContain('IconUri')
    expect(adds[1][1]).toContain(toastIconPath(userDataPath))
  })

  it('writes the toast icon to a real path outside app.asar', async () => {
    await ensureWindowsToastIdentity(opts())

    const icon = toastIconPath(userDataPath)
    expect(existsSync(icon)).toBe(true)
    expect(readFileSync(icon).equals(FAKE_PNG)).toBe(true)
  })

  it('skips the write when the registry already matches', async () => {
    const icon = toastIconPath(userDataPath)
    regQueryStdout = [
      `HKEY_CURRENT_USER\\Software\\Classes\\AppUserModelId\\${APP_USER_MODEL_ID}`,
      `    DisplayName    REG_SZ    ${TOAST_DISPLAY_NAME}`,
      `    IconUri    REG_SZ    ${icon}`,
    ].join('\r\n')

    const result = await ensureWindowsToastIdentity(opts())

    expect(result.status).toBe('unchanged')
    expect(execCalls.filter(([, args]) => args[0] === 'add')).toHaveLength(0)
  })

  it('re-registers when the icon moved (stale IconUri)', async () => {
    regQueryStdout = [
      `    DisplayName    REG_SZ    ${TOAST_DISPLAY_NAME}`,
      `    IconUri    REG_SZ    C:\\somewhere\\old.png`,
    ].join('\r\n')

    expect((await ensureWindowsToastIdentity(opts())).status).toBe('registered')
  })

  it('no-ops off Windows', async () => {
    const result = await ensureWindowsToastIdentity({ ...opts(), platform: 'darwin' })

    expect(result).toEqual({ status: 'skipped', reason: 'not-windows' })
    expect(execCalls).toHaveLength(0)
  })

  it('skips (without touching the registry) when the bundled icon is missing', async () => {
    rmSync(join(appPath, 'resources', 'icon.png'))

    const result = await ensureWindowsToastIdentity(opts())

    expect(result).toEqual({ status: 'skipped', reason: 'no-source-icon' })
    expect(execCalls).toHaveLength(0)
  })
})

describe('parseRegQuery', () => {
  it('keeps values containing spaces intact', () => {
    const parsed = parseRegQuery('    DisplayName    REG_SZ    Hormesis Workspace\r\n')
    expect(parsed.DisplayName).toBe('Hormesis Workspace')
  })

  it('ignores the key header line', () => {
    const parsed = parseRegQuery('HKEY_CURRENT_USER\\Software\\Classes\\AppUserModelId\\x\r\n')
    expect(parsed).toEqual({})
  })
})
