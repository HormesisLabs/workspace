/**
 * 366: no hidden subagents inside Workspace. A Claude agent in a Workspace pane that calls its CLI's built-in subagent
 * tool (`Agent`; `Task` on older builds) runs work the human cannot see. The text rule alone did not hold (a lead ran
 * 12+ jobs that way), so hook-toast.js `subagent` (PreToolUse, matcher SUBAGENT_HOOK_MATCHER) asks here and Claude
 * refuses the call with SUBAGENT_DENY_REASON, which the model reads. Outside Workspace the hook exits at once (no
 * HORMESIS_PANE_ID). A project the human allowed in Project settings (`settings.subagents.allowProjects`) keeps them.
 *
 * Each denial is logged once per pane and kept for Workspace Health (live-source `subagentDenials`), one finding per pane.
 */
import type { Express, RequestHandler } from 'express'
import { getLogger } from './logger'
import { SUBAGENT_TOOLS, SUBAGENT_HOOK_MATCHER, SUBAGENT_DENY_REASON } from '../../shared/subagent-guard'

export { SUBAGENT_TOOLS, SUBAGENT_HOOK_MATCHER, SUBAGENT_DENY_REASON }

export interface SubagentGuardPane { paneId: string; sessionId: string; projectId: string | null; title: string }
export interface SubagentGuardDeps {
  /** The pane the hook's HORMESIS_PANE_ID names (its PTY session id, or any id it has had); null when unknown. */
  pane(id: string): SubagentGuardPane | null
  /** Has the human allowed built-in subagents for this project? */
  allowed(projectId: string): boolean
}

export interface SubagentDenial {
  key: string
  sessionId: string
  paneId?: string
  projectId?: string
  agent: string
  tool: string
  /** The first denied call's own description (Claude's `description` field), trimmed. */
  description?: string
  firstAt: number
  lastAt: number
  count: number
}

const logger = getLogger('subagent-guard')
/** Kept this long after the last denial; a pane that keeps trying stays listed. */
export const SUBAGENT_DENIAL_KEEP_MS = 6 * 60 * 60_000
const DENIALS_MAX = 200
const denials = new Map<string, SubagentDenial>()

export type SubagentDecision = { decision: 'allow'; reason: 'project-allowed' | 'not-a-subagent' } | { decision: 'deny'; reason: string }

/** The hook's question: may this pane's agent call `tool` now? Pure apart from the denial record. */
export function decideSubagent(
  input: { paneId: string; tool: string; description?: string },
  deps: SubagentGuardDeps,
  now = Date.now(),
): SubagentDecision {
  if (!(SUBAGENT_TOOLS as readonly string[]).includes(input.tool)) return { decision: 'allow', reason: 'not-a-subagent' }
  const pane = deps.pane(input.paneId)
  if (pane?.projectId) {
    let ok = false
    try { ok = deps.allowed(pane.projectId) } catch { ok = false } // unreadable settings: the default (deny)
    if (ok) return { decision: 'allow', reason: 'project-allowed' }
  }
  recordDenial(input, pane, now)
  return { decision: 'deny', reason: SUBAGENT_DENY_REASON }
}

function recordDenial(input: { paneId: string; tool: string; description?: string }, pane: SubagentGuardPane | null, now: number): void {
  const key = pane?.paneId ?? input.paneId
  const cur = denials.get(key)
  if (cur) {
    cur.count++
    cur.lastAt = now
    cur.sessionId = pane?.sessionId ?? input.paneId
    denials.delete(key) // newest last
    denials.set(key, cur)
    return
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 120) || undefined : undefined
  const agent = pane?.title || `pane ${input.paneId}`
  denials.set(key, {
    key, sessionId: pane?.sessionId ?? input.paneId, paneId: pane?.paneId, projectId: pane?.projectId ?? undefined,
    agent, tool: input.tool, description, firstAt: now, lastAt: now, count: 1,
  })
  while (denials.size > DENIALS_MAX) denials.delete(denials.keys().next().value!)
  // Once per pane: later denials only count (Health shows the count).
  logger.warn(`denied built-in ${input.tool} in ${agent} (pane ${key}${pane?.projectId ? `, project ${pane.projectId}` : ''})${description ? `: ${description}` : ''}; told to delegate to a visible pane`)
}

/** What Workspace Health shows (one finding per pane), oldest first. */
export function subagentDenials(now = Date.now()): SubagentDenial[] {
  for (const [k, d] of denials) if (now - d.lastAt > SUBAGENT_DENIAL_KEEP_MS) denials.delete(k)
  return [...denials.values()].map((d) => ({ ...d }))
}

export function __resetSubagentDenials(): void { denials.clear() }

/** POST /api/agent-subagent — hook-toast.js `subagent` (PreToolUse on SUBAGENT_HOOK_MATCHER) asks; the script prints
 *  Claude's deny for `{ decision: 'deny', reason }` and nothing for an allow. */
export function installSubagentGuardApi(app: Express, auth: RequestHandler, deps: SubagentGuardDeps): void {
  app.post('/api/agent-subagent', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const paneId = typeof b.paneId === 'string' && b.paneId && b.paneId.length <= 512 ? b.paneId : undefined
    const tool = typeof b.tool === 'string' && b.tool.length <= 64 ? b.tool : undefined
    if (!paneId || !tool) return void res.status(400).json({ error: 'paneId and tool (strings) required' })
    const description = typeof b.description === 'string' ? b.description.slice(0, 512) : undefined
    res.json(decideSubagent({ paneId, tool, description }, deps))
  })
}
