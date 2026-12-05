import { create } from 'zustand'

/**
 * What the map's component stage shows (222b; the view is ComponentStage.tsx, which re-exports this). Its own module,
 * free of views, so lib/open-home can close the stage when an agent is docked beside the map and Back can put it back
 * (359 N1) without importing the stage's views (ComponentStage imports open-home).
 */
export type Staged = { paneId: string; /** undefined = the automatic partner; null = none. */ partnerId?: string | null }

export const useComponentStage = create<{ staged: Staged | null; show: (s: Staged) => void; setPartner: (id: string | null) => void; close: () => void }>(set => ({
  staged: null,
  show: staged => set({ staged }),
  setPartner: partnerId => set(s => s.staged ? { staged: { ...s.staged, partnerId } } : s),
  close: () => set({ staged: null }),
}))
