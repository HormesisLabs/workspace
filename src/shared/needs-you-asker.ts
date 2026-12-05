/** 375: what Open does for a Needs-you item whose asker's pane is not live (main: services/needs-you-asker.ts). */

export interface AskerTarget {
  paneId: string
  /** The PTY id the item was raised from (its escalation is tracked under it). */
  sessionId?: string
  projectId?: string | null
  /** The asker's name as the card shows it ("the agent"). */
  name?: string
  /** The item Open was pressed on: the ONE ask that moves to the lead when its asker cannot be resumed. */
  attentionKey?: string
}

export type AskerOpenResult =
  | { ok: true; how: 'live' | 'woken' | 'reopened'; tabId: string; paneId: string; actor: string; note: string }
  /** `transferred`: the ask now belongs to that lead (its card names them; his submitted answer there closes it). */
  | { ok: true; how: 'lead'; tabId: string; paneId: string; actor: string; transferred: boolean; note: string; transcript?: { tabId: string; paneId: string } }
  | { ok: true; how: 'transcript'; tabId: string; paneId: string; actor: null; note: string }
  | { ok: false; how: 'gone'; actor: null; note: string }
