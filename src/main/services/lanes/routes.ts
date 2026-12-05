import type { Express, Request, RequestHandler } from 'express'
import type { LaneResult, LaneService } from './service'
import { isLaneState } from './schema'
import { FEATURES } from '../../../shared/feature-flags'

/** G1 A3 r2: a lane gate is a shell line an agent supplies, run in the project's checkout. A public build runs none:
 *  the gate is dropped at create (the merge check still runs for a branch lane) and `host.ts` refuses an older one. */
export const LANE_GATE_IGNORED = 'gate ignored: lane gate commands are not run in this build (a branch lane still gets its merge check)'

/**
 * HTTP surface behind `workspace.lanes.*` (docs/PLAN-LANES.md §2–3):
 *   POST /api/lanes                 create   { id, title, owner, reviewer, integrator?, base, baseSha?, brief, gate?, release?, project?, maxRounds?, visible?, target? }
 *   POST /api/lanes/:id/start       owner started working (optional; deliver implies it)
 *   POST /api/lanes/:id/deliver     { patch, sha, report }         — owner only; SHA verified on disk
 *                                   { branch, report }             — 435 S4: an isolated worker's branch, its HEAD pinned
 *   POST /api/lanes/:id/merge       435 S5: merge a PASSed branch lane (integrator, lead or human; never author/reviewer)
 *   POST /api/lanes/:id/review      { verdict, reviewPath, required? } — reviewer pane only
 *   POST /api/lanes/:id/stage       integrator pane (or a human: no calling pane)
 *   POST /api/lanes/:id/ship        integrator pane (or a human)
 *   POST /api/lanes/:id/drop        { reason, keepWork?, because? }        — 449: the lead, the integrator or a human; an agent says why;
 *                                                                    482: refused (409 unreleased-work) unless keepWork
 *   GET  /api/lanes-open-work?project=  482: the project's Open-work rows
 *   GET  /api/lanes-merged?project=     694 5a r4: read only: open lanes whose delivered commit is in the target
 *   POST /api/lanes/:id/repoint     { base?, baseSha?, brief?, target?, priority?, priorityReason? } — 449: same callers; nothing under review (Q2: priority alone, any open state)
 *   POST /api/lanes/:id/reopen      { reason, hold? }              — 509: the lead or a human; passed/escalated → working (591: hold = no stall clock)
 *   POST /api/lanes/:id/resolve     { reason }                     — 509: the lead or a human; escalated → passed
 *   POST /api/lanes/:id/hold        { until, reason }              — 656: the lead or a human; no nudge or digest line until `until` (null releases)
 *   GET  /api/lanes/:id             one record
 *   GET  /api/lanes/:id/gate-log    435 S4 r4: the current gate result's stored gate output (a branch lane's)
 *   GET  /api/lanes?project=&release=&state=&open=1
 *
 * Identity is the calling pane (`x-hormesis-source-pane` → paneId); a call
 * from outside a pane is "human" and may create/stage/ship/drop/repoint, never review.
 */

export interface LaneApiHost {
  service(): LaneService
  callerPaneId(req: Request): string | null
  /** 360: `create({ thread })` links the new lane to that Project Pulse thread (best effort). */
  linkThread?(projectId: string | null, thread: string, laneId: string, callerPaneId: string | null): void
}

/** Q2 r2 (review 1): the pane a slot-level write PROVES it comes from (its pane token), read only when one is asked: a
 *  lane's level is set by its proven lead or integrator, never by a claimed header or an unknown caller. */
async function prioritySetter(req: Request, b: Record<string, unknown>): Promise<{ paneId: string; name: string } | null | undefined> {
  if (b.priority === undefined && b.priorityReason === undefined) return undefined
  const { provenSetter } = await import('../slot-priority-request')
  return provenSetter((n) => req.header(n))
}

const send = (res: { status: (n: number) => { json: (b: unknown) => void } }, r: LaneResult) => {
  if (r.ok) return res.status(200).json({ ok: true, lane: r.lane, ...(r.note ? { note: r.note } : {}) })
  const status = r.code === 'unreleased-work' ? 409 : r.code === 'not-found' ? 404 : r.code === 'not-reviewer' || r.code === 'not-integrator' || r.code === 'not-owner' || r.code === 'not-lead' || r.code === 'author-cannot-merge' || r.code === 'reviewer-cannot-merge' || r.code === 'priority-unproven' ? 403 : r.code === 'illegal-transition' || r.code === 'gate-pending' || r.code === 'judge-pending' || r.code === 'exists' || r.code === 'branch-moved' || r.code === 'merge-refused' || r.code === 'remote-target' || r.code === 'conflict' ? 409 : 400
  return res.status(status).json({ ok: false, error: r.error, code: r.code })
}

export function installLanesApi(app: Express, auth: RequestHandler, host: LaneApiHost): void {
  app.post('/api/lanes', auth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const dropGate = !FEATURES.founderTools && typeof b.gate === 'string' && b.gate.trim() !== ''
    let r = await host.service().create({
      id: String(b.id ?? ''), title: String(b.title ?? ''), project: typeof b.project === 'string' ? b.project : undefined,
      release: typeof b.release === 'number' ? b.release : typeof b.release === 'string' && /^\d+$/.test(b.release) ? Number(b.release) : undefined,
      owner: String(b.owner ?? ''), reviewer: String(b.reviewer ?? ''), integrator: typeof b.integrator === 'string' ? b.integrator : null,
      base: String(b.base ?? ''), baseSha: typeof b.baseSha === 'string' ? b.baseSha : null, brief: String(b.brief ?? ''),
      tier: b.tier,
      gate: typeof b.gate === 'string' && !dropGate ? b.gate : undefined, maxRounds: typeof b.maxRounds === 'number' ? b.maxRounds : undefined,
      visible: b.visible === true || b.visible === 'true', target: typeof b.target === 'string' ? b.target : undefined,
      priority: b.priority, priorityReason: b.priorityReason, prioritySetter: await prioritySetter(req as Request, b),
    }, host.callerPaneId(req as Request))
    if (r.ok && dropGate) r = { ...r, note: r.note ? `${r.note} ${LANE_GATE_IGNORED}` : LANE_GATE_IGNORED }
    if (r.ok && typeof b.thread === 'string' && b.thread.trim()) { try { host.linkThread?.(r.lane.project, b.thread.trim(), r.lane.id, host.callerPaneId(req as Request)) } catch { /* best effort */ } }
    send(res, r)
  })

  app.get('/api/lanes', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const state = typeof q.state === 'string' && isLaneState(q.state) ? q.state : undefined
    const lanes = host.service().list({
      project: typeof q.project === 'string' && q.project ? q.project : undefined,
      release: typeof q.release === 'string' && /^\d+$/.test(q.release) ? Number(q.release) : undefined,
      state, open: q.open === '1' || q.open === 'true',
    })
    res.json({ lanes, total: lanes.length })
  })

  // Lead events digest (lead-events §2): everything the lead would have been told, after `cursor`.
  app.get('/api/lanes-watch', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const cursor = typeof q.cursor === 'string' && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0
    const mine = q.mine === '1' || q.mine === 'true'
    const out = host.service().watch({
      project: typeof q.project === 'string' && q.project ? q.project : undefined,
      release: typeof q.release === 'string' && /^\d+$/.test(q.release) ? Number(q.release) : undefined,
      leadPaneId: mine ? host.callerPaneId(req as Request) : undefined,
      cursor,
    })
    res.json(out)
  })

  // 694 5a r4: the READ-ONLY merged report: open lanes whose delivered commit is in the target, and their checkout's state.
  app.get('/api/lanes-merged', auth, async (req, res) => {
    const q = req.query as Record<string, unknown>
    try {
      const report = await host.service().mergedReport({ project: typeof q.project === 'string' && q.project ? q.project : null })
      res.json({ ok: true, ...report, total: report.rows.length })
    } catch (err) { res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) }) }
  })

  // 482: the project's open work (every lane not shipped, queued panes, branches with unreleased commits).
  app.get('/api/lanes-open-work', auth, (req, res) => {
    const q = req.query as Record<string, unknown>
    const rows = host.service().openWorkFor(typeof q.project === 'string' && q.project ? q.project : undefined)
    res.json({ ok: true, rows, total: rows.length })
  })

  // s3: an idle specialist pulls its next lane (oldest assigned / fix round it owns, none while one is in progress).
  app.post('/api/lanes-next', auth, (req, res) => {
    const caller = host.callerPaneId(req as Request)
    if (!caller) return void res.status(400).json({ ok: false, error: 'lanes.next is for an agent pane (no calling pane identified)' })
    const nxt = host.service().next(caller)
    if (!nxt) return void res.json({ ok: true, lane: null, note: 'no lane queued for you and nothing in progress — tell your lead your queue is empty (one line), then wait; do not invent work' })
    res.json({ ok: true, lane: nxt.lane, brief: nxt.brief })
  })

  app.get('/api/lanes/:id', auth, (req, res) => {
    const lane = host.service().get(String(req.params.id))
    if (!lane) return void res.status(404).json({ ok: false, error: `no lane ${String(req.params.id)}` })
    res.json({ ok: true, lane })
  })

  // 435 S4 r4 (ruling 2): a branch lane's gate output is never in a result or a brief; it is read here, by lane id.
  app.get('/api/lanes/:id/gate-log', auth, (req, res) => {
    const out = host.service().gateLog(String(req.params.id))
    if (!out.ok) return void res.status(404).json(out)
    res.json(out)
  })

  const cmd = (name: string, fn: (id: string, body: Record<string, unknown>, caller: string | null, req: Request) => Promise<LaneResult>) => {
    app.post(`/api/lanes/:id/${name}`, auth, async (req, res) => {
      send(res, await fn(String(req.params.id), (req.body ?? {}) as Record<string, unknown>, host.callerPaneId(req as Request), req as Request))
    })
  }
  cmd('start', (id, _b, caller) => host.service().start(id, caller))
  // 435 S5: merge a PASSed branch lane (never its author or reviewer).
  cmd('merge', (id, _b, caller) => host.service().merge(id, caller))
  // 435 S4: { branch, report } delivers an isolated worker's branch; { patch, sha, report } as before.
  // 482: `docs` and `skill` lines ride either form (strings only).
  const lines = (b: Record<string, unknown>) => ({ ...(b.docs !== undefined ? { docs: b.docs as string } : {}), ...(b.skill !== undefined ? { skill: b.skill as string } : {}) })
  cmd('deliver', (id, b, caller) => host.service().deliver(id, typeof b.branch === 'string' && b.branch
    ? { branch: b.branch, report: String(b.report ?? ''), ...(b.patch ? { patch: String(b.patch) } : {}), ...(b.sha ? { sha: String(b.sha) } : {}), ...lines(b) }
    : { patch: String(b.patch ?? ''), sha: String(b.sha ?? ''), report: String(b.report ?? ''), ...lines(b) }, caller))
  cmd('assignReviewer', (id, b, caller) => host.service().assignReviewer(id, { paneId: b.paneId, slot: b.slot }, caller))
  cmd('review', (id, b, caller) => host.service().review(id, { verdict: String(b.verdict ?? ''), reviewPath: String(b.reviewPath ?? ''), required: Array.isArray(b.required) ? b.required.map(String) : undefined }, caller))
  cmd('stage', (id, _b, caller) => host.service().stage(id, caller))
  cmd('ship', (id, _b, caller) => host.service().ship(id, caller))
  // 694 5a: `because` (shipped | duplicate | replaced | abandoned) is optional; the service checks it.
  cmd('drop', (id, b, caller) => host.service().drop(id, caller, typeof b.reason === 'string' ? b.reason : undefined, { keepWork: b.keepWork === true, because: b.because }))
  // 509: the lead's rulings, recorded on the lane.
  cmd('reopen', (id, b, caller) => host.service().reopen(id, caller, typeof b.reason === 'string' ? b.reason : '', { hold: b.hold === true }))
  cmd('resolve', (id, b, caller) => host.service().resolve(id, caller, typeof b.reason === 'string' ? b.reason : ''))
  // 656: hold a lane until a date (no nudge, no "[my lanes]" line), or release it (`until: null`).
  cmd('hold', (id, b, caller) => host.service().hold(id, caller, { until: b.until, reason: b.reason }))
  // 449: a new base, brief or target branch, from the lead (strings only; `target: null` or '' clears it).
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
  cmd('repoint', async (id, b, caller, req) => host.service().repoint(id, { tier: b.tier, extraRoundReason: str(b.extraRoundReason), base: str(b.base), brief: str(b.brief), baseSha: b.baseSha === null ? null : str(b.baseSha), target: b.target === null ? null : str(b.target), priority: b.priority, priorityReason: b.priorityReason, prioritySetter: await prioritySetter(req, b) }, caller))
}
