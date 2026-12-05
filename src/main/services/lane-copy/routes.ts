import type { Express, Request, RequestHandler } from 'express'
import type { LaneClass } from './plan'
import type { LaneCopyInput, LaneCopyResult } from './host'

/**
 * The supported lane-copy action (BRIEF-janitor.md item 1):
 *
 *   POST /api/lane-copy  { base, lane, class?, label? }  ← workspace.resources.laneCopy
 *
 * The caller is the CALLING pane, as with register-scratch: the copy is
 * registered to it, and a call from outside a workspace pane is refused,
 * because a copy with no owner can never be proven dead and would only ever be
 * reported. There is no delete route here for the same reason there is none in
 * scratch-gc/routes.ts — an agent never deletes another agent's directory; the
 * janitor and the human confirm do.
 */

export interface LaneCopyApiHost {
  projectId?(req: Request, base: string): string | null
  copy(input: LaneCopyInput): Promise<LaneCopyResult>
  callerSessionId(req: Request): string | null
  callerPaneId(req: Request): string | null
}

export function installLaneCopyApi(app: Express, auth: RequestHandler, host: LaneCopyApiHost): void {
  app.post('/api/lane-copy', auth, async (req, res) => {
    const body = (req.body ?? {}) as { base?: unknown; lane?: unknown; class?: unknown; label?: unknown }
    if (typeof body.base !== 'string' || !body.base.trim()) return void res.status(400).json({ error: 'base required: the candidate or repo to cut from, e.g. /private/tmp/hormesis-founder-<N>-x2n7nyb7' })
    if (typeof body.lane !== 'string' || !body.lane.trim()) return void res.status(400).json({ error: 'lane required: the lane id or short name this copy serves' })
    const laneClass: LaneClass = body.class === 'build' ? 'build' : 'test'
    if (body.class !== undefined && body.class !== 'test' && body.class !== 'build') return void res.status(400).json({ error: 'class must be "test" (shares the toolchain store) or "build" (its own node_modules clone)' })
    const ownerSessionId = host.callerSessionId(req)
    if (!ownerSessionId) return void res.status(400).json({ error: 'lane copies are made for a workspace pane: run this from an agent pane, so the copy has an owner the janitor can prove is gone' })
    try {
      const result = await host.copy({
        projectId: host.projectId?.(req, body.base.trim()),
        base: body.base.trim(), lane: body.lane.trim(), laneClass,
        label: typeof body.label === 'string' ? body.label : undefined,
        ownerSessionId, ownerPaneId: host.callerPaneId(req),
      })
      res.json({ ok: true, ...result, note: 'Registered to your pane and lane: the janitor reaps it when your patch is STAGED, when your pane is gone, or after 24 h idle. Delete it yourself when you deliver and name it in your DELIVERED line as `cleanup:`.' })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })
}
