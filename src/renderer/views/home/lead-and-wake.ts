import { isSideRole, leadMembership, type LeadIdentityLike } from '../../../shared/lead-membership'
import { refreshArchiveCounts } from '../../stores/archiveCounts'

/**
 * 211: the two one-click actions the map offers on an agent's behalf — both the human's choice, never automatic.
 *  - wake: an asleep (archived) agent gets a fresh PTY that resumes its conversation (tabs.unarchivePane).
 *  - make lead: a project with no lead promotes its first agent (Lead group + a user-sourced Lead role).
 * A failure says so in a local toast; nothing fails silently.
 */
function warn(title: string, detail: string): void {
  window.dispatchEvent(new CustomEvent('workspace-local-toast', {
    detail: { id: `home-lead-wake-${Date.now()}`, severity: 'warn', title, detail, ttlMs: 8000 },
  }))
}

/** 270: a click on an asleep card or row wakes it, and a double-click or a click while the wake is in flight must
 *  still make ONE resume call (unarchivePane on a pane already resuming would race its fresh PTY). */
const waking = new Set<string>()

export async function wakeAsleepAgent(tabId: string, paneId: string, name: string): Promise<boolean> {
  if (waking.has(paneId)) return false
  waking.add(paneId)
  try {
    const res = await window.workspace.tabs.unarchivePane(tabId, paneId).catch((err: unknown) => ({ ok: false, error: String(err) }))
    void refreshArchiveCounts()
    if (!res?.ok) warn(`Could not wake ${name}`, res?.error || 'The pane did not resume')
    return !!res?.ok
  } finally {
    waking.delete(paneId)
  }
}

/**
 * 308: a held pane — queued in the restore scheduler (availability `pending`), held by the live-agent budget
 * (`launch-deferred`), or suspended until shown (`suspended`) — has no archive to undo, and its map card shows no
 * terminal, so selecting or opening it reached main as nothing at all (the founder looked at the stuck BirdBite panes;
 * the log has no origin=human wake). Selecting or opening its card is the human revealing it: main starts it as a
 * human waiter. One call per pane while one is in flight, like the wake above.
 */
export function holdsForReveal(a: { asleep?: boolean; availability?: string } | undefined): boolean {
  return !!a && !a.asleep && (a.availability === 'pending' || a.availability === 'launch-deferred' || a.availability === 'suspended')
}

const revealing = new Set<string>()
export async function revealHeldAgent(paneId: string): Promise<void> {
  if (revealing.has(paneId)) return
  revealing.add(paneId)
  try {
    await window.workspace.tabs.revealPane?.(paneId).catch(() => undefined)
  } finally {
    revealing.delete(paneId)
  }
}

/** 270: a click on an asleep sidebar row wakes the agents the row stands for (lib/pane-archive asleepAgentLeaves). */
export function wakeAsleepTab(tabId: string, leaves: readonly { id: string }[], name: string): void {
  for (const l of leaves) void wakeAsleepAgent(tabId, l.id, name)
}

/** 335: why the card's lead row is disabled, or undefined when one click does it. A lead is demoted asleep or awake; a
 *  run's coordinator leads by its run (no group or role to remove); a side role (Codex pair, reviewer, inspector) is never
 *  a lead (it is an ordinary agent); promoting needs a live agent (224/275). */
export function agentMenuBlocked(m: { leadership?: boolean; agent?: { asleep?: boolean; pending?: boolean; noAgent?: boolean; group?: string | null; agentIdentity?: LeadIdentityLike | null; spawnedBy?: string | null } }): string | undefined {
  const a = m.agent
  if (a && isSideRole(a.agentIdentity)) return 'not a lead role'
  if (m.leadership) return a && leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy }) !== null ? undefined : 'leads by its run'
  return a?.asleep ? 'asleep · wake it first' : a?.pending || a?.noAgent ? 'no agent running' : undefined
}

export async function demoteProjectLead(paneId: string, name: string): Promise<boolean> {
  const res = await window.workspace.agents.demoteLead(paneId).catch((err: unknown) => { warn(`Could not remove ${name} as lead`, String(err)); return undefined })
  if (res === null) warn(`Could not remove ${name} as lead`, 'That pane is no longer an agent')
  return !!res
}

export async function makeProjectLead(paneId: string, name: string): Promise<boolean> {
  const res = await window.workspace.agents.promoteLead(paneId).catch((err: unknown) => { warn(`Could not make ${name} the lead`, String(err)); return undefined })
  if (res === null) warn(`Could not make ${name} the lead`, 'That pane is no longer an agent')
  return !!res
}
