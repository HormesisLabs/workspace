import type { PermaAgent } from './schema'
import { SECRETARY_ID } from './templates'

/**
 * 667: where a lead's routine notice goes when its project has a Secretary (`.hormesis/agents/secretary.json`, role
 * `secretary`, enabled). Pure over ports; the live ones are in `secretary-host.ts`.
 *
 * A message is never lost here: the answer is `delivered`, `parked` (the pane's draft-safe inbox keeps it) or `failed`,
 * and on `failed` or null the caller sends the same lines to the lead as it did before there was a Secretary.
 */

export type SecretaryOutcome = { status: 'delivered' | 'parked' | 'failed'; detail: string }

export interface SecretaryRoutePorts {
  /** The pane the notice was for: its project, the perma agent it is bound to, whether it is an approvals helper. */
  pane(paneId: string): { domainId: string | null; permaAgentId?: string | null; helper?: boolean; /** 667c r2: is it a lead of its project? */ lead?: boolean } | null
  /** The project's folder. */
  root(domainId: string): string | null
  /** The valid, enabled definition with this id in that folder, or null. */
  definition(root: string, id: string): PermaAgent | null
  /** The pane bound to the Secretary, when one exists. `live` = it has a running agent that can be sent to. */
  bound(domainId: string, id: string): { sessionId: string; live: boolean } | null
  /** Draft-safe send to a live pane (parks behind the human's draft). */
  send(sessionId: string, text: string): Promise<SecretaryOutcome>
  /** Start or wake the Secretary and deliver (the perma supervisor's `deliverTo`). */
  wake(root: string, domainId: string, id: string, text: string): Promise<{ ok: boolean; detail: string }>
}

/** The Secretary a notice for `paneId` may go to, or null: no project, no enabled Secretary there, or the pane is the
 *  Secretary itself or a lead's approvals helper (its routine stalls are that helper's job, 505).
 *  667c r2 (review r1, item 5): only a project LEAD's notices go to the Secretary. A worker that delegated work, or any
 *  other pane a line is addressed to, keeps its own: `lead` must be true, an absent answer is no. */
export function secretaryTarget(p: Pick<SecretaryRoutePorts, 'pane' | 'root' | 'definition'>, paneId: string): { root: string; domainId: string; id: string } | null {
  const pane = p.pane(paneId)
  if (!pane?.domainId || pane.lead !== true || pane.helper || pane.permaAgentId === SECRETARY_ID) return null
  const root = p.root(pane.domainId)
  if (!root) return null
  const agent = p.definition(root, SECRETARY_ID)
  return agent && agent.role === 'secretary' ? { root, domainId: pane.domainId, id: SECRETARY_ID } : null
}

export async function handToSecretary(p: SecretaryRoutePorts, paneId: string, text: string): Promise<SecretaryOutcome | null> {
  const target = secretaryTarget(p, paneId)
  if (!target) return null
  try {
    const bound = p.bound(target.domainId, target.id)
    // Awake: the draft-safe path, so the human's half-typed question to the Secretary is never typed over.
    if (bound?.live) return await p.send(bound.sessionId, text)
    const woke = await p.wake(target.root, target.domainId, target.id, text)
    return { status: woke.ok ? 'delivered' : 'failed', detail: woke.detail }
  } catch (err) {
    return { status: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }
}
