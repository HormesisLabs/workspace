import { useSyncExternalStore } from 'react'
import type { ArchivedCounts } from '../../shared/pane-archive'

/**
 * Archived-pane and terminal-budget counts — polled once for the whole window.
 *
 * Same idiom as agentPaneStates: one poll, many readers (the status bar's
 * "N archived" item and PTY warning, Home's totals). The numbers change only
 * when the archive GC runs or a pane is archived/resumed, so the cadence is
 * slow; an action that changes them calls refreshArchiveCounts() so the human
 * sees the result of their own click without waiting for the next tick.
 *
 * Null until the first answer arrives — and forever in a build whose main has
 * no archive API, so every reader renders nothing rather than a zero it
 * cannot vouch for.
 */

const POLL_MS = 5000

let counts: ArchivedCounts | null = null
let key = ''
let subscriberCount = 0
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

async function poll(): Promise<void> {
  try {
    const next = await window.workspace.archive?.counts?.()
    if (!next) return
    // Identity-stable when nothing changed, so readers don't re-render on
    // every tick just because a new object arrived.
    const nextKey = JSON.stringify(next)
    if (nextKey === key) return
    key = nextKey
    counts = next
    for (const l of listeners) l()
  } catch {
    /* main not ready / window closing */
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  subscriberCount++
  if (subscriberCount === 1) {
    void poll()
    timer = setInterval(() => void poll(), POLL_MS)
  }
  return () => {
    listeners.delete(cb)
    subscriberCount--
    if (subscriberCount === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

const getSnapshot = (): ArchivedCounts | null => counts

/** Archived totals (overall and per project) plus PTY usage. Null = unknown. */
export function useArchivedCounts(): ArchivedCounts | null {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** Re-poll now — after an archive / unarchive the human just triggered. */
export function refreshArchiveCounts(): Promise<void> {
  return poll()
}

/** Test hook — reset module state between cases. */
export function __resetArchiveCounts(): void {
  counts = null
  key = ''
}
