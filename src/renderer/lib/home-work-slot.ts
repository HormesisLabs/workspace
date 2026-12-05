import { create } from 'zustand'
/** One host-owned sidebar destination for the existing Home Work component. */
export const useHomeWorkSlot = create<{ element: HTMLElement | null }>(() => ({ element: null }))
export const setHomeWorkSlot = (element: HTMLDivElement | null) => useHomeWorkSlot.setState({ element })
export const HOME_WORK_REVEAL_EVENT = 'workspace-home-work-reveal'
export const revealHomeWork = () => window.dispatchEvent(new Event(HOME_WORK_REVEAL_EVENT))
/** 275 r4 (VERDICT-r3 G2): the status bar's "N need you" chip opens Needs you ITSELF — the whole list, unscoped, with its
 *  group open — not just the Work rail as it was last left (one agent's scope, or a closed Needs-you group). */
export const HOME_NEEDS_YOU_REVEAL_EVENT = 'workspace-home-needs-you-reveal'
export const revealHomeNeedsYou = () => { window.dispatchEvent(new Event(HOME_NEEDS_YOU_REVEAL_EVENT)); revealHomeWork() }
