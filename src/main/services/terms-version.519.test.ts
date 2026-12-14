import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Kip G.'s review of 519 (28 Oct), R3: the version gate reads the executable the pane's Claude actually runs, not any
 * text mapping that looks like one. The live pane identifies THE claude in its tty's foreground (one, or nothing) and
 * asks the kernel which file that process runs (proc_pidpath); the first answer is pinned through the run. X6 was Kip's
 * probe: an unknown /opt/unknown/claude with an extra …/versions/2.1.312 mapping resolved to 2.1.312.
 */

const h = vi.hoisted(() => ({
  fgPid: 101 as number | null,
  exe: new Map<number, string>(),
  calls: [] as Array<{ cmd: string; args: string[] }>,
  versions: [] as Array<string | null>,
  asks: 1,
  since: 5,
  between: () => {},
}))
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-519-version' }, BrowserWindow: {} }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({}) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: { getPid: () => 100, agentDialog: () => ({ kind: 'terms', label: '', since: h.since }) } }))
vi.mock('./claude-discovery', () => ({ foregroundClaudePid: async () => h.fgPid }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  // proc_pidpath through osascript: the script's argument is the pid; it prints the executable path and a newline.
  const execFile = (cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, r?: { stdout: string }) => void) => {
    h.calls.push({ cmd, args })
    cb(null, { stdout: `${h.exe.get(Number(args.at(-1))) ?? ''}\n` })
  }
  return { ...actual, execFile, default: { ...actual, execFile } }
})
// Linux: the kernel's /proc/<pid>/exe link, answered from the same table (both stubs run on every platform).
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  const readlinkSync = (p: string) => {
    const pid = Number(/^\/proc\/(\d+)\/exe$/.exec(p)?.[1])
    h.calls.push({ cmd: 'readlink', args: [p] })
    const exe = h.exe.get(pid)
    if (exe === undefined) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
    return exe
  }
  return { ...actual, readlinkSync, default: { ...actual, readlinkSync } }
})
vi.mock('./terms-accept', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./terms-accept')>()
  return {
    ...actual,
    acceptTerms: async (p: import('./terms-accept').TermsAcceptPorts) => {
      for (let i = 0; i < h.asks; i++) {
        if (i > 0) h.between()
        h.versions.push(p.termsUp() ? 'up' : 'down', await p.claudeVersion())
      }
      return { ok: false, stage: 'version', reason: 'probe', training: 'ON', sent: [], accepted: false, trace: [], version: null }
    },
  }
})

import { acceptTermsForPane, executableOf } from './terms-accept-host'

const NATIVE = '/Users/x/.local/share/claude/versions/2.1.312'
const versionsSeen = async (asks = 1) => { h.asks = asks; h.versions = []; await acceptTermsForPane('s1', 'button', 'ON'); return h.versions }

beforeEach(() => { h.fgPid = 101; h.exe = new Map([[101, NATIVE]]); h.calls = []; h.since = 5; h.between = () => {} })

describe("519 r4 · the version is the running executable's, pinned", () => {
  it("reads the foreground claude's executable from the kernel (proc_pidpath), by its pid", async () => {
    expect(await versionsSeen()).toEqual(['up', '2.1.312'])
    // One lookup, the same one on either platform: osascript on macOS, the /proc link on Linux. The expectation is picked
    // from process.platform here only because this test drives the real host module end to end (no injection on this path).
    expect(h.calls).toEqual([process.platform === 'darwin'
      ? { cmd: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', expect.stringContaining('proc_pidpath'), '101'] }
      : { cmd: 'readlink', args: ['/proc/101/exe'] }])
  })

  it('X6: an unknown executable is unknown, whatever else the process has mapped', async () => {
    h.exe.set(101, '/opt/unknown/claude')
    expect(await versionsSeen()).toEqual(['up', null])
  })

  it('X6 as Kip fed it: a several-line answer is no executable path (null), not its last line', async () => {
    h.exe.set(101, 'p101\nn/opt/unknown/claude\nn/tmp/review/claude/versions/2.1.312')
    expect(await versionsSeen()).toEqual(['up', null])
    h.exe.set(101, 'claude/versions/2.1.312')
    expect(await versionsSeen()).toEqual(['up', null])
  })

  it('no single claude in the foreground (none, or several: foregroundClaudePid says null): unknown, and no lookup', async () => {
    h.fgPid = null
    expect(await versionsSeen()).toEqual(['up', null])
    expect(h.calls).toEqual([])
  })

  it('pinned: another process (pid) or another executable later in the run reads as unknown', async () => {
    h.exe.set(102, NATIVE)
    h.between = () => { h.fgPid = 102 }
    expect(await versionsSeen(2)).toEqual(['up', '2.1.312', 'up', null])
    h.fgPid = 101
    h.between = () => { h.exe.set(101, '/Users/x/.local/share/claude/versions/2.1.311') }
    expect(await versionsSeen(2)).toEqual(['up', '2.1.312', 'up', null])
  })

  it('pinned: another terms dialog (opened later) is not the one being answered', async () => {
    h.between = () => { h.since = 6 }
    expect(await versionsSeen(2)).toEqual(['up', '2.1.312', 'down', '2.1.312'])
  })

  it('trust boundary, said plainly: a file at …/claude/versions/<v> is taken for that version (its contents are not verified)', async () => {
    h.exe.set(101, '/tmp/anywhere/claude/versions/2.1.312')
    expect(await versionsSeen()).toEqual(['up', '2.1.312'])
  })

  it('a dead pid (proc_pidpath prints nothing) is no executable', async () => {
    expect(await executableOf(999_999)).toBeNull()
  })
})

describe('519 r4 · THE claude in the pane: the one in its foreground', async () => {
  const { resolveForegroundClaudePid } = await vi.importActual<typeof import('./claude-discovery')>('./claude-discovery')
  // shell 100 (foreground group 200 on its tty) → claude 101 (group 200) …
  const snap = (rows: Array<[pid: number, ppid: number, pgid: number, comm: string]>) => {
    const childrenMap = new Map<number, number[]>(), commMap = new Map<number, string>(), pgidMap = new Map<number, number>(), tpgidMap = new Map<number, number>()
    for (const [pid, ppid, pgid, comm] of [[100, 1, 100, '-zsh'] as [number, number, number, string], ...rows]) {
      childrenMap.set(ppid, [...(childrenMap.get(ppid) ?? []), pid]); commMap.set(pid, comm); pgidMap.set(pid, pgid); tpgidMap.set(pid, 200)
    }
    return { childrenMap, commMap, pgidMap, tpgidMap }
  }
  it('one claude in the foreground group: that one', () => {
    expect(resolveForegroundClaudePid(snap([[101, 100, 200, 'claude']]), 100)).toBe(101)
    expect(resolveForegroundClaudePid(snap([[101, 100, 200, 'claude'], [102, 101, 200, 'node']]), 100)).toBe(101)
  })
  it('two claudes in the foreground group: ambiguous, none', () => {
    expect(resolveForegroundClaudePid(snap([[101, 100, 200, 'claude'], [102, 101, 200, 'claude']]), 100)).toBeNull()
  })
  it('a claude not in the foreground (backgrounded), or none: none', () => {
    expect(resolveForegroundClaudePid(snap([[101, 100, 300, 'claude']]), 100)).toBeNull()
    expect(resolveForegroundClaudePid(snap([[101, 100, 200, 'vim']]), 100)).toBeNull()
  })
})
