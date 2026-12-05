import { create } from 'zustand'

export interface GraphSelection { graphId: string | null; runId: string | null }
// Presentation state only. Execution state remains authoritative in main.
export const useGraphSelection = create<{
  panes: Record<string, GraphSelection>
  set: (key: string, selection: GraphSelection) => void
  remove: (key: string) => void
}>(set => ({
  panes: {},
  set: (key, selection) => set(state => {
    const prior = state.panes[key]
    return prior?.graphId === selection.graphId && prior?.runId === selection.runId ? state : { panes: { ...state.panes, [key]: selection } }
  }),
  remove: key => set(state => { const panes = { ...state.panes }; delete panes[key]; return { panes } }),
}))
