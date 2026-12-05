/**
 * Which workspace pane an API call came from.
 *
 * The MCP server forwards HORMESIS_PANE_ID as `x-hormesis-source-pane`. That env
 * var does not always survive: Codex starts MCP servers with a scrubbed
 * environment, so every handoff a Codex agent made was recorded as
 * "Unidentified caller" and Home could not show who asked whom.
 *
 * The process tree does survive. The MCP server sends its ancestor pids
 * (`x-hormesis-source-pids`, nearest first) and the pane is the PTY whose
 * process is the NEAREST ancestor. Nearest, so an agent pane inside another
 * pane's process tree is attributed to itself. An explicit pane header wins.
 */
export function parseAncestorPids(header: string | undefined): number[] {
  if (!header) return []
  return header
    .split(',')
    .slice(0, 64)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 1)
}

export function sessionForAncestors(pids: number[], sessions: Array<{ id: string; pid: number }>): string | null {
  const byPid = new Map(sessions.map((s) => [s.pid, s.id]))
  for (const pid of pids) {
    const id = byPid.get(pid)
    if (id) return id
  }
  return null
}

export function callerSessionId(
  header: (name: string) => string | undefined,
  sessions: () => Array<{ id: string; pid: number }>,
): string | null {
  const explicit = header('x-hormesis-source-pane')
  if (explicit) return explicit
  const pids = parseAncestorPids(header('x-hormesis-source-pids'))
  return pids.length ? sessionForAncestors(pids, sessions()) : null
}
