import { useEffect, useState } from 'react'

/**
 * Whether this Workspace is a SECONDARY instance (e.g. a customer demo beside
 * the founder's app, F4). Shared Claude/Codex config — MCP entry, hooks,
 * statusLine, skills, account profiles — belongs to the primary; a secondary
 * hides those actions and shows this reason instead. Main refuses the writes
 * regardless (instance.ts chokepoint); this is so no one is offered a button
 * that can only fail.
 */
let cached: Promise<{ secondary: boolean; reason: string | null }> | null = null

function instanceInfo(): Promise<{ secondary: boolean; reason: string | null }> {
  cached ??= (window.workspace?.instance?.info?.() ?? Promise.resolve({ secondary: false, reason: null })).catch(() => ({ secondary: false, reason: null }))
  return cached
}

/** The one-line reason shared-config actions are unavailable here, or null in the primary. */
export function useSecondaryReason(): string | null {
  const [reason, setReason] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void instanceInfo().then((i) => { if (live) setReason(i.secondary ? i.reason : null) })
    return () => { live = false }
  }, [])
  return reason
}

/** Test seam: forget the cached answer. */
export function __resetInstanceInfoForTest(): void {
  cached = null
}
