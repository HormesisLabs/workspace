import type { Express, Request, RequestHandler } from 'express'
import type { PermissionApprovals } from './permission-approvals'
import type { CodexLeadReview } from './codex-lead-review'

/**
 * HTTP behind approve-from-map (193).
 *
 * The HOOK's two calls (hook-toast.js `permission`):
 *   POST /api/permission-requests              the prompt → { id } | { skip }
 *   POST /api/permission-requests/:id/await    long-poll → pending | decided | closed
 * The LEAD's two verbs (`workspace.approvals.*`):
 *   GET  /api/approvals                        the caller's open approvals
 *   POST /api/approvals/:id/decide             { decision: allow|deny|to-human, reason }
 * 384 Part A: the same two verbs carry a lead's unconfirmed Codex requests (codex-lead-review): rows with
 * `kind: 'codex-unconfirmed'`, the agent's current state and `blocked`; outcomes `not-blocked` | `to-human`.
 * 727: only while Codex's own reviewer is still deciding. A pane showing "Action Required" (a human click) is never a
 * row here: it goes to the human as a permission, and its row, if it had one, leaves the list.
 *
 * The founder has NO HTTP verb here: he decides on the judge card, whose
 * decisions come only over IPC from the workspace UI. A caller without a pane
 * (a raw curl) can therefore never decide anything.
 */
export interface ApprovalApiHost {
  approvals(): PermissionApprovals
  /** Unconfirmed Codex requests waiting on a lead (384). Absent or failing: Claude rows only. */
  codexReviews?(): CodexLeadReview | Promise<CodexLeadReview>
  /** The calling pane's PTY session id (MCP-stamped), or null. */
  callerSessionId(req: Request): string | null
}

export function installApprovalApi(app: Express, auth: RequestHandler, h: ApprovalApiHost): void {
  app.post('/api/approval-proxy', auth, async (req, res) => {
    try {
      const { approvalProxyRequest } = await import('./approval-proxy-api')
      const result = await approvalProxyRequest(h.callerSessionId(req), req.body ?? {})
      res.status(result.status).json(result.body)
    } catch { res.status(503).json({ error: 'approval proxy unavailable' }) }
  })
  app.post('/api/permission-requests', auth, async (req, res) => {
    try {
      const r = await h.approvals().request((req.body ?? {}) as Record<string, unknown>)
      // 441 r2: a standing "Allow for this agent" rule answers at once; the hook prints this decision.
      if (!r.ok) return void res.json({ skip: r.skip, ...(r.decision ? { decision: r.decision } : {}) })
      res.json({ id: r.ep.id, stage: r.ep.stage, stageDeadlineAt: r.ep.stageDeadlineAt, closed: r.ep.closed ?? undefined })
    } catch {
      // The hook reads any non-id reply as "stay silent": today's prompt.
      res.status(500).json({ skip: 'error' })
    }
  })

  app.post('/api/permission-requests/:id/await', auth, async (req, res) => {
    const timeoutSec = Number((req.body as { timeoutSec?: unknown } | undefined)?.timeoutSec ?? 120)
    const w = h.approvals().wait(String(req.params.id), Math.max(1, Math.min(240, Number.isFinite(timeoutSec) ? timeoutSec : 120)) * 1000)
    // Claude kills the hook on an in-pane No/Esc: the request closing is that signal.
    res.on('close', () => { if (!res.writableEnded) w.gone() })
    const out = await w.result
    const id = String(req.params.id)
    // A decision that cannot be written, or whose reply never finishes, is
    // re-offered to the next poll and otherwise falls back (r2).
    if (res.writableEnded || res.destroyed) { if (out.status === 'decided') h.approvals().undelivered(id); return }
    res.on('close', () => { if (!res.writableFinished && out.status === 'decided') h.approvals().undelivered(id) })
    res.json(out)
  })

  const codex = async (): Promise<CodexLeadReview | null> => { try { return (await h.codexReviews?.()) ?? null } catch { return null } }

  app.get('/api/approvals', auth, async (req, res) => {
    const caller = h.callerSessionId(req as Request)
    const items = caller ? h.approvals().forLead(caller) : []
    const reviews = caller ? (await codex())?.forLead(caller) ?? [] : []
    // 505 review F3: real decisions an approvals helper escalated to the caller (no approval episode behind them).
    let decisions: Array<{ id: string; at: number; key: string; reason: string; helper: { paneId: string; name: string } }> = []
    try { if (caller) decisions = (await import('./approval-helper-host')).helperDecisionsFor(caller) } catch { /* listed episodes still answer */ }
    res.json({ approvals: [...items.map((e) => ({
      id: e.id, agent: e.pane.name, pane: e.pane.paneTitle, project: e.pane.projectName, tool: e.tool, action: e.action,
      decideBy: new Date(e.stageDeadlineAt).toISOString(),
    })), ...reviews.map((e) => ({
      id: e.id, agent: e.pane.name, pane: e.pane.paneTitle, project: e.pane.projectName, tool: 'Codex command', action: e.command,
      decideBy: new Date(e.deadlineAt).toISOString(),
      kind: 'codex-unconfirmed', agentState: e.agentState, blocked: e.blocked, outcomes: ['not-blocked', 'to-human'],
      awaiting: 'codex-reviewer',
      note: "Codex's own auto-reviewer is still deciding this (the pane does not show \"Action Required\"): nobody needs to click yet, and there is nothing to allow or deny. A pane that shows \"Action Required\" waits for a human click: Workspace sends it to the human as a permission and it is never listed here. `blocked` says whether the agent is still stopped on it.",
    })), ...decisions.map((d) => ({
      id: d.id, kind: 'helper-decision', agent: d.helper.name, helperPaneId: d.helper.paneId, key: d.key, reason: d.reason, at: new Date(d.at).toISOString(),
      note: 'A real decision your Opus approvals helper escalated. Nothing to decide here: answer the helper with workspace.agents.queueInput({ paneId: helperPaneId, prompt }).',
    }))] })
  })

  app.post('/api/approvals/:id/decide', auth, async (req, res) => {
    const body = (req.body ?? {}) as { decision?: unknown; reason?: unknown }
    const reviews = await codex()
    if (reviews?.has(String(req.params.id))) {
      const c = reviews.decide(String(req.params.id), h.callerSessionId(req as Request), body.decision, body.reason)
      if (!c.ok) return void res.status(c.status).json({ error: c.error })
      return void res.json(c)
    }
    const r = await h.approvals().leadDecide(String(req.params.id), h.callerSessionId(req as Request), body.decision, body.reason)
    if (!r.ok) return void res.status(r.status).json({ error: r.error })
    res.json(r)
  })
}
