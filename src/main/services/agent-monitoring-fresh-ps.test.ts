import { describe, it, expect, vi } from 'vitest'
import { AgentMonitoringTracker } from './agent-monitoring'
import { readProcessRows } from './pane-archive-signals'

const ps = vi.hoisted(() => ({ running: true, calls: 0 }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  const execFile = (_file: string, _args: string[], _options: unknown, callback: (error: Error | null, output: string) => void) => {
    if (_args[1] !== 'pid=,command=') ps.calls++
    const row = (pid: number, ppid: number, comm: string, command: string) => _args[1] === 'pid=,command=' ? `${pid} ${command}` : `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${pid} -1 0.0 100 01:00 ${comm}`
    const rows = [row(100, 1, '-zsh', '-zsh'), row(200, 100, 'claude', 'claude --resume x')]
    if (ps.running) rows.push(row(300, 200, 'tail', 'tail -f deploy.log'))
    callback(null, rows.join('\n'))
  }
  const { promisify } = await import('util')
  Object.defineProperty(execFile, promisify.custom, { value: (...args: [string, string[], unknown]) => new Promise((resolve, reject) => execFile(...args, (err, stdout) => err ? reject(err) : resolve({ stdout }))) })
  return { ...actual, execFile, default: { ...actual, execFile } }
})

// 263 A-r3: the agent's reproduction (VERDICT-A-r2 P1-1), with the REAL readProcessRows; only execFile is mocked.
describe('Reviewer r2 P1-1 production process reader', () => {
  it('fresh boundary check must not reuse a process table containing an ended task', async () => {
    vi.useFakeTimers()
    const now = 1_800_000_000_000
    vi.setSystemTime(now)
    const tracker = new AgentMonitoringTracker({ readRows: readProcessRows, scheduleFor: async () => ({ active: false, evidence: [] }) })
    const probe = { sessionId: 'pty-1', shellPid: 100, kind: 'claude' as const, agentStartedAt: now - 1000, transcriptPath: async () => '/fixture.jsonl' }
    try {
      await tracker.refresh([probe], now)
      expect(ps.calls).toBe(1)
      expect(tracker.get('pty-1', now)?.active).toBe(true)
      ps.running = false
      vi.setSystemTime(now + 100)
      const fresh = await tracker.checkNow(probe, now + 100)
      // The defect (A-r2): the +100 ms boundary check was served the stale shared table, task still running.
      expect(fresh?.active).toBe(false)
      vi.setSystemTime(now + 1100)
      const expired = await tracker.checkNow(probe, now + 1100)
      expect(expired?.active).toBe(false)
      // Every boundary check runs its own ps (A-r3): initial sweep + the +100 ms check + the +1100 ms check.
      // (the agent's r2 control expected 2 because the +100 ms check was served from the stale shared table.)
      expect(ps.calls).toBe(3)
      expect(fresh?.active).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('ordinary sweeps still share one ps within the window; a fresh read refreshes that shared table', async () => {
    vi.useFakeTimers()
    const now = 1_800_000_010_000
    vi.setSystemTime(now)
    try {
      ps.running = true
      const before = ps.calls
      await readProcessRows()
      await readProcessRows()
      expect(ps.calls).toBe(before + 1) // shared
      ps.running = false
      vi.setSystemTime(now + 100)
      const fresh = await readProcessRows({ fresh: true })
      expect(ps.calls).toBe(before + 2)
      expect(fresh.some((r) => r.comm.trim() === 'tail')).toBe(false)
      // The next ordinary sweep inside the window reuses the FRESH table, not the stale one.
      const shared = await readProcessRows()
      expect(ps.calls).toBe(before + 2)
      expect(shared.some((r) => r.comm.trim() === 'tail')).toBe(false)
    } finally { vi.useRealTimers() }
  })
})
