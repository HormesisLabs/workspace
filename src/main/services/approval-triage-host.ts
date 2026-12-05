import { tabStore } from './tab-store'
import { getApprovalProxyPrefsSync } from './settings'
import { triageApproval, type TriageDecision } from './approval-triage'
import { cheapApprovalModel } from './approval-triage-model'
import type { ApprovalEpisode } from './permission-approvals'

export async function triagePermission(ep: ApprovalEpisode): Promise<TriageDecision> {
  const leaf = tabStore.findPaneBySessionId(ep.pane.sessionId)?.leaf
  const isolation = leaf?.isolation
  if (leaf?.id !== ep.pane.leafId || isolation?.mode !== 'tree' || !ep.cwd || ep.tool !== 'Bash') return { outcome: 'escalate', tier: 3, rule: 'ownership', reason: 'no recorded owned tree or shell command' }
  const prefs = getApprovalProxyPrefsSync()
  const { lanes } = await import('./lanes/host')
  const owned = lanes().list({ open: true }).filter(l => l.owner.paneId === leaf.id)
  const briefPath = owned.length === 1 ? owned[0].brief : null
  // G1 A9: the model tier (a tool-free Claude turn on one of the user's accounts) runs only when it is on: the founder
  // build's default, or an explicit setting. Off, a command no local rule allows escalates to the human (tier 3).
  const result = await triageApproval({ command: ep.action, cwd: ep.cwd, tree: isolation.tree, briefPath }, { revoked: prefs.revoked, model: prefs.modelCalls ? cheapApprovalModel(prefs.model) : undefined })
  const current = tabStore.findPaneBySessionId(ep.pane.sessionId)?.leaf
  if (current?.id !== leaf.id || current.isolation?.mode !== 'tree' || current.isolation.tree !== isolation.tree || current.isolation.at !== isolation.at || getApprovalProxyPrefsSync().revoked.includes(result.rule)) return { outcome: 'escalate', tier: 3, rule: 'changed', reason: 'ownership or rule changed during triage' }
  return result
}
