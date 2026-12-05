import type { Express, Request, RequestHandler } from 'express'
import { describeRule, type AttentionItem } from '../../shared/attention-policy'
import { ATTENTION_CLASSES } from '../../shared/attention-policy'
import type { AttentionPolicyHost } from './attention-policy-host'
import { learnedRules } from './needs-you-reroute'
import { approvalTriageReceipts } from './approval-triage-receipts'

/** Classes an agent can never write a rule for (review s1 r1): the human's decisions and the agent's own human-only escalations. */
export const AGENT_LOCKED_CLASSES: ReadonlySet<string> = new Set(['permission', 'judge', 'escalation'])

/**
 * HTTP behind `workspace.attention.*` (docs/PLAN-ATTENTION.md):
 *   POST /api/attention/route   { class, channel, projectId?, laneId?, for? }  — an agent routes ITS OWN items only
 *                               (paneId is forced to the caller; a human call from outside a pane may pass paneId);
 *                               an agent may never route permission / judge / escalation, nor anything to `now`
 *   GET  /api/attention/rules   the policy: rules with hit counts, mode, off-hours, digest times
 *   DELETE /api/attention/rules/:id
 *   POST /api/attention/why     { class, projectId?, paneId?, laneId?, published?, red? } → the decision + why
 * Both reads carry `learnedNotAsk` (489 s2): the founder's learned "Not a question" rules on the asking pane (every
 * rule for a call from outside a pane), so an agent can see why its inferred asks stay off Needs you.
 */
export interface AttentionApiHost {
  host(): AttentionPolicyHost
  callerPaneId(req: Request): string | null
}

export function installAttentionApi(app: Express, auth: RequestHandler, h: AttentionApiHost): void {
  app.post('/api/attention/route', auth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const caller = h.callerPaneId(req as Request)
    // An agent may only quiet its own items; it can never widen what reaches the human beyond its own pane.
    const raw = caller ? { ...b, paneId: caller } : b
    if (caller && b.channel === 'now') return void res.status(403).json({ error: 'an agent cannot route items to `now`; only the human raises attention' })
    // An agent may quiet only its own progress-class items: never what the human decides on (permission, judge) or what it itself declared human-only (escalation).
    if (caller && typeof b.class === 'string' && AGENT_LOCKED_CLASSES.has(b.class)) return void res.status(403).json({ error: `an agent cannot route ${b.class}s; only the human decides how those reach them` })
    const r = await h.host().addRule(raw, caller ? `agent:${caller}` : 'human:api')
    if (!r.ok) return void res.status(400).json({ error: r.error })
    res.json({ ok: true, rule: r.rule, description: describeRule(r.rule) })
  })
  app.get('/api/attention/rules', auth, (req, res) => {
    const p = h.host().policy()
    res.json({ ...p, rules: p.rules.map((r) => ({ ...r, description: describeRule(r) })), stats: h.host().stats(), classes: ATTENTION_CLASSES, learnedNotAsk: learnedNotAskView(h.callerPaneId(req as Request)) })
  })
  app.delete('/api/attention/rules/:id', auth, async (req, res) => {
    res.json({ ok: await h.host().removeRule(String(req.params.id)) })
  })
  app.post('/api/attention/why', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    if (typeof b.class !== 'string' || !(ATTENTION_CLASSES as readonly string[]).includes(b.class)) return void res.status(400).json({ error: `class: one of ${ATTENTION_CLASSES.join(', ')}` })
    const item: AttentionItem = { class: b.class as AttentionItem['class'], source: { projectId: typeof b.projectId === 'string' ? b.projectId : null, paneId: typeof b.paneId === 'string' ? b.paneId : h.callerPaneId(req as Request), laneId: typeof b.laneId === 'string' ? b.laneId : null }, published: b.published === true, red: b.red === true }
    res.json({ item, decision: h.host().why(item), learnedNotAsk: learnedNotAskView(item.source.paneId ?? null), ...(item.class === 'permission' ? { approvalTriage: approvalTriageReceipts(item.source.paneId ?? null) } : {}) })
  })
}

/** What an agent reads about a rule: which of its items, since when, whether it still acts and for how long. */
function learnedNotAskView(paneId: string | null) {
  return learnedRules(paneId ? { paneId } : {}).map((r) => ({
    agent: r.agent, kind: r.kind, what: r.kindLabel, learnedAt: new Date(r.learnedAt).toISOString(),
    acts: r.active ? `on this agent's inferred asks of this kind (a turn that ended on a question) for ${r.activeDaysLeft} more of the founder's days of use` : r.inert ? 'never: an explicit ask (judge card, escalation with a need, prompt) always reaches the founder' : 'no longer: it lapsed',
    hidden: r.hidden,
  }))
}
