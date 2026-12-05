import { describe, it, expect, vi } from 'vitest'
import { AgentMonitoringTracker, MONITORING_REFRESH_MS, MONITORING_TTL_MS, monitoringFrom, type MonitoringProbe } from './agent-monitoring'

const T0 = 1_789_600_000_000
const SHELL = 100
const row = (pid: number, ppid: number, comm: string, command = comm) => ({ pid, ppid, comm, command })
const withAgent = (...children: ReturnType<typeof row>[]) => [row(SHELL, 1, '-zsh'), row(200, SHELL, 'claude', 'claude --resume x'), ...children]

describe('monitoringFrom (pure)', () => {
  it("the agent's own background task is monitoring; its plumbing is not", () => {
    expect(monitoringFrom(withAgent(row(201, 200, 'caffeinate', 'caffeinate -i -t 300'), row(202, 200, 'node', '/usr/local/bin/node /x/dist/mcp-server/server.js')), { shellPid: SHELL, kind: 'claude' }, null, T0))
      .toEqual({ active: false, evidence: [], at: T0 })
    expect(monitoringFrom(withAgent(row(203, 200, 'tail', 'tail -f deploy.log')), { shellPid: SHELL, kind: 'claude' }, null, T0))
      .toEqual({ active: true, evidence: ['background task: tail -f deploy.log'], at: T0 })
  })

  it('a dev server the human runs beside the agent is not the agent monitoring', () => {
    const rows = [...withAgent(), row(300, SHELL, 'node', 'node node_modules/.bin/vite')]
    expect(monitoringFrom(rows, { shellPid: SHELL, kind: 'claude' }, null, T0).active).toBe(false)
  })

  it('a pending schedule counts; unreadable evidence claims nothing (display, not a keep)', () => {
    const probe = { shellPid: SHELL, kind: 'claude' as const }
    expect(monitoringFrom(withAgent(), probe, { active: true, evidence: ['ScheduleWakeup due 12:10 (in 5m)'] }, T0).evidence).toEqual(['ScheduleWakeup due 12:10 (in 5m)'])
    expect(monitoringFrom(withAgent(), probe, { active: true, unreadable: true, evidence: ['transcript not found; cannot prove no schedule'] }, T0).active).toBe(false)
    expect(monitoringFrom(null, probe, null, T0).active).toBe(false)
  })
})

describe('AgentMonitoringTracker', () => {
  const probe = (over: Partial<MonitoringProbe> = {}): MonitoringProbe => ({
    sessionId: 's1', shellPid: SHELL, kind: 'claude', agentStartedAt: T0 - 1000, transcriptPath: async () => '/t.jsonl', ...over,
  })

  it('asks for schedules made since the agent process started, and caches with a TTL', async () => {
    const scheduleFor = vi.fn(async () => ({ active: true, evidence: ['Monitor b1 started 11:59 not stopped'] }))
    const tracker = new AgentMonitoringTracker({ readRows: async () => withAgent(), scheduleFor })
    await tracker.refresh([probe()], T0)
    expect(scheduleFor).toHaveBeenCalledWith('/t.jsonl', T0, { sinceMs: T0 - 1000, display: true }) // 422: judged for display
    expect(tracker.get('s1', T0)?.active).toBe(true)
    expect(tracker.get('s1', T0 + MONITORING_TTL_MS + 1)).toBeNull()
  })

  it('throttles refreshes, drops sessions that went away, and never reads schedules for codex', async () => {
    const scheduleFor = vi.fn(async () => ({ active: false, evidence: [] }))
    const readRows = vi.fn(async () => withAgent())
    const tracker = new AgentMonitoringTracker({ readRows, scheduleFor })
    await tracker.maybeRefresh(() => [probe(), probe({ sessionId: 's2', kind: 'codex' })], T0)
    expect(tracker.maybeRefresh(() => [probe()], T0 + MONITORING_REFRESH_MS - 1)).toBeNull()
    expect(scheduleFor).toHaveBeenCalledTimes(1)
    expect(tracker.get('s2', T0)).not.toBeNull()
    await tracker.maybeRefresh(() => [probe()], T0 + MONITORING_REFRESH_MS)
    expect(tracker.get('s2', T0 + MONITORING_REFRESH_MS)).toBeNull()
  })

  it('an unreadable process table or transcript path claims nothing', async () => {
    const tracker = new AgentMonitoringTracker({
      readRows: async () => { throw new Error('ps failed') },
      scheduleFor: async () => ({ active: true, evidence: ['x'] }),
    })
    await tracker.refresh([probe({ transcriptPath: async () => { throw new Error('nope') } })], T0)
    expect(tracker.get('s1', T0)).toEqual({ active: false, evidence: [], at: T0 })
  })
})

describe('AgentMonitoringTracker load bounds', () => {
  it('reads at most N transcripts per refresh, round-robin, and reuses evidence for the rest', async () => {
    const read: string[] = []
    const tracker = new AgentMonitoringTracker({
      readRows: async () => [],
      scheduleFor: async (path) => { read.push(path); return { active: path === '/s1', evidence: path === '/s1' ? ['CronCreate job a (* * * * *) not deleted'] : [] } },
      transcriptsPerRefresh: 2,
    })
    const probes = ['s1', 's2', 's3'].map((id) => ({ sessionId: id, shellPid: 1, kind: 'claude' as const, agentStartedAt: T0 - 1, transcriptPath: async () => `/${id}` }))
    await tracker.refresh(probes, T0)
    expect(read).toEqual(['/s1', '/s2'])
    await tracker.refresh(probes, T0 + 1)
    expect(read.slice(2).sort()).toEqual(['/s1', '/s3']) // the next two in turn
    // s1 was reused between reads: still monitoring.
    expect(tracker.get('s1', T0 + 1)?.active).toBe(true)
  })

  it('does not reuse schedule evidence from a previous run of the agent', async () => {
    const tracker = new AgentMonitoringTracker({ readRows: async () => [], scheduleFor: async () => ({ active: true, evidence: ['Monitor m started'] }), transcriptsPerRefresh: 1 })
    const p = (started: number, id = 's1') => ({ sessionId: id, shellPid: 1, kind: 'claude' as const, agentStartedAt: started, transcriptPath: async () => `/${id}` })
    await tracker.refresh([p(T0 - 1), p(T0 - 1, 's2')], T0)
    expect(tracker.get('s1', T0)?.active).toBe(true)
    // s1 restarted; this refresh reads s2, so s1's old evidence must not carry over.
    await tracker.refresh([p(T0 + 5), p(T0 - 1, 's2')], T0 + 10)
    expect(tracker.get('s1', T0 + 10)?.active).toBe(false)
  })
})
