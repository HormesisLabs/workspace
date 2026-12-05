import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { cleanupStaleRuns, staleReason, STALE_ARCHIVE_REASON, type StaleCleanupDeps } from './stale-run-cleanup'
import type { StaleRunView } from './runner'

// 310 (d): the one-shot cleanup of runs that are over but still hold live panes — dry run by default; applying stops
// and archives each run and archives its idle node panes through the normal archive path. Nothing is deleted.

const NOW = 1_000 * 3_600_000
const run = (id: string, over: Partial<StaleRunView> = {}): StaleRunView => ({
  runId: id, graph: 'founder-hourly-brief', root: '/r', scheduled: true, startedAt: NOW - 5 * 3_600_000, interrupted: false,
  nodes: [{ nodeId: 'brief', state: 'running', paneId: `p-${id}` }], ...over,
})

function harness(runs: StaleRunView[], opts: { live?: Record<string, boolean>; keeps?: Record<string, Array<{ code: string; detail: string }>> } = {}) {
  const calls = { stop: [] as string[], archiveRun: [] as Array<[string, string]>, evaluate: [] as string[][], archivePanes: [] as string[][] }
  const deps: StaleCleanupDeps = {
    now: () => NOW,
    runs: () => runs,
    stop: (id) => { calls.stop.push(id); return { ok: true } },
    archiveRun: (id, reason) => { calls.archiveRun.push([id, reason]); return { ok: true, archivedTo: `/ud/graph-runs/archive/${id}.json` } },
    paneLive: (paneId) => ({ live: opts.live?.[paneId] ?? true, title: paneId }),
    evaluate: async (ids) => { calls.evaluate.push(ids); return ids.map((paneId) => ({ paneId, wouldArchive: !(opts.keeps?.[paneId]?.length), keeps: opts.keeps?.[paneId] ?? [] })) },
    archivePanes: async (ids) => { calls.archivePanes.push(ids); return ids.map((paneId) => opts.keeps?.[paneId]?.length ? { paneId, outcome: 'kept', detail: opts.keeps[paneId].map(k => k.code).join(', ') } : { paneId, outcome: 'archived' }) },
  }
  return { deps, calls }
}

describe('which runs are stale', () => {
  it('over (abandoned, failed, stopped), orphaned, or unfinished past its limit; never completed or live', () => {
    expect(staleReason(run('a', { finished: { ok: false, reason: 'abandoned', at: NOW } }), NOW)).toBe('finished: abandoned')
    expect(staleReason(run('b', { finished: { ok: false, reason: 'failed', at: NOW } }), NOW)).toBe('finished: failed')
    expect(staleReason(run('c', { finished: { ok: false, reason: 'stopped', at: NOW } }), NOW)).toBe('finished: stopped')
    expect(staleReason(run('d', { interrupted: true, orphanedAt: NOW - 1 }), NOW)).toMatch(/orphaned/)
    expect(staleReason(run('e', { limitMinutes: 60, deadlineAt: NOW - 1 }), NOW)).toBe('unfinished past its 60-minute limit')
    expect(staleReason(run('f', { finished: { ok: true, reason: 'completed', at: NOW } }), NOW)).toBeNull()
    expect(staleReason(run('g', { limitMinutes: 60, deadlineAt: NOW + 1 }), NOW)).toBeNull() // live, within its limit
    expect(staleReason(run('h', { interrupted: true }), NOW)).toBeNull() // interrupted, still recoverable
  })
})

describe('cleanupStaleRuns', () => {
  const runs = () => [
    run('r_abandoned', { finished: { ok: false, reason: 'abandoned', at: NOW } }),
    run('r_orphan', { interrupted: true, orphanedAt: NOW - 1 }),
    run('r_stuck', { limitMinutes: 60, deadlineAt: NOW - 1 }),
    run('r_done', { finished: { ok: true, reason: 'completed', at: NOW } }),
    run('r_live', { limitMinutes: 60, deadlineAt: NOW + 60_000 }),
  ]

  it('DRY RUN by default: lists stale runs and their panes, changes nothing; its own run keep does not count', async () => {
    const { deps, calls } = harness(runs(), { keeps: {
      'p-r_stuck': [{ code: 'graph-node-open', detail: 'node brief of run r_stuck is running' }],
      'p-r_orphan': [{ code: 'recent-human-input', detail: 'typed 2 h ago' }],
    } })
    const r = await cleanupStaleRuns(deps)
    expect(r.dryRun).toBe(true)
    expect(r.runs.map((x) => x.runId)).toEqual(['r_abandoned', 'r_orphan', 'r_stuck'])
    expect(calls.stop).toEqual([]); expect(calls.archiveRun).toEqual([]); expect(calls.archivePanes).toEqual([])
    expect(r.runs[0].panes[0]).toMatchObject({ paneId: 'p-r_abandoned', action: 'would archive (resumable)' })
    expect(r.runs[1].panes[0].action).toBe('kept: recent-human-input: typed 2 h ago')
    expect(r.runs[2].actions).toEqual(['would stop', 'would archive the run (snapshot kept)'])
    expect(r.runs[2].panes[0].action).toBe('would archive (resumable)')
    expect(r.summary).toMatch(/^3 stale run\(s\); 2 pane\(s\) would be archived, 1 kept\. Dry run/)
  })

  it('dryRun:false: stops what still schedules, archives every stale run (snapshot kept), then archives its idle panes', async () => {
    const { deps, calls } = harness(runs(), { live: { 'p-r_orphan': false }, keeps: { 'p-r_stuck': [{ code: 'keep-alive', detail: 'kept alive' }] } })
    const r = await cleanupStaleRuns(deps, { dryRun: false })
    expect(calls.stop).toEqual(['r_stuck']) // interrupted and finished runs have nothing to stop
    expect(calls.archiveRun).toEqual([['r_abandoned', STALE_ARCHIVE_REASON], ['r_orphan', STALE_ARCHIVE_REASON], ['r_stuck', STALE_ARCHIVE_REASON]])
    expect(calls.archivePanes).toEqual([['p-r_abandoned'], ['p-r_stuck']]) // a pane already gone is not touched
    expect(r.runs.find((x) => x.runId === 'r_orphan')!.panes[0].action).toBe('not live (closed or archived already)')
    expect(r.runs.find((x) => x.runId === 'r_stuck')!.panes[0].action).toBe('kept: keep-alive')
    expect(r.runs.find((x) => x.runId === 'r_abandoned')!.actions).toEqual(['run archived to /ud/graph-runs/archive/r_abandoned.json'])
    expect(r.summary).toBe('3 stale run(s) handled; 1 pane(s) archived, 1 kept or failed.')
  })

  it('a refused stop or archive is reported, never thrown; panes are still offered to the archive policy', async () => {
    const { deps, calls } = harness([run('r_stuck', { limitMinutes: 60, deadlineAt: NOW - 1 })])
    deps.stop = () => ({ ok: false, error: 'run already finished' })
    deps.archiveRun = () => ({ ok: false, error: 'run supervises active child run r_kid' })
    const r = await cleanupStaleRuns(deps, { dryRun: false })
    expect(r.runs[0].actions).toEqual(['not stopped: run already finished', 'run not archived: run supervises active child run r_kid'])
    expect(calls.archivePanes).toEqual([['p-r_stuck']])
  })
})

describe('r2 (N1): the run\'s own keep is matched by its whole, escaped id', () => {
  it('an id is matched literally: its characters are never read as a pattern, and a longer id is another run', async () => {
    const { deps } = harness([run('r_a.b', { finished: { ok: false, reason: 'failed', at: NOW } })], { keeps: {
      'p-r_a.b': [{ code: 'graph-node-open', detail: 'node brief of run r_aXb is running' }, { code: 'graph-node-open', detail: 'node n of run r_a.bc is running' }, { code: 'coordinator', detail: 'coordinates run r_a.b' }],
    } })
    const r = await cleanupStaleRuns(deps)
    expect(r.runs[0].panes[0].action).toBe('kept: graph-node-open: node brief of run r_aXb is running; graph-node-open: node n of run r_a.bc is running')
  })
})

describe('the MCP tool', () => {
  const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
  it('is registered under agentGraphs, dry run unless dryRun is exactly false, and posts to the cleanup route', () => {
    expect(server).toContain("name: 'workspace.graph.cleanupStale'")
    // 408: tools are owned by FAMILY in mcp-server/tool-features.ts; every workspace.graph.* tool goes with agentGraphs.
    const families = readFileSync(resolve('mcp-server/tool-features.ts'), 'utf8')
    expect(families).toMatch(/agentGraphs: \{ match: \[\/\^workspace\\\.graph\\\.\/\] \}/)
    // 315: the tool also passes `force` (false unless exactly true).
    expect(server).toContain("case 'workspace.graph.cleanupStale':\n      return api('/api/graph/cleanup-stale', { method: 'POST', body: JSON.stringify({ dryRun: args.dryRun === false ? false : true, force: args.force === true }) })")
    expect(readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')).toMatch(/app\.post\('\/api\/graph\/cleanup-stale'[\s\S]{0,500}dryRun: body\.dryRun !== false, force: body\.force === true/)
  })
  it('says it never deletes snapshots, reports or transcripts', () => {
    expect(server).toMatch(/cleanupStale[\s\S]{0,1500}Never deletes snapshots, reports or transcripts/)
  })
})
