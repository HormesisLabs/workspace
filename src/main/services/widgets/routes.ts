import type { Express, Request, RequestHandler } from 'express'
import type { WidgetsService } from './service'

/**
 * HTTP behind `workspace.widgets.*` (map-widgets lane 2):
 *   GET    /api/widgets?projectId=&all=1         widgets (hidden ones with all=1)
 *   POST   /api/widgets                          create { title, anchor?, viewer?, source?, data?, thresholds? }
 *   POST   /api/widgets/:id                      update { title?, anchor?, viewer?, source?, data?, thresholds? } (an agent: its own only; `hidden` is the human's)
 *   DELETE /api/widgets/:id                      remove (an agent: its own only)
 *   GET    /api/widgets-sources?projectId=       sources in the project(s): manifest, validity, approval, last runs, stale, next run
 *   POST   /api/widgets-sources/:name/run        run now (only when approved; otherwise asks for approval)
 * A call from outside a pane is the human.
 */
export interface WidgetsApiHost {
  service(): WidgetsService
  caller(req: Request): { paneId: string | null; projectId: string | null }
}

export function installWidgetsApi(app: Express, auth: RequestHandler, h: WidgetsApiHost): void {
  const send = (res: { status: (n: number) => { json: (b: unknown) => void } }, r: { ok: boolean; error?: string; code?: string }, body: unknown) =>
    r.ok ? res.status(200).json(body) : res.status(r.code === 'not-found' ? 404 : r.code === 'not-owner' ? 403 : 400).json({ ok: false, error: r.error })
  app.get('/api/widgets', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const projectId = typeof q.projectId === 'string' && q.projectId ? q.projectId : undefined
    res.json({ widgets: h.service().list({ projectId, includeHidden: q.all === '1' || q.all === 'true' }) })
  })
  app.post('/api/widgets', auth, async (req, res) => {
    const r = await h.service().create((req.body ?? {}) as Record<string, unknown>, h.caller(req as Request))
    send(res, r, r)
  })
  app.post('/api/widgets/:id', auth, async (req, res) => {
    const r = await h.service().update(String(req.params.id), (req.body ?? {}) as Record<string, unknown>, h.caller(req as Request))
    send(res, r, r)
  })
  app.delete('/api/widgets/:id', auth, (req, res) => {
    const r = h.service().remove(String(req.params.id), h.caller(req as Request))
    send(res, r, r)
  })
  app.get('/api/widgets-sources', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const projectId = typeof q.projectId === 'string' && q.projectId ? q.projectId : h.caller(req as Request).projectId
    res.json({ sources: h.service().sources(projectId) })
  })
  app.post('/api/widgets-sources/:name/run', auth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const projectId = typeof b.projectId === 'string' && b.projectId ? b.projectId : h.caller(req as Request).projectId
    if (!projectId) return void res.status(400).json({ ok: false, error: 'projectId: required (or call from a project pane)' })
    res.json(await h.service().runNow(projectId, String(req.params.name)))
  })
}
