import type { AskerOpenResult } from '../../../shared/needs-you-asker'
import type { WorkRow } from '../home-work-model'
import type { TerminalTab } from '../../stores/terminalStore'
import { leaves } from '../../utils/splitTree'
import { toast } from '../../lib/toast'

/**
 * 375: Open on a Work row whose agent is not live in a tab (asleep, or closed by a graph run's cleanup or a prune).
 * Main wakes or resumes it, else opens its transcript and names who acts on the answer (needs-you-asker.ts); this side
 * says what happened, every time, and hands back where to land. Open is never a silent no-op. An ask already
 * transferred to a lead goes through main again on every Open (main re-resolves the lead; it is not told twice).
 */
export const OPEN_ASKER_WAIT_MS = 3000

export type AskerLanding = { tab: TerminalTab; paneId: string }

/** The tab holding `paneId` in a snapshot, and whether that leaf is asleep (archived). */
export function paneInSnapshot(tabs: Record<string, TerminalTab>, paneId: string): { tab: TerminalTab; archived: boolean } | undefined {
  for (const tab of Object.values(tabs)) {
    const leaf = leaves(tab.tree).find(p => p.id === paneId)
    if (leaf) return { tab, archived: !!leaf.archived }
  }
  return undefined
}

function announce(r: AskerOpenResult): void {
  if (r.ok && r.how === 'live') return
  const title = r.ok
    ? r.how === 'woken' ? `Waking ${r.actor} to answer` : r.how === 'reopened' ? `Resuming ${r.actor} to answer` : r.how === 'lead' ? r.transferred ? `Your answer goes to ${r.actor}` : `Not handed over: tell ${r.actor} yourself` : 'Its agent has finished'
    : 'This agent cannot be opened'
  toast({ severity: r.ok && (r.how === 'woken' || r.how === 'reopened') ? 'info' : 'warn', title, detail: r.note, ttlMs: 12_000 })
}

/** A new or woken pane reaches the renderer by the tab broadcast: wait (bounded) until the snapshot holds it. */
async function landing(paneId: string, waitMs: number): Promise<AskerLanding | undefined> {
  const until = Date.now() + waitMs
  for (;;) {
    const snapshot = await window.workspace.tabs.snapshot()
    const found = paneInSnapshot(snapshot.tabs as Record<string, TerminalTab>, paneId)
    if (found) return { tab: found.tab, paneId }
    if (Date.now() >= until) return undefined
    await new Promise(r => setTimeout(r, 100))
  }
}

export async function openAskerFor(row: WorkRow, paneId: string, waitMs = OPEN_ASKER_WAIT_MS): Promise<AskerLanding | undefined> {
  const api = window.workspace.tabs.openAsker
  const name = row.owner?.title
  if (typeof api !== 'function') {
    toast({ severity: 'warn', title: 'This agent cannot be opened', detail: `${name ?? 'Its agent'}'s pane is gone.`, ttlMs: 12_000 })
    return undefined
  }
  let r: AskerOpenResult
  try {
    r = await api({ paneId, ...(row.owner?.sessionId ? { sessionId: row.owner.sessionId } : {}), projectId: row.projectId ?? row.owner?.projectId ?? null, ...(name ? { name } : {}), ...(row.attentionKey ? { attentionKey: row.attentionKey } : {}) })
  } catch (err) {
    r = { ok: false, how: 'gone', actor: null, note: `Opening ${name ?? 'its agent'} failed: ${err instanceof Error ? err.message : String(err)}` }
  }
  announce(r)
  if (!r.ok) return undefined
  const landed = await landing(r.paneId, waitMs)
  if (!landed) toast({ severity: 'warn', title: 'Still opening', detail: `${r.note} It did not appear within ${Math.round(waitMs / 1000)} s; look for it in the sidebar.`, ttlMs: 12_000 })
  return landed
}
