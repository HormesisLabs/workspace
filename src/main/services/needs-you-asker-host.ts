import { routingLeadMembership } from '../../shared/lead-membership'
import { listClosedAgents } from './agent-gc-host'
import type { ClosedAgentRecord } from './agent-gc'
import { canonicalResumeRequest } from './canonical-resume-api'
import { getLogger } from './logger'
import { openAsker, type AskerHost, type AskerOpenResult, type AskerTarget } from './needs-you-asker'
import { unarchivePanes } from './pane-archive-host'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { markEscalationUnanswerable, rebindEscalations, transferEscalation } from './toast'
import { accountStore } from './accounts/profiles'
import { signInProblem } from './accounts/identity-host'
import { memoryRequest } from './memory'

/** 375: the live side of `openAsker` (IPC `needsYou:openAsker`). */

const log = () => getLogger('needs-you')

/** An agent name the tab store can reserve again ("the agent"), else none (it names the pane itself). */
function agentNameOf(title: string): string | undefined {
  const name = title.split(' — ')[0].trim()
  return /^\p{Lu}\p{Ll}+ \p{Lu}\.$/u.test(name) ? name : undefined
}

/**
 * r2: the Claude account a closed conversation is resumed on. The record's own account (written at close since r2); a
 * record from before that is resolved by which profile holds the transcript. Never the implicit default by omission:
 * a conversation on a second account would start against the wrong config root and report success. An account that is
 * gone, signed out, or a transcript no profile holds, refuses the resume (the caller takes the transcript/lead path).
 */
export function resumeAccount(record: ClosedAgentRecord): { ok: true; id: string } | { ok: false; error: string } {
  const store = accountStore()
  const holder = store.profileForClaudeSession(record.conversationId!)
  if (!holder) return { ok: false, error: 'no Claude account on this machine holds its conversation any more' }
  const id = record.accountProfileId ?? holder.id
  const target = store.claudeSpawnTarget(id)
  if (!target.ok) return { ok: false, error: `its Claude account is no longer available (${target.error})` }
  const problem = signInProblem(target.profile)
  if (problem) return { ok: false, error: `its Claude account cannot be used (${problem})` }
  return { ok: true, id }
}

async function reopen(record: ClosedAgentRecord): Promise<{ ok: true; tabId: string; paneId: string; sessionId?: string } | { ok: false; error: string }> {
  if (record.kind !== 'claude' && record.kind !== 'codex') return { ok: false, error: 'not an agent pane' }
  if (!record.cwd) return { ok: false, error: 'its working folder was not recorded' }
  // The same provider-root rules as POST /api/panes with resumeSessionId: never a second writer on a live conversation.
  const { listActiveAgentProcesses } = await import('./agent-adapters')
  const root = record.conversationId!.toLowerCase()
  const account = record.kind === 'claude' ? resumeAccount(record) : null
  if (account && !account.ok) return { ok: false, error: account.error }
  const outside = (await listActiveAgentProcesses()).filter((p) => p.agent === record.kind && p.sessionId?.toLowerCase() === root && p.workspaceOwned !== true)
  if (outside.length) return { ok: false, error: 'its conversation is open in another process' }
  // No await from here to the new tab (the route's rule): a pane that already holds this conversation is reused.
  const resume = canonicalResumeRequest({ kind: record.kind, resumeSessionId: record.conversationId }, tabStore)
  if (resume.response) return { ok: true, tabId: resume.response.tabId, paneId: resume.response.paneId, sessionId: resume.response.sessionId }
  const sessionId = ptyManager.create({ cwd: record.cwd, domainId: record.projectId ?? undefined, kind: record.kind, autoCommand: resume.command, demand: 'spawn',
    // The tab takes its account from this PTY (tab-store addTab reads ptyManager.getAccountProfileId).
    ...(account?.ok ? { accountProfileId: account.id } : {}) })
  try {
    const tab = tabStore.addTab({
      sessionId, domainId: record.projectId, cwd: record.cwd, title: record.title, paneKind: record.kind,
      // The original paneId, so the Needs-you item and everything keyed by the pane resolve to it again.
      ...(tabStore.findPaneById(record.paneId) ? {} : { paneId: record.paneId }),
      ...(agentNameOf(record.title) ? { agentName: agentNameOf(record.title) } : {}),
      ...(record.kind === 'claude' ? { claudeSessionId: root } : { codexSessionId: root }),
    })
    if (record.group) tabStore.setTabGroup(tab.id, record.group)
    return { ok: true, tabId: tab.id, paneId: tab.activePaneId, sessionId }
  } catch (err) {
    ptyManager.kill(sessionId)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export const liveAskerHost: AskerHost = {
  findPane: (paneId) => {
    const found = tabStore.findPaneById(paneId)
    return found ? { tabId: found.tabId, archived: !!found.leaf.archived, sessionId: found.leaf.sessionId } : null
  },
  unarchive: (paneId) => unarchivePanes([paneId])[0],
  closedRecord: async (paneId) => (await listClosedAgents(1000)).find((r) => r.paneId === paneId) ?? null,
  reopen,
  projectLead: (projectId) => {
    if (!projectId) return null
    const lead = tabStore.listActiveAgentPanes()
      .filter((r) => r.domainId === projectId && routingLeadMembership(r) !== null)
      .sort((a, b) => b.lastActivityMs - a.lastActivityMs)[0]
    return lead ? { tabId: lead.tabId, paneId: lead.paneId, sessionId: lead.sessionId, name: (lead.title || lead.displayName || lead.tabTitle || 'its lead').split(' — ')[0] } : null
  },
  openTranscript: (path, projectId) => {
    const r = tabStore.openPreviewInRegion(path, 'right', undefined, projectId ?? null)
    return { tabId: r.tabId, paneId: r.paneId }
  },
  rebind: rebindEscalations,
  transfer: (attentionKey, lead, from) => {
    const moved = transferEscalation(attentionKey, lead)
    if (!moved.ok) return false
    if (moved.already) return true // pressed again: the lead already has its text
    const text = `[needs-you] ${from.name} asked the founder and has finished; it cannot be resumed${from.why ? ` ${from.why}` : ''}. Its ask is yours now (incident ${moved.ref}): "${moved.question.replace(/\s+/g, ' ').slice(0, 600)}". The founder was sent to your pane to answer it: act on the answer as its owner, then close it with workspace.questions.answer({ id: "${moved.ref}", answer: "<what you did>" }). Nothing typed in your pane closes it.`
    // Durable half first (the lead's pull inbox), then a hook-only line: never typed into the composer he is about to use.
    void memoryRequest({ action: 'publishUpdate', params: { recipientId: `pane:${lead.paneId}`, requestKey: `needs-you-transfer:${moved.ref}`, version: '1', author: 'workspace:needs-you', content: JSON.stringify({ kind: 'transferred-ask', incidentId: moved.ref, from: from.name, question: moved.question, at: Date.now() }) } })
      .catch((err: unknown) => log().warn(`[open-asker] transfer record for ${moved.ref} not stored: ${err instanceof Error ? err.message : String(err)}`))
    try {
      const handle = ptyManager.queueInput(lead.sessionId, text, { source: 'needs-you', hookOnly: true })
      void handle.delivery?.catch?.(() => {})
    } catch (err) { log().warn(`[open-asker] transfer line to ${lead.name} failed: ${err instanceof Error ? err.message : String(err)}`) }
    return true
  },
  unanswerable: (attentionKey) => { markEscalationUnanswerable(attentionKey) },
  journal: (line) => log().info(`[open-asker] ${line}`),
}

export function openAskerLive(target: AskerTarget): Promise<AskerOpenResult> {
  return openAsker(target, liveAskerHost)
}
