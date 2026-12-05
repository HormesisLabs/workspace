import { create } from 'zustand'
import { TIERS_SLICE, tabTiersOf, type TabTiers } from '../../shared/tab-tiers'
import type { SplitNode } from '../../shared/splitTree'

/**
 * 514: the renderer's ONLY copy of the archive-tier stamps and the main-lead pick (shared/tab-tiers). Tab rows reach the
 * terminal store without them, so a tier burst touches this store alone: only its readers (the sidebar's Archived
 * filing, Home's sleepers) re-render, never the tabs-map subscribers.
 *
 * Fed by the snapshot at hydrate and by main's tiers channel (one ordered stream of full per-tab projections), never by
 * fetched rows: a row fetched before a stamp and applied after it would otherwise undo it.
 *
 * T-X9K1PJ r3 (537's typing spike, Opus S2): main's slices do not apply as they arrive. They queue here and apply one
 * slice (TIERS_SLICE tabs) at a time, the next only after the project tree has COMMITTED the previous one and a frame has
 * passed (`committed`, called from the tree's layout effect), so a commit never re-files more than a slice whatever the
 * host load or the tree's render time. A tree that is not mounted (sidebar hidden) acks nothing: a fallback timer lets
 * the next slice through, so stamps always land.
 */
export interface TierView {
  /** paneId -> when main's tier pass moved it to the Archived tier */
  tierAt: Readonly<Record<string, number>>
  /** paneId -> picked as its project's main lead */
  mainLead: Readonly<Record<string, true>>
}

interface ArchiveTierState extends TierView {
  /** Replace everything from a snapshot's rows (boot, reload). Drops queued slices: the snapshot is newer. */
  hydrate: (tabs: Record<string, { id: string; tree?: SplitNode | null }>) => void
  /** Apply main's projections in order, now. A no-op batch keeps the state object, so readers do not re-render. */
  apply: (tiers: TabTiers[]) => void
  /** T-X9K1PJ r3: main's projections, in order, applied one slice per committed tree render (see above). */
  enqueue: (tiers: TabTiers[]) => void
  /** T-X9K1PJ r3: the project tree committed this `tierAt`; the next slice follows after a frame. */
  committed: (tierAt: TierView['tierAt']) => void
  /** T-X9K1PJ r4: a project tree is mounted (it will ack); returns the unmount. */
  treeMounted: () => () => void
}

export const EMPTY_TIERS: TierView = { tierAt: {}, mainLead: {} }
/** r4 (Opus S3): with NO tree mounted nothing acks, so a slice goes through after this long … */
export const TIER_ACK_FALLBACK_MS = 400
/** … with a tree mounted the store waits for its commit, bounded by this (a render that never commits). */
export const TIER_ACK_SAFETY_MS = 5_000

const queue: TabTiers[] = []
let awaiting: TierView['tierAt'] | null = null
let fallback: ReturnType<typeof setTimeout> | null = null
let mountedTrees = 0
const nextFrame = (fn: () => void): void => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => fn()); else setTimeout(fn, 16) }

/** Tests: forget queued slices and any pending ack. */
export function __resetTierQueue(): void {
  queue.length = 0
  awaiting = null
  mountedTrees = 0
  if (fallback) clearTimeout(fallback)
  fallback = null
}

export const useArchiveTierStore = create<ArchiveTierState>((set, get) => {
  const drain = (): void => {
    while (!awaiting && queue.length) {
      const before = get().tierAt
      get().apply(queue.splice(0, TIERS_SLICE))
      const after = get().tierAt
      if (after === before) continue // nothing changed for the tree: no commit to wait for
      awaiting = after
      fallback = setTimeout(() => { fallback = null; awaiting = null; drain() }, mountedTrees > 0 ? TIER_ACK_SAFETY_MS : TIER_ACK_FALLBACK_MS)
    }
  }
  return {
    ...EMPTY_TIERS,
    hydrate: (tabs) => {
      __resetTierQueue()
      const tierAt: Record<string, number> = {}, mainLead: Record<string, true> = {}
      for (const tab of Object.values(tabs)) {
        const p = tabTiersOf(tab)
        Object.assign(tierAt, p.tierAt)
        for (const id of p.mainLeads) mainLead[id] = true
      }
      set({ tierAt, mainLead })
    },
    apply: (tiers) => set((state) => {
      let tierAt = state.tierAt, mainLead = state.mainLead
      for (const p of tiers) {
        const leads = new Set(p.mainLeads)
        for (const id of p.panes) {
          const at = p.tierAt[id]
          if (tierAt[id] !== at) {
            if (tierAt === state.tierAt) tierAt = { ...tierAt }
            if (at) (tierAt as Record<string, number>)[id] = at
            else delete (tierAt as Record<string, number>)[id]
          }
          if (!!mainLead[id] !== leads.has(id)) {
            if (mainLead === state.mainLead) mainLead = { ...mainLead }
            if (leads.has(id)) (mainLead as Record<string, true>)[id] = true
            else delete (mainLead as Record<string, true>)[id]
          }
        }
      }
      return tierAt === state.tierAt && mainLead === state.mainLead ? state : { tierAt, mainLead }
    }),
    enqueue: (tiers) => {
      for (const p of tiers) queue.push(p)
      drain()
    },
    committed: (tierAt) => {
      if (tierAt !== awaiting) return
      if (fallback) clearTimeout(fallback)
      fallback = null
      awaiting = null
      if (queue.length) nextFrame(drain)
    },
    treeMounted: () => {
      mountedTrees++
      return () => {
        mountedTrees = Math.max(0, mountedTrees - 1)
        // r4: the tree that would have acked is gone: its pending slice must not sit out the safety bound.
        if (!mountedTrees && awaiting) { if (fallback) clearTimeout(fallback); fallback = null; awaiting = null; drain() }
      }
    },
  }
})
