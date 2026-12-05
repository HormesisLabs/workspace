import type { Express, Request, RequestHandler, Response } from 'express'
import type { MonitorsService } from './service'

/**
 * HTTP surface of monitors (lane 338 v2), called by MCP `workspace.monitors.*`.
 * Agents author, validate, submit, run-now and ack; pausing is the human's
 * (Settings), so an agent can't silence its own monitor.
 */
export interface MonitorsApiHost {
  service(): MonitorsService
  project(req: Request, explicit: string | null | undefined): { ok: true; projectId: string } | { ok: false; error: string }
  callerPaneId(req: Request): string | null
}

const name = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export function installMonitorsApi(app: Express, auth: RequestHandler, h: MonitorsApiHost): void {
  const withProject = (req: Request, res: Response): string | null => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const explicit = typeof body.projectId === 'string' ? body.projectId : typeof req.query.projectId === 'string' ? req.query.projectId : null
    const p = h.project(req, explicit)
    if (!p.ok) { res.status(400).json({ error: p.error }); return null }
    return p.projectId
  }

  app.get('/api/monitors', auth, (req: Request, res: Response) => {
    const explicit = typeof req.query.projectId === 'string' ? req.query.projectId : null
    const p = explicit ? h.project(req, explicit) : null
    res.json({ monitors: h.service().list(p && p.ok ? { projectId: p.projectId } : {}), dir: '.hormesis/monitors/<name>.json + its script' })
  })

  app.post('/api/monitors/validate', auth, (req: Request, res: Response) => {
    const projectId = withProject(req, res); if (!projectId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!name(body.name)) return void res.status(400).json({ error: 'name: the monitor (file stem of .hormesis/monitors/<name>.json)' })
    if (body.sample === undefined) return void res.status(400).json({ error: 'sample: the JSON your script printed when YOU ran it (validate never runs it)' })
    const r = h.service().validate(projectId, name(body.name), body.sample)
    res.status(r.ok ? 200 : 400).json(r)
  })

  app.post('/api/monitors/submit', auth, async (req: Request, res: Response) => {
    const projectId = withProject(req, res); if (!projectId) return
    const r = await h.service().submit(projectId, name((req.body ?? {}).name))
    res.status(r.ok ? 200 : 400).json(r.ok ? { ...r, note: 'The founder approves on the card; the first complete run sets the baseline.' } : r)
  })

  app.post('/api/monitors/run-now', auth, (req: Request, res: Response) => {
    const projectId = withProject(req, res); if (!projectId) return
    const r = h.service().runNow(projectId, name((req.body ?? {}).name))
    res.status(r.ok ? 200 : 400).json(r.ok ? { ...r, note: 'Queued (at most 2 monitors run at once; never stacked on a running one).' } : r)
  })

  app.post('/api/monitors/ack', auth, (req: Request, res: Response) => {
    const projectId = withProject(req, res); if (!projectId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    const incident = name(body.incident)
    const episode = typeof body.episode === 'number' ? body.episode : NaN
    if (!incident || !Number.isInteger(episode)) return void res.status(400).json({ error: 'incident and episode: both are in the message Workspace sent you' })
    const monitor = name(body.name) || incident.split('|')[0].split(':').slice(1).join(':')
    const r = h.service().ack(projectId, monitor, incident, episode, { paneId: h.callerPaneId(req), human: false })
    res.status(r.ok ? 200 : 403).json(r.ok ? { ...r, note: 'Ownership, not recovery: the incident stays open until the monitor confirms recovery; when the lease ends unresolved, Needs you is raised.' } : r)
  })
}
