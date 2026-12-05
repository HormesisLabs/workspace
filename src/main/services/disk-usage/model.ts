import type { DiskDay, ProjectDiskUsage } from '../../../shared/disk-usage'
export type { DiskDay, ProjectDiskUsage, DiskUsageReport } from '../../../shared/disk-usage'
export const DEFAULT_PROJECT_DISK_BUDGET = 20e9
export function diskGrowth(current: DiskDay, previous?: DiskDay | null): { name: string; bytes: number }[] {
  if (!previous || Date.parse(current.day) - Date.parse(previous.day) !== 86400000) return []
  return Object.entries(current.classes).flatMap(([name, bytes]) => {
    const old = previous.classes[name]
    return bytes !== null && old != null && bytes > old ? [{ name, bytes: bytes - old }] : []
  }).sort((a, b) => b.bytes - a.bytes).slice(0, 5)
}
/**
 * A queued message wakes an archived or asleep pane (tab-store `wakeArchivedSession`) and only parks at a lead queued for a
 * slot (its process is not running yet, pty-manager `suspendedUntilReveal`/`pendingAutoCommand`): those leads are left to Health.
 */
export function budgetWarningTarget(leaf: { sessionId?: string | null; archived?: unknown; restoring?: unknown } | null | undefined, session: { suspendedUntilReveal?: boolean; pendingAutoCommand?: unknown } | null | undefined): string | null {
  if (!leaf?.sessionId || leaf.archived || leaf.restoring || !session || session.suspendedUntilReveal || session.pendingAutoCommand) return null
  return leaf.sessionId
}
export function diskBudget(parts: Pick<ProjectDiskUsage, 'workerTrees' | 'scratch' | 'sessionTemp'>, budgetBytes: number): { bytes: number | null; exceeded: boolean } {
  const values = Object.values(parts)
  if (values.some(v => v === null || !Number.isFinite(v) || v < 0)) return { bytes: null, exceeded: false }
  const bytes = (values as number[]).reduce((a, b) => a + b, 0)
  return { bytes, exceeded: Number.isFinite(budgetBytes) && budgetBytes > 0 && bytes > budgetBytes }
}
