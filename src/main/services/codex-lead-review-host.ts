import { eq } from 'drizzle-orm'
import { getDb, domains } from './database'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { getApprovalPrefsSync, getNotificationPrefsSync } from './settings'
import { tabStore } from './tab-store'
import { pushToast, resolveApprovalNotice } from './toast'
import { founderClass, FOUNDER_CLASS_LABEL } from '../../shared/approval-class'
import { CodexLeadReview, type LeadReviewEpisode, type LeadReviewPane } from './codex-lead-review'
import { queueApprovalDigest } from './approval-digest-host'
import { recordTriageReceipt } from './approval-triage-receipts'
import { codexPaneWord } from '../../shared/codex-human-wait'

/** Live wiring for codex-lead-review (384 Part A): the same lead lookup, inbox push and quiet records as the Claude approvals path. */

const log = () => getLogger('codex-lead-review')

function paneBySession(sessionId: string): LeadReviewPane | null {
  const row = tabStore.listActiveAgentPanes().find((p) => p.sessionId === sessionId)
  if (!row) return null
  let projectName: string | null = null
  try { projectName = row.domainId ? getDb().select({ name: domains.name }).from(domains).where(eq(domains.id, row.domainId)).get()?.name ?? null : null } catch { projectName = null }
  return { sessionId: row.sessionId, leafId: row.paneId, name: row.agentIdentity?.name ?? row.displayName, paneTitle: row.title ?? row.tabTitle, projectName }
}

const source = (ep: LeadReviewEpisode) => { const found = tabStore.findPaneBySessionId(ep.pane.sessionId); return found ? { tabId: found.tabId } : undefined }

let instance: CodexLeadReview | null = null
export function codexLeadReview(): CodexLeadReview {
  return instance ??= new CodexLeadReview({
    now: () => Date.now(),
    windowMin: () => { const p = getApprovalPrefsSync(); return p.enabled ? p.leadWindowMin : 0 },
    pane: paneBySession,
    relationship: (leafId) => {
      // Unreadable prefs: treat the pane as the human's — today's path, never a quieter one.
      try {
        const p = getNotificationPrefsSync()
        return p.agentRelationships?.[`pane:${leafId}`] === 'user' ? 'user' : p.agentModes?.[`pane:${leafId}`] === 'follow' ? 'follow' : null
      } catch { return 'user' }
    },
    owner: async (leafId) => {
      const { resolveQuestionOwner } = await import('./question-coordinator')
      const o = await resolveQuestionOwner(leafId)
      return o ? { paneId: o.paneId, sessionId: o.sessionId, name: o.name } : null
    },
    state: (sessionId) => ptyManager.getAgentStates()[sessionId],
    pending: (sessionId, callKey) => ptyManager.getCodexPendingRequests?.(sessionId)?.includes(callKey) === true,
    founderOnly: (command) => { const c = founderClass('Bash', { command }); return c ? `${FOUNDER_CLASS_LABEL[c.cls]}: ${c.why}` : null },
    // 727: the pane's own word (OSC 7501, else its "Action Required" title), read live.
    paneWord: (sessionId) => codexPaneWord({ report: ptyManager.programStatusOf?.(sessionId), title: ptyManager.codexTerminalTitle?.(sessionId) ?? tabStore.findPaneBySessionId(sessionId)?.leaf.title, titleNewer: ptyManager.codexTitleNewer?.(sessionId) }),
    wakeLead: (ep, text, failed) => {
      const leadSession = ep.lead.sessionId
      return queueApprovalDigest({ id: ep.id, lead: leadSession, text, failed,
        current: () => {
          instance?.sweep(ep.pane.sessionId)
          if (ptyManager.getAgentStates()[ep.pane.sessionId] === 'working') {
            if (instance?.has(ep.id)) {
              const receipt = { id: ep.id, paneId: ep.pane.leafId, at: Date.now(), outcome: 'not-blocked' as const, tier: 1 as const, rule: 'codex-live-state', reason: 'worker working before digest delivery; native permission unchanged' }
              recordTriageReceipt(receipt)
              log().info('approval-triage', receipt)
            }
            instance?.withdraw(ep.pane.sessionId, ep.callKey)
            return false
          }
          return instance?.awaitsLead(ep.id, leadSession) ?? false
        },
      })
    },
    record: (ep, title, detail, waiting) => {
      pushToast({
        severity: 'info', quiet: true, ttlMs: 0, title, detail: detail.slice(0, 500), source: source(ep),
        agentNotice: {
          kind: waiting ? 'permission' : 'routine', sessionId: ep.pane.sessionId, paneId: ep.pane.leafId,
          incidentId: waiting ? `approval:${ep.id}` : `approval:${ep.id}:log`,
          sourceEvent: waiting ? 'approval-waiting' : 'approval-lead-decision',
          ...(waiting ? { permissionCoordinator: { sessionId: ep.lead.sessionId, paneId: ep.lead.paneId, stage: 'waiting' as const, name: ep.lead.name } } : {}),
        },
      })
    },
    clearRecord: (ep) => resolveApprovalNotice(ep.pane.leafId, ep.id),
    log: (event, fields) => log().info(event, fields),
  })
}
