/**
 * 416 (Reviewer r1 P1): THE actionable set — what waits on the founder and can be answered now — for the whole renderer,
 * whatever view is mounted. It was computed inside HomeActivityMap and published from its render, so with Home not yet
 * mounted the status bar read 0 asked beside "1 need you", and after Home unmounted a resolved ask stayed counted.
 *
 * The items are the Work model's own Needs-you rows (workRows + laneWorkRows, the rules the Work list and the "N need
 * you" chip use) turned into hand items (humanActions), from the live stores: notifications, agent panes, judge cards,
 * obligations, parked messages and lanes. Graph and hand-off rows never reach Needs you, so runs and receipts are not
 * read. Ref-counted: the first reader (useHandMap / useHands / useBadgeItems*) starts it, the last one stops it.
 */
import { notificationCenter } from '../../stores/notificationCenter'
import { agentPaneRowsNow, subscribeAgentPanes } from '../../stores/agentPaneStates'
import { judgeCardsNow, subscribeJudgeCards } from '../../stores/judgeCards'
import { subscribeWorkObligations, workObligationsNow } from '../../stores/workObligations'
import { inboxEntriesNow, subscribeInbox } from '../../stores/inboxStore'
import { lanesNow, subscribeLanes } from '../../stores/lanes'
import { paneRoster, workPromptsOf, workRows, type WorkRow } from '../home-work-model'
import { useTerminalStore } from '../../stores/terminalStore'
import type { HomeAgent } from '../home-map-model'
import type { JudgeCard } from '../../../shared/judge'
import { laneWorkRows } from './lane-rows'
import { humanActions, humanKeys, rollUp, type HumanAction } from './human-actions'
import { publishHands } from './dependency-badges-store'

/** Parked messages become Needs you after a grace period: re-read on this cadence even when no store changes. */
export const HAND_SET_TICK_MS = 15_000

/** The Needs-you rows, from the stores as they are now. Pure apart from reading the stores. */
export function needsYouRowsNow(now: number = Date.now()): WorkRow[] {
  const agents = agentPaneRowsNow() as unknown as HomeAgent[]
  return [
    ...workRows({ runs: [], agents, panes: paneRoster(Object.values(useTerminalStore.getState().tabs)), receipts: [], obligations: workObligationsNow().obligations, prompts: workPromptsOf(notificationCenter.getState()), judgeCards: judgeCardsNow() as JudgeCard[], inbox: inboxEntriesNow(), now }).rows,
    ...laneWorkRows(lanesNow(), now),
  ].filter(r => r.group === 'Needs you')
}

export function handItemsNow(now: number = Date.now()): HumanAction[] {
  return humanActions({ rows: needsYouRowsNow(now), agents: agentPaneRowsNow() as unknown as HomeAgent[] })
}

let subscribers = 0
let offs: Array<() => void> = []
let tick: ReturnType<typeof setInterval> | null = null
let queued = false

function recompute(): void {
  queued = false
  if (!subscribers) return
  let hands: HumanAction[]
  // A malformed record must not take every hand down with it: keep the last good set (the next change recomputes).
  try { hands = handItemsNow() } catch (e) { console.warn('[hand-set] could not derive the Needs-you items', e); return }
  publishHands(hands, rollUp(hands, humanKeys))
}
function schedule(): void {
  if (queued) return
  queued = true
  queueMicrotask(recompute)
}

export function subscribeHands(): () => void {
  if (++subscribers === 1) {
    offs = [notificationCenter.subscribe(schedule), subscribeAgentPanes(schedule), subscribeJudgeCards(schedule), subscribeWorkObligations(schedule), subscribeInbox(schedule), subscribeLanes(schedule),
      // 713: a pane that sleeps or closes changes its row's mark. Only a tab change counts.
      useTerminalStore.subscribe((s, prev) => { if (s.tabs !== prev.tabs) schedule() })]
    tick = setInterval(schedule, HAND_SET_TICK_MS)
    recompute()
  }
  return () => {
    if (--subscribers > 0) return
    for (const off of offs) off()
    offs = []
    if (tick) clearInterval(tick)
    tick = null
    publishHands([], new Map())
  }
}
