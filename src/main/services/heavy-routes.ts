import type { Express, Request, RequestHandler } from 'express'
import { HEAVY_KINDS, gbText, headroomOf, type HeavyKind } from '../../shared/heavy-slots'
import { agentAdmissionHoldsNow } from './memory-budget'
import type { HeavySlotsBroker, HeavyCaller } from './heavy-slots'
import { ticketView } from './heavy-slots'

/**
 * 451 (PM ruling A, 21 Oct): the heavy slot as an API, for the work no spawn route sees — an agent running a suite,
 * a build, a render, a simulator or `docker compose up` in its own shell.
 *
 *   POST /api/heavy/acquire  { kind, command?, memoryMb?, estimateMs? }  ← workspace.heavy.acquire
 *        200 granted, or 202 queued (position, ETA, reason): never "failed". 528: 409 `heavy-destination` only when
 *        the caller's own drive (another device than the app's) is offline, unreadable or below the floor
 *   POST /api/heavy/wait     { ticket, timeoutMs? }                       ← workspace.heavy.wait (≤ 50 s per call)
 *   POST /api/heavy/release  { ticket }                                   ← workspace.heavy.release
 *   GET  /api/heavy                                                       ← workspace.heavy.status
 *
 * The owner is the CALLING pane and only that: a call from outside a pane is refused, because a ticket with no pane
 * can never be adopted by a run or proven gone. Whether the human asked for the work is the host's to say (Q4), so
 * a body's `founder` is ignored. A granted ticket adopts the next heavy process in the caller's pane, so the agent
 * just runs its command; one that ends is taken back within two samples even if nobody releases it.
 */
export interface HeavyApiHost {
  broker: () => HeavySlotsBroker
  caller: (req: Request) => string | null
  resolve: HeavyCaller
  /** 528 r1: the folder the calling pane's run happens in, read once at acquire and bound to the ticket. */
  destinationOf?: (callerSessionId: string) => string | null
  /** 528: why a heavy run in `destination` cannot start now (work-volume/destination.ts), or null. 528 r1 (Reviewer R2):
   *  installed on the broker, so EVERY grant asks it (the queue's promotions and held spawns included), not this API. */
  destinationProblem?: (destination: string | null) => string | null
  /** 640: why each live AGENT slot is held (tab-store `agentSlotHolds`), shown beside the heavy slots. */
  agentSlots?: () => unknown
}

const refusedDestination = (error: string) => ({ ok: false, granted: false, code: 'heavy-destination', error })

export const HEAVY_WAIT_MAX_MS = 50_000

export function installHeavyApi(app: Express, auth: RequestHandler, host: HeavyApiHost): void {
  if (host.destinationProblem) host.broker().useDestinationCheck(host.destinationProblem)
  app.post('/api/heavy/acquire', auth, (req, res) => {
    const body = (req.body ?? {}) as { kind?: unknown; command?: unknown; memoryMb?: unknown; estimateMs?: unknown }
    if (typeof body.kind !== 'string' || !(HEAVY_KINDS as readonly string[]).includes(body.kind) || body.kind === 'release') {
      return void res.status(400).json({ error: `kind must be one of ${HEAVY_KINDS.filter((k) => k !== 'release').join(', ')}` })
    }
    const session = host.caller(req)
    if (!session) return void res.status(400).json({ error: 'a heavy ticket is held by a workspace pane: call this from an agent pane, so the run can be matched to its ticket and the slot taken back when it ends' })
    const destination = host.destinationOf?.(session) ?? null
    const problem = host.destinationProblem?.(destination) ?? null
    if (problem) return void res.status(409).json(refusedDestination(problem))
    const who = host.resolve(session)
    const broker = host.broker()
    const result = broker.take({
      kind: body.kind as HeavyKind,
      owner: who.owner,
      command: typeof body.command === 'string' ? body.command.slice(0, 500) : null,
      memoryMb: typeof body.memoryMb === 'number' ? body.memoryMb : null,
      estimateMs: typeof body.estimateMs === 'number' && body.estimateMs > 0 ? body.estimateMs : null,
      founder: who.founder,
      destination,
    })
    const status = broker.status(result.ticket.id)
    if (!status) return void res.status(200).json({ ok: true, granted: true, ticket: result.ticket.id, kind: result.ticket.kind, state: 'granted' })
    const view = ticketView(status)
    res.status(view.state === 'granted' ? 200 : 202).json({ ok: true, granted: view.state === 'granted', ...view, ...(view.state === 'queued' ? { queued: true, code: 'heavy-queued' } : {}) })
  })

  app.post('/api/heavy/wait', auth, async (req, res) => {
    const body = (req.body ?? {}) as { ticket?: unknown; timeoutMs?: unknown }
    if (typeof body.ticket !== 'string' || !body.ticket) return void res.status(400).json({ error: 'ticket required: the id workspace.heavy.acquire returned' })
    const timeout = typeof body.timeoutMs === 'number' && body.timeoutMs >= 0 ? Math.min(body.timeoutMs, HEAVY_WAIT_MAX_MS) : HEAVY_WAIT_MAX_MS
    // 678: the owner asking about a ticket that was put back after an unused grant is what puts it in line again.
    const session = host.caller(req)
    if (session) host.broker().ownerAsked(body.ticket, host.resolve(session).owner.paneId ?? null)
    const status = await host.broker().waitFor(body.ticket, timeout)
    if (!status) {
      const ended = host.broker().endedTicket(body.ticket)
      const reason = ended ? `${ended.state}: ${ended.reason}` : 'no longer held or queued; history unavailable'
      return void res.status(404).json({ error: `ticket ${body.ticket} ${reason}: take a new one if you still need to run`, code: 'heavy-ticket-gone', ended })
    }
    const view = ticketView(status)
    // 528: a granted ticket is checked again on ITS folder (bound at acquire, whoever waits): its drive may have gone
    // between the grant and this answer.
    const problem = view.state === 'granted' ? host.destinationProblem?.(status.ticket.destination ?? null) ?? null : null
    if (problem) { host.broker().give(body.ticket); return void res.status(409).json(refusedDestination(problem)) }
    res.status(view.state === 'granted' ? 200 : 202).json({ ok: true, granted: view.state === 'granted', ...view, ...(view.state === 'queued' ? { queued: true, code: 'heavy-queued' } : {}) })
  })

  app.post('/api/heavy/bind', auth, (req, res) => {
    const { ticket, pid } = req.body ?? {}
    if (typeof ticket !== 'string' || !Number.isSafeInteger(pid) || pid <= 1) return void res.status(400).json({ error: 'ticket and a process pid greater than 1 required' })
    const broker = host.broker()
    const current = broker.status(ticket)
    if (!current) return void res.status(404).json({ error: 'ticket no longer held', code: 'heavy-ticket-gone' })
    const session = host.caller(req)
    const caller = session ? host.resolve(session) : null
    if (!caller || caller.owner.paneId !== current.ticket.owner.paneId || caller.owner.role !== current.ticket.owner.role) return void res.status(403).json({ error: 'only the ticket owner may bind its detached run' })
    if (current.state !== 'granted') return void res.status(409).json({ error: 'wait for a grant before starting or binding a run' })
    const problem = broker.bindDetached(ticket, pid)
    if (problem) return void res.status(409).json({ error: problem })
    res.json({ ok: true, ticket, pid })
  })

  app.post('/api/heavy/release', auth, (req, res) => {
    const body = (req.body ?? {}) as { ticket?: unknown }
    if (typeof body.ticket !== 'string' || !body.ticket) return void res.status(400).json({ error: 'ticket required' })
    const broker = host.broker()
    const had = broker.status(body.ticket) !== null
    const started = broker.give(body.ticket)
    res.json({ ok: true, released: had, started: started.map((t) => t.id) })
  })

  app.get('/api/heavy', auth, (_req, res) => {
    const state = host.broker().current()
    const m = state.memory
    const heavy = host.broker().admissionHolds()
    const agents = agentAdmissionHoldsNow()
    // 678: what drives a held admission, in plain words (swap, compressed memory, what runs outside the slots).
    const cause = host.broker().holdCause()
    res.json({
      ok: true,
      summary: host.broker().describe(),
      // 642: which signal holds admissions now (empty = open): stale-governor, pressure-warn, pressure-critical,
      // recovery-window. Heavy grants close at warn; agent-requested agent starts only at critical or in recovery.
      admission: { heavy: { open: heavy.length === 0, holding: heavy, ...(cause ? { cause: cause.text, causeEvidence: cause.evidence } : {}) }, agents: { open: agents.length === 0, holding: agents } },
      cpuCeiling: state.budget,
      ended: host.broker().recentlyEnded(),
      memory: m ? { level: m.level, reasons: m.reasons, headroom: gbText(headroomOf(m)), availableMem: gbText(m.availableMem) } : null,
      blocked: state.blocked,
      // 546: heavy jobs (and Docker / VM / simulator) running with no slot, from the governor's last sample.
      untracked: host.broker().untracked(),
      // 640: the live-agent budget, pane by pane: why each slot is held, and who is up but stopped (no slot).
      ...(host.agentSlots ? { agentSlots: (() => { try { return host.agentSlots() } catch (err) { return { error: String(err) } } })() } : {}),
      // 642: `processes` = the members of its run it is held by (root, descendants, orphans, process groups).
      granted: state.granted.map((t) => ({ ticket: t.id, kind: t.kind, owner: t.owner.title ?? t.owner.role, pid: t.pid, processes: t.members?.length ?? 0, ...(t.ownershipWarning ? { warning: t.ownershipWarning } : {}), memory: gbText(t.memory), humanAsked: t.founder })),
      queue: state.queue.map((t, i) => ({ ticket: t.id, kind: t.kind, owner: t.owner.title ?? t.owner.role, position: i + 1, memory: gbText(t.memory), humanAsked: t.founder, ...(t.destinationHeld ? { waitingOnDrive: t.destinationHeld } : {}), ...(t.awaitingOwner ? { waitingOnOwner: t.awaitingOwner.reason } : {}) })),
    })
  })
}
