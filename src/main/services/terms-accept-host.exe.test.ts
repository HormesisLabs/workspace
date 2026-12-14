import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * executableOf with an injected platform and an injected readlink: the Linux branch reads /proc/<pid>/exe, the macOS
 * branch is unchanged (proc_pidpath through osascript), and any other platform answers null without a lookup.
 * The kernel appends " (deleted)" to /proc/<pid>/exe when the file was replaced while the process runs (an update moved
 * the link): the file that is mapped is the path without that suffix, so that is what is returned.
 */

const h = vi.hoisted(() => ({
  execCalls: [] as Array<{ cmd: string; args: string[] }>,
  execOut: '' as string,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-proc-exe' }, BrowserWindow: {} }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({}) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: {} }))
vi.mock('./claude-discovery', () => ({ foregroundClaudePid: async () => null }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  const execFile = (cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, r?: { stdout: string }) => void) => {
    h.execCalls.push({ cmd, args })
    cb(null, { stdout: h.execOut })
  }
  return { ...actual, execFile, default: { ...actual, execFile } }
})

import { executableOf } from './terms-accept-host'

const EXE = '/home/sample/.local/share/claude/versions/2.1.312'

beforeEach(() => { h.execCalls = []; h.execOut = '' })

describe('executableOf on Linux: readlink of /proc/<pid>/exe', () => {
  it('normal path: the link target is the executable', async () => {
    const seen: string[] = []
    const readlink = (p: string) => { seen.push(p); return EXE }
    expect(await executableOf(4242, { platform: 'linux', readlink })).toBe(EXE)
    expect(seen).toEqual(['/proc/4242/exe'])
    expect(h.execCalls).toEqual([])
  })

  it('replaced while running: the " (deleted)" suffix is dropped, the path is the file that was mapped', async () => {
    const readlink = () => `${EXE.replace('2.1.312', '2.1.311')} (deleted)`
    expect(await executableOf(4242, { platform: 'linux', readlink })).toBe(EXE.replace('2.1.312', '2.1.311'))
  })

  it('error (process gone, permission denied): null', async () => {
    const readlink = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) }
    expect(await executableOf(4242, { platform: 'linux', readlink })).toBeNull()
  })

  it('a target that is no absolute path (or has a newline in it) is no executable', async () => {
    expect(await executableOf(4242, { platform: 'linux', readlink: () => 'claude/versions/2.1.312' })).toBeNull()
    expect(await executableOf(4242, { platform: 'linux', readlink: () => '/a\n/b' })).toBeNull()
  })

  it('a pid that is not a positive integer is refused before any lookup', async () => {
    const readlink = vi.fn(() => EXE)
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(await executableOf(pid, { platform: 'linux', readlink })).toBeNull()
    expect(readlink).not.toHaveBeenCalled()
  })
})

describe('executableOf on other platforms', () => {
  it('macOS: unchanged, proc_pidpath through osascript, no readlink', async () => {
    h.execOut = `${EXE}\n`
    const readlink = vi.fn(() => 'unused')
    expect(await executableOf(4242, { platform: 'darwin', readlink })).toBe(EXE)
    expect(h.execCalls).toEqual([{ cmd: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', expect.stringContaining('proc_pidpath'), '4242'] }])
    expect(readlink).not.toHaveBeenCalled()
  })

  it('Windows: null, no lookup', async () => {
    const readlink = vi.fn(() => EXE)
    expect(await executableOf(4242, { platform: 'win32', readlink })).toBeNull()
    expect(readlink).not.toHaveBeenCalled()
    expect(h.execCalls).toEqual([])
  })
})
