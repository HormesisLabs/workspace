import type { AgentDialog } from './agent-dialogs'
import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { pushToast, resolveIncidentNotice } from './toast'
import { termsAcceptAction, termsAcceptLabel } from '../../shared/terms-accept'

/**
 * 230 (QA-1, QA-3): an agent pane held by a Claude dialog (folder trust, login…)
 * is a founder item. Workspace never answers the dialog for him — its default
 * may quit Claude — so the brief waits, and this says why and where:
 * "Claude asks to trust <folder>". One sticky item per pane and dialog; it
 * resolves itself once the dialog is gone (he answered, or Claude quit).
 */

const logger = getLogger('escalate')

const incidentOf = (sessionId: string, kind: string) => `dialog:${sessionId}:${kind}`

/** 373: the CLI that drew the screen, by name ("Codex asks you to sign in"). */
const cliName = (kind: string | undefined): string => (kind === 'antigravity' ? 'Antigravity' : kind === 'codex' ? 'Codex' : 'Claude')

export function dialogTitle(d: Pick<AgentDialog, 'kind' | 'label'>, cwd: string | undefined, paneKind?: string): string {
  if (d.kind === 'trust') return `${cliName(paneKind)} asks to trust ${cwd ?? 'this folder'}`
  return `${cliName(paneKind)} asks you to ${d.label}`
}

/** 373 r5: the sign-in item's own action: `agent-signed-in:<sessionId>` (handled in agent-liveness-wiring). */
export const SIGNED_IN_ACTION = 'agent-signed-in:'
export const SIGNED_IN_LABEL = "I've signed in"

/** 373 r4: what the sign-in item says under its title ("Codex asks you to sign in"). */
export function dialogDetail(_d: Pick<AgentDialog, 'kind'>, _name?: string, _paneKind?: string): string {
  // The title already names the agent ("the agent needs your answer: Codex asks you to sign in", toast.ts presentation).
  return "Sign in, then click I've signed in to deliver queued messages."
}

/** 415: the name of the agent pane that started this one, when one did and it still exists. */
export function spawnerNameOf(leaf: unknown): string | undefined {
  const by = (leaf as { spawnedByPaneId?: string }).spawnedByPaneId
  if (!by) return undefined
  try {
    const spawner = tabStore.findPaneById?.(by)
    if (!spawner) return undefined
    return spawner.leaf.userTitle ?? spawner.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(spawner.tabId) ?? undefined
  } catch { return undefined }
}

export function raiseAgentDialog(sessionId: string, dialog: AgentDialog): string | undefined {
  const found = tabStore.findPaneBySessionId(sessionId)
  if (!found) { logger.info(`[escalate] ${incidentOf(sessionId, dialog.kind)} not raised: no pane for that session`); return undefined }
  const { leaf, tabId } = found
  const name = leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `Session ${sessionId.slice(0, 8)}`
  const cwd = (leaf as { cwd?: string }).cwd
  const incidentId = incidentOf(sessionId, dialog.kind)
  const paneKind = (leaf as { paneKind?: string }).paneKind
  const title = dialogTitle(dialog, cwd, paneKind)
  const domainId = tabStore.getTabDomainId?.(tabId) ?? undefined
  const startedBy = spawnerNameOf(leaf)
  logger.warn(`[escalate] ${incidentId} received: ${name}: ${title}`)
  pushToast({
    severity: 'warn',
    title,
    // 373 r4 (PM ruling): the sign-in item says when its queued messages go.
    // 415: who started the pane, when an agent did: the human sees whose work waits on this screen.
    // 509: the terms screen is the founder's decision in its own right, and its default is not neutral.
    detail: dialog.kind === 'login' ? `${dialogDetail(dialog, name, paneKind)}${startedBy ? ` ${name} was started by ${startedBy}.` : ''}`
      : dialog.kind === 'terms' ? `${name}${startedBy ? `, started by ${startedBy},` : ''} is waiting on Claude's "Updates to Consumer Terms and Policies" screen. Its default (Enter) turns "Help improve our AI models" ON. "${termsAcceptLabel('ON')}" and "${termsAcceptLabel('OFF')}" each check the screen shows that choice, then accept; or open the pane and answer it yourself. Messages for ${name} are held until then.`
      : `${name}${startedBy ? `, started by ${startedBy},` : ''} is waiting on ${cliName(paneKind)}'s "${dialog.label}" screen. Answer it in the pane; any message for it is held until then (typing it would pick the screen's default).`,
    ttlMs: 0,
    // 373 r5 (PM ruling C): when Workspace cannot learn it from the CLI, the human can say so.
    ...(dialog.kind === 'login' ? { actions: [{ label: SIGNED_IN_LABEL, action: `${SIGNED_IN_ACTION}${sessionId}` }] } : {}),
    // 519: the human's one click, with the choice he makes on it (sender-checked in terms-accept-host); never sent by
    // anything else. Both choices, neither a default (the founder, card v3).
    ...(dialog.kind === 'terms' ? { actions: (['ON', 'OFF'] as const).map((t) => ({ label: termsAcceptLabel(t), action: termsAcceptAction(sessionId, t) })) } : {}),
    source: { tabId, paneId: leaf.id, ...(domainId ? { domainId } : {}) },
    agentNotice: { kind: 'question', sessionId, paneId: leaf.id, incidentId, sourceEvent: 'agent-dialog',
      humanRequest: { basis: 'explicit-escalation', reason: `${name}: ${title}` } },
  })
  return incidentId
}

export function resolveAgentDialog(sessionId: string, dialog: Pick<AgentDialog, 'kind'>): void {
  const found = tabStore.findPaneBySessionId(sessionId)
  if (!found) return
  const incidentId = incidentOf(sessionId, dialog.kind)
  logger.info(`[escalate] ${incidentId} closed: the dialog is gone`)
  resolveIncidentNotice(found.leaf.id, incidentId)
}

/** Every kind a dialog item can have (agent-dialogs SIGNATURES). */
const DIALOG_KINDS = ['trust', 'theme', 'login', 'api-key', 'bypass', 'terms', 'codex-update'] as const

/**
 * 237 (QA-26): the agent is GONE (liveness `exited`, or its terminal exited), so no dialog of its can still be answered.
 * Retire every dialog item for the pane, whatever the dialog watch last knew — one fact, so the card, the Work list, the
 * project ✋ and the toolbar agree with the status bar. Safe when none is open (a no-op resolve).
 */
export function retireAgentDialogs(sessionId: string, why: string): void {
  const found = tabStore.findPaneBySessionId(sessionId)
  if (!found) return
  logger.info(`[escalate] dialog:${sessionId}:* closed: ${why}`)
  for (const kind of DIALOG_KINDS) resolveIncidentNotice(found.leaf.id, incidentOf(sessionId, kind))
}
