export interface InteractionAgent {
  sessionId: string
  paneId?: string
  tabId?: string
  projectId?: string | null
  title: string
  cwd?: string
  /** The ROLE this endpoint held: "the reviewer", "integrator of 180/x".
   *  Session ids die with panes; a role outlives every holder, so the map
   *  still reads as a conversation after both ends have rotated. */
  role?: string
}
export interface AgentInteraction {
  id: string
  at: number
  updatedAt: number
  source: InteractionAgent
  target: InteractionAgent
  kind: 'message' | 'delegation' | 'review' | 'reply'
  /** 'withdrawn' (524): taken back before it reached the agent (by `withdrawn.by`); nothing was typed. Not a failure. */
  status: 'pending' | 'delivered' | 'failed' | 'uncertain' | 'withdrawn'
  text: string
  truncated: boolean
  replyTo?: string
  /** Workspace forwarded a final answer; this must never trigger another automatic reply. */
  automaticReply?: true
  /** 547: asks for no answer (a context update), so the recipient's next turn is not routed back as one. */
  noReply?: true
  error?: string
  /** 524: who took it back and when: its sender (`workspace.agents.inbox` withdraw), the human, or Workspace (no longer
   *  wanted, or replaced by a newer copy). */
  withdrawn?: { at: number; by: 'sender' | 'human' | 'workspace'; reason?: string }
  /** queueInput receipt: 'transcript' (seen intact in the recipient transcript),
   *  'unconfirmed', 'unsupported' (no transcript check for this pane kind) or
   *  'mismatch'. Workspace Health treats unconfirmed + no reaction as not received. */
  /** 'hook': WS-027 r7 delivery at a Claude hook boundary, never typed. 'left-in-composer': inserted at the human's click. */
  confirmation?: 'transcript' | 'unconfirmed' | 'unsupported' | 'mismatch' | 'hook' | 'left-in-composer'
  /** Lane 201: what the acknowledgement sweep concluded, kept apart from `status`
   *  (delivery) so a late sign of life can still clear it. 'unacknowledged' = the
   *  target showed no activity at all by the deadline and the sender was told;
   *  'acknowledged' = the target worked, wrote or answered after delivery. */
  acknowledgement?: InteractionAcknowledgement
  /** WS-027 r8 #3: a pending message still parked at the recipient's pane, as of this read (not stored). */
  parked?: InteractionParked
  /** 213: a delegation/review is FINISHED (`delegation-close.ts`). Written once; the first close wins. */
  closed?: InteractionClose
  /** 414: the TASK this delegation / review belongs to, minted by Workspace when the brief is sent (`T-` + 6 chars).
   *  A retry or a re-send of the same brief keeps the id, so a task can have several receipts and is one row in Work.
   *  A completion line closes ONE task (`delegation-close.ts`). Receipts from before 414 have none and keep the old
   *  rules. */
  taskId?: string
  /** 414: the task this brief takes the place of, named by its sender (`queueInput replacesTask`). */
  replaces?: string
  /** Verified founder relay (`queueInput founderQuote`): Workspace checked that the human typed `quote` (complete
   *  sentences, as typed) in the SENDER's pane, submitted at `at`. `ref` is an opaque reference to that prompt in
   *  Workspace's memory. Only these three are kept: no other text of the human's prompt is stored. Written by the
   *  queue-input route from pty-manager's record only, never from the sender's say-so. */
  founderRelay?: InteractionFounderRelay
  /** 414: how the brief reached the agent, recorded with its delivery. `turn-start`: it was typed and submitted, or
   *  handed to an idle agent (a wake), or handed over as a turn ended: the agent's next turn begins with it.
   *  `mid-turn`: handed over at a tool boundary inside a running turn. Absent: not known (typed into a busy
   *  composer, a provider without hooks, a receipt from before 414). */
  delivery?: InteractionDelivery
  /** 414: the assignee's turn ended on this task with no completion line and no question. A NOTE on an open row
   *  ("Reported, not marked done"), never a close. Rewritten at each such turn end; removed by a question. */
  reported?: { at: number; line: string }
}

/** 524: settled without reaching its target: it failed, or it was withdrawn. Nobody waits on it, and it is no open
 *  work, no assignment and no traffic. Only `failed` raises a failure (the notice, Health's "input failed"). */
export const neverReached = (status: string): boolean => status === 'failed' || status === 'withdrawn'

export interface InteractionFounderRelay { quote: string; at: number; ref: string }

export interface InteractionDelivery {
  mode: 'turn-start' | 'mid-turn'
  at: number
  /** Handed over as a turn ENDED (a Stop hook): it begins the agent's next turn; the turn that just ended cannot have answered it. */
  atStop?: true
}

export interface InteractionClose {
  at: number
  /** `pane-closed`: the assignee's pane closed or was archived. `delivered`: its explicit DELIVERED/DONE line.
   *  `sender`: the sender (or the human) marked it done.
   *  398: `superseded`: the same sender sent the same pane a later brief that says it replaces this one, or the same
   *  brief again (`evidence` names it). */
  by: 'pane-closed' | 'delivered' | 'sender' | 'superseded'
  /** 398: the answer was the unhappy one (`NOT DELIVERED`, `VERDICT: FAIL`). Only with `by: 'delivered'`. */
  failed?: true
  evidence?: string
}

export interface InteractionAcknowledgement {
  state: 'unacknowledged' | 'acknowledged'
  /** When the sweep concluded it. */
  at: number
  /** The activity that acknowledged it, or why nothing did. */
  evidence?: string
}

/** WS-027 r8 #3: where a parked message stands in the recipient's inbox. */
export interface InteractionParked {
  inboxItemId: string
  /** 1 = next to be delivered. */
  queuePosition: number
  parkedSince?: number
  /** When the idle countdown types it — absent while a draft is likely, after "Keep parked", or with redelivery off. */
  redeliverAt?: number
  /** The human's own keys left a likely draft: nothing is typed until they send or clear it. */
  draft?: boolean
  kept?: boolean
  reason: string
}
