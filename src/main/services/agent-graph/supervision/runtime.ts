import { saveOutcomeEvidence, readOutcomeEvidence } from './evidence'
import { app } from 'electron'
import { join } from 'node:path'
import { tabStore } from '../../tab-store'
import { ptyManager } from '../../pty-manager'
import { getLogger } from '../../logger'
import { SupervisorStore, sameOwner, type Owner } from './store'
import { observeSupervisorHumanInput } from './human-input'
let store: SupervisorStore | undefined
export function supervisorStore() {
  if (!store) {
    store = new SupervisorStore(join(app.getPath('userData'), 'graph-supervision.json'))
    observeSupervisorHumanInput(id => {
      try { store!.humanInput(id) } catch (error) { getLogger('supervision').error('Could not persist human input pause', error) }
    })
  }
  return store
}
/** Exact leaf + PTY + provider conversation; never cwd/title or current root. */
export function supervisorOwner(ptyId: string | undefined): Owner | undefined {
  if (!ptyId) return
  const leaf = tabStore.findPaneBySessionId?.(ptyId)?.leaf
  if (!leaf || leaf.sessionId !== ptyId || !ptyManager.getSession?.(ptyId)) return
  const provider = leaf.paneKind
  const providerSessionId = provider === 'claude' ? leaf.claudeSessionId : provider === 'codex' ? leaf.codexSessionId : undefined
  if ((provider !== 'claude' && provider !== 'codex') || !providerSessionId) return
  return { paneId: leaf.id, ptyId, provider, providerSessionId }
}
export function validateSupervisorOwner(owner: Owner) {
  const current = supervisorOwner(owner.ptyId)
  return !current ? 'owner_closed_or_provider_identity_unavailable' : !sameOwner(current, owner) ? 'stale_session: provider or pane replaced' : undefined
}

export function saveSupervisorOutcome(key: string, snapshot: unknown) {
  return saveOutcomeEvidence(join(app.getPath('userData'), 'graph-supervision-evidence'), key, snapshot)
}
export function supervisorEvidence(owner: Owner, eventId: string) {
  const event = supervisorStore().evidence(owner, eventId)
  return { event, snapshot: event.evidenceSnapshotId ? readOutcomeEvidence(join(app.getPath('userData'), 'graph-supervision-evidence'), event.evidenceSnapshotId) : undefined }
}
