import { useEffect, useRef } from 'react'
import { judgeAwaitsFounder, type JudgeCard } from '../../../shared/judge'
import { HOME_NEEDS_YOU_REVEAL_EVENT } from '../../lib/home-work-slot'
import type { LaneRecord } from '../../../shared/lanes'
import { inboxNeedsYou, type WorkGroup, needsYouPrompts, obligationNeedsYou, type WorkInboxEntry, type WorkObligation, type WorkPrompt } from '../home-work-model'
import { laneNeedsYou } from './lane-rows'

/**
 * 275 r3 (PM ruling, 1 Oct): how many items Needs you lists — the status bar's "N need you" chip. Built from the SAME
 * per-source rules `workRows` / `laneWorkRows` use to put a row in the Needs-you group (pending human prompts, newest
 * event per item; pending judge cards; human-blocked assignments; parked messages past their grace; escalated lanes),
 * so the chip and the list cannot disagree (needs-you.275r3.test.ts checks them against each other). A pending judge
 * card is one item: the chip absorbs the old decisions pill instead of counting the card twice.
 */
export function needsYouCount({ prompts, judgeCards, obligations, inbox, lanes, now }: {
  prompts: readonly WorkPrompt[]; judgeCards: readonly JudgeCard[]; obligations: readonly WorkObligation[]
  inbox: Readonly<Record<string, WorkInboxEntry>>; lanes: readonly (Pick<LaneRecord, 'state' | 'ask'> & Partial<Pick<LaneRecord, 'auto' | 'target' | 'artifacts'>>)[]; now: number
}): number {
  return needsYouPrompts(prompts, judgeCards).length
    + judgeCards.filter(judgeAwaitsFounder).length
    + obligations.filter(obligationNeedsYou).length
    + Object.values(inbox).filter(e => inboxNeedsYou(e, now)).length
    + lanes.filter(laneNeedsYou).length
}

/** 275 r4 (VERDICT-r3 G2): what "open Needs you" does to the Work rail — open, and the Needs-you group open; other
 *  groups stay as the human left them. */
export function needsYouRevealPreferences(p: { closedGroups: readonly WorkGroup[] }): { collapsed: false; closedGroups: WorkGroup[] } {
  return { collapsed: false, closedGroups: p.closedGroups.filter(g => g !== 'Needs you') }
}

/** Home's side of the chip: on HOME_NEEDS_YOU_REVEAL_EVENT, drop any Work scope (one agent's or a lead's tasks) and open
 *  the rail on the Needs-you group, so the list shows exactly what the chip counted. */
export function useNeedsYouReveal(prefs: { closedGroups: readonly WorkGroup[] }, update: (p: { collapsed: false; closedGroups: WorkGroup[] }) => void, clearScope: () => void): void {
  const live = useRef({ prefs, update, clearScope })
  live.current = { prefs, update, clearScope }
  useEffect(() => {
    const reveal = () => { const l = live.current; l.clearScope(); l.update(needsYouRevealPreferences(l.prefs)) }
    window.addEventListener(HOME_NEEDS_YOU_REVEAL_EVENT, reveal)
    return () => window.removeEventListener(HOME_NEEDS_YOU_REVEAL_EVENT, reveal)
  }, [])
}
