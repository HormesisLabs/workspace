import type { HomeDrawerSpec } from './HomeDrawer'

/**
 * 557: the map's drawer chips ("▣ tasks", "↗ open") appear once their list has had something, and then stay. A brand-new
 * workspace's top row read "0 tasks · 0 open · 0 past runs" before the human had done anything (526 REPORT rank 5);
 * a list that has had a row is a place he may want back, even at 0. Remembered per drawer (this viewer's browser
 * storage), so a chip appears once, at its first row, and never comes and goes with the count.
 */
const KEY = (id: string) => `hw.home.drawer.seen.${id}`
const seen = new Set<string>()
/** What storage said, read once per drawer per process: the map renders often, and a storage read is synchronous. */
const stored = new Map<string, boolean>()
function storedSeen(id: string): boolean {
  let v = stored.get(id)
  if (v === undefined) {
    v = false
    try { v = localStorage.getItem(KEY(id)) === '1' } catch { /* storage unavailable: decided by the list alone */ }
    stored.set(id, v)
  }
  return v
}

export function drawerChipShown(spec: Pick<HomeDrawerSpec, 'id' | 'count' | 'listed' | 'groups'>): boolean {
  if (seen.has(spec.id)) return true
  const wasStored = storedSeen(spec.id)
  const hasHad = wasStored || spec.count > 0 || (spec.listed ?? 0) > 0 || spec.groups.some((g) => g.rows.length > 0)
  if (!hasHad) return false
  seen.add(spec.id)
  if (!wasStored) { try { localStorage.setItem(KEY(spec.id), '1') } catch { /* remembered for this session only */ } }
  return true
}

/** Tests: forget what this process has seen and read. */
export function resetDrawerSeenForTests(): void { seen.clear(); stored.clear() }
