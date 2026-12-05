/**
 * Cross-component "spawn an agent pane in project X" request.
 *
 * The spawn logic lives in TerminalGrid, which is mounted for the ACTIVE
 * domain only. So "open an agent in <folder>" from the sidebar has to (a)
 * switch projects and (b) spawn — and the grid for the new project doesn't
 * exist yet at the moment the request is made. A plain CustomEvent would fire
 * into the void (old grid unmounting, new one not yet mounted).
 *
 * So the request is PARKED here and consumed by whichever grid owns that
 * domain: the event covers the already-mounted case, and the mount-time drain
 * covers the switch case. Consuming clears it, so a request is honoured once.
 */

export interface AgentSpawnRequest {
  domainId: string
  paneKind: 'claude' | 'codex' | 'antigravity' | 'shell'
  /** Optional subdirectory to open the pane in, instead of the project root.
   *  Must be inside the project (the caller resolves that). */
  cwd?: string
  /** 557: open the new pane in Home's dock, beside the map, when Home is still open once it exists (onboarding's
   *  "Start Claude"). Without it the pane is just the project's active tab, as before. */
  dock?: boolean
}

export const AGENT_SPAWN_EVENT = 'workspace-agent-spawn-request'

let pending: AgentSpawnRequest | null = null

/** Park a request and poke any mounted grid. */
export function requestAgentSpawn(req: AgentSpawnRequest): void {
  pending = req
  window.dispatchEvent(new CustomEvent(AGENT_SPAWN_EVENT, { detail: req }))
}

/** Take the pending request if it belongs to `domainId`. Returns null
 *  otherwise, leaving a request for another project untouched. */
export function consumeAgentSpawn(domainId: string): AgentSpawnRequest | null {
  if (!pending || pending.domainId !== domainId) return null
  const req = pending
  pending = null
  return req
}
