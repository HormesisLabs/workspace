import { trackTempDir } from '../test-support/temp-dirs'
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMonitoringTracker, MONITORING_REFRESH_MS, monitoringWaits, type MonitoringProbe } from './agent-monitoring'
import { emptyScheduleState, scanScheduleLines, scheduleEvidence, TranscriptScheduleReader } from './pane-archive-signals'

/**
 * 422 (the agent, 12 Oct): a pane kept `monitoring` for minutes after its ScheduleWakeup had passed (measured: 121 s with
 * 16 idle panes, 286 s with 200; FACTS.md), because the display used the archive keep's 2 min grace and judged a
 * transcript only when the round-robin re-read it. For DISPLAY a passed wakeup is over: it leaves within one refresh.
 * A session cron or an unstopped Monitor may keep the state; the card then names what it waits on from a fixed table.
 */
const T0 = Date.parse('2026-10-12T18:00:00Z')
const rec = (at: number, item: unknown) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [item] } })
const wake = (id: string, delaySeconds: number) => ({ type: 'tool_use', id, name: 'ScheduleWakeup', input: { delaySeconds, prompt: 'check', reason: 'wait' } })
const stateOf = (...lines: string[]) => scanScheduleLines(emptyScheduleState(), lines)

describe('422: schedule evidence for display', () => {
  const one = stateOf(rec(T0, wake('w1', 60))), due = T0 + 60_000
  it('a pending wakeup counts until it is due, and not after', () => {
    expect(scheduleEvidence(one, due - 1000, { display: true })).toMatchObject({ active: true, waits: ['scheduled-check'] })
    expect(scheduleEvidence(one, due + 1000, { display: true }).active).toBe(false)
  })
  it('the archive keep (no display option) keeps its 2 min grace and reports safe fallback once the wakeup expires', () => {
    expect(scheduleEvidence(one, due + 119_000).active).toBe(true)
    expect(scheduleEvidence(one, due + 121_000)).toEqual({ active: false, evidence: [], processFallbackSafe: true })
  })
  it('wakeups that came at a steady pace do not keep the display state after the last one passed', () => {
    const periodic = stateOf(rec(T0, wake('a', 300)), rec(T0 + 300_000, wake('b', 300)), rec(T0 + 600_000, wake('c', 300)))
    expect(scheduleEvidence(periodic, T0 + 900_000 + 60_000).active, 'the keep: one more interval').toBe(true)
    expect(scheduleEvidence(periodic, T0 + 900_000 + 1000, { display: true }).active).toBe(false)
  })
  it('an autonomous /loop whose last wakeup passed is over for display', () => {
    const loop = stateOf(rec(T0, { ...wake('l1', 120), input: { delaySeconds: 120, prompt: '<<autonomous-loop-dynamic>>', reason: 'loop' } }))
    expect(scheduleEvidence(loop, T0 + 60_000, { display: true })).toMatchObject({ active: true, waits: ['scheduled-check'] })
    expect(scheduleEvidence(loop, T0 + 121_000, { display: true }).active).toBe(false)
  })
  it('a session cron and an unstopped Monitor keep it, and say which', () => {
    const cron = stateOf(rec(T0, { type: 'tool_use', id: 'c1', name: 'CronCreate', input: { cron: '*/5 * * * *', prompt: 'check', recurring: true } }))
    expect(scheduleEvidence(cron, T0 + 3_600_000, { display: true })).toMatchObject({ active: true, waits: ['scheduled-check'] })
    const mon = stateOf(rec(T0, { type: 'tool_use', id: 'm1', name: 'Monitor', input: { command: 'tail -f x.log', description: 'gate log' } }))
    expect(scheduleEvidence(mon, T0 + 3_600_000, { display: true })).toMatchObject({ active: true, waits: ['background-task'] })
  })
})

describe('422: the tracker', () => {
  const SHELL = 100
  const row = (pid: number, ppid: number, comm: string, command = comm) => ({ pid, ppid, comm, command })
  it('names what a monitoring pane waits on: a live process first, then a schedule', () => {
    const rows = [row(SHELL, 1, '-zsh'), row(200, SHELL, 'claude', 'claude'), row(203, 200, 'zsh', 'zsh gate.sh all')]
    const probe = { shellPid: SHELL, kind: 'claude' as const }
    expect(monitoringWaits(rows, probe, null)).toEqual(['background-task'])
    expect(monitoringWaits(rows, probe, { active: true, evidence: ['ScheduleWakeup due'], waits: ['scheduled-check'] })).toEqual(['background-task', 'scheduled-check'])
    expect(monitoringWaits([row(SHELL, 1, '-zsh'), row(200, SHELL, 'claude', 'claude')], probe, { active: true, evidence: ['x'], waits: ['scheduled-check'] })).toEqual(['scheduled-check'])
    expect(monitoringWaits(null, probe, null)).toEqual([])
  })

  it.each([16, 60, 200])('a passed wakeup leaves within one refresh, whatever the fleet (%i idle panes, real transcripts)', async fleet => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw422-')))
    const reader = new TranscriptScheduleReader()
    const tracker = new AgentMonitoringTracker({ readRows: async () => [], scheduleFor: (p, now, o) => reader.evidenceFor(p, now, o), scheduleCached: (p, now, o) => reader.cachedEvidence(p, now, o) })
    const probes: MonitoringProbe[] = Array.from({ length: fleet }, (_, i) => {
      const path = join(dir, `${i}.jsonl`)
      writeFileSync(path, (i === 0 ? rec(T0, wake('subject', 60)) : rec(T0 - 3_600_000, { type: 'text', text: 'quiet' })) + '\n')
      return { sessionId: `s${i}`, shellPid: 1000 + i, kind: 'claude', agentStartedAt: T0 - 7_200_000, transcriptPath: async () => path }
    })
    const due = T0 + 60_000
    let sawActive = false, clearedAt = -1
    for (let now = T0 + 1000; now <= due + 10 * 60_000 && clearedAt < 0; now += MONITORING_REFRESH_MS) {
      await tracker.refresh(probes, now)
      const active = tracker.get('s0', now)?.active === true
      if (active) { sawActive = true; expect(tracker.waitOf('s0', now)).toBe('scheduled-check') }
      else if (sawActive && now > due) clearedAt = now
    }
    expect(sawActive).toBe(true)
    expect(clearedAt - due).toBeLessThanOrEqual(MONITORING_REFRESH_MS)
    expect(tracker.waitOf('s0', clearedAt)).toBeNull()
  })
})
