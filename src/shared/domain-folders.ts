import type { Domain } from './types'

/** Direct child domains of `parentId`. */
export function childrenOf(domains: Domain[], parentId: string): Domain[] {
  return domains.filter((d) => d.parentId === parentId)
}

/**
 * A "grouping folder" is an organizational container: it has child projects
 * but no project path of its own, so it hosts no work (terminals / claudes) —
 * only other projects. In the sidebar its caret collapses its children rather
 * than toggling a tab tree, and it is neither a tab-drop target nor selectable
 * as an active workspace (there'd be nothing to show).
 */
export function isGroupingFolder(domain: Domain, domains: Domain[]): boolean {
  return !domain.projectPath && childrenOf(domains, domain.id).length > 0
}

/**
 * First descendant project that has a real path (breadth-first). This is where
 * a folder's stray tabs get re-homed, and what to select when a folder would
 * otherwise be activated. Returns null if the folder contains no real project.
 */
export function firstProjectDescendant(folderId: string, domains: Domain[]): Domain | null {
  const queue = childrenOf(domains, folderId)
  while (queue.length > 0) {
    const d = queue.shift() as Domain
    if (d.projectPath) return d
    queue.push(...childrenOf(domains, d.id))
  }
  return null
}
