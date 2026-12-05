import { app } from 'electron'
import { readdir, readFile, stat } from 'fs/promises'
import { statSync, type Stats } from 'fs'
import { join } from 'path'
import { routingLeadMembership } from '../../../shared/lead-membership'
import { liveGcHost } from '../agent-gc-host'
import { archiveSnapshotNow, gatherArchive, type ArchiveGathered } from '../pane-archive-host'
import { evaluateAgentForArchive } from '../pane-archive'
import { tabStore } from '../tab-store'
import { getLogger } from '../logger'
import { getRunStatus } from './runner'
import { cleanupScheduledPanes, closableClaims, SCHEDULED_WAIVED_KEEPS, type ScheduledRunRecord, type ScheduledPaneClaim } from './scheduled-pane-lifecycle'

const lastChecked = new Map<string, number>()
const recordCache = new Map<string, { stamp: string; row: ScheduledRunRecord; bytes: number }>()
let recordCacheBytes = 0
const RECORD_CACHE_BYTES = 16 * 1024 * 1024
function forgetRecord(path: string): void {
  recordCacheBytes -= recordCache.get(path)?.bytes ?? 0
  recordCache.delete(path)
}
const fingerprint = (s: Stats) => `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`

/** File reads precede the GC's live recheck. No deletion of snapshots, reports,
 * transcripts, worktrees, or archives is part of pane lifecycle cleanup. */
export async function runScheduledPaneCleanup(opts: { dryRun?: boolean } = {}) {
  const paths = new Map<string, { path: string; stamp: string; row: ScheduledRunRecord }>()
  let selected: ScheduledPaneClaim | undefined
  let gathered: ArchiveGathered | undefined
  return cleanupScheduledPanes({
    records: async () => {
      const rows: ScheduledRunRecord[] = []
      const seen = new Set<string>()
      const dir = join(app.getPath('userData'), 'graph-runs')
      for (const folder of [dir, join(dir, 'archive')]) {
        let names: string[]
        try { names = await readdir(folder) } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw err
        }
        for (const file of names) {
          if (!/^r_[a-z0-9_]+\.json$/.test(file)) continue
          const path = join(folder, file)
          seen.add(path)
          const before = await stat(path)
          if (before.size > 8 * 1024 * 1024) throw new Error('run snapshot exceeds 8 MiB')
          const stamp = fingerprint(before)
          const cached = recordCache.get(path)
          let row: ScheduledRunRecord
          if (cached?.stamp === stamp) row = cached.row
          else {
            row = JSON.parse(await readFile(path, 'utf8')) as ScheduledRunRecord
            if (fingerprint(await stat(path)) !== stamp) throw new Error('run snapshot changed during read')
            if (`${row.runId}.json` !== file || !row.nodes) throw new Error(`invalid run snapshot ${file}`)
            forgetRecord(path)
            recordCache.set(path, { stamp, row, bytes: before.size })
            recordCacheBytes += before.size
            // Archive history can grow forever; the optimization must not retain it forever.
            while (recordCacheBytes > RECORD_CACHE_BYTES || recordCache.size > 2048) {
              forgetRecord(recordCache.keys().next().value!)
            }
            // Large archives must yield between parses even on a warm filesystem.
            await new Promise<void>(resolve => setImmediate(resolve))
          }
          if (!closableClaims(row).length) continue
          paths.set(row.runId, { path, stamp, row })
          rows.push(row)
        }
      }
      for (const path of recordCache.keys()) if (!seen.has(path)) forgetRecord(path)
      return rows.sort((a, b) => a.finished!.at - b.finished!.at)
    },
    order: claims => {
      const present = claims.filter(c => !!tabStore.findPaneById(c.paneId))
      const ids = new Set(present.map(c => c.paneId))
      for (const id of lastChecked.keys()) if (!ids.has(id)) lastChecked.delete(id)
      return present.sort((a, b) => (lastChecked.get(a.paneId) ?? 0) - (lastChecked.get(b.paneId) ?? 0))
    },
    prepare: claim => { selected = claim; gathered = undefined; if (opts.dryRun === false) lastChecked.set(claim.paneId, Date.now()) },
    gc: {
      ...liveGcHost,
      gather: async () => {
        if (!selected) throw new Error('no scheduled pane selected')
        gathered = await gatherArchive(undefined, new Set([selected.paneId]))
        return gathered.gc
      },
      snapshotNow: g => {
        return liveGcHost.snapshotNow(g)
      },
    },
    guard: (claim, snapshot) => {
      const prepared = paths.get(claim.runId)
      if (!prepared || !gathered) return 'run/archive evidence missing'
      // Revalidate the exact asynchronously read file at the no-await close boundary.
      // A rewritten/replaced record is kept, never trusted from the cache.
      if (fingerprint(statSync(prepared.path)) !== prepared.stamp) return 'durable run ownership/outcome changed'
      const disk = prepared.row
      const current = closableClaims(disk).find(c => c.nodeId === claim.nodeId)
      if (!current || JSON.stringify(current) !== JSON.stringify(claim)) return 'durable run ownership/outcome changed'
      const live = getRunStatus(claim.runId) as { finished?: { ok: boolean; reason?: string }; nodes?: Record<string, { paneId?: string; sessionId?: string; state: string; undelivered?: unknown }> } | null
      // 446 (2a): a released claim needs the run still over with the outcome on disk; a completed one, its node passed.
      if (live && claim.released && (!live.finished || live.finished.ok || live.finished.reason !== disk.finished?.reason
        || live.nodes?.[claim.nodeId]?.paneId !== claim.paneId || live.nodes[claim.nodeId].sessionId !== claim.sessionId)) return 'run was reopened or reassigned'
      if (live && !claim.released && (!live.finished?.ok || live.finished.reason !== 'completed' || live.nodes?.[claim.nodeId]?.state !== 'passed'
        || live.nodes[claim.nodeId].paneId !== claim.paneId || live.nodes[claim.nodeId].sessionId !== claim.sessionId || live.nodes[claim.nodeId].undelivered)) return 'run was reopened or reassigned'
      const others = getRunStatus() as Array<{ runId: string; nodes: Record<string, { paneId?: string }> }>
      if (others.some(r => r.runId !== claim.runId && Object.values(r.nodes).some(n => n.paneId === claim.paneId))) return 'pane belongs to another run'
      const found = tabStore.findPaneById(claim.paneId)
      const tab = found && tabStore.get(found.tabId)
      if (!found || !tab || found.leaf.sessionId !== claim.sessionId) return 'pane identity changed'
      if (routingLeadMembership({ group: tab.group, agentIdentity: found.leaf.agentIdentity, leftLeadAt: found.leaf.leftLeadAt }) || found.leaf.permaAgentId) return 'durable lead/perma role'
      if (tab.lastInteractionAt && tab.lastInteractionAt >= claim.startedAt) return 'human interacted with the tab since the run started'
      const archive = archiveSnapshotNow(gathered, snapshot)
      const pane = snapshot.panes.find(p => p.paneId === claim.paneId)
      if (!pane) return 'pane gone'
      const keep = evaluateAgentForArchive(archive, pane, { olderThanMs: 0 }).keeps.filter(k => claim.released || !SCHEDULED_WAIVED_KEEPS.has(k.code))
      return keep.length ? keep.map(k => `${k.code}: ${k.detail}`).join('; ') : null
    },
  }, opts).then(results => {
    if (results.length) getLogger('graph-lifecycle').info(`scheduled pane cleanup dryRun=${opts.dryRun !== false} closed=${results.filter(r => r.outcome === 'closed').length} kept=${results.filter(r => r.outcome === 'kept').length}`)
    return results
  })
}
