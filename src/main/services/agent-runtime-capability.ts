/** Execution capability is separate from process liveness. No output-age rules,
 * process control, provider configuration writes or automatic recovery. */
import { readSharedProcessSnapshot } from './process-snapshot'
import { programOf } from './process-program'
import { access, constants } from 'node:fs/promises'
import type { AgentPaneState } from '../../shared/agent-busy'
import type { LastMessage } from './agent-last-message'

export interface RuntimeCapability {
  state: 'available' | 'runtime-unavailable' | 'permission-wait' | 'input-wait' | 'unknown'
  checkedAt: number
  reason: string
  hostPath?: string
}
export interface RuntimeProcess { pid: number; ppid: number; command: string }
export function runtimeProcesses(text: string): RuntimeProcess[] {
  return text.split('\n').flatMap(line => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    return m ? [{ pid: +m[1], ppid: +m[2], command: m[3] }] : []
  })
}
const host = /(?:^|\/)codex-code-mode-host(?:\.exe)?$/
const cli = /(?:^|\/)codex(?:\.exe)?$/
/** Inspect only the first CLI under the pane shell, never a nested guardian CLI. */
export function loadedExecutionHost(processes: RuntimeProcess[], shellPid: number): string | undefined {
  const children = new Map<number, RuntimeProcess[]>()
  for (const p of processes) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p])
  const seen = new Set<number>(), queue = [shellPid]
  while (queue.length) {
    const pid = queue.shift()!
    if (seen.has(pid)) continue
    seen.add(pid)
    const p = processes.find(p => p.pid === pid)
    if (p && cli.test(p.command)) return children.get(pid)?.find(c => host.test(c.command))?.command
    queue.push(...(children.get(pid) ?? []).map(p => p.pid))
  }
  return undefined
}
/** The assistant report supplies a candidate path, not a diagnosis. Filesystem
 * and exact-pane process evidence must independently corroborate it below. */
export function reportedMissingHost(message: LastMessage): string | undefined {
  if (!message.fromCurrentTurn || !message.turnEnded || !message.text || !/missing|not found|no such file|ENOENT/i.test(message.text)) return
  return message.text.match(/(\/[^`\r\n"'<>]{1,2048}\/codex-code-mode-host(?:\.exe)?)/)?.[1]
}
export async function probeExecutionCapability(input: { state: AgentPaneState; loadedHost?: string; reportedHost?: string; now: number }, executable: (path: string) => Promise<void> = path => access(path, constants.X_OK)): Promise<RuntimeCapability> {
  if (input.state === 'awaiting') return { state: 'input-wait', checkedAt: input.now, reason: 'existing-question-obligation' }
  if (input.state === 'blocked') return { state: 'permission-wait', checkedAt: input.now, reason: 'existing-input-obligation' }
  // An already loaded host can keep working after its executable was removed.
  if (input.loadedHost) return { state: 'available', checkedAt: input.now, reason: 'pane-execution-host-running', hostPath: input.loadedHost }
  if (!input.reportedHost) return { state: 'unknown', checkedAt: input.now, reason: 'no-execution-evidence' }
  try {
    await executable(input.reportedHost)
    return { state: 'unknown', checkedAt: input.now, reason: 'reported-host-now-executable', hostPath: input.reportedHost }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { state: ['ENOENT', 'ENOTDIR', 'EACCES'].includes(code ?? '') ? 'runtime-unavailable' : 'unknown', checkedAt: input.now, reason: code === 'EACCES' ? 'host-not-executable' : code === 'ENOENT' || code === 'ENOTDIR' ? 'missing-host' : 'host-check-failed', hostPath: input.reportedHost }
  }
}
/** One process-table scan per health evaluation; no arguments or terminal text. */
export function runtimeProcessesFromRows(rows: Array<{ pid: number; ppid: number; comm: string; command: string }>, platform: NodeJS.Platform = process.platform): RuntimeProcess[] {
  return rows.map(p => ({ pid: p.pid, ppid: p.ppid, command: programOf(p, platform) }))
}
export async function readRuntimeProcesses(platform: NodeJS.Platform = process.platform): Promise<RuntimeProcess[]> {
  const { rows } = await readSharedProcessSnapshot()
  return runtimeProcessesFromRows(rows, platform)
}

export interface RuntimePane { sessionId: string; kind: string; pid?: number; state: AgentPaneState; path: string | null }
export const RUNTIME_READS_PER_SWEEP = 32
export class RuntimeCapabilityProbe {
  private attempted = new Map<string, number>()
  private cache = new Map<string, { path: string; mtime: number; checkedAt: number; reportedHost?: string }>()
  constructor(private ports: {
    processes(): Promise<RuntimeProcess[]>
    mtime(path: string): Promise<number>
    message(pane: RuntimePane): Promise<LastMessage>
    executable?: (path: string) => Promise<void>
  }) {}
  async observe(panes: RuntimePane[], now: number): Promise<Map<string, RuntimeCapability>> {
    const out = new Map<string, RuntimeCapability>(), ids = new Set(panes.map(p => p.sessionId))
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id)
    for (const id of this.attempted.keys()) if (!ids.has(id)) this.attempted.delete(id)
    const processes = await this.ports.processes().catch(() => null)
    let reads = 0
    // Oldest unchecked first; a busy fleet cannot starve panes after the budget.
    const ordered = [...panes].sort((a, b) => (this.attempted.get(a.sessionId) ?? 0) - (this.attempted.get(b.sessionId) ?? 0))
    for (const pane of ordered) {
      if (pane.kind !== 'codex') continue
      const loadedHost = processes && pane.pid ? loadedExecutionHost(processes, pane.pid) : undefined
      let reportedHost: string | undefined
      if (processes && !loadedHost && pane.path) {
        const mtime = await this.ports.mtime(pane.path).catch(() => null)
        const cached = this.cache.get(pane.sessionId)
        if (mtime != null && cached?.path === pane.path && cached.mtime === mtime) reportedHost = cached.reportedHost
        else if (mtime != null && reads < RUNTIME_READS_PER_SWEEP) {
          reads++
          this.attempted.set(pane.sessionId, now)
          const message = await this.ports.message(pane).catch(() => null)
          reportedHost = message ? reportedMissingHost(message) : undefined
          if (message) this.cache.set(pane.sessionId, { path: pane.path, mtime, checkedAt: now, reportedHost })
        }
      }
      out.set(pane.sessionId, await probeExecutionCapability({ state: pane.state, now, loadedHost: loadedHost || undefined, reportedHost: processes && pane.pid ? reportedHost : undefined }, this.ports.executable))
    }
    return out
  }
}
