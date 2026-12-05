import { describe, it, expect, vi } from 'vitest'
import { AgentMonitoringTracker, MONITORING_REFRESH_MS, type MonitoringProbe } from './agent-monitoring'

// 263 (verdict P1-1): the account move decides whether to wake a moved agent from a FRESH check at
// its boundary, not from the display's throttled, round-robin cache.
const T0 = 1_789_600_000_000
const SHELL = 100
const row = (pid: number, ppid: number, comm: string, command = comm) => ({ pid, ppid, comm, command })
const withAgent = (...children: ReturnType<typeof row>[]) => [row(SHELL, 1, '-zsh'), row(200, SHELL, 'claude', 'claude --resume x'), ...children]
const probe = (over: Partial<MonitoringProbe> = {}): MonitoringProbe => ({ sessionId: 's1', shellPid: SHELL, kind: 'claude', agentStartedAt: T0 - 1000, transcriptPath: async () => '/t.jsonl', ...over })

describe('AgentMonitoringTracker.checkNow (263)', () => {
  it('a background task that ENDED since the last refresh is not armed, even inside the refresh throttle', async () => {
    let rows = withAgent(row(203, 200, 'tail', 'tail -f deploy.log'))
    const tracker = new AgentMonitoringTracker({ readRows: async () => rows, scheduleFor: async () => ({ active: false, evidence: [] }) })
    await tracker.maybeRefresh(() => [probe()], T0)
    expect(tracker.get('s1', T0)?.evidence).toEqual(['background task: tail -f deploy.log'])
    rows = withAgent() // the task ended
    // The display's throttle still holds the old answer one second later…
    expect(tracker.maybeRefresh(() => [probe()], T0 + 1000)).toBeNull()
    expect(tracker.get('s1', T0 + 1000)?.active).toBe(true)
    // …the boundary check does not.
    expect(await tracker.checkNow(probe(), T0 + 1000)).toMatchObject({ active: false, evidence: [] })
    // And it corrects the cached answer the display reads.
    expect(tracker.get('s1', T0 + 1000)?.active).toBe(false)
    expect(T0 + 1000 - T0).toBeLessThan(MONITORING_REFRESH_MS)
  })

  it('reads THIS pane\'s transcript now, regardless of the round-robin cursor', async () => {
    const scheduleFor = vi.fn(async (path: string) => ({ active: path === '/b.jsonl', evidence: path === '/b.jsonl' ? ['Monitor m1 started 11:59 not stopped'] : [] }))
    const tracker = new AgentMonitoringTracker({ readRows: async () => withAgent(), scheduleFor, transcriptsPerRefresh: 1 })
    await tracker.refresh([probe(), probe({ sessionId: 's2', transcriptPath: async () => '/b.jsonl' })], T0)
    expect(scheduleFor).not.toHaveBeenCalledWith('/b.jsonl', expect.anything(), expect.anything())
    expect(await tracker.checkNow(probe({ sessionId: 's2', transcriptPath: async () => '/b.jsonl' }), T0 + 10)).toMatchObject({ active: true, evidence: ['Monitor m1 started 11:59 not stopped'] })
  })

  it('a live Monitor still counts; nothing readable at all is null (no claim)', async () => {
    const live = new AgentMonitoringTracker({ readRows: async () => withAgent(), scheduleFor: async () => ({ active: true, evidence: ['Monitor m2 started 12:00 not stopped'] }) })
    expect((await live.checkNow(probe(), T0))?.evidence).toEqual(['Monitor m2 started 12:00 not stopped'])
    const blind = new AgentMonitoringTracker({ readRows: async () => { throw new Error('ps failed') }, scheduleFor: async () => ({ active: true, unreadable: true, evidence: ['transcript unreadable'] }) })
    expect(await blind.checkNow(probe(), T0)).toBeNull()
  })
})
