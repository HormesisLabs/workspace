import { describe, expect, it } from 'vitest'
import { cleanupScheduledPanes, scheduledClaims, scheduledProvenance, type ScheduledRunRecord, type ScheduledCleanupHost } from './scheduled-pane-lifecycle'
import type { GcPane, ClosedAgentRecord } from '../agent-gc'

const NOW = Date.now()
const record = (id: string): ScheduledRunRecord => ({ runId: `r_${id}`, scheduled: true, startedAt: NOW - 10_000, finished: { ok: true, reason: 'completed', at: NOW - 1000 }, nodes: { a: { paneId: id, sessionId: `s-${id}`, state: 'passed', reportAt: NOW - 2000, latestReport: 'DELIVERED: report.md' } } })
function fixture(ids = ['a']) {
  const records = ids.map(record)
  const panes: GcPane[] = ids.map(id => ({ paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'codex', title: id, projectId: 'p', group: 'Ops', state: 'idle', visible: false, suspended: false, pinned: false, conversationId: `c-${id}`, lastOutputAt: NOW - 1000, lastHumanInputAt: 0, lastAgentOutputAt: NOW - 1000 }))
  const closed: ClosedAgentRecord[] = [], events: string[] = []
  let race: (() => void) | undefined
  let guard = () => null as string | null
  let dirty = false, diskFails = false
  const host: ScheduledCleanupHost = {
    records: async () => records,
    guard: () => guard(),
    gc: {
      gather: async () => ({ interactions: [] }),
      snapshotNow: () => ({ now: Date.now(), panes, runs: [], assignments: [], interactions: [], isResumable: () => true, hasUnstagedWork: () => dirty }),
      prepareClose: async () => { race?.(); return { transcriptPath: '/conversation.jsonl', cwd: '/repo' } },
      commitClosed: r => { if (diskFails) throw new Error('disk full'); closed.push(r); events.push(`record:${r.paneId}`) },
      close: (_tab, id) => { events.push(`close:${id}`); panes.splice(panes.findIndex(p => p.paneId === id), 1) },
      suspend: () => { throw new Error('must use restorable close') },
    },
  }
  return { host, panes, records, closed, events, race: (fn: () => void) => { race = fn }, guard: (fn: () => string | null) => { guard = fn }, dirty: () => { dirty = true }, diskFails: () => { diskFails = true } }
}

describe('scheduled run lifecycle through real GC execution', () => {
  it('sequential runs release eligible panes only after durable restorable records, retaining reports', async () => {
    const f = fixture(['a', 'b', 'c'])
    expect((await cleanupScheduledPanes(f.host, { dryRun: false })).map(x => x.outcome)).toEqual(['closed', 'closed', 'closed'])
    expect(f.events).toEqual(['record:a', 'close:a', 'record:b', 'close:b', 'record:c', 'close:c'])
    expect(f.panes).toHaveLength(0)
    expect(f.closed.every(r => r.transcriptPath && r.resumeCommand.includes('resume'))).toBe(true)
    expect(f.records.every(r => r.nodes.a.latestReport === 'DELIVERED: report.md')).toBe(true)
    expect(await cleanupScheduledPanes(f.host, { dryRun: false })).toEqual([])
  })
  it('dry run and residue use the same eligibility without closing anything', async () => {
    const f = fixture()
    expect((await cleanupScheduledPanes(f.host))[0].outcome).toBe('eligible')
    expect(f.closed).toEqual([])
  })
  // 191: every graph pane ran in the BirdBite root (268 uncommitted entries
  // from other work), so `unstaged-work` kept all of them, every tick, forever.
  it('a dirty shared tree does not hold a completed scheduled pane; closing never touches the tree', async () => {
    const f = fixture(['a', 'b']); f.dirty()
    expect((await cleanupScheduledPanes(f.host, { dryRun: false })).map(x => x.outcome)).toEqual(['closed', 'closed'])
    expect(f.panes).toHaveLength(0)
  })
  it('only the dirty-tree keep is waived: an unresumable conversation still holds the pane', async () => {
    const f = fixture(); f.dirty()
    const gc = f.host.gc, snap = gc.snapshotNow
    f.host.gc = { ...gc, snapshotNow: g => ({ ...snap(g), isResumable: () => false }) }
    expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0]).toMatchObject({ outcome: 'kept', reason: expect.stringContaining('not-resumable') })
    expect(f.panes).toHaveLength(1)
  })
  it('a failed durable record never releases a pane', async () => {
    const f = fixture(); f.diskFails()
    expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0].outcome).toBe('failed')
    expect(f.events).toEqual([])
    expect(f.panes).toHaveLength(1)
  })
  it.each(['running', 'awaiting-verify', 'failed', 'pending'])('does not close %s nodes', async state => {
    const f = fixture(); f.records[0].nodes.a.state = state
    expect(await cleanupScheduledPanes(f.host, { dryRun: false })).toEqual([])
    expect(f.panes).toHaveLength(1)
  })
  it.each(['human', 'session', 'ownership', 'working'])('rechecks %s changes during asynchronous close preparation', async which => {
    const f = fixture()
    f.race(() => {
      if (which === 'human') f.panes[0].lastHumanInputAt = NOW - 4000
      if (which === 'session') f.panes[0].sessionId = 'replacement'
      if (which === 'ownership') f.guard(() => 'reassigned')
      if (which === 'working') f.panes[0].state = 'working'
    })
    expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0].outcome).not.toBe('closed')
    expect(f.closed).toEqual([])
    expect(f.panes).toHaveLength(1)
  })
  it('bounds actual closure attempts to four even if the caller asks for more', async () => {
    const f = fixture(['a', 'b', 'c', 'd', 'e', 'f']); f.diskFails()
    expect(await cleanupScheduledPanes(f.host, { dryRun: false, limit: 100 })).toHaveLength(4)
    expect(f.panes).toHaveLength(6)
  })
  // 191: ~80 residue panes came from runs written before `scheduled` was
  // persisted. The record's own schedule and start minute identify them.
  describe('legacy records without explicit provenance', () => {
    const at = (iso: string) => new Date(iso).getTime()
    const legacy = (schedule: string, startedAt: number, extra: Partial<ScheduledRunRecord> = {}): ScheduledRunRecord => ({
      runId: 'r_legacy', startedAt, graph: { schedule }, finished: { ok: true, reason: 'completed', at: startedAt + 60_000 },
      nodes: { a: { paneId: 'a', sessionId: 's-a', state: 'passed', reportAt: startedAt + 30_000, latestReport: 'DELIVERED: x' } }, ...extra,
    })
    const fired = at('2026-09-23T21:20:41') // 20 21-23,0-7: the scheduler's minute, seconds into the tick
    it('a start in a minute its own schedule matches, with no launcher, is the scheduler', () => {
      expect(scheduledProvenance(legacy('20 21-23,0-7 * * *', fired))).toBe(true)
      expect(scheduledClaims(legacy('20 21-23,0-7 * * *', fired))).toHaveLength(1)
    })
    it('a start off the schedule (the Run button) is not', () => {
      expect(scheduledProvenance(legacy('20 21-23,0-7 * * *', at('2026-09-23T21:24:02')))).toBe(false)
      expect(scheduledClaims(legacy('20 21-23,0-7 * * *', at('2026-09-23T21:24:02')))).toEqual([])
    })
    it.each([
      ['launchedBy', { launchedBy: { sessionId: 's', paneId: 'p' } }],
      ['parentRunId', { parentRunId: 'r_parent' }],
      ['requestKey', { requestKey: 'k' }],
    ] as const)('an agent-started run (%s) is not, even on a matching minute', (_k, extra) => {
      expect(scheduledProvenance(legacy('20 21-23,0-7 * * *', fired, extra))).toBe(false)
    })
    it('explicit provenance always wins, and unparseable schedules are not evidence', () => {
      expect(scheduledProvenance(legacy('20 21-23,0-7 * * *', fired, { scheduled: false }))).toBe(false)
      expect(scheduledProvenance(legacy('not a cron', fired))).toBe(false)
      expect(scheduledProvenance({ ...legacy('20 21-23,0-7 * * *', fired), graph: undefined })).toBe(false)
    })
    it('the cleanup closes an identified legacy pane like any other', async () => {
      const f = fixture(); f.records[0] = legacy('20 21-23,0-7 * * *', fired)
      f.panes[0].lastOutputAt = f.panes[0].lastAgentOutputAt = fired + 30_000
      expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0].outcome).toBe('closed')
    })
  })
})


it('a nonfinite requested ceiling cannot disable the cleanup bound', async () => {
  const f = fixture(['a', 'b', 'c', 'd', 'e', 'f'])
  expect(await cleanupScheduledPanes(f.host, { dryRun: false, limit: Number.NaN })).toHaveLength(4)
  expect(f.panes).toHaveLength(2)
})
