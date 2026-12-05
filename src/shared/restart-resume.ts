/**
 * Restart-resume (D38, D44): agents and graph nodes whose turn a Workspace
 * restart cut off, and what Continue did about them. Shared by main, the
 * renderer's badges and card, the HTTP API and the MCP tool.
 */

export type InterruptedSource = 'transcript' | 'graph'

export type ContinueStatus =
  /** "continue" (or the graph's resume message) was typed and submitted. */
  | 'typed'
  /** Nothing typed: the composer has been touched since the restart, so the
   *  human sends it (the card shows the chip). */
  | 'parked'
  /** In the pane's inbox, being delivered: typed once the agent reads input,
   *  or held behind the pane's chip if someone types first. The mark clears
   *  on its own once it lands. */
  | 'queued'
  /** Nothing typed for another reason (working, pane gone, not ready). */
  | 'refused'

export interface InterruptedContinue {
  at: number
  status: ContinueStatus
  detail: string
  via: 'ui' | 'mcp' | 'auto' | 'health'
}

export interface InterruptedAgent {
  paneId: string
  /** Live PTY session id (or the archived pane's last one). */
  sessionId: string
  tabId: string
  projectId: string | null
  group: string | null
  kind: 'claude' | 'codex'
  title: string
  conversationId: string | null
  /** When the cut-off turn's last record was written. */
  cutAt: number | null
  /** Why it counts as interrupted, in the words the card shows. */
  reason: string
  detectedAt: number
  source: InterruptedSource
  /** Graph node this pane is hosting; Continue goes through graph.resume. */
  run?: { runId: string; nodeId: string; graph: string; scheduled: boolean }
  /** The pane was archived at restore: Continue wakes it first. */
  archived?: boolean
  /** What the last Continue did. */
  continue?: InterruptedContinue
}

export interface ContinueResult {
  paneId: string
  status: ContinueStatus
  detail: string
}

export interface InterruptedReport {
  /** The restart boundary these were detected against. */
  bootAt: number
  /** When the boot scan finished (null until it has). */
  scannedAt: number | null
  agents: InterruptedAgent[]
  /** Graph runs recovered at boot (sessions remapped), with what the resume did. */
  runs: Array<{ runId: string; graph: string; scheduled: boolean; recovered: boolean; resumed: string[]; blocked?: string; error?: string }>
  /** Panes an automatic Continue is on its way to (scheduled, in flight, or in
   *  the pane's inbox being delivered): the status bar's "↻ N continuing" (154). */
  continuing?: string[]
}
