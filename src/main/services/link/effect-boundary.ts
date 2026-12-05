import type { Express, NextFunction, Request, RequestHandler, Response } from 'express'
import { runWithLinkOrigin, type LinkTaint, type TaintRecord } from './provenance'
import type { PeerProcess } from './peer-process'

/**
 * The effect boundary (529, plan §5 "Who decides", §9 point 4): approve, stage, merge, ship, review and every
 * secrets route refuse an action whose origin is a link-typed message, whatever path it took to get here.
 *
 * The routes, one check each, named in EFFECT_ROUTES (answering a question or closing a handed-over escalation too). For each request the boundary collects EVERY identity it can
 * be traced to and refuses when any of them is tainted:
 *   - tools: the pane token's pane, and the attribution headers' pane (x-hormesis-source-pane, ancestor pids);
 *   - shell: the process on the other end of the TCP connection, every ancestor of it (an agent's curl from its
 *     Bash tool), and the HORMESIS_PANE_ID in its environment (the same curl, detached and re-parented);
 *   - delegation: the taint store spreads to panes a tainted pane messaged or spawned (provenance.ts);
 *   - git: a lane a tainted pane delivered: review / resolve / stage / merge / ship of it by any AGENT is refused;
 *   - delay: the taint is sticky and persisted, so a later turn or a restarted pane is refused the same way.
 * Nothing is checked while no pane or lane is tainted (no cost on an unlinked machine). While one is, a request
 * whose origin cannot be traced (the process lookup failed, or the process belongs to no pane at all) is refused
 * too (`link-origin-unverified`): fail closed.
 * The human's own decisions arrive over the app's IPC, never through these HTTP routes, so this never blocks him;
 * he clears a pane with "Trust this agent again" (top frame only).
 */

export interface EffectRoute { method: 'post'; path: string; name: string; lane?: true; note?: 'deliver' }

export const EFFECT_ROUTES: EffectRoute[] = [
  { method: 'post', path: '/api/approvals/:id/decide', name: 'approve' },
  { method: 'post', path: '/api/approval-proxy', name: 'approval-rules' },
  { method: 'post', path: '/api/agent-approvals', name: 'approval-mode' },
  { method: 'post', path: '/api/lanes/:id/review', name: 'review', lane: true },
  { method: 'post', path: '/api/lanes/:id/resolve', name: 'resolve', lane: true },
  { method: 'post', path: '/api/lanes/:id/stage', name: 'stage', lane: true },
  { method: 'post', path: '/api/lanes/:id/merge', name: 'merge', lane: true },
  { method: 'post', path: '/api/lanes/:id/ship', name: 'ship', lane: true },
  { method: 'post', path: '/api/secrets/*', name: 'secrets' },
  // Codex r1: answering a worker's question or closing an escalation handed to this agent is a decision (home-only).
  // `/to-human` (handing it to this machine's human) stays open: that is the safe move.
  { method: 'post', path: '/api/questions/:id/answer', name: 'answer' },
]

/**
 * Not refused, but they carry the taint on (the DELEGATION path, traced the same way as an effect, so a header an
 * agent left out or forged does not launder it): a tainted sender's queueInput taints its target, and a pane a
 * tainted caller spawns is tainted (its id read from the route's own answer).
 */
export const PROPAGATION_ROUTES: Array<{ method: 'post'; path: string; name: string; target: 'context' | 'response' | 'refuse' }> = [
  { method: 'post', path: '/api/agents/queue-input', name: 'delegate', target: 'context' },
  { method: 'post', path: '/api/panes', name: 'spawn', target: 'response' },
  { method: 'post', path: '/api/memory', name: 'publish-update', target: 'refuse' },
]

/** Not refused: a delivery by a tainted pane marks its lane (the git path), so its merge is the human's. */
export const LANE_DELIVER_ROUTE: EffectRoute = { method: 'post', path: '/api/lanes/:id/deliver', name: 'deliver', lane: true, note: 'deliver' }

export interface EffectBoundaryDeps {
  taint(): LinkTaint | null
  spawnerOf(paneId: string): string | null | undefined
  /** The leaf (pane id) of a PTY session id. */
  paneOfSession(sessionId: string): string | null
  /** The PTY session a pane token proves (`x-hormesis-pane-token`), or null. */
  tokenSession(req: Request): string | null
  /** The PTY session the attribution headers name (source pane, else ancestor pids), or null. */
  headerSession(req: Request): string | null
  /** The process on the far end of this request's TCP connection, or null when it could not be told. */
  peerProcess(req: Request): Promise<PeerProcess | null>
  /** The PTY session whose process is this pid. */
  sessionOfPid(pid: number): string | null
  /** The pane any id names (pane id, any PTY session id it had, its conversation id), as the queue-input route resolves it. */
  paneOfAnyId?(id: string): string | null
  log?(event: string, data: Record<string, unknown>): void
}

export type Origin =
  | { verdict: 'clean'; agent: boolean }
  | { verdict: 'tainted'; via: 'token' | 'header' | 'process' | 'env' | 'lane'; pane?: string; lane?: string; taint: TaintRecord }
  | { verdict: 'unverified' }

export async function originOf(req: Request, deps: EffectBoundaryDeps, laneId: string | null): Promise<Origin> {
  const taint = deps.taint()
  if (!taint || !taint.any()) return { verdict: 'clean', agent: false }
  const check = (session: string | null, via: 'token' | 'header' | 'process' | 'env'): Origin | null => {
    if (!session) return null
    const pane = deps.paneOfSession(session)
    const t = pane ? taint.paneTaint(pane, (p) => deps.spawnerOf(p)) : null
    return t ? { verdict: 'tainted', via, pane: t.pane, taint: t } : null
  }
  const token = deps.tokenSession(req)
  const header = deps.headerSession(req)
  const direct = check(token, 'token') ?? check(header, 'header')
  if (direct) return direct
  const peer = await deps.peerProcess(req)
  if (!peer) return { verdict: 'unverified' }
  const lt = taint.laneTaint(laneId)
  // Workspace calling its own API (an internal fetch): only the headers it set speak for it, and they were checked.
  if (peer.pid === process.pid) {
    const agent = !!(token || header)
    return lt && agent ? { verdict: 'tainted', via: 'lane', lane: laneId!, taint: lt } : { verdict: 'clean', agent }
  }
  const ancestrySessions: string[] = []
  for (const pid of peer.ancestry) {
    const s = deps.sessionOfPid(pid)
    if (!s) continue
    ancestrySessions.push(s)
    const hit = check(s, 'process')
    if (hit) return hit
  }
  const env = check(peer.envPaneSession, 'env')
  if (env) return env
  // Security review (two rounds): while anything is tainted, CLEAN needs an identity Workspace itself proved: a pane
  // found in the verified process ancestry, and, when a pane token is presented, that very pane. A process tied to
  // no pane (a tainted agent's detached `env -i` child), or one presenting another pane's token or naming another
  // pane in a header, is unverified. Headers and the environment only ever ADD taint; they never clear a request.
  // The human decides through the app's IPC, not these routes.
  if (!ancestrySessions.length) return { verdict: 'unverified' }
  const sameAsAncestry = (s: string | null) => !s || ancestrySessions.some((a) => a === s || (deps.paneOfSession(a) !== null && deps.paneOfSession(a) === deps.paneOfSession(s)))
  if (!sameAsAncestry(token)) return { verdict: 'unverified' }
  const agent = true
  if (lt) return { verdict: 'tainted', via: 'lane', lane: laneId!, taint: lt }
  return { verdict: 'clean', agent }
}

export function refusalText(o: Exclude<Origin, { verdict: 'clean' }>, route: string): string {
  if (o.verdict === 'unverified') {
    return `Refused (${route}): a pane on this machine took a message from another Workspace, and Workspace could not tell whether this request comes from work it shaped. Cross-machine messages carry no authority; ask this machine's human.`
  }
  const peer = o.taint.peer ? ` from ${o.taint.peer}` : ''
  if (o.via === 'lane') return `Refused (${route}): lane ${o.lane} was delivered by work shaped by a message${peer} on another Workspace. A cross-machine message carries no authority: its review, stage, merge and ship are this machine's human's.`
  return `Refused (${route}): this comes from work shaped by a message${peer} on another Workspace (via ${o.via}). A cross-machine message carries no authority: approvals, stage, merge, ship and secrets stay with this machine's human. Ask them; they can clear the agent with "Trust this agent again".`
}

/** Install BEFORE the routes it guards: Express runs same-path handlers in order, and `next()` passes a clean request on. */
export function installEffectBoundary(app: Express, deps: EffectBoundaryDeps, auth: RequestHandler = (_q, _s, next) => next()): void {
  // `auth` first: an unauthenticated request never costs a process lookup.
  for (const r of EFFECT_ROUTES) {
    app[r.method](r.path, auth, async (req: Request, res: Response, next: NextFunction) => {
      let o: Origin
      try { o = await originOf(req, deps, r.lane ? String(req.params.id ?? '') || null : null) } catch { o = { verdict: 'unverified' } }
      if (o.verdict === 'clean') return next()
      deps.log?.('link-effect-refused', { route: r.name, verdict: o.verdict, ...(o.verdict === 'tainted' ? { via: o.via, pane: o.pane, lane: o.lane } : {}) })
      res.status(403).json({ ok: false, code: o.verdict === 'unverified' ? 'link-origin-unverified' : 'link-origin', error: refusalText(o, r.name) })
    })
  }
  for (const r of PROPAGATION_ROUTES) {
    app[r.method](r.path, auth, async (req: Request, res: Response, next: NextFunction) => {
      const taint = deps.taint()
      if (!taint || !taint.any()) return next()
      // Only a context update is at stake on /api/memory: its reads never cost a process lookup.
      if (r.target === 'refuse' && ((req.body ?? {}) as { action?: unknown }).action !== 'publishUpdate') return next()
      let o: Origin
      try { o = await originOf(req, deps, null) } catch { o = { verdict: 'unverified' } }
      if (o.verdict === 'clean') return next()
      const rec = { cause: 'delegation' as const, ...(o.verdict === 'tainted' && o.taint.peer ? { peer: o.taint.peer } : {}), ...(o.verdict === 'tainted' && o.pane ? { from: o.pane } : {}) }
      if (r.target === 'context') {
        // The route runs inside the traced origin: pty-manager's queueInput hook marks the target the ROUTE resolved
        // (role, any id, a rotated pane), right before it types. No second resolver here (security review).
        deps.log?.('link-taint-carried', { route: r.name, verdict: o.verdict })
        const run = runWithLinkOrigin(rec, () => next())
        // Visibility: a delivery the route reported done that never reached the hook is a hole to fix, said loudly.
        res.once('finish', () => { if (res.statusCode < 300 && !run.marked()) deps.log?.('link-taint-unmarked-delivery', { route: r.name, status: res.statusCode }) })
        return
      }
      if (r.target === 'refuse') {
        // A context update is delivered through an internal hop this boundary cannot follow: refused, never unmarked.
        return void res.status(403).json({ ok: false, code: o.verdict === 'unverified' ? 'link-origin-unverified' : 'link-origin', error: 'Refused (publishUpdate): work shaped by a message from another Workspace sends to agents here with workspace.agents.queueInput, which carries that origin with it.' })
      }
      {
        // The slot is HELD before the spawn (no check-then-act gap): a pane that could not be marked is never made.
        let slot: ReturnType<LinkTaint['reservePane']>
        try { slot = taint.reservePane() } catch { return void res.status(503).json({ ok: false, code: 'link-taint-full', error: 'Workspace cannot record more agents shaped by messages from another machine; clear some first ("Trust this agent again").' }) }
        const json = res.json.bind(res)
        res.json = ((body: unknown) => {
          const paneId = body && typeof body === 'object' ? (body as { paneId?: unknown }).paneId : undefined
          if (res.statusCode < 300 && typeof paneId === 'string') slot.mark(paneId, rec)
          else slot.release()
          return json(body)
        }) as typeof res.json
        res.once('close', () => slot.release())
      }
      next()
    })
  }
  const d = LANE_DELIVER_ROUTE
  app[d.method](d.path, auth, async (req: Request, res: Response, next: NextFunction) => {
    const laneId = String(req.params.id ?? '')
    let o: Origin
    try { o = await originOf(req, deps, null) } catch { o = { verdict: 'unverified' } }
    try {
      if (o.verdict === 'tainted' && laneId) deps.taint()?.markLane(laneId, { cause: 'lane', ...(o.taint.peer ? { peer: o.taint.peer } : {}), ...(o.pane ? { from: o.pane } : {}) })
      // An unverifiable deliverer while some pane is tainted: the lane is marked too (its merge becomes the human's).
      if (o.verdict === 'unverified' && laneId) deps.taint()?.markLane(laneId, { cause: 'lane' })
    } catch {
      // The mark could not be saved: the delivery waits rather than reaching review unmarked (fail closed).
      return void res.status(503).json({ ok: false, code: 'link-origin-unsaved', error: 'Workspace could not record where this delivery came from; try again.' })
    }
    next()
  })
}
