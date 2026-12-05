import { describe, expect, it, vi } from 'vitest'
import type { WinProcess } from '../win-process-table'

const h = vi.hoisted(() => ({ table: null as { rows: WinProcess[]; takenAt: number } | null }))
vi.mock('../win-process-table', () => ({ readWinProcessTable: vi.fn(async () => h.table) }))

import { claudeProcessEnvsFromTable, readClaudeProcessEnvs, type WinClaudeEnvOptions } from './process-env'

/**
 * perf plan C15: on Windows account truth spawned `ps -axo` every 60 s, which Git's MSYS ps rejects ("unknown option
 * -- x") or PATH lacks, so it always answered nothing. The process evidence now comes from the shared table and each
 * claude's own pid file; no `ps` is ever spawned there.
 */

const BORN = Date.UTC(2026, 9, 12, 9, 0, 0)
/** epoch ms → the pid file's `procStart` (FILETIME, 100 ns since 1601). */
const filetime = (ms: number) => String((BigInt(ms) + 11644473600000n) * 10000n + 1234n)

const row = (pid: number, ppid: number, name: string, over: Partial<WinProcess> = {}): WinProcess =>
  ({ pid, ppid, name, commandLine: name, executablePath: null, createdAt: BORN + pid, workingSet: null, cpuMs: null, ...over })

const HOME = 'C:\\Users\\guest\\.claude'
const WORK = 'C:\\Users\\guest\\AppData\\Roaming\\hormesis-workspace\\accounts\\work\\claude'

/** Pane A's shell 100 runs claude 200 (default account) and, from its Bash tool, a nested claude 700 on Work. Pane B's
 *  shell 110 runs cmd 250 → claude 300 on Work. 400 is the Chrome native host; 500's pid file belongs to a dead claude
 *  whose pid was reused; 600 is a claude no pane owns; 800 has no pid file. */
const ROWS: WinProcess[] = [
  row(100, 1, 'powershell.exe'), row(200, 100, 'claude.exe'), row(700, 200, 'claude.exe'),
  row(110, 1, 'powershell.exe'), row(250, 110, 'cmd.exe'), row(300, 250, 'claude.exe'),
  row(400, 1, 'claude.exe', { commandLine: 'claude.exe --chrome-native-host' }),
  row(500, 100, 'claude.exe'), row(600, 1, 'claude.exe'), row(800, 100, 'claude.exe'),
]

const PID_FILES: Record<string, { pid: number; procStart: string }> = {
  [`${HOME}|200`]: { pid: 200, procStart: filetime(BORN + 200) },
  [`${WORK}|700`]: { pid: 700, procStart: filetime(BORN + 700) },
  [`${WORK}|300`]: { pid: 300, procStart: filetime(BORN + 300) },
  [`${HOME}|400`]: { pid: 400, procStart: filetime(BORN + 400) },
  [`${HOME}|500`]: { pid: 500, procStart: filetime(BORN - 3_600_000) },
  [`${HOME}|600`]: { pid: 600, procStart: filetime(BORN + 600) },
}

const OPTS: WinClaudeEnvOptions = {
  dirs: [{ dir: HOME, configDir: null }, { dir: WORK, configDir: WORK }],
  panePids: new Map([[100, 'pane-a'], [110, 'pane-b']]),
  readPidFile: (dir, pid) => (PID_FILES[`${dir}|${pid}`] ? JSON.stringify({ ...PID_FILES[`${dir}|${pid}`], sessionId: '0489c19d-ba61-4e6c-ade8-8828f223e52b', cwd: 'C:\\w' }) : null),
}

describe('claudeProcessEnvsFromTable (win32)', () => {
  it('names each claude\'s config dir from its own pid file and its pane from the shell above it', () => {
    expect(claudeProcessEnvsFromTable(ROWS, OPTS)).toEqual([
      { pid: 200, configDir: null, paneId: 'pane-a' },
      { pid: 700, configDir: WORK, paneId: 'pane-a' },
      { pid: 300, configDir: WORK, paneId: 'pane-b' },
      { pid: 600, configDir: null, paneId: null },
    ])
  })

  it('a pid file whose procStart is another process\'s is not believed', () => {
    expect(claudeProcessEnvsFromTable(ROWS, OPTS).map((p) => p.pid)).not.toContain(500)
  })

  it('an unreadable or malformed pid file, or no creation time, is absent', () => {
    const odd = { ...OPTS, readPidFile: () => '{"pid": 200, "procStart": 5' }
    expect(claudeProcessEnvsFromTable(ROWS, odd)).toEqual([])
    expect(claudeProcessEnvsFromTable([row(100, 1, 'powershell.exe'), row(200, 100, 'claude.exe', { createdAt: null })], OPTS)).toEqual([])
  })
})

describe('readClaudeProcessEnvs on win32', () => {
  it('never spawns ps: with no Windows options the answer is empty', async () => {
    const exec = vi.fn()
    expect(await readClaudeProcessEnvs(exec as never, null, 'win32')).toEqual([])
    expect(exec).not.toHaveBeenCalled()
  })

  it('reads the shared table', async () => {
    const exec = vi.fn()
    h.table = { rows: ROWS, takenAt: BORN }
    expect((await readClaudeProcessEnvs(exec as never, OPTS, 'win32')).map((p) => [p.pid, p.paneId])).toEqual([[200, 'pane-a'], [700, 'pane-a'], [300, 'pane-b'], [600, null]])
    h.table = null
    expect(await readClaudeProcessEnvs(exec as never, OPTS, 'win32')).toEqual([])
    expect(exec).not.toHaveBeenCalled()
  })
})
