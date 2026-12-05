import { useEffect, useState } from 'react'

/**
 * Which agent CLIs (claude, codex, …) are installed on this machine.
 * Backed by main's adapter availability probe (`where`/`which <binary>`),
 * which is cached for the process lifetime — so one fetch per renderer
 * load is plenty. Callers use this to grey out agent entries in the
 * new-tab / split menus.
 */

export interface AgentAvailability {
  name: string
  displayName: string
  available: boolean
  binaryPath: string | null
}

let cache: Promise<AgentAvailability[]> | null = null

export function fetchAgentAvailability(): Promise<AgentAvailability[]> {
  if (!cache) {
    cache = window.workspace.listAgentAdapters().catch(() => {
      // Bridge failure — don't poison the cache; report everything available
      // so the UI never locks the user out of a CLI they actually have.
      cache = null
      return []
    })
  }
  return cache
}

/** True when the given agent's binary was found on PATH. Defaults to true
 *  while loading and when the adapter list doesn't know the agent — greying
 *  out is a hint, not a gate. */
export function useAgentAvailable(agent: string): boolean {
  const [available, setAvailable] = useState(true)
  useEffect(() => {
    let cancelled = false
    fetchAgentAvailability().then((list) => {
      if (cancelled) return
      const entry = list.find((a) => a.name === agent)
      if (entry) setAvailable(entry.available)
    })
    return () => {
      cancelled = true
    }
  }, [agent])
  return available
}
