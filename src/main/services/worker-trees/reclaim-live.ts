import { execFile } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { lanes } from '../lanes/host'
import { Reclaimer, type ReclaimLane } from './reclaim'
import type { TreeRecord } from './sweep'
import { command } from './reclaim-files'
import { tabStore } from '../tab-store'
import { buildCommit } from '../build-commit'
import { isOpenLane } from '../lanes/machine'
import { getLogger } from '../logger'
import { noteLsofFailure, type LsofLogSink } from '../lsof-missing'

/** 717: the parties of open lanes: their archived panes keep their folders. */
export function openLaneParties(): Set<string> {
  return new Set(lanes().list().filter(isOpenLane).flatMap(l => [l.owner.paneId, l.reviewer.paneId, l.additionalReviewer?.paneId]).filter((id): id is string => !!id))
}

/** Read only: open/ambiguous lanes never become cleanup authority. A dropped lane needs its kept bundle, or (717) its
 *  tree's HEAD must be in the installed build. The owner may be archived (no process; its tree can be restored), never
 *  awake, and never a party to an open lane. */
export function reclaimLane(record: TreeRecord): ReclaimLane | null {
  const matches = lanes().list().filter(l => l.artifacts.branch?.main === record.main && l.artifacts.branch.name === record.branch)
  if (matches.length !== 1) return null
  const lane = matches[0]
  if (!lane.owner.paneId || tabStore.paneAwake(lane.owner.paneId) || openLaneParties().has(lane.owner.paneId)) return null
  if (lane.state !== 'shipped' && lane.state !== 'dropped') return null
  const recorded = lane.state === 'shipped' ? lane.shippedIn?.sha ?? lane.artifacts.merged?.commit : lane.keptWork?.head
  // 717: no recorded proof: the installed build's commit stands in, and the preview proves HEAD is in it.
  const proof = recorded ?? buildCommit()
  if (!proof) return null
  return { id: lane.id, owner: lane.owner.name ?? lane.owner.paneId, state: lane.state, proof, ...(recorded ? {} : { released: true }), ...(lane.keptWork?.bundle ? { bundle: lane.keptWork.bundle } : {}) }
}

/** Failure, permission warning, truncation and timeout all mean in use. Never treat partial lsof output as clear.
 *  A missing lsof binary is a failure like any other ("cannot tell"), and the log says so once. */
export interface OpenFilesIo {
  run?: (cmd: string, args: string[], opts: { timeout: number; maxBuffer: number }, done: (err: unknown, stdout: string, stderr: string) => void) => unknown
  platform?: NodeJS.Platform
  log?: LsofLogSink
}
export const reclaimOpenFiles = (path: string, io: OpenFilesIo = {}): Promise<boolean> => new Promise(resolve => {
  const run = io.run ?? execFile
  run('lsof', ['-n', '-P', '-Fn', '+D', path], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    const code = (err as (Error & { code?: number | string; killed?: boolean }) | null)
    if (code) noteLsofFailure(code, io.log ?? getLogger('worker-trees'), io.platform)
    resolve(!!stdout || !!stderr || !!(code && (code.code !== 1 || code.killed)))
  })
})

/** Actual available filesystem blocks (df), not du or an estimate of exclusive APFS blocks. */
export async function reclaimFreeBytes(path: string): Promise<number> {
  const text = await command('df', ['-Pk', path], path)
  const fields = text.split('\n').at(-1)!.trim().split(/\s+/)
  const bytes = Number(fields[3]) * 1024
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error('free-space reading unavailable')
  return bytes
}

let service: Reclaimer | undefined
export function workerTreeReclaimer(paneCwds: () => string[] | null): Reclaimer {
  return service ??= new Reclaimer({ base: app.getPath('userData'), roots: [join(app.getPath('userData'), 'worker-trees')],
    now: Date.now, paneCwds, lane: reclaimLane, openFiles: reclaimOpenFiles, freeBytes: reclaimFreeBytes })
}
