import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { getDb, domains } from './database'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { getApprovalPrefsSync, getApprovalProxyPrefsSync, getNotificationPrefsSync } from './settings'
import { tabStore } from './tab-store'
import { pushToast, resolveApprovalNotice, resolveAttentionNotice, resolvePaneQuestion } from './toast'
import { allowRules, allowRulesSecretDir } from './agent-allow-rules-host'
import { ALLOW_FOR_AGENT_LABEL, autoAllowDecision, ruleRefusal } from '../../shared/agent-allow-rules'
import { PermissionApprovals, QUESTION_TOOLS, HELD_SUFFIX, heldIncident, type ApprovalEpisode, type ApprovalPane } from './permission-approvals'
import { readFounderAllowRules, tmpRoots } from './approval-allowlist'
import { queueApprovalDigest } from './approval-digest-host'
import { INTENT_MAX, statedIntent } from '../../shared/approval-transcript'
import { JUDGE_LIMITS, type JudgeCommandArtifact } from '../../shared/judge'

/**
 * Live wiring for permission-approvals (193): tab store, the lead's draft-safe
 * inbox, judge cards, the notification board. The episode logic stays in
 * permission-approvals.ts, testable without Electron.
 */

const log = () => getLogger('permission-approvals')
const TRANSCRIPT_TAIL_BYTES = 1024 * 1024
export const APPROVAL_INBOX_SOURCE = 'Workspace approvals'

function projectName(projectId: string | null): string | null {
  if (!projectId) return null
  try { return getDb().select({ name: domains.name }).from(domains).where(eq(domains.id, projectId)).get()?.name ?? null } catch { return null }
}

/** The project's folder: with tmp, the only place a lead may let an agent write (r4). */
function projectPath(projectId: string | null): string | null {
  if (!projectId) return null
  try {
    const p = getDb().select({ path: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.path
    return p && p.startsWith('/') && p !== '/' ? p : null
  } catch { return null }
}

function paneBySession(sessionId: string): ApprovalPane | null {
  const row = tabStore.listActiveAgentPanes().find((p) => p.sessionId === sessionId)
  if (!row) return null
  return {
    sessionId: row.sessionId, leafId: row.paneId, tabId: row.tabId,
    name: row.agentIdentity?.name ?? row.displayName,
    paneTitle: row.title ?? row.tabTitle,
    projectId: row.domainId, projectName: projectName(row.domainId), kind: row.kind,
  }
}

/** Tail of a transcript, whole lines only. */
export function readTranscriptTail(path: string, bytes = TRANSCRIPT_TAIL_BYTES): string[] {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - bytes)
    const buf = Buffer.alloc(size - start)
    const n = readSync(fd, buf, 0, buf.length, start)
    const lines = buf.subarray(0, n).toString('utf8').split('\n')
    if (start) lines.shift() // the leading partial line
    return lines.filter(Boolean)
  } finally { closeSync(fd) }
}

/** 226: what the founder approves — the exact command (null when it could not be named: Approve is then blocked
 *  everywhere), the tool, where it runs, and why: the call's own `description`, else what the agent said before it. */
export function commandArtifact(ep: ApprovalEpisode): JudgeCommandArtifact {
  const input = (ep.input && typeof ep.input === 'object' ? ep.input : {}) as Record<string, unknown>
  // Nothing past the tool's own name (a Bash with no command, a Write with no path) is not a command anyone can judge.
  const action = ep.action.trim()
  const named = action && action !== ep.tool ? action : null
  // 226-r2: whole up to the card's cap; past it the start and its true length (Approve is then blocked: approveBlocked).
  const command = named?.slice(0, JUDGE_LIMITS.commandChars) ?? null
  let intent = typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, INTENT_MAX) : null
  if (!intent && ep.transcriptPath) { try { intent = statedIntent(readTranscriptTail(ep.transcriptPath), ep.tool, ep.input) } catch { intent = null } }
  return { kind: 'command', command, tool: ep.tool, cwd: ep.cwd, intent, ...(named && command && named.length > command.length ? { total: named.length } : {}) }
}

const source = (ep: ApprovalEpisode) => ({ tabId: ep.pane.tabId, ...(ep.pane.projectId ? { domainId: ep.pane.projectId } : {}) })

let instance: PermissionApprovals | null = null
export function approvals(): PermissionApprovals {
  return instance ??= new PermissionApprovals({
    now: () => Date.now(),
    prefs: getApprovalPrefsSync,
    triage: async ep => (await import('./approval-triage-host')).triagePermission(ep),
    triageCurrent: (_ep, verdict) => !getApprovalProxyPrefsSync().revoked.includes(verdict.rule),
    pane: paneBySession,
    leadPolicy: (ep) => {
      const root = projectPath(ep.pane.projectId)
      const rules = readFounderAllowRules()
      return { rules, roots: root ? [root, ...tmpRoots(rules)] : tmpRoots(rules), cwd: ep.cwd }
    },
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
    blocked: (sessionId) => ptyManager.getAgentStates()[sessionId] === 'blocked',
    wakeLead: (ep, text) => {
      if (!ep.lead) return false
      const leadSession = ep.lead.sessionId
      try {
        // 296: pushed, not pulled — through the lead's own hooks only (never typed into its terminal), and withdrawn
        // once the lead stage is over (decided, handed up, expired to the founder, answered in the pane).
        return queueApprovalDigest({ id: ep.id, lead: leadSession, text,
          current: () => instance?.awaitsLead(ep.id, leadSession) ?? false,
          failed: () => log().warn('approval digest undelivered; existing deadline retained', { id: ep.id }),
        })
      } catch (err) {
        log().warn('approval: lead inbox refused', { id: ep.id, lead: ep.lead.name, err: String(err) })
        return false
      }
    },
    postCard: async (ep, text, expiresAt) => {
      const { postJudgeCard } = await import('./judge-service')
      const r = await postJudgeCard({
        title: text.title, question: text.question,
        // 226: the command itself is the card's body; the prompt's full text stays below it.
        artifacts: [commandArtifact(ep), { kind: 'markdown', text: text.body, label: 'The prompt' }],
        // 441 r2: the second button, only for a call that may have a standing allow (never founder-class).
        choices: { approve: true, reject: true, ...(ep.offerRule ? { pick: [ALLOW_FOR_AGENT_LABEL] } : {}) },
        key: `approval:${ep.id}`, blocking: true, attention: 'now',
        expiresAt: new Date(expiresAt).toISOString(),
      }, { paneId: ep.pane.leafId, tabId: ep.pane.tabId, projectId: ep.pane.projectId, cwd: ep.cwd }, { answerChannel: 'permission-hook' })
      if (!r.ok) { log().warn('approval: card not posted', { id: ep.id, error: r.error }); return null }
      return r.card.id
    },
    orphanCard: (cardId, reason) => {
      void import('./judge-service').then(({ orphanJudge }) => orphanJudge(cardId, reason)).catch(() => undefined)
    },
    withdrawCard: (cardId, reason) => {
      void import('./judge-service').then(({ withdrawPromptCard }) => withdrawPromptCard(cardId, reason)).catch(() => undefined)
    },
    record: (ep, title, detail, waitingOnLead) => {
      pushToast({
        severity: 'info', quiet: true, ttlMs: 0, title, detail: detail.slice(0, 500), source: source(ep),
        agentNotice: {
          kind: waitingOnLead ? 'permission' : 'routine', sessionId: ep.pane.sessionId, paneId: ep.pane.leafId,
          incidentId: waitingOnLead ? `approval:${ep.id}` : `approval:${ep.id}:log`,
          sourceEvent: waitingOnLead ? 'approval-waiting' : 'approval-lead-decision',
          ...(waitingOnLead && ep.lead ? { permissionCoordinator: { sessionId: ep.lead.sessionId, paneId: ep.lead.paneId, stage: 'waiting' as const, name: ep.lead.name } } : {}),
        },
      })
    },
    clearRecord: (ep) => resolveApprovalNotice(ep.pane.leafId, ep.id),
    fallbackNotice: (ep, why) => {
      // Today's shape for a native prompt, re-emitted when the card path closes undecided.
      void import('./agent-toast-routing').then(({ pushAttributedAgentToast }) => pushAttributedAgentToast({
        agentNotice: { sourceEvent: 'approval-fallback', sessionId: ep.pane.sessionId, kind: 'permission', incidentId: heldIncident(ep),
          humanRequest: { basis: 'native-permission', reason: 'Native Claude permission prompt' },
          // 296: the lead it waited on is named on the founder's card.
          ...(ep.lead ? { permissionCoordinator: { sessionId: ep.lead.sessionId, paneId: ep.lead.paneId, stage: 'escalated' as const, name: ep.lead.name } } : {}) },
        severity: 'warn', title: `Claude needs your permission to use ${ep.tool}`,
        detail: `${ep.action.slice(0, 300)} — ${why}`, ttlMs: 0, source: source(ep),
      }, ep.pane.sessionId, 'permission')).catch(() => undefined)
    },
    promptGone: (ep, reason) => {
      log().info('approval: prompt gone from the pane', { id: ep.id, pane: ep.pane.leafId, reason })
      resolveApprovalNotice(ep.pane.leafId, `${ep.id}${HELD_SUFFIX}`)
      // A question also reached the founder pane-wide when its Notification named the tool (today's path).
      if (QUESTION_TOOLS.has(ep.tool)) resolvePaneQuestion(ep.pane.sessionId)
    },
    standingAllow: (pane, tool, input) => {
      const rule = allowRules().match(pane.leafId, tool, input)
      return rule ? { ruleId: rule.id, decision: autoAllowDecision(rule) } : null
    },
    // 437: the hook's Claude is this pane's own top-level Claude, proven by the identity read for THIS hook.
    ownHook: async (pane, caller) => typeof ptyManager.hookIsPanesOwnClaude === 'function' ? ptyManager.hookIsPanesOwnClaude(pane.sessionId, caller) : false,
    standingUsed: (ruleId, ep) => {
      allowRules().used(ruleId, ep.action)
      log().info('approval: allowed for this agent', { id: ep.id, pane: ep.pane.leafId, rule: ruleId, tool: ep.tool })
    },
    canOfferRule: (ep) => !ep.founder || ep.founder.cls === 'unlisted' ? !ruleRefusal(ep.tool, ep.input, { secretDir: allowRulesSecretDir() }) : false,
    addRule: (ep) => {
      const r = allowRules().add(ep.pane.leafId, ep.tool, ep.input, ep.suggestions)
      if (!r.ok) { log().info('approval: no rule for this agent', { id: ep.id, why: r.why }); return null }
      log().info('approval: rule for this agent', { id: ep.id, pane: ep.pane.leafId, rule: r.rule.id, label: r.rule.label })
      return autoAllowDecision(r.rule)
    },
    retirePlain: (key, ep, reason) => {
      log().info('approval: plain permission row retired', { id: ep?.id ?? null, pane: ep?.pane.leafId ?? null, reason })
      resolveAttentionNotice(key)
    },
    readTranscript: (path) => readTranscriptTail(path),
    log: (event, fields) => log().info(event, fields),
  })
}
