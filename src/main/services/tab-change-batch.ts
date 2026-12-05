import { limitNoticeLifecycleChanged } from './limit-notice-events'
import { BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { TIERS_SLICE, TIERS_SLICE_GAP_MS, type TabTiers } from '../../shared/tab-tiers'
export type TabChange = { id: string; kind: 'added' | 'updated' | 'removed' }
let depth = 0
const pending = new Map<string, TabChange>()
// 514: tabs whose tier projection (shared/tab-tiers) goes out with this flush. Every row change is one (a wake clears a
// stamp with the archive); a tier-only change (`broadcastTierChange`) is ONLY one, so no tab row is refetched for it.
const pendingTiers = new Set<string>()
let projectTiers: ((tabId: string) => TabTiers) | null = null
/** The tab store's projection of a tab's current stamps (registered once by tab-store). */
export function setTierProjector(fn: ((tabId: string) => TabTiers) | null): void { projectTiers = fn }
function send(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload)
}
/**
 * T-X9K1PJ (537's typing spike): one `tabs:tiers-changed` of 1,141 projections made the sidebar re-file 1,141 rows in ONE
 * synchronous React commit (1.4 s on a loaded host, 50–100 ms calm) and a key typed meanwhile waited behind it. The
 * projections now go out in ordered slices of at most TIERS_SLICE, the first at once, the rest TIERS_SLICE_GAP_MS apart.
 * The gap is what caps a commit: behind the renderer's `useDeferredValue` read, slices that arrive within one render
 * restart it and leave as ONE commit (r2, Opus S1: `setImmediate` pacing gave a 896-row commit; 120 ms gives 128-row
 * commits, `archiveTierStore.x9k1pj.test.tsx`). 1,141 stamps take ~1 s. One ordered stream still (514): a flush while
 * slices are pending appends to it.
 */
export { TIERS_SLICE, TIERS_SLICE_GAP_MS }
const tiersOutbox: TabTiers[] = []
let tiersDrain: ReturnType<typeof setTimeout> | null = null
function sendTiersSlice(): void {
  tiersDrain = null
  if (!tiersOutbox.length) return
  send(IPC.TABS_TIERS_CHANGED, tiersOutbox.splice(0, TIERS_SLICE))
  if (tiersOutbox.length) { tiersDrain = setTimeout(sendTiersSlice, TIERS_SLICE_GAP_MS); tiersDrain.unref?.() }
}
function flushTiers(): void {
  if (!pendingTiers.size) return
  const ids = [...pendingTiers]
  pendingTiers.clear()
  if (!projectTiers) return
  // The projection is taken now, at flush, whatever slice carries it.
  for (const id of ids) tiersOutbox.push(projectTiers(id))
  if (!tiersDrain) sendTiersSlice()
}
/** Tests: every queued slice goes out now. */
export function flushTiersNow(): void {
  if (tiersDrain) clearTimeout(tiersDrain)
  tiersDrain = null
  while (tiersOutbox.length) send(IPC.TABS_TIERS_CHANGED, tiersOutbox.splice(0, TIERS_SLICE))
}
export function broadcastTabChange(id: string, kind: TabChange['kind']): void {
  limitNoticeLifecycleChanged()
  pendingTiers.add(id)
  if (depth) {
    const previous = pending.get(id)
    pending.set(id, { id, kind: previous?.kind === 'added' && kind === 'updated' ? 'added' : kind })
    return
  }
  send(IPC.TAB_CHANGED, { id, kind })
  flushTiers()
}
/** 514: only the tab's archive-tier / main-lead stamps changed: the renderer gets its projection, not a row refetch. */
export function broadcastTierChange(id: string): void {
  pendingTiers.add(id)
  if (!depth) flushTiers()
}
/** Synchronous mutation scope: flush even on partial failure; never hold across await. */
export function batchTabChanges<T>(mutate: () => T): T {
  depth++
  try { return mutate() } finally {
    if (--depth === 0) {
      if (pending.size) {
        const changes = [...pending.values()]
        pending.clear()
        send(IPC.TABS_CHANGED, changes)
      }
      flushTiers()
    }
  }
}
