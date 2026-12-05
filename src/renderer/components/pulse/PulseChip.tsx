import { memo } from 'react'
import { usePulseSummary } from '../../stores/pulse'
import { openPulse } from './PulseHost'
import { FEATURES } from '../../../shared/feature-flags'

/**
 * The project header's Pulse chip on the map (lane 360): `◉ Pulse · 3 for you · 1 stuck`. Nothing for a project with no
 * threads. It reads its own memoised summary, so a thread update re-renders this chip only when a number changes, and
 * never the map. `forYou` is the project's Needs-you count the header already has (the same items Pulse lists).
 */
const PulseChipLive = memo(function PulseChip({ projectId, title, forYou = 0 }: { projectId: string | null | undefined; title: string; forYou?: number }) {
  const s = usePulseSummary(projectId)
  if (!projectId || s.open === 0) return null
  const parts = [forYou ? `${forYou} waiting on you` : '', s.stuck ? `${s.stuck} stuck` : '', `${s.open} open thread${s.open === 1 ? '' : 's'}`].filter(Boolean)
  return <button type="button" className="pulse-map-chip" data-home-control onPointerDown={(e) => e.stopPropagation()}
    onClick={(e) => { e.stopPropagation(); openPulse(projectId) }} title={`${title} · Pulse: ${parts.join(', ')}`} aria-label={`Open ${title} Pulse: ${parts.join(', ')}`}>
    <i className="pulse-map-dot" aria-hidden />Pulse
    {forYou > 0 && <> · <span data-k="you">{forYou} for you</span></>}
    {s.stuck > 0 && <> · <span data-k="stuck">{s.stuck} stuck</span></>}
    {!forYou && !s.stuck && <> · {s.open}</>}
  </button>
})

/** Founder builds only (FEATURES.projectPulse): off, the header renders nothing and never subscribes to the store. */
export const PulseChip: typeof PulseChipLive = FEATURES.projectPulse ? PulseChipLive : (memo(() => null) as unknown as typeof PulseChipLive)
