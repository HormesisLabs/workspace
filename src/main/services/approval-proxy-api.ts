import { APPROVAL_TRIAGE_RULES } from './approval-triage'
import { approvalTriageReceipts } from './approval-triage-receipts'
import { getApprovalProxyPrefsSync, revokeApprovalProxyRule } from './settings'
import { tabStore } from './tab-store'
import { routingLeadMembership } from '../../shared/lead-membership'
import { getLogger } from './logger'
import { helperDecisions } from './approval-decisions'

export async function approvalProxyRequest(caller: string | null, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  if (body.action === 'escalate' && caller) {
    const { escalateHelperDecision } = await import('./approval-helper-host')
    const r = escalateHelperDecision(caller, body)
    return r.ok ? { status: 200, body: { queued: true, recorded: r.id } } : { status: r.status, body: { error: r.error } }
  }
  const pane = caller && tabStore.listActiveAgentPanes().find(p => p.sessionId === caller)
  if (!pane || !routingLeadMembership(pane)) return { status: 403, body: { error: 'only a recorded lead may inspect or revoke proxy rules' } }
  if (body.action === 'revoke') {
    if (typeof body.rule !== 'string' || !APPROVAL_TRIAGE_RULES.some(r => r.id === body.rule)) return { status: 400, body: { error: 'unknown rule' } }
    await revokeApprovalProxyRule(body.rule)
    getLogger('approvals').info('approval-proxy-rule-revoked', { rule: body.rule, by: pane.paneId })
  } else if (body.action !== 'status') return { status: 400, body: { error: 'action must be status or revoke' } }
  return { status: 200, body: { prefs: getApprovalProxyPrefsSync(), rules: APPROVAL_TRIAGE_RULES.map(({ id, description }) => ({ id, description })), receipts: approvalTriageReceipts(null), decisions: helperDecisions({ limit: 50 }) } }
}
