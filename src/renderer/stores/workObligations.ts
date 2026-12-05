import { useSyncExternalStore } from 'react'
import type { WorkObligation } from '../views/home-work-model'

/**
 * Recorded assignments (obligations) for Home's Work list — polled once for the whole window, every 5 s, while
 * anything reads them. 275 r3: Home's Needs you and the status bar's "N need you" chip both read this one poll, so a
 * human-blocked assignment is counted by the chip exactly when Needs you lists it (it used to be Home's local state).
 * An unchanged poll keeps the same snapshot, so it re-renders nothing (§30.12).
 */
export interface WorkObligationsSnapshot { obligations: WorkObligation[]; unavailable?: string }

type ObligationsApi = { status: () => Promise<{ assignments: WorkObligation[]; monitorError?: string | null }> }

const POLL_MS = 5000
const EMPTY: WorkObligationsSnapshot = { obligations: [] }
const UNAVAILABLE = 'Follow-up status unavailable'

let snapshot: WorkObligationsSnapshot = EMPTY
let subscriberCount = 0
let timer: ReturnType<typeof setTimeout> | null = null
let generation = 0
const listeners = new Set<() => void>()

const api = (): ObligationsApi | undefined => {
  const o = (window.workspace as typeof window.workspace & { obligations?: Partial<ObligationsApi> } | undefined)?.obligations
  return typeof o?.status === 'function' ? (o as ObligationsApi) : undefined
}

function publish(next: WorkObligationsSnapshot): void {
  if (JSON.stringify(next) === JSON.stringify(snapshot)) return
  snapshot = next
  for (const l of listeners) l()
}

async function poll(gen: number): Promise<void> {
  const status = api()
  if (!status) return
  try {
    const result = await status.status()
    if (gen !== generation) return
    publish(result?.monitorError ? { obligations: [], unavailable: UNAVAILABLE } : { obligations: result?.assignments ?? [] })
  } catch {
    if (gen !== generation) return
    publish({ obligations: [], unavailable: UNAVAILABLE })
  }
  if (gen === generation && subscriberCount > 0) timer = setTimeout(() => void poll(gen), POLL_MS)
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  if (++subscriberCount === 1) void poll(++generation)
  return () => {
    listeners.delete(cb)
    if (--subscriberCount === 0) {
      generation++
      if (timer) clearTimeout(timer)
      timer = null
      snapshot = EMPTY
    }
  }
}

export function useWorkObligations(): WorkObligationsSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot)
}

/** 416: non-React readers (the app-level hand set, views/home/hand-set.ts). `subscribeWorkObligations` keeps the poll running. */
export const subscribeWorkObligations = (cb: () => void): (() => void) => subscribe(cb)
export const workObligationsNow = (): WorkObligationsSnapshot => snapshot
