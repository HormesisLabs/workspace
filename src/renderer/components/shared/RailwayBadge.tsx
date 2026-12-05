import { useEffect, useState } from 'react'

/**
 * Tiny Railway deploy-status indicator next to a project in the sidebar.
 * Polls every 45s when the domain has a linked Railway service. Hidden
 * when unlinked (we don't want to nag — link via the project context menu
 * or settings UI).
 */

interface Props {
  domainId: string
  linked: boolean
}

type Status = string

const POLL_INTERVAL_MS = 45_000

function colorFor(status: Status): string {
  switch (status) {
    case 'SUCCESS':
      return 'bg-[rgb(var(--ok))]'
    case 'FAILED':
    case 'CRASHED':
      return 'bg-[rgb(var(--err))]'
    case 'BUILDING':
    case 'DEPLOYING':
    case 'INITIALIZING':
    case 'WAITING':
    case 'QUEUED':
      return 'bg-[rgb(var(--accent))] animate-pulse'
    case 'REMOVED':
    case 'REMOVING':
    case 'SKIPPED':
      return 'bg-[rgb(var(--fg-faint))]/40'
    default:
      return 'bg-[rgb(var(--fg-muted))]/30'
  }
}

export function RailwayBadge({ domainId, linked }: Props) {
  const [status, setStatus] = useState<{ status: Status; deployedAt: string | null } | null>(null)

  useEffect(() => {
    if (!linked) return
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null
    async function refresh() {
      try {
        const s = await window.workspace.railway.getStatus(domainId)
        if (!cancelled) setStatus(s ? { status: s.status, deployedAt: s.deployedAt } : null)
      } catch {
        if (!cancelled) setStatus(null)
      }
    }
    refresh()
    timer = setInterval(refresh, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [domainId, linked])

  if (!linked) return null
  if (!status) {
    return (
      <span
        className="w-1.5 h-1.5 rounded-sm bg-[rgb(var(--fg-faint))]/20"
        title="Railway · loading"
        aria-label="Railway status loading"
      />
    )
  }
  const tip = `Railway · ${status.status.toLowerCase()}${
    status.deployedAt ? ` · ${new Date(status.deployedAt).toLocaleString()}` : ''
  }`
  return (
    <span
      className={`w-1.5 h-1.5 rounded-sm flex-shrink-0 ${colorFor(status.status)}`}
      title={tip}
      aria-label={tip}
    />
  )
}
