import { useEffect, useState } from 'react'
import type { AccountCapacity, CapacitySnapshot } from '../../shared/accounts'

/**
 * The capacity snapshot (R5a) for every surface that shows an account: one
 * poll per minute shared by all subscribers, nothing while nobody listens.
 */
let snapshot: CapacitySnapshot | null = null
const listeners = new Set<(s: CapacitySnapshot | null) => void>()
let timer: ReturnType<typeof setInterval> | null = null

async function load(): Promise<void> {
  try {
    const s = await window.workspace?.accounts?.capacity?.()
    if (s) { snapshot = s; for (const l of listeners) l(s) }
  } catch { /* main not ready */ }
}

export function useCapacitySnapshot(): CapacitySnapshot | null {
  const [s, setS] = useState<CapacitySnapshot | null>(snapshot)
  useEffect(() => {
    listeners.add(setS)
    if (!timer) { void load(); timer = setInterval(() => { void load() }, 60_000) }
    return () => { listeners.delete(setS); if (!listeners.size && timer) { clearInterval(timer); timer = null } }
  }, [])
  return s
}

export function capacityForProfile(s: CapacitySnapshot | null, profileId: string | null | undefined): AccountCapacity | null {
  if (!s || !profileId) return null
  return s.accounts.find((a) => a.profileIds.includes(profileId)) ?? null
}

/** "burn 4.3 %/h · wall in 13 h · budget ~980M (high)" — one line under a gauge. */
export function capacityGaugeLine(c: AccountCapacity | null, now: number): string | null {
  if (!c) return null
  const parts: string[] = []
  if (c.burn.pctPerHour60 !== null) parts.push(`burn ${c.burn.pctPerHour60.toFixed(1)} %/h`)
  if (c.wallAt !== null) { const h = Math.max(0, (c.wallAt - now) / 3600_000); parts.push(`wall in ${h >= 48 ? `${Math.round(h / 24)} d` : `${Math.round(h)} h`}`) }
  else if (c.burn.pctPerHour60) parts.push('resets before the wall')
  if (c.budget.tokens !== null) parts.push(`budget ~${c.budget.tokens >= 1e9 ? `${(c.budget.tokens / 1e9).toFixed(1)}B` : `${Math.round(c.budget.tokens / 1e6)}M`} (${c.budget.confidence})`)
  return parts.length ? parts.join(' · ') : null
}
