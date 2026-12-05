import { describe, expect, it } from 'vitest'
import { isWorkspaceHook, neverStartedNodeSchedule, paneProcessTasks, type ProcessRow, type ScheduleEvidence } from './pane-archive-signals'
import { monitoringFrom } from './agent-monitoring'

// 315 rule 2, on the founder's case shape: Claude node panes (debug-capture-queue "capture", nightly-audit "audit")
// read "live-state: agent is monitoring" + "monitor-or-loop: live child process: /usr/local/bin/node
// /Users/alexmorgan/Library/Application Support/hormesis-workspace/hook-toast.js poll" — Workspace's own 277 wake poll.

const POLL = '/usr/local/bin/node /Users/alexmorgan/Library/Application Support/hormesis-workspace/hook-toast.js poll'
const SHELL = 11, AGENT = 12
const rows = (extra: ProcessRow[] = []): ProcessRow[] => [
  { pid: SHELL, ppid: 1, comm: '/bin/zsh', command: '-zsh' },
  { pid: AGENT, ppid: SHELL, comm: 'claude', command: 'claude --session-id 6d1e40d0-9f26-408d-b05c-739796ebca95' },
  { pid: 13, ppid: AGENT, comm: '/usr/local/bin/node', command: POLL },
  ...extra,
]

describe('315 rule 2: Workspace\'s own hook-toast.js poll is plumbing, never a monitor or loop', () => {
  it('the founder\'s exact command line (a path with a space) is Workspace\'s hook', () => {
    expect(isWorkspaceHook(POLL)).toBe(true)
    expect(isWorkspaceHook('/usr/local/bin/node /tmp/hw rig/userdata/hook-toast.js stop')).toBe(true)
    expect(isWorkspaceHook('node scripts/hook-toast-fixture.js')).toBe(false)
    expect(isWorkspaceHook('sleep 300')).toBe(false)
  })

  it('a Claude pane whose only child is the poll has no background task and is not "monitoring"', () => {
    const t = paneProcessTasks(rows(), SHELL, 'claude')
    expect(t.agentPid).toBe(AGENT)
    expect(t.agentTasks).toEqual([])
    expect(monitoringFrom(rows(), { shellPid: SHELL, kind: 'claude' }, null, 1).active).toBe(false)
  })

  it('a real background task beside the poll still counts (only the poll is plumbing)', () => {
    const r = rows([{ pid: 14, ppid: AGENT, comm: '/bin/sleep', command: 'sleep 600' }])
    expect(paneProcessTasks(r, SHELL, 'claude').agentTasks.map((x) => x.command)).toEqual(['sleep 600'])
    expect(monitoringFrom(r, { shellPid: SHELL, kind: 'claude' }, null, 1).active).toBe(true)
  })
})

describe('315 (2b): a never-briefed node of a run that is over, with no transcript at all, ran no turn: no schedule to keep', () => {
  const missing: ScheduleEvidence = { active: true, unreadable: true, missing: true, evidence: ['transcript not found; cannot prove no schedule'] }
  const unreadable: ScheduleEvidence = { active: true, unreadable: true, evidence: ['transcript unreadable (EACCES); cannot prove no schedule'] }
  it('released only when all three hold: run over, never briefed, transcript missing', () => {
    expect(neverStartedNodeSchedule(missing, { over: true, briefed: false })).toEqual({ active: false, evidence: [] })
  })
  it('kept (fail closed) when the node was briefed, the run is live, the run is unknown, or the transcript exists but cannot be read', () => {
    expect(neverStartedNodeSchedule(missing, { over: true, briefed: true })).toBe(missing) // prod-daily-report "check": briefed, transcript gone
    expect(neverStartedNodeSchedule(missing, { over: false, briefed: false })).toBe(missing)
    expect(neverStartedNodeSchedule(missing, null)).toBe(missing)
    expect(neverStartedNodeSchedule(unreadable, { over: true, briefed: false })).toBe(unreadable)
  })
})
