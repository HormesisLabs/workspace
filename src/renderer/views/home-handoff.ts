import type { AgentInteraction } from '../../shared/agent-interactions'

/** Describe the recorded message kind; delivery is never evidence of execution. */
export function handoffPurpose(message: AgentInteraction): string {
  switch (message.kind) {
    case 'delegation': return 'Handing over work'
    case 'review': return 'Requesting review'
    case 'reply': return 'Sending a reply'
    default: return 'Sharing context'
  }
}

export function latestHandoff(receipts: AgentInteraction[], paneId?: string): AgentInteraction | undefined {
  if (!paneId) return undefined
  return receipts.reduce<AgentInteraction | undefined>((latest, item) => {
    if (item.source.paneId !== paneId && item.target.paneId !== paneId) return latest
    return !latest || item.at > latest.at ? item : latest
  }, undefined)
}

export function handoffDelivery(message: AgentInteraction): string {
  return { pending: 'Pending delivery', delivered: 'Delivered', failed: 'Delivery failed', uncertain: 'Delivery unconfirmed' }[message.status]
}
