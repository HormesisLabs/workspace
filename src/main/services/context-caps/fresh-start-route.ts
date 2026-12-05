/**
 * 725: POST /api/agent-fresh-start, the pane's SessionStart(clear) hook (hook-toast.js `fresh`). The answer is the new
 * conversation's context: the hand-off when one waits for this pane, otherwise nothing. A leaf module: api-server.ts
 * must not grow identifiers.
 */
import type { Express, RequestHandler } from 'express'
import { hookCaller } from '../hook-inbox-routes'
import type { HookCaller } from '../hook-wake'

export type FreshStartHandoff = (sessionId: string, conversationId: string) => string | null
/** Set by context-caps at start (live.ts): the route imports nothing of it. Unset = nothing waits. */
let provider: FreshStartHandoff | null = null
export function setFreshStartHandoff(fn: FreshStartHandoff | null): void { provider = fn }

/** `proven`: a COMPLETED identity verdict that this hook's caller is the pane's own Claude. Anything less (unchecked,
 *  nested, unreadable) is answered with nothing and binds nothing: the record waits. */
export function installFreshStartApi(app: Express, auth: RequestHandler, proven: (sessionId: string, caller: HookCaller) => boolean | Promise<boolean>): void {
  app.post('/api/agent-fresh-start', auth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const caller = hookCaller(b.sessionId, b.claudePid)
    if (typeof b.paneId !== 'string' || !b.paneId || b.paneId.length > 512 || !caller.sessionId) return void res.status(400).json({ error: 'paneId and sessionId required' })
    if (b.source !== 'clear' || await proven(b.paneId, caller) !== true) return void res.json({})
    const context = provider?.(b.paneId, caller.sessionId) ?? null
    res.json(context ? { additionalContext: context } : {})
  })
}
