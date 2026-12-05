import { createHash } from 'crypto'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { accountStore } from '../accounts/profiles'
import { effectiveDefaultId, signInProblem } from '../accounts/identity-host'
import { contextCaps } from '../context-caps/live'
import { getPerformancePrefsSync } from '../settings'
import { withClaudeModel } from '../../../shared/agent-model'
import { responderBrief, type ResponderInput, type ResponderPort } from './responder'

/** No account spreading: admission and launch name the same actual account. */
function accountFor(i: ResponderInput): string {
  const owner = tabStore.findPaneById(i.action.ownerPaneId)?.leaf
  return owner?.paneKind === 'claude' && owner.accountProfileId ? owner.accountProfileId : effectiveDefaultId()
}
export function responderAdmission(i: ResponderInput): string | null {
  const owner = tabStore.findPaneById(i.action.ownerPaneId)
  if (!owner || !tabStore.listActiveAgentPanes().some((p) => p.paneId === i.action.ownerPaneId && p.domainId === i.projectId)) return 'owner must be an active agent pane in this project'
  const profile = accountStore().get(accountFor(i))
  if (!profile) return 'responder account unavailable'
  const problem = signInProblem(profile)
  if (problem) return problem
  const caps = contextCaps(), accountId = caps.accountIdOf(profile.id)
  const level = caps.accountLevels().find((a) => a.id === accountId)
  if (!level) return 'capacity reading unavailable'
  // A covered tight account is still held here: responders do not spend lane reservations.
  if (level.laneHold || level.paused || level.level === 'tight') return `capacity hold: ${level.why}`
  const budget = getPerformancePrefsSync().liveAgentBudget
  const live = ptyManager.listSessions().filter((p) => ['claude', 'codex', 'antigravity'].includes(p.kind) && !ptyManager.getSession(p.id)?.suspendedUntilReveal).length
  if (budget > 0 && live >= budget) return 'live-agent budget full'
  return null
}
export const liveResponder: ResponderPort = {
  admit: responderAdmission,
  spawn: async (i) => {
    const paneId = `monitor-responder-${createHash('sha256').update(i.key).digest('hex').slice(0, 32)}`
    // Durable identity also closes the crash window between tab creation and the monitor save.
    const existing = tabStore.findPaneById(paneId)
    if (existing) return { paneId }
    const hold = responderAdmission(i)
    if (hold) throw new Error(hold)
    const sessionId = ptyManager.create({ cwd: i.root, domainId: i.projectId, kind: 'claude',
      accountProfileId: accountFor(i), autoCommand: withClaudeModel('claude', i.action.model), slotDefault: 'background' })
    try {
      tabStore.addTab({ sessionId, paneId, domainId: i.projectId, cwd: i.root, title: `${i.name} responder`,
        paneKind: 'claude', model: i.action.model, agentRole: 'Monitor responder', spawnedByPaneId: i.action.ownerPaneId,
        openedBy: 'agent', activate: false })
    } catch (err) { ptyManager.kill(sessionId); throw err }
    // queueInput's existing budget/turn gates remain authoritative if capacity changes during startup.
    const handle = ptyManager.queueInput(sessionId, responderBrief(i), { source: 'Workspace monitor responder' })
    void handle.delivery.then((result) => {
      if (!result.submitted) getLogger('monitors').warn(`Responder ${paneId} brief not submitted; inspect the existing pane`)
    }, (err) => getLogger('monitors').warn(`Responder ${paneId} delivery failed: ${String(err)}`))
    return { paneId }
  },
}
