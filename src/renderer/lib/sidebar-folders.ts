/**
 * Per-folder expand/collapse state for the sidebar's grouping folders.
 *
 * State is per-domain in localStorage rather than one blob so a folder that
 * disappears (archived, deleted) can't strand an entry that outlives it, and
 * so two windows don't clobber each other's whole map on a single toggle.
 *
 * Rows own their own React state; the events below let something OUTSIDE a row
 * (a context menu, the agent-driven navigate) drive it without prop-drilling
 * through the project tree.
 */

/** Expand one folder — dispatched per ancestor when navigating to a nested
 *  project so the target row is actually visible. */
export const FOLDER_EXPAND_EVENT = 'workspace-folder-expand'

/** Expand or collapse EVERY folder at once. */
export const FOLDERS_SET_ALL_EVENT = 'workspace-folders-set-all'

export function loadChildrenExpanded(domainId: string): boolean {
  try {
    const v = localStorage.getItem(`hw.sidebar.children.${domainId}`)
    // Default open: a new folder shouldn't hide the projects the user just added.
    return v === null ? true : v === '1'
  } catch {
    return true
  }
}

export function saveChildrenExpanded(domainId: string, v: boolean): void {
  try {
    localStorage.setItem(`hw.sidebar.children.${domainId}`, v ? '1' : '0')
  } catch {
    /* private mode / quota — fine, just don't persist */
  }
}

/** Collapse (or expand) every folder row in the sidebar. Each row persists its
 *  own new state, so this survives a reload without a second write path. */
export function setAllFoldersExpanded(expanded: boolean): void {
  window.dispatchEvent(
    new CustomEvent(FOLDERS_SET_ALL_EVENT, { detail: { expanded } }),
  )
}
