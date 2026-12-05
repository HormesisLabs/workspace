import { ResumeConflict, requestedResume, resumeCommand, type ResumeIntent } from './canonical-resume'
import { routingLeadMembership } from '../../shared/lead-membership'
import type { LeafNode } from '../../shared/splitTree'
import type { TabRow } from './tab-store'

export interface ResumeRequest {
  kind?: string; resumeSessionId?: unknown; autoCommand?: string
  /** Attach is reuse-only: never kill then clone a live provider process. */
  requireExistingResume?: boolean
}
export interface CanonicalResumeHost {
  resumeCanonicalProvider(intent: ResumeIntent): { tab: TabRow; leaf: LeafNode; resumed: boolean } | null
}
/** Called synchronously immediately before the route's create branch. */
export function canonicalResumeRequest(body: ResumeRequest, host: CanonicalResumeHost) {
  const intent = requestedResume(body.kind ?? 'shell', body.resumeSessionId, body.autoCommand)
  if (!intent) {
    if (body.requireExistingResume) throw new ResumeConflict('Reuse-only requests require an exact provider root')
    return { intent: null, response: null }
  }
  const existing = host.resumeCanonicalProvider(intent)
  if (!existing) {
    if (body.requireExistingResume) throw new ResumeConflict('Live process attach requires an existing canonical Workspace pane; external writer handoff is not performed')
    return { intent, response: null, command: resumeCommand(intent) }
  }
  const { tab, leaf, resumed } = existing
  return { intent, response: {
    ok: true, canonical: true, resumed, reused: !resumed,
    tabId: tab.id, paneId: leaf.id, sessionId: leaf.sessionId,
    projectId: tab.domainId, cwd: leaf.cwd ?? tab.cwd, kind: leaf.paneKind,
    group: tab.group ?? null, agentIdentity: leaf.agentIdentity ?? null,
    lead: routingLeadMembership({ group: tab.group ?? null, agentIdentity: leaf.agentIdentity, leftLeadAt: leaf.leftLeadAt }) !== null,
    fleetId: leaf.fleetId ?? null, fleetRole: leaf.fleetRole ?? null,
  } }
}
