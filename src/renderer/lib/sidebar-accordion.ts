import { create } from 'zustand'

/**
 * §15 addendum — `ui.sidebarAutoCollapse` (off by default): the sidebar tree as an accordion. Expanding a project
 * or folder collapses the expanded sibling under the same parent, expanding a group collapses the other groups of its
 * project, and switching projects collapses the one left behind. Rows subscribe to `opened` and fold themselves, so
 * each keeps persisting its own state through its usual path.
 */
export interface SidebarAccordion {
  on: boolean
  /** The last row the human expanded: its parent scope and key; `seq` makes a repeat open a new event. */
  opened: { scope: string; key: string; seq: number } | null
  setOn: (on: boolean) => void
  open: (scope: string, key: string) => void
}

export const useSidebarAccordion = create<SidebarAccordion>((set) => ({
  on: false,
  opened: null,
  setOn: (on) => set({ on }),
  open: (scope, key) => set((s) => ({ opened: { scope, key, seq: (s.opened?.seq ?? 0) + 1 } })),
}))

/** Whether a row in `scope` keyed `key` should fold for the latest open. */
export function foldsFor(opened: SidebarAccordion['opened'], on: boolean, scope: string, key: string): boolean {
  return on && !!opened && opened.scope === scope && opened.key !== key
}

/** Groups to collapse when `group` is expanded in accordion mode: every other named group of the project. */
export function accordionGroups(collapsed: ReadonlySet<string>, names: readonly string[], group: string): Set<string> {
  const next = new Set(collapsed)
  for (const n of names) if (n !== group) next.add(n)
  next.delete(group)
  return next
}
