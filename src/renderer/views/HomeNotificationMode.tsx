import { useEffect, useState } from 'react'
type NotifyMode = 'auto' | 'follow' | 'quiet'
/** Explicit per-agent notification mode (notification-policy contract). Read when
 *  shown; written only by these buttons, never by selection or navigation. */
export function NotificationMode({ agentKey }: { agentKey: string }) {
  const [mode, setMode] = useState<NotifyMode>()
  useEffect(() => {
    let live = true
    setMode(undefined)
    void window.workspace?.settings?.get?.().then(s => { if (live) setMode(s.notifications.agentModes?.[agentKey] ?? 'auto') }).catch(() => {})
    return () => { live = false }
  }, [agentKey])
  if (!mode) return null
  const choose = (next: NotifyMode) => { setMode(next); void window.workspace.settings.setNotifications({ agentModes: { [agentKey]: next } }).catch(() => setMode(mode)) }
  return <span className="home-notify-mode" role="group" aria-label="Notifications for this agent">
    {(['auto', 'follow', 'quiet'] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => choose(m)}>{m === 'auto' ? 'Auto' : m === 'follow' ? 'Follow' : 'Quiet'}</button>)}
  </span>
}
