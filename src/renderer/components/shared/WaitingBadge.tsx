import { useEffect, useState } from 'react'
import { waitingBadgeParts, waitingBadgeText, waitingBadgeTitle, type PaneWait } from '../../../shared/pane-wait'
import { ProviderMark } from './ProviderMark'
import { useProviderOf } from '../../lib/provider-of'

/**
 * "waiting on the agent · 12m" (192). A pane parked on an ask used to look like
 * one that had finished; this names who holds it and how long it has waited.
 * The age ticks on its own clock: the agent-pane poll only re-renders on news,
 * and a wait getting older is exactly the news that poll does not carry.
 * 196: an agent it waits on wears its provider mark, resolved from the wait's pane id.
 */
const TICK_MS = 30_000

export function WaitingBadge({ wait }: { wait: PaneWait }) {
  const [now, setNow] = useState(() => Date.now())
  const providerOf = useProviderOf()
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(t)
  }, [])
  const parts = waitingBadgeParts(wait, now)
  return (
    <span className="waiting-badge" data-who={wait.who} data-kind={wait.kind} title={waitingBadgeTitle(wait)} aria-label={waitingBadgeText(wait, now)}>
      {parts.prefix}
      {parts.agentPaneId && providerOf(parts.agentPaneId) && <ProviderMark provider={providerOf(parts.agentPaneId)} className="pm-gap" />}
      {parts.on}{parts.suffix}
    </span>
  )
}
