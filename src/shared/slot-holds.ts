/** 709: wire types of `workspace.heavy.status` agentSlots and the queued tally's read-only hover (shared: main describes, the renderer lists). Nothing here acts: a human opens the pane (or Health) and acts there. */

export interface SlotHold {
  paneId?: string; tabId?: string; /** The holder's project: Open must switch to it (the status-bar jump sends it as `domainId`). */ projectId?: string | null; sessionId?: string; name: string; group?: string | null; state: string; why: string
  /** 709: the `byReason` bucket this holder is counted in, so a list can group by it. */
  reason: string
  idleMin?: number
}

export interface SlotHolds {
  live: number
  budget: number
  /** Panes waiting for a slot. */
  queued: number
  /** Not counted: up but stopped at a limit or a sign-in prompt, or (716) its agent exited to the shell. */
  stopped: SlotHold[]
  held: SlotHold[]
  /** 711: panes put to sleep as proven stuck for a waiting agent, still asleep. Open wakes one. */
  freed?: SlotHold[]
  /** How many live slots each kind of reason holds (`kept:<code>` for an idle pane a keep holds). */
  byReason: Record<string, number>
}

/** 709: minutes of idleness after which a waiting agent takes an idle holder's slot (agent-suspension `SLOT_WAIT_IDLE_FLOOR_MS`, asserted equal in slot-holds.709.test.ts). One number for the group header and every row. */
export const QUEUE_YIELD_MIN = 5
export const QUEUE_YIELD_MS = QUEUE_YIELD_MIN * 60_000
