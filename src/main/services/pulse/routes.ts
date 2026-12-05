import type { Express, Request, RequestHandler } from 'express'
import type { PulseResult, PulseService } from './service'
import { isThreadState } from '../../../shared/pulse'

/**
 * HTTP surface behind `workspace.threads.*` (lane 360):
 *   POST /api/pulse/threads          update { thread, title?, area?, state?, next?, blockedOn?, note?, eta?, link?, owner?, helpers?, lane?, expectEvery?, project? }
 *   GET  /api/pulse/threads          list   ?project=&state=
 *   POST /api/pulse/threads/:id/ack  the lead (or owner, helper, human) takes an open stall { project? }
 * Identity is the calling pane (`x-hormesis-source-pane`); a call from outside a pane is the human and must name the
 * project. Founder-only actions (set state, ask for an update, interrupt) are IPC from the board, never HTTP.
 */
export interface PulseApiHost {
  service(): PulseService
  callerPaneId(req: Request): string | null
  /** The project an HTTP caller means: explicit, else its pane's, else its cwd's. */
  project(req: Request, explicit: string | null): string | null
}

const send = (res: { status: (n: number) => { json: (b: unknown) => void } }, r: PulseResult) => {
  if (r.ok) return res.status(200).json({ ok: true, thread: r.thread, ...(r.warnings.length ? { warnings: r.warnings } : {}) })
  const status = r.code === 'not-found' ? 404 : r.code === 'not-owner' ? 403 : r.code === 'full' ? 409 : 400
  return res.status(status).json({ ok: false, error: r.error, code: r.code })
}
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

export function installPulseApi(app: Express, auth: RequestHandler, host: PulseApiHost): void {
  app.post('/api/pulse/threads', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const paneId = host.callerPaneId(req as Request)
    send(res, host.service().update(b, { paneId, projectId: host.project(req as Request, str(b.project)) }))
  })

  app.get('/api/pulse/threads', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const projectId = host.project(req as Request, str(q.project))
    if (!projectId) return void res.status(400).json({ ok: false, error: 'project is required', code: 'no-project' })
    const state = str(q.state)
    const threads = host.service().list(projectId).filter((t) => !state || (isThreadState(state) ? t.state === state : state === 'open' ? t.state !== 'done' : true))
    res.json({ ok: true, projectId, threads: threads.map(({ events, ...t }) => ({ ...t, events: events.slice(0, 5) })), total: threads.length })
  })

  app.post('/api/pulse/threads/:id/ack', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const projectId = host.project(req as Request, str(b.project))
    if (!projectId) return void res.status(400).json({ ok: false, error: 'project is required', code: 'no-project' })
    send(res, host.service().ack(projectId, String(req.params.id ?? ''), { paneId: host.callerPaneId(req as Request), projectId }))
  })
}
