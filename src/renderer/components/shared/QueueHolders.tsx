import { useCallback, useEffect, useState } from 'react'
import { QUEUE_YIELD_MIN, type SlotHold, type SlotHolds } from '../../../shared/slot-holds'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/**
 * 709 (founder, 25 Nov: "queue system still looks broken"): the queued tally explains itself. Hovering it lists who waits
 * (the popover's own list above) and who holds the live slots, grouped by WHY (the same reasons `workspace.heavy.status`
 * gives). READ-ONLY by design (r3): nothing here sleeps, restarts or kills a pane. Each holder has an Open link that goes
 * to the pane, where a human acts as today (or in Health). Every action path that freed a pane from this list opened a new
 * hole in review (a draft, a replaced PTY, an old journal line), so none exists.
 */

/** Order and words of the groups: what a human can free first comes first; what is working or kept comes last. */
const GROUPS: Array<{ test: (reason: string) => boolean; title: string }> = [
  { test: (r) => r === 'hung' || r === 'blocked', title: 'Stuck: open the pane to restart or dismiss' },
  { test: (r) => r === 'unknown' || r.startsWith('checked:') || r === 'refused' || r === 'idle-unchecked' || r.startsWith('judged:'), title: 'Idle or unreadable: open to check' },
  { test: (r) => r === 'idle-under-timer', title: `Idle: yields to a waiting agent after ${QUEUE_YIELD_MIN} min` },
  { test: (r) => r.startsWith('kept:'), title: 'Kept: a draft, keep-alive, an open lane or a hand-off' },
  { test: () => true, title: 'Working, monitoring or on screen' },
]
const REFRESH_MS = 5000

export function groupHolds(held: readonly SlotHold[]): Array<{ title: string; holds: SlotHold[] }> {
  const out = GROUPS.map((g) => ({ title: g.title, holds: [] as SlotHold[] }))
  for (const h of held) out[GROUPS.findIndex((g) => g.test(h.reason))].holds.push(h)
  return out.filter((g) => g.holds.length)
}

/** The one navigation path every other jump uses (StatusBar `openPane`). */
const openHold = (h: SlotHold) => {
  if (!h.tabId || !h.paneId) return
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: h.projectId ?? undefined, tabId: h.tabId, paneId: h.paneId } }))
}

/** The queued panes themselves are the popover's own list above this; this section is only who holds the slots. */
export function QueueHolders({ queued }: { queued: readonly AgentPaneRow[] }) {
  const [holds, setHolds] = useState<SlotHolds | null>(null)
  const load = useCallback(() => { try { void window.workspace.tabs.slotHolds().then(setHolds, () => {}) } catch { /* no bridge (a test, a preview): the list simply stays empty */ } }, [])
  useEffect(() => {
    load()
    const t = setInterval(load, REFRESH_MS)
    return () => clearInterval(t)
  }, [load])

  return (
    <div className="queue-explain" data-testid="queue-explain">
      <div className="queue-explain-head">
        {holds ? `${queued.length} waiting · ${holds.live} of ${holds.budget} slots held by` : 'Reading who holds the slots…'}
      </div>
      {holds && [...groupHolds(holds.held), ...(holds.stopped.length ? [{ title: 'Stopped: holds no slot', holds: holds.stopped }] : []), ...(holds.freed?.length ? [{ title: 'Put to sleep as stuck: Open wakes it', holds: holds.freed }] : [])].map((g) => (
        <div key={g.title} className="queue-explain-group">
          <div className="queue-explain-title">{g.title} · {g.holds.length}</div>
          {g.holds.map((h) => (
            <div key={h.paneId ?? h.name} className="queue-explain-row" title={h.why}>
              <span className="queue-explain-name">{h.name}</span>
              <span className="queue-explain-why">{h.why}</span>
              {h.tabId && h.paneId ? <button type="button" className="queue-explain-btn" onClick={() => openHold(h)}>Open</button> : <span className="queue-explain-btn-slot" aria-hidden />}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
