import type { SlotPriority } from '../../shared/slot-priority'

/**
 * Q2 r2 (358; the founder, 4 Dec: "They must also be able to set priority for an existing agent if they're outta agents
 * for an emergency issue etc"): the slot level a lead set on one pane with `workspace.agents.priority`, with who and why.
 * Keyed by pane id, so it holds across the pane's sleeps and wakes (each wake is a new PTY session). It is the pane's
 * BASE level (`pty-manager` slotLevelOf): it replaces its lane's and its kind's default, raising or lowering; a waiting
 * message's own ask still counts on top of it.
 *
 * It stands until a lead resets it (or sets another), or the pane closes; it is not kept across a Workspace restart.
 * Pure state: the route (`slot-priority-request.ts`) checks who may set it, the host (`budget-priority-host.ts`) reads it.
 */
const levels = new Map<string, SlotPriority>()

export function paneSlotLevel(paneId: string): SlotPriority | null {
  return levels.get(paneId) ?? null
}

/** Set (or with `null` reset) a pane's level. `exists` drops entries for panes that closed (checked on every write). */
export function setPaneSlotLevel(paneId: string, priority: SlotPriority | null, exists?: (paneId: string) => boolean): void {
  if (priority) levels.set(paneId, priority)
  else levels.delete(paneId)
  if (exists) for (const id of [...levels.keys()]) if (id !== paneId && !exists(id)) levels.delete(id)
}

/** Tests only. */
export function resetPaneSlotLevels(): void {
  levels.clear()
}
