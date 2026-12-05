/**
 * 241 r2: is a pane's agent GONE, on present evidence? The liveness sweep's "exited" verdict is cached and swept every
 * 60 s; an agent restarted inside the same PTY (`claude --resume` or `codex` typed at the shell prompt it dropped to)
 * keeps that verdict until the next sweep. Refusing a brief on it alone refused live agents (verifier F, 241 r1).
 *
 * Exited only when ALL hold: the sweep said exited; nothing agent-like happened since that verdict (agent output, a
 * foreground re-take); the agent does not own the foreground now; and a fresh process walk finds no agent under the
 * PTY. Any doubt (no verdict, a failing walk) is `false`: the caller parks and waits, as before 241.
 */
export interface ExitEvidence {
  /** The sweep's verdict: the time it was observed (preferred), `true` when that time is unknown, or no verdict. */
  verdict: number | boolean | null | undefined
  lastAgentOutputAt: number
  agentFgFirstOwnedAt?: number
  agentFgOwned?: boolean
}

export async function exitedOnEvidence(e: ExitEvidence, walkFindsAgent: () => Promise<boolean>): Promise<boolean> {
  if (!e.verdict) return false
  if (typeof e.verdict === 'number' && (e.lastAgentOutputAt > e.verdict || (e.agentFgFirstOwnedAt ?? 0) > e.verdict)) return false
  if (e.agentFgOwned) return false
  try {
    return !(await walkFindsAgent())
  } catch {
    return false
  }
}
