import { create } from 'zustand'
/** The existing terminal dock supplies this slot. No dock means no detail panel. */
export const useHomeDetailSlot = create<{ element: HTMLElement | null }>(() => ({ element: null }))
