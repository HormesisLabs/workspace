import { useSyncExternalStore } from 'react'
import type { ThreadRecord } from '../../shared/pulse'

/**
 * Project Pulse in the renderer (lane 360): every project's threads, loaded once and then replaced per project on main's
 * `pulse:changed` push. Its own store: the map never subscribes to it. The header chip reads `usePulseSummary`, a cached
 * object per project that changes identity only when its numbers change, so a timeline update re-renders nothing on Home.
 */

type Listener = () => void
let byProject: ReadonlyMap<string, readonly ThreadRecord[]> = new Map()
const listeners = new Set<Listener>()
let started = false
const EMPTY: readonly ThreadRecord[] = []

function set(projectId: string, threads: readonly ThreadRecord[]): void {
  const next = new Map(byProject)
  if (threads.length) next.set(projectId, threads); else next.delete(projectId)
  byProject = next
  for (const l of listeners) l()
}

function start(): void {
  if (started) return
  started = true
  const api = typeof window !== 'undefined' ? window.workspace?.pulse : undefined
  if (!api) return
  api.onChanged(({ projectId, threads }) => set(projectId, threads))
  void api.list().then(({ projects }) => { for (const p of projects) set(p.projectId, p.threads) }).catch(() => {})
}

function subscribe(l: Listener): () => void {
  start()
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export const pulseStore = {
  get: (projectId: string): readonly ThreadRecord[] => byProject.get(projectId) ?? EMPTY,
  subscribe,
  /** Tests: replace the store's contents. */
  __setForTest(projectId: string, threads: readonly ThreadRecord[]): void { started = true; set(projectId, threads) },
  __resetForTest(): void { byProject = new Map(); started = false; summaries.clear() },
}

export function usePulseThreads(projectId: string | null | undefined): readonly ThreadRecord[] {
  return useSyncExternalStore(subscribe, () => (projectId ? pulseStore.get(projectId) : EMPTY), () => EMPTY)
}

/** What the map's header chip shows: open threads and red stalls (the "for you" count comes from Needs you). */
export interface PulseSummary { open: number; stuck: number; amber: number }
const NONE: PulseSummary = { open: 0, stuck: 0, amber: 0 }
const summaries = new Map<string, PulseSummary>()
export function pulseSummary(projectId: string): PulseSummary {
  const ts = pulseStore.get(projectId)
  if (!ts.length) return NONE
  let open = 0, stuck = 0, amber = 0
  for (const t of ts) {
    if (t.state === 'done') continue
    open++
    if (t.state !== 'paused' && t.stall?.tone === 'red') stuck++
    else if (t.state !== 'paused' && t.stall) amber++
  }
  const prev = summaries.get(projectId)
  if (prev && prev.open === open && prev.stuck === stuck && prev.amber === amber) return prev
  const next = { open, stuck, amber }
  summaries.set(projectId, next)
  return next
}
export function usePulseSummary(projectId: string | null | undefined): PulseSummary {
  return useSyncExternalStore(subscribe, () => (projectId ? pulseSummary(projectId) : NONE), () => NONE)
}
