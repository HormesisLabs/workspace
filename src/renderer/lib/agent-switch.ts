import { dockBesideMap, homeTerminalForTab, useHome, type HomeTerminal } from './open-home'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { isAgentKind, leaves } from '../utils/splitTree'
import { stageComponent } from '../components/surfaces/ComponentStage'
import { useComponentStage } from '../components/surfaces/component-stage-store'
import { whenHumanFree } from './human-busy'
import { pushViewUndo } from './view-undo'

/**
 * 359 N1 — where a switch made by an agent lands (founder, 5 Dec: "switches to agents done by other agents should
 * always be in the workspace view, not directly tab view … with agent to the right as always").
 *
 * Every agent-made switch reaches App as `workspace-navigate` with source 'agent' (activateTab, a graph it opens, a fleet
 * it tiles, a component it renders, Workspace Health, an OS notification click relayed by main). Here:
 *  - an AGENT pane → Home (opened first when it is not showing), the agent docked on the right; never the full tab view;
 *  - a VIEW pane → the map's stage, on Home (as notification clicks already do, 222b);
 *  - anything else (a shell, an ssh pane, a tab's preview dock) → null: App keeps today's route for it.
 * The switch waits while the human types or drags on the map (lib/human-busy), and Back undoes it (lib/view-undo).
 * Nothing here selects a project or a tab, so Recent and the boot revival order never hear of it.
 */
export type AgentSwitchPlan = { kind: 'dock'; terminal: HomeTerminal } | { kind: 'stage'; paneId: string }

export function planAgentSwitch(tabs: Record<string, TerminalTab>, target: { tabId?: string; paneId?: string }): AgentSwitchPlan | null {
  let tab: TerminalTab | undefined
  if (target.paneId) tab = Object.values(tabs).find(t => leaves(t.tree).some(l => l.id === target.paneId))
  else if (target.tabId) tab = tabs[target.tabId]
  // A tab's preview dock (region 'right') is shown beside its owner's terminal, not on its own: today's route.
  if (!tab || tab.region) return null
  const all = leaves(tab.tree)
  const pane = target.paneId ? all.find(l => l.id === target.paneId) : all.find(l => l.id === tab!.activePaneId) ?? all[0]
  if (!pane) return null
  if (isAgentKind(pane.paneKind)) return { kind: 'dock', terminal: { tabId: tab.id, paneId: pane.id, title: pane.userTitle || tab.title || pane.title || 'Agent' } }
  if (pane.paneKind === 'view' && pane.viewKind) return { kind: 'stage', paneId: pane.id }
  // A tab named without a pane whose focused pane is a shell beside an agent: the agent is the switch's target.
  const agent = target.paneId ? null : homeTerminalForTab(tab)
  return agent ? { kind: 'dock', terminal: agent } : null
}

/** Report text when the switch is waiting for the human (App reports before main's 5 s wait for an answer ends). */
export const WAITING_REASON = 'The human is typing or dragging on the map. It will open beside the map when they stop.'
export const REPLACED_REASON = 'A newer switch replaced this one before it was shown.'
export const DROPPED_REASON = 'The human was busy for a minute; this switch was dropped. Try again if it is still needed.'
export const CLOSED_REASON = 'The pane closed before it could be shown.'
export const REPORT_WAIT_MS = 4000

function stageBesideMap(paneId: string): boolean {
  const before = { open: useHome.getState().open, staged: useComponentStage.getState().staged }
  if (!before.open) useHome.getState().show()
  if (!stageComponent({ paneId }, true)) { if (!before.open) useHome.getState().hide(); return false }
  pushViewUndo({
    current: () => useHome.getState().open && useComponentStage.getState().staged?.paneId === paneId,
    undo: () => {
      if (before.staged) useComponentStage.getState().show(before.staged)
      else useComponentStage.getState().close()
      if (!before.open) useHome.getState().hide()
    },
  })
  return true
}

/**
 * Land a switch to `target`: now when the human is free, else when they stop typing or release the map. It is planned
 * again from the tabs as they are when it lands, so a pane that closed (or moved) while it waited is never docked from a
 * stale plan: a closed one lands nothing and reports why. `report` answers the agent once: ok when it landed, or the
 * reason it is waiting / was replaced / was dropped / closed.
 */
export function landAgentSwitch(target: { tabId?: string; paneId?: string }, report: (ok: boolean, reason?: string) => void): void {
  let answered = false
  const answer = (ok: boolean, reason?: string) => { if (!answered) { answered = true; report(ok, reason) } }
  const late = setTimeout(() => answer(false, WAITING_REASON), REPORT_WAIT_MS)
  const land = () => {
    clearTimeout(late)
    const plan = planAgentSwitch(useTerminalStore.getState().tabs, target)
    if (!plan) { answer(false, CLOSED_REASON); return }
    if (plan.kind === 'dock') { dockBesideMap(plan.terminal, { reveal: true, undoable: true }); answer(true); return }
    const staged = stageBesideMap(plan.paneId)
    answer(staged, staged ? undefined : CLOSED_REASON)
  }
  whenHumanFree(land, why => { clearTimeout(late); answer(false, why === 'replaced' ? REPLACED_REASON : DROPPED_REASON) })
}
