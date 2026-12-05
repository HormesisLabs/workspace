/**
 * 357 (PM, 3 Dec): a lead closed its four conversation-less panes with 8-character pane ids.
 * `workspace.layout.closePane` answered `ok` and closed nothing (`tabStore.closePane` returns null for an unknown tab, which
 * the route read as "tab removed", and leaves the tree as it was for an unknown pane), and `workspace.agents.archive`
 * answered "pane is gone or holds no terminal". An id given to either is now the full id or a unique prefix of one
 * (`MIN_PREFIX` characters or more); an ambiguous or unknown one is refused by name and nothing is done.
 *
 * Pure: the routes pass the tabs (`tabStore.list()`).
 */
import { leaves, type SplitNode } from '../../shared/splitTree'

/** Fewer characters than this never match as a prefix: "a" is a typo, not an address. */
export const MIN_PREFIX = 4

export type IdRefusal = { ok: false; status: 404 | 409; code: 'unknown-id' | 'ambiguous-id'; error: string }
export type IdMatch = { ok: true; id: string } | IdRefusal

const LIST_MAX = 5

/** The id that is `given`, or the one id that starts with it (case-insensitive), else a refusal naming why. */
export function resolveIdPrefix(given: string, ids: Iterable<string>, what: string): IdMatch {
  const want = given.trim()
  const all = [...ids]
  if (want && all.includes(want)) return { ok: true, id: want }
  const low = want.toLowerCase()
  const hits = want.length >= MIN_PREFIX ? [...new Set(all.filter((id) => id.toLowerCase().startsWith(low)))] : []
  if (hits.length === 1) return { ok: true, id: hits[0] }
  if (hits.length > 1) {
    const shown = hits.slice(0, LIST_MAX).join(', ') + (hits.length > LIST_MAX ? `, +${hits.length - LIST_MAX} more` : '')
    return { ok: false, status: 409, code: 'ambiguous-id', error: `"${want}" starts ${hits.length} ${what} ids (${shown}): give more of the id` }
  }
  const short = want.length < MIN_PREFIX && want.length > 0 ? ` (a prefix needs at least ${MIN_PREFIX} characters)` : ''
  return { ok: false, status: 404, code: 'unknown-id', error: `no ${what} has the id "${want}" or an id starting with it${short}` }
}

export interface TabLike { id: string; tree: SplitNode }

/** closePane's target: the tab and the pane, each its full id or a unique prefix, and the pane must be in that tab. */
export function resolveTabPane(tabId: string, paneId: string, tabs: readonly TabLike[]): { ok: true; tabId: string; paneId: string } | IdRefusal {
  const tab = resolveIdPrefix(tabId, tabs.map((t) => t.id), 'tab')
  if (!tab.ok) return tab
  const inTab = leaves(tabs.find((t) => t.id === tab.id)!.tree).map((l) => l.id)
  const pane = resolveIdPrefix(paneId, inTab, `pane in tab ${tab.id}`)
  if (pane.ok) return { ok: true, tabId: tab.id, paneId: pane.id }
  // Name the tab it is really in, when the id names one pane elsewhere.
  const elsewhere = resolveIdPrefix(paneId, tabs.flatMap((t) => leaves(t.tree).map((l) => l.id)), 'pane')
  if (pane.code === 'unknown-id' && elsewhere.ok) {
    const owner = tabs.find((t) => leaves(t.tree).some((l) => l.id === elsewhere.id))!
    return { ok: false, status: 404, code: 'unknown-id', error: `pane ${elsewhere.id} is in tab ${owner.id}, not in tab ${tab.id}: nothing was closed` }
  }
  return pane
}

/** agents.archive's targets: every id resolved, or one refusal naming each id that could not be (nothing is done). */
export function resolvePaneIds(paneIds: readonly string[], tabs: readonly TabLike[]): { ok: true; paneIds: string[] } | IdRefusal {
  const all = tabs.flatMap((t) => leaves(t.tree).map((l) => l.id))
  const out: string[] = []
  const misses: IdRefusal[] = []
  for (const id of paneIds) {
    const m = resolveIdPrefix(id, all, 'pane')
    if (m.ok) out.push(m.id)
    else misses.push(m)
  }
  if (!misses.length) return { ok: true, paneIds: out }
  const status = misses.some((m) => m.status === 409) ? 409 : 404
  return { ok: false, status, code: status === 409 ? 'ambiguous-id' : 'unknown-id', error: `${misses.map((m) => m.error).join('; ')}. Nothing was archived.` }
}
