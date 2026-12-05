import type { Express, Request, RequestHandler, Response } from 'express'
import { ReportInputError } from '../../../shared/reports'
import { parsePublishInput, type ReportCaller, type ReportsService } from './service'

/**
 * HTTP surface of agent reports (lane 338). Agents publish through MCP
 * (`workspace.reports.publish`), which posts here with the pane headers; the
 * caller is resolved from main's records, never from the body.
 */

export interface ReportsApiHost {
  service(): ReportsService
  /** `projectId` = the explicit/pane/cwd project, or the resolver's error. */
  project(req: Request, explicit: string | null | undefined): { ok: true; projectId: string } | { ok: false; error: string }
  caller(req: Request, projectId: string | null): ReportCaller
}

export function installReportsApi(app: Express, auth: RequestHandler, h: ReportsApiHost): void {
  app.post('/api/reports/publish', auth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const proj = h.project(req, typeof body.projectId === 'string' ? body.projectId : null)
    if (!proj.ok) return void res.status(400).json({ error: proj.error })
    try {
      const input = parsePublishInput(body, proj.projectId, new Date())
      const r = h.service().publish(input, h.caller(req, proj.projectId))
      if (!r.ok) return void res.status(r.code === 'bad-input' ? 400 : 403).json({ error: r.error, code: r.code })
      const report = h.service().get(r.reportId)
      res.json({ ...r, previous: report ? previousOf(report, r.bucket) : null })
    } catch (err) {
      if (err instanceof ReportInputError) return void res.status(400).json({ error: err.message, code: 'bad-input' })
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get('/api/reports', auth, (req: Request, res: Response) => {
    const explicit = typeof req.query.projectId === 'string' ? req.query.projectId : null
    const projectId = explicit ? (h.project(req, explicit) as { ok: boolean; projectId?: string }).projectId ?? null : null
    res.json({ reports: h.service().summaries({ projectId }) })
  })
}

/** What the monitor gets back about the bucket before this one (268's `previous`). */
function previousOf(report: ReturnType<ReportsService['get']> & object, bucket: string): { bucket: string; at: string; headline: unknown } | null {
  const i = report.buckets.findIndex((b) => b.key === bucket)
  const prev = i > 0 ? report.buckets[i - 1] : null
  if (!prev) return null
  const rev = prev.revisions[prev.revisions.length - 1]
  return { bucket: prev.key, at: rev.at, headline: rev.headline }
}
