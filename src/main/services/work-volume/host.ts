import { app } from 'electron'
import { join } from 'path'
import { getWorkVolumeSync, getWorkVolumeProjectsSync } from '../settings'
import { chooseWorkRoot, SSD_ROOT } from './core'
import { safeWorkPath, ssdFacts } from './disk'
import { projectDirName } from '../worker-trees/plan'
import { pushToast } from '../toast'

export async function workRootFor(projectId: string | null): Promise<{ root: string; warning?: string }> {
  const choice = getWorkVolumeSync(projectId)
  const result = chooseWorkRoot(choice, join(app.getPath('userData'), 'worker-trees'),
    choice === 'ssd' ? await ssdFacts() : { mounted: false, safe: false, writable: false, freeBytes: null })
  if (result.warning) pushToast({ severity: 'warn', title: 'Work drive unavailable', detail: result.warning,
    attentionKey: 'work-volume:' + (projectId ?? 'unknown'), attentionClass: 'health', ttlMs: 0 })
  return result
}
/** Retain opted-out projects too: old work is not moved by changing the preference. */
export function externalScratchRoots(): string[] {
  return getWorkVolumeProjectsSync().map((id) => join(SSD_ROOT, projectDirName(id, id), 'scratch'))
}
export function availableExternalScratchRoots(): string[] { return externalScratchRoots().filter(safeWorkPath) }

/** A creation-time failure retries internally once, even if the drive reconnects meanwhile. */
export function internalWorkFallback(projectId: string | null, reason: string): { root: string; warning: string } {
  const warning = reason + '. New work uses internal storage; any unverified SSD partial is kept for inspection.'
  pushToast({ severity: 'warn', title: 'Work drive unavailable', detail: warning,
    attentionKey: 'work-volume:' + (projectId ?? 'unknown'), attentionClass: 'health', ttlMs: 0 })
  return { root: join(app.getPath('userData'), 'worker-trees'), warning }
}
