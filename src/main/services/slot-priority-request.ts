import type { Express, RequestHandler } from 'express'
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { getLogger } from './logger'
import { PANE_TOKEN_HEADER, sessionForPaneToken } from './pane-token'
import { isAgentKind } from '../../shared/splitTree'
import { parseSlotPriority, type SlotPriority } from '../../shared/slot-priority'
import { setPaneSlotLevel } from './pane-slot-levels'

/**
 * Q2 (358): who may set a live-slot level, and the `workspace.agents.priority` route. A leaf module: `api-server.ts` must
 * not grow identifiers (the /api/toast route-slice suites).
 *
 * r2 (review 1): a level is set only by a pane Workspace can PROVE the call comes from: its pane token (pane-token.ts),
 * which the workspace MCP server sends on every call. Never the claimed pane header, the ancestor pids, or a name in the
 * body, and an unproven call is refused (403), never credited to "the human": the human's own path is the app's IPC
 * (Start next, a click on the card), which no HTTP caller reaches.
 */
type Header = (name: string) => string | undefined
export interface ProvenSetter { sessionId: string; paneId: string; name: string }

export const UNPROVEN_PRIORITY = 'a priority is set only from an agent pane Workspace can prove (the pane token the workspace MCP server sends). Nothing was changed. The human raises a waiting agent with Start next in the status bar.'

export function provenSetter(header: Header): ProvenSetter | null {
  const sessionId = sessionForPaneToken(header(PANE_TOKEN_HEADER))
  if (!sessionId) return null
  const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
  if (!leaf) return null
  return { sessionId, paneId: leaf.id, name: leaf.agentIdentity?.name ?? leaf.userTitle ?? leaf.title ?? 'an agent' }
}

const asked = (body: { priority?: unknown; priorityReason?: unknown } | null | undefined): boolean =>
  !!body && (body.priority !== undefined && body.priority !== null || body.priorityReason !== undefined && body.priorityReason !== null && body.priorityReason !== '')

/**
 * A caller's `priority` / `priorityReason` on openClaudePane and queueInput, checked before anything is spawned, woken
 * or typed. No priority asked: nothing to check. Asked: the caller must be proven (403), and the level well formed (400).
 */
export function slotPriorityRequest(body: { priority?: unknown; priorityReason?: unknown } | null | undefined, header: Header):
  { ok: true; priority: SlotPriority | null } | { ok: false; error: string; code: 'bad-priority' | 'priority-unproven'; status: 400 | 403 } {
  if (!asked(body)) return { ok: true, priority: null }
  const setter = provenSetter(header)
  if (!setter) return { ok: false, error: UNPROVEN_PRIORITY, code: 'priority-unproven', status: 403 }
  const parsed = parseSlotPriority(body?.priority, body?.priorityReason, setter.name)
  return parsed.ok ? parsed : { ok: false, error: parsed.error, code: 'bad-priority', status: 400 }
}

/**
 * r2 (the founder, 4 Dec, card d5ef752c: "They must also be able to set priority for an existing agent if they're
 * outta agents for an emergency issue etc"): POST /api/agents/priority { paneId | sessionId, priority, priorityReason }
 * or { …, reset: true }. Sets the level of ANY existing agent pane (waiting, asleep or live) with no message: its base
 * level (`pane-slot-levels.ts`), standing until a lead resets it or the pane closes. A waiting pane takes its new place
 * at once; an asleep or live one waits at it the next time it waits for a slot. Urgent needs a reason; the setter is the
 * proven caller; an agent never sets its own pane (its lead does). Answers the pane's state, place and level.
 */
export function installSlotPriorityApi(app: Express, auth: RequestHandler): void {
  const log = getLogger('pty')
  app.post('/api/agents/priority', auth, (req, res) => {
    const body = (req.body ?? {}) as { paneId?: unknown; sessionId?: unknown; priority?: unknown; priorityReason?: unknown; reset?: unknown }
    const setter = provenSetter((n) => req.header(n))
    if (!setter) return void res.status(403).json({ ok: false, error: UNPROVEN_PRIORITY, code: 'priority-unproven' })
    const id = [body.paneId, body.sessionId].find((v): v is string => typeof v === 'string' && v.trim() !== '')
    if (!id) return void res.status(400).json({ ok: false, error: 'paneId or sessionId: the agent whose level to set', code: 'bad-input' })
    const found = tabStore.findPaneByAnyId(id.trim())
    if (!found) return void res.status(404).json({ ok: false, error: `no pane ${id}: pass its paneId or sessionId (workspace.agents.list)`, code: 'unknown-target' })
    const leaf = found.leaf
    if (!isAgentKind(leaf.paneKind)) return void res.status(400).json({ ok: false, error: 'only an agent pane (Claude, Codex) waits for a live slot', code: 'not-an-agent' })
    if (leaf.id === setter.paneId) return void res.status(403).json({ ok: false, error: 'an agent does not set its own level: ask your lead', code: 'priority-self' })
    const reset = body.reset === true
    if (reset && asked(body)) return void res.status(400).json({ ok: false, error: 'pass priority or reset: true, not both', code: 'bad-input' })
    let priority: SlotPriority | null = null
    if (!reset) {
      const parsed = parseSlotPriority(body.priority, body.priorityReason, setter.name)
      if (!parsed.ok) return void res.status(400).json({ ok: false, error: parsed.error, code: 'bad-priority' })
      if (!parsed.priority) return void res.status(400).json({ ok: false, error: "priority: 'urgent' (with priorityReason), 'normal' or 'background'; or reset: true", code: 'bad-priority' })
      priority = parsed.priority
    }
    setPaneSlotLevel(leaf.id, priority, (paneId) => !!tabStore.findPaneById(paneId))
    log.info(`[budget] pane priority pane=${leaf.id} ${priority ? `level=${priority.level}${priority.why ? ` why=${JSON.stringify(priority.why)}` : ''}` : 'reset'} by=${JSON.stringify(setter.name)} (${setter.paneId})`)
    ptyManager.nudgeBudgetWaiters()
    const sessionId = leaf.sessionId ?? null
    const hold = sessionId ? ptyManager.budgetHold(sessionId) : null
    const state = hold ? 'waiting' : leaf.archived || !sessionId ? 'asleep' : 'live'
    res.json({
      ok: true, paneId: leaf.id, sessionId, priority, state,
      ...(hold ? { position: hold.position, level: hold.level } : {}),
      note: priority
        ? `${leaf.agentIdentity?.name ?? leaf.title ?? leaf.id} waits at ${priority.level}${state === 'waiting' ? `, now ${hold!.position} in line` : ' the next time it waits for a slot'}; it stands until you reset it (reset: true) or the pane closes.`
        : `${leaf.agentIdentity?.name ?? leaf.title ?? leaf.id} waits at its lane's or its own default level again.`,
    })
  })
}
