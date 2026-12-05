import type { TerminalTab } from '../stores/terminalStore'
import { tabArchiveState } from './pane-archive'

/**
 * Retired tabs (docs/PLAN-AUTO-RETIRE.md): archived by the retire pass, with a
 * record written first. They stay under THEIR GROUP as one collapsed
 * "Retired · N" row — the group still tells the truth about who worked in it —
 * instead of falling into the project's Archived group with everything else.
 *
 * One predicate for the sidebar, Home's group counts and the tab menu, so no
 * two of them can disagree about the same tab.
 */
export function isRetiredTab(tab: Pick<TerminalTab, 'tree' | 'graphRun'>): boolean {
  if (tab.graphRun) return false
  const s = tabArchiveState(tab.tree)
  return s.fullyArchived && s.archived.every((l) => l.archived?.reason === 'retire')
}

/** Retired tab counts per `${projectKey}::${group}` — Home's group header glyph. Ungrouped retired tabs count under 'Ungrouped'. */
export function retiredCountsByGroup(tabs: Iterable<TerminalTab>, projectKey: (domainId: string | null) => string | null = (id) => id): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of tabs) {
    if (!isRetiredTab(t)) continue
    const key = projectKey(t.domainId)
    if (key === null) continue
    const k = `${key}::${t.group?.trim() || 'Ungrouped'}`
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}
