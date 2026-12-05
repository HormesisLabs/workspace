import { useCallback } from 'react'
import { create } from 'zustand'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { ObligationPanel } from '../components/supervision/ObligationPanel'

const PANEL_ID = 'home-dock-followups'
/** 223: "Follow-up tracking" is a toggle in the dock's header row (FollowUpToggle), not a row of its own under it.
 * Load only on explicit disclosure; `loaded` then stays true so the panel stays mounted and a recovery draft survives
 * collapse, dock closure and project navigation. */
export const useDockFollowUps = create<{ open: boolean; loaded: boolean; toggle: () => void }>(set => ({
  open: false, loaded: false,
  toggle: () => set(s => ({ open: !s.open, loaded: true })),
}))

/** `folded` (223-r2): the header is too narrow for the agent's whole name, a clear grab stretch AND the labelled toggle,
 * so the toggle folds into "⋯" — the same control, one click, its name in the label and tooltip. The name never gives way. */
export function FollowUpToggle({ folded = false }: { folded?: boolean }) {
  const open = useDockFollowUps(s => s.open)
  const title = open ? 'Hide follow-up tracking' : 'Show follow-up tracking: handoffs, deadlines and manual recovery'
  if (folded) return <button type="button" className="home-dock-followups" data-folded aria-label="More: Follow-up tracking" aria-expanded={open} aria-controls={open ? PANEL_ID : undefined}
    title={title} onClick={() => useDockFollowUps.getState().toggle()}><span aria-hidden>⋯</span></button>
  return <button type="button" className="home-dock-followups" aria-expanded={open} aria-controls={open ? PANEL_ID : undefined}
    title={title} onClick={() => useDockFollowUps.getState().toggle()}>
    Follow-ups<span aria-hidden className="home-dock-followups-caret">▾</span>
  </button>
}

/** Stable sibling above TerminalGrid; expanding details never reparents the terminal. */
export function HomeDockDetails({ active }: { active: boolean }) {
  const open = useDockFollowUps(s => s.open), loaded = useDockFollowUps(s => s.loaded)
  const register = useCallback((element: HTMLDivElement | null) => { useHomeDetailSlot.setState({ element: active ? element : null }) }, [active])
  return <div ref={register} className="hormesis-home home-arrange home-dock-details" aria-label="Home dock details" hidden={!active}>
    {loaded && <section id={PANEL_ID} className="home-obligation-details" aria-label="Follow-up tracking" hidden={!open}><ObligationPanel /></section>}
  </div>
}
