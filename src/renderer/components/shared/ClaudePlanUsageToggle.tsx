import { useEffect, useId, useRef, useState } from 'react'
import type { ClaudePlanUsageStatus } from '../../../shared/claude-plan-usage'
import { announceClaudePlanUsageChanged } from './claudePlanUsageEvents'
import { useSecondaryReason } from '../../lib/instance-info'
/** `focusRequest` changes when the status bar's "Enable usage" asks for this toggle. */
export function ClaudePlanUsageToggle({ focusRequest = 0 }: { focusRequest?: number }) {
  const [status, setStatus] = useState<ClaudePlanUsageStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null), explanation = useId()
  const secondaryReason = useSecondaryReason()
  useEffect(() => {
    let live = true
    Promise.resolve().then(() => window.workspace.claudePlanUsageStatus()).then(s => { if (live) setStatus(s) })
      .catch(() => { if (live) setError('Could not read Claude plan usage settings.') })
    return () => { live = false }
  }, [])
  // The checkbox is disabled until status loads, so focus waits for it.
  useEffect(() => {
    if (!focusRequest || !status) return
    input.current?.focus()
    input.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focusRequest, status])
  if (secondaryReason) return <section aria-label="Claude plan usage"><p className="instance-secondary-note">{secondaryReason}</p></section>
  return <section aria-label="Claude plan usage">
    <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><input ref={input} type="checkbox" aria-describedby={explanation} checked={status?.enabled ?? false} disabled={!status || busy} onChange={async e => {
      const enabled = e.target.checked
      setBusy(true); setError('')
      try {
        const result = await window.workspace.setClaudePlanUsage(enabled)
        setStatus(result.status); announceClaudePlanUsageChanged(result.status.enabled)
        if (!result.ok) setError(result.error)
      } catch { setError('Could not update Claude settings. Try again.') }
      finally { setBusy(false) }
    }} /> Show Claude plan usage</label>
    <p id={explanation}>Shows how much of your Claude plan is left in the status bar. Adds a chained statusLine to Claude settings, keeping your current status line. Turning this off restores it.</p>
    <p>Restoring the previous line requires Workspace’s saved backup. Readings appear after Claude sends an update.</p>
    {status?.install === 'drifted' && <p role="status">Claude’s status line changed. Turn this off and on to reconnect it.</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
