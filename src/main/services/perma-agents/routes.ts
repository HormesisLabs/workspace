import type { Express, Request, RequestHandler } from 'express'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { permaAgentsDir } from './loader'
import { parsePermaAgent, parsePermaAgentText, PERMA_ID } from './schema'
import { renderPermaTemplate, writePermaTemplate } from './templates'
import { PERMA_NOT_IN_BUILD, type PermaSupervisor } from './supervisor'
import { FEATURES } from '../../../shared/feature-flags'

/**
 * HTTP surface behind `workspace.permaAgents.*`:
 *   GET  /api/perma-agents?projectId=          list (every project when omitted)
 *   POST /api/perma-agents/validate            { projectId?, id? | definition? }
 *   POST /api/perma-agents/run-now             { projectId?, id }
 *   POST /api/perma-agents/template            { projectId?, template, id?, release?, integrator?, displayName? }
 *
 * Project resolution is the workspace's usual one (explicit id, else the
 * calling pane's project, else the caller's cwd), supplied by api-server.
 */

export interface PermaApiHost {
  supervisor(): PermaSupervisor
  resolveProject(req: Request, explicit?: string | null): { ok: true; projectId: string } | { ok: false; error: string }
  rootOf(projectId: string): string | null
}

export function installPermaAgentApi(app: Express, auth: RequestHandler, host: PermaApiHost): void {
  app.get('/api/perma-agents', auth, (req, res) => {
    // RC F3 (Codex #6): list and validate read a project's .hormesis/agents too; refused like run-now and template.
    if (!FEATURES.founderTools) return void res.status(403).json({ ok: false, error: PERMA_NOT_IN_BUILD })
    const explicit = typeof req.query.projectId === 'string' && req.query.projectId ? req.query.projectId : undefined
    let domainId: string | undefined
    if (explicit) {
      const r = host.resolveProject(req, explicit)
      if (!r.ok) return void res.status(400).json({ error: r.error })
      domainId = r.projectId
    }
    try {
      const agents = host.supervisor().list({ domainId })
      res.json({ agents, total: agents.length, dir: '.hormesis/agents/<id>.json' })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/perma-agents/validate', auth, (req, res) => {
    if (!FEATURES.founderTools) return void res.status(403).json({ ok: false, error: PERMA_NOT_IN_BUILD })
    const body = (req.body ?? {}) as { projectId?: string | null; id?: string; definition?: unknown }
    if (body.definition !== undefined) {
      const parsed = typeof body.definition === 'string' ? parsePermaAgentText(body.definition, body.id) : parsePermaAgent(body.definition, body.id)
      return void res.json({ valid: !!parsed.agent, errors: parsed.errors, warnings: parsed.warnings, agent: parsed.agent })
    }
    if (typeof body.id !== 'string' || !PERMA_ID.test(body.id)) return void res.status(400).json({ error: 'pass `id` (the file stem under .hormesis/agents/) or `definition` (the JSON to check)' })
    const r = host.resolveProject(req, body.projectId)
    if (!r.ok) return void res.status(400).json({ error: r.error })
    const root = host.rootOf(r.projectId)
    if (!root) return void res.status(400).json({ error: `project ${r.projectId} has no local path` })
    const path = resolve(permaAgentsDir(root), `${body.id}.json`)
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (err) {
      return void res.status(404).json({ error: `${path}: ${err instanceof Error ? err.message : String(err)}` })
    }
    const parsed = parsePermaAgentText(text, body.id)
    // The loader's extra checks (brief files exist) come from the list view.
    const listed = host.supervisor().list({ domainId: r.projectId }).find((a) => a.id === body.id)
    const errors = listed ? listed.errors : parsed.errors
    res.json({ valid: !errors.length, errors, warnings: listed?.warnings ?? parsed.warnings, agent: errors.length ? null : parsed.agent, path })
  })

  app.post('/api/perma-agents/run-now', auth, async (req, res) => {
    // G1 A2: a public build runs no agent from project files; refused before anything is read.
    if (!FEATURES.founderTools) return void res.status(403).json({ ok: false, error: PERMA_NOT_IN_BUILD })
    const body = (req.body ?? {}) as { projectId?: string | null; id?: string }
    if (typeof body.id !== 'string' || !PERMA_ID.test(body.id)) return void res.status(400).json({ error: 'id required (the file stem under .hormesis/agents/)' })
    const r = host.resolveProject(req, body.projectId)
    if (!r.ok) return void res.status(400).json({ error: r.error })
    const root = host.rootOf(r.projectId)
    if (!root) return void res.status(400).json({ error: `project ${r.projectId} has no local path` })
    try {
      const out = await host.supervisor().runNow(root, r.projectId, body.id)
      res.status(out.ok ? 200 : 409).json({ ...out, projectId: r.projectId })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // Templates (docs/PLAN-TRAIN-LEAD.md s1): write an editable definition + brief; never overwrite.
  app.post('/api/perma-agents/template', auth, (req, res) => {
    // G1 A2: nothing is written: a definition would be one the public build never runs.
    if (!FEATURES.founderTools) return void res.status(403).json({ ok: false, error: PERMA_NOT_IN_BUILD })
    const body = (req.body ?? {}) as { projectId?: string | null; template?: unknown; id?: unknown; release?: unknown; integrator?: unknown; displayName?: unknown }
    const rendered = renderPermaTemplate({
      template: typeof body.template === 'string' ? body.template : '',
      id: typeof body.id === 'string' && body.id ? body.id : undefined,
      release: typeof body.release === 'number' ? body.release : typeof body.release === 'string' && /^\d+$/.test(body.release) ? Number(body.release) : null,
      integrator: typeof body.integrator === 'string' ? body.integrator : null,
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
    })
    if (!rendered.ok) return void res.status(400).json({ error: rendered.error })
    const r = host.resolveProject(req, body.projectId)
    if (!r.ok) return void res.status(400).json({ error: r.error })
    const root = host.rootOf(r.projectId)
    if (!root) return void res.status(400).json({ error: `project ${r.projectId} has no local path` })
    const written = writePermaTemplate(root, rendered.value)
    if (!written.ok) return void res.status(written.code === 'exists' ? 409 : 500).json({ error: written.error })
    res.json({
      ok: true, projectId: r.projectId, id: rendered.value.id, definitionPath: written.definitionPath, briefPath: written.briefPath,
      agent: rendered.value.agent, warnings: rendered.value.warnings,
      next: rendered.value.agent.role === 'secretary'
        ? `The Secretary is on: the lead's routine lane notices go to it from now (it starts when the first one arrives). workspace.permaAgents.runNow({ id: "${rendered.value.id}" }) opens its pane now, for the human to ask it things.`
        : `Edit the brief if needed, then workspace.permaAgents.runNow({ id: "${rendered.value.id}" }) — open the release's lanes from that pane so it is their lead.`,
    })
  })
}
