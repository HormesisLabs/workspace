import { describe, expect, it } from 'vitest'
import { cleanupScheduledPanes, releasedClaims, type ScheduledRunRecord, type ScheduledCleanupHost } from './scheduled-pane-lifecycle'
import type { GcPane, ClosedAgentRecord } from '../agent-gc'

/**
 * 446 (2a, PM ruling 20 Oct): a scheduled run the reaper abandoned, or whose node's turn failed, releases its idle node
 * panes through the same restorable close as a completed run's, so its leftovers do not hold the next tick (310). Unlike
 * a completed run's, an unfinished edit may be in the tree: `unstaged-work` is not waived, and a working pane keeps
 * itself. Panes, records and the tree here are fixtures.
 */
const NOW = Date.now()
const record = (id: string, reason: 'abandoned' | 'failed' | 'stopped' = 'abandoned'): ScheduledRunRecord => ({
  runId: `r_${id}`, scheduled: true, startedAt: NOW - 3_700_000, finished: { ok: false, reason, at: NOW - 1000 },
  nodes: { capture: { paneId: id, sessionId: `s-${id}`, state: 'running' }, check: { state: 'pending' } },
})
function fixture(ids = ['a'], reason?: 'abandoned' | 'failed' | 'stopped') {
  const records = ids.map((id) => record(id, reason))
  const panes: GcPane[] = ids.map(id => ({ paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'p', group: 'Ops', state: 'idle', visible: false, suspended: false, pinned: false, conversationId: `c-${id}`, lastOutputAt: NOW - 3_000_000, lastHumanInputAt: 0, lastAgentOutputAt: NOW - 3_000_000 }))
  const closed: ClosedAgentRecord[] = []
  let dirty = false
  const host: ScheduledCleanupHost = {
    records: async () => records,
    guard: () => null,
    gc: {
      gather: async () => ({ interactions: [] }),
      snapshotNow: () => ({ now: Date.now(), panes, runs: [], assignments: [], interactions: [], isResumable: () => true, hasUnstagedWork: () => dirty }),
      prepareClose: async () => ({ transcriptPath: '/conversation.jsonl', cwd: '/repo' }),
      commitClosed: r => { closed.push(r) },
      close: (_tab, id) => { panes.splice(panes.findIndex(p => p.paneId === id), 1) },
      suspend: () => { throw new Error('must use restorable close') },
    },
  }
  return { host, panes, closed, dirty: () => { dirty = true } }
}

describe('446 2a: an abandoned or failed scheduled run releases its idle panes', () => {
  it.each(['abandoned', 'failed'] as const)('a %s run\'s idle node pane is closed restorably', async (reason) => {
    const f = fixture(['a'], reason)
    expect((await cleanupScheduledPanes(f.host, { dryRun: false })).map(x => x.outcome)).toEqual(['closed'])
    expect(f.panes).toHaveLength(0)
    expect(f.closed[0]).toMatchObject({ paneId: 'a', transcriptPath: '/conversation.jsonl' })
  })

  it('a stopped run (the human\'s) and a run that is not scheduled release nothing', async () => {
    expect(releasedClaims(record('a', 'stopped'))).toEqual([])
    expect(releasedClaims({ ...record('a'), scheduled: false })).toEqual([])
    expect(releasedClaims({ ...record('a'), finished: undefined })).toEqual([])
  })

  it('an unfinished run keeps a pane whose tree holds uncommitted work (not waived, unlike a completed run)', async () => {
    const f = fixture(); f.dirty()
    expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0]).toMatchObject({ outcome: 'kept', reason: expect.stringContaining('unstaged') })
    expect(f.panes).toHaveLength(1)
  })

  it('a pane still working is kept', async () => {
    const f = fixture(); f.panes[0].state = 'working'
    expect((await cleanupScheduledPanes(f.host, { dryRun: false }))[0].outcome).not.toBe('closed')
    expect(f.panes).toHaveLength(1)
  })

  it('claims carry the run and node, and are marked released', () => {
    expect(releasedClaims(record('a'))).toEqual([expect.objectContaining({ runId: 'r_a', nodeId: 'capture', paneId: 'a', sessionId: 's-a', released: true })])
  })
})
