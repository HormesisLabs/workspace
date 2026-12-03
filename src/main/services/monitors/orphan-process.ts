import { execFile } from 'child_process'
import { killTree } from '../widgets/runner'
import { readWinProcessTable } from '../win-process-table'

/** What identifies a run's process after a crash: a reused pid has another start time or another command. */
export interface OrphanIdentity { pgid: number; cmd: string; lstart?: string }

/** Two reads of one process can round its creation time differently (native table, PowerShell fallback). */
const WIN_START_SLACK_MS = 2_000

export interface OrphanPorts {
  platform: NodeJS.Platform
  /** `ps` on macOS/Linux: stdout, or null when the process is gone. */
  ps: (field: 'lstart=' | 'command=', pid: number) => Promise<string | null>
  winRows: () => Promise<Array<{ pid: number; createdAt: number | null; commandLine: string | null }> | null>
  alive: (pid: number) => boolean
  killGroup: (pid: number) => void
  killTree: (pid: number) => void
}

export const livePorts: OrphanPorts = {
  platform: process.platform,
  ps: (field, pid) => new Promise((resolve) => execFile('ps', ['-o', field, '-p', String(pid)], (err, out) => resolve(err ? null : out.trim() || null))),
  winRows: async () => (await readWinProcessTable({ maxAgeMs: 0 }))?.rows ?? null,
  alive: (pid) => { try { process.kill(pid, 0); return true } catch { return false } },
  killGroup: (pid) => { try { process.kill(-pid, 'SIGKILL') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err } },
  killTree: (pid) => killTree({ pid, kill: (signal) => process.kill(pid, signal ?? 'SIGKILL') }),
}

/** The process's start time: with the pid it identifies THIS process, not a reused one. Null: gone, or unreadable. */
export async function processStart(pid: number, ports: OrphanPorts = livePorts): Promise<string | null> {
  if (ports.platform !== 'win32') return ports.ps('lstart=', pid)
  const row = (await ports.winRows())?.find((r) => r.pid === pid)
  return row?.createdAt ? String(row.createdAt) : null
}

/** Alive AND the same process: the recorded start time, and still this monitor's snapshot script. */
export async function ownedAlive(run: OrphanIdentity, ports: OrphanPorts = livePorts): Promise<boolean> {
  if (!run.lstart) return false // never signal a process whose identity was not recorded
  if (!ports.alive(run.pgid)) return false
  if (ports.platform !== 'win32') {
    if ((await ports.ps('lstart=', run.pgid)) !== run.lstart) return false
    return (await ports.ps('command=', run.pgid))?.includes(run.cmd) ?? false
  }
  const row = (await ports.winRows())?.find((r) => r.pid === run.pgid)
  if (!row?.createdAt || Math.abs(row.createdAt - Number(run.lstart)) > WIN_START_SLACK_MS) return false
  return row.commandLine?.toLowerCase().includes(run.cmd.toLowerCase()) ?? false
}

/** End the run and everything it started. Windows has no process groups: the tree, by parent pid. */
export function endOrphan(pgid: number, ports: OrphanPorts = livePorts): void {
  if (ports.platform === 'win32') ports.killTree(pgid)
  else ports.killGroup(pgid)
}
