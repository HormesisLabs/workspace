/**
 * The doors onto the roster: `GET /api/agents/roles`, `POST /api/agents/roles`
 * (claim / release), and the resolver `queue-input` calls when it is handed a
 * `role` instead of a `sessionId`.
 *
 * Installed like the lanes API, over an injected host, so the whole surface
 * runs in a test with a fake roster and no Electron.
 *
 * The one rule this file enforces: **a role that resolves to nothing answers
 * an error, never a park.** Today's failures all looked like success at the
 * call site — "parked", "no PTY session", a brief typed at a pane that had
 * stopped existing. A 409 naming the last holder and its handoff is a thing
 * an agent can act on; a silent park is the thing that cost a day.
 */

import type { Express, Request, RequestHandler, Response } from 'express'
import type { RoleClaim } from '../../shared/agent-roles'
import { listRoster, resolveRole, type RoleResolution, type RosterInput } from './lanes/roster'

export interface RolesApiHost {
  /** Lanes, claims and live panes, gathered fresh — a roster read a second ago is a guess. */
  roster(callerPaneId: string | null): RosterInput
  claim(input: {
    role: string; paneId: string; sessionId: string | null; holder: string | null
    projectId?: string | null; handoff?: string | null; announce?: string | null
  }): { ok: true; claim: RoleClaim; took?: { paneId: string; holder: string | null } } | { ok: false; error: string; code: string }
  release(role: string, paneId: string): { ok: true; claim: RoleClaim } | { ok: false; error: string; code: string }
  callerPaneId(req: Request): string | null
  /** The calling pane's own facts, for a claim that names no pane. */
  paneOf(paneId: string): { sessionId: string | null; name: string; projectId: string | null } | null
}

/** HTTP status for a resolution that failed. */
export function vacancyStatus(r: Extract<RoleResolution, { ok: false }>): number {
  switch (r.code) {
    case 'unknown-role': return 404
    // A vacancy is a conflict with the world, not a bad request: the address
    // was right and nobody is holding it. The watchdog's cue, and the caller's.
    case 'vacant': case 'no-session': return 409
    default: return 400
  }
}

export function resolveForSend(host: RolesApiHost, req: Request, address: unknown): RoleResolution {
  return resolveRole(host.roster(host.callerPaneId(req)), address)
}

export function installRolesApi(app: Express, auth: RequestHandler, host: RolesApiHost): void {
  // Every role the workspace can name, live or vacant.
  app.get('/api/agents/roles', auth, (req: Request, res: Response) => {
    try {
      res.json({ roles: listRoster(host.roster(host.callerPaneId(req))) })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // Who holds this role right now — the same answer queue-input acts on.
  app.get('/api/agents/roles/resolve', auth, (req: Request, res: Response) => {
    const address = typeof req.query.role === 'string' ? req.query.role : ''
    const r = resolveForSend(host, req, address)
    res.status(r.ok ? 200 : vacancyStatus(r)).json(r)
  })

  app.post('/api/agents/roles', auth, (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const role = typeof b.role === 'string' ? b.role : ''
    if (!role.trim()) return void res.status(400).json({ error: 'role: required, e.g. "Release Integrator"' })
    const caller = host.callerPaneId(req)
    const paneId = typeof b.paneId === 'string' && b.paneId ? b.paneId : caller
    if (!paneId) return void res.status(400).json({ error: 'paneId: required when the caller is not a pane' })

    if (b.release === true) {
      const r = host.release(role, paneId)
      return void res.status(r.ok ? 200 : r.code === 'held' ? 403 : 404).json(r)
    }

    const pane = host.paneOf(paneId)
    if (!pane) return void res.status(404).json({ error: `no open pane ${paneId} (use paneIds from workspace.agents.list)` })
    const r = host.claim({
      role,
      paneId,
      sessionId: pane.sessionId,
      holder: pane.name,
      projectId: pane.projectId,
      handoff: typeof b.handoff === 'string' ? b.handoff : undefined,
      announce: typeof b.announce === 'string' ? b.announce : undefined,
    })
    // 'held' is the only refusal that is about the world rather than the input:
    // a live pane holds it, and taking a role from a working agent is exactly
    // the mid-flight seizure this lane exists to prevent.
    res.status(r.ok ? 200 : r.code === 'held' ? 409 : 400).json(r)
  })
}
