import type { Request, Response } from 'express'
import { tabStore } from '../tab-store'
import { agentActivity } from './index'

/** Native observer only. Caller must be authenticated by the API router. */
export function handleAgentCompaction(req: Request, res: Response): Response {
  const { paneId, sessionId, event } = req.body ?? {}
  if (typeof paneId !== 'string' || typeof sessionId !== 'string' || sessionId.length > 512 ||
    !['PreCompact', 'PostCompact'].includes(event)) return res.status(400).json({ error: 'invalid compaction event' })
  const pane = tabStore.listActiveAgentPanes().find(p => p.sessionId === paneId && p.kind === 'claude' && p.claudeSessionId === sessionId)
  if (!pane) return res.status(409).json({ error: 'native session does not match current pane' })
  agentActivity.observeClaudePhase(sessionId, event)
  return res.json({ ok: true })
}
