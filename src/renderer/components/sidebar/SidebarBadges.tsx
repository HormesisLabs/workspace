import { openWorkPaneInMap } from '../../views/HomeWorkRail'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { HomeIcon, IconRow } from '../icons/HomeIcon'
import type { IconCountItem } from '../icons/home-icons'
import { BadgeListPopover, badgeSlots, openBadgeDecisions } from '../../views/home/Badges'
import { paneHasRow, useBadgeItems, useBadgeItemsFor, useHandMap } from '../../views/home/dependency-badges-store'
import { agentWaitSummary, humanActionSummary, paneKey, type AgentWait, type HumanAction } from '../../views/home/human-actions'
import { openDecisions } from '../judge/JudgeHost'
import { revealHomeWork } from '../../lib/home-work-slot'
import { enterSecret } from '../../lib/secret-ask'
import { dockBesideMap, openHome, paneDisplayName, useHome } from '../../lib/open-home'
import { useAgentPaneRows, useAgentPaneStates, useSuspendedSessionIds } from '../../stores/agentPaneStates'
import { useHomeConstraints } from '../../views/home/constraints-store'
import { useTerminalStore } from '../../stores/terminalStore'
import { isAgentKind, leaves } from '../../utils/splitTree'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { AgentAvailability } from '../../../shared/agent-visible-status'
import { displayStateOf } from '../../lib/display-state'
import './sidebar-badges.css'

/**
 * The sidebar tree's counts and badges (mock board 1 left tree, GUIDELINES
 * §3.7, §3.8, §18.4): icon counts instead of prose, and the two dependency
 * badges (hand = waits on you, hourglass = waits on agents) in the row's
 * right slot, before ⋯. Counts come from the store Home publishes, so a
 * card, its group row and its project row always agree; the group's
 * working / idle counts come from the same live pane states the dots use.
 *
 * Keys follow hr-icons' human-actions model: `pane:<paneId>`,
 * `group:<projectKey>::<group>`, `project:<projectKey>`. A tab that groups
 * nothing is `Ungrouped` there.
 */

const OTHER_AGENTS = 'Ungrouped'
export const groupBadgeKey = (projectKey: string, group: string | null | undefined) => `group:${projectKey}::${group?.trim() || OTHER_AGENTS}`
export const projectBadgeKey = (projectKey: string) => `project:${projectKey}`

/** Live states → the §18.4 icon row: working · monitoring · starting · idle · no updates yet. Blocked and awaiting
 *  agents are counted by the hand badge, not here; gone panes are not agents. 416: one mapping with every other surface
 *  (lib/display-state.ts): monitoring is its own count, never working (founder's pick, card fc90687e), and so is
 *  starting (the agent, 11 Oct). */
/** `hasRow(i)`: member i owns an open Needs-you item (the app-level hand set); it then counts in none of these (the hand
 *  badge counts it), whatever its live state (Reviewer r1 P2-2). */
/** `handoffWait(i)` (434 B): member i is idle but still waits on a hand-off it sent: waiting, so not counted idle. */
export function stateIconItems(states: AgentPaneState[], asleep = 0, hasRow: (i: number) => boolean = () => false, availability: (i: number) => AgentAvailability | null | undefined = () => undefined, handoffWait: (i: number) => boolean = () => false): IconCountItem[] {
  let working = 0, monitoring = 0, starting = 0, idle = 0, unknown = 0
  for (const [i, s] of states.entries()) {
    const d = displayStateOf({ state: s, availability: availability(i), handoffWait: handoffWait(i) || null }, hasRow(i))
    if (d === 'working') working++
    else if (d === 'monitoring') monitoring++
    else if (d === 'starting') starting++
    else if (d === 'idle') idle++
    else if (d === 'unknown') unknown++
  }
  // The row has room for two counts (mock: `● 1 ○ 33`); no-updates shows only
  // when it is the whole story. The tooltip sentence always has all three.
  // 298: asleep panes (suspended until shown) are passed apart, never as a state: once they read 'starting' and were
  // counted as working here. The moon shows only when it is the whole story, like no-updates.
  const live = working || monitoring || starting || idle
  return [{ icon: 'working', n: working }, { icon: 'monitoring', n: monitoring }, { icon: 'starting', n: starting }, { icon: 'idle', n: idle }, { icon: 'no-updates', n: live ? 0 : unknown }, ...(asleep && !live && !unknown ? [{ icon: 'asleep' as const, n: asleep }] : [])]
}

/** Every badge action goes where the person decides: the judge viewer, the
 *  agent's pane, or Home's Work list. Nothing is answered from the badge. */
export function runSidebarHumanAction(item: HumanAction, navigate: (paneId: string) => void): void {
  // 433: a secret request is typed in the masked dialog, never in the asker's pane.
  if (item.secret) return enterSecret(item.secret)
  if (item.judgeCardId) return openDecisions({ cardId: item.judgeCardId })
  if (item.paneId) return navigate(item.paneId)
  void openHome().then(revealHomeWork)
}

/** Go to a pane. 359 N1: an agent pane opens beside the map, in Home's dock (Home shown first; Back returns to where
 *  the human was). Any other pane: the same navigate event every other jump uses (tab + pane), leaving Home.
 *  Unknown pane: nothing. */
export function navigateToPane(paneId: string): boolean {
  const tab = Object.values(useTerminalStore.getState().tabs).find(t => leaves(t.tree).some(l => l.id === paneId))
  if (!tab) return false
  const pane = leaves(tab.tree).find(l => l.id === paneId)!
  if (isAgentKind(pane.paneKind)) {
    const open = useHome.getState().open
    dockBesideMap({ tabId: tab.id, paneId, title: paneDisplayName(tab, paneId) }, { reveal: true, undoable: !open })
    return true
  }
  useHome.getState().hide()
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: tab.domainId, tabId: tab.id, paneId } }))
  return true
}

function useNavigate(): (paneId: string) => void {
  return paneId => { navigateToPane(paneId) }
}

const HOVER_MS = 300
type Which = 'human' | 'agent'

/** The badges as `role="button"` spans: sidebar rows are buttons themselves,
 *  and a button may not contain a button. Same pills, same list pop-out as
 *  hr-icons' DependencyBadges; clicks never reach the row. */
function Badges({ human, waits, scope }: { human: HumanAction[]; waits: AgentWait[]; scope: string }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState<{ which: Which; rect: DOMRect; viaKeyboard: boolean }>()
  const timer = useRef<number | undefined>(undefined)
  const origin = useRef<Element | null>(null)
  const clear = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => clear, [])
  const show = (which: Which, el: Element, viaKeyboard = false) => { clear(); origin.current = el; setOpen({ which, rect: el.getBoundingClientRect(), viaKeyboard }) }
  const close = useCallback((restoreFocus = false) => { clear(); setOpen(undefined); if (restoreFocus) (origin.current as HTMLElement | null)?.focus?.() }, [])
  const slots = badgeSlots(human.length, waits.length)
  if (!slots.length) return null
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation()
  return <span className="home-dep-badges-inline sidebar-dep-badges" data-home-control onPointerDown={stop} onClick={stop} onDoubleClick={stop} onContextMenu={stop}>
    {[...slots].reverse().map(s => {
      const label = s.which === 'human' ? humanActionSummary(human) : agentWaitSummary(waits)
      return <span key={s.which} role="button" tabIndex={0} className="home-dep-pill" data-which={s.which} aria-label={`${scope}, ${label}. ${s.which === 'human' && human.some(h => h.judgeCardId) ? 'Press Enter to decide.' : 'Press Enter to list them.'}`} title={label}
        aria-haspopup="dialog" aria-expanded={open?.which === s.which}
        onPointerEnter={e => { clear(); const el = e.currentTarget; timer.current = window.setTimeout(() => show(s.which, el), HOVER_MS) }} onPointerLeave={clear}
        onClick={e => { e.stopPropagation(); if (s.which === 'human' && openBadgeDecisions(human, e.currentTarget)) return close(); show(s.which, e.currentTarget, e.detail === 0) }}
        onKeyDown={(e: ReactKeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (s.which === 'human' && openBadgeDecisions(human, e.currentTarget)) return close(); show(s.which, e.currentTarget, true) } }}>
        <HomeIcon id={s.which === 'human' ? 'waits-human' : 'waits-agent'} size={12} tone={s.which === 'human' ? undefined : 'incoming'} /><span>{s.n > 99 ? '99+' : s.n}</span>
      </span>
    })}
    {open && createPortal(<BadgeListPopover which={open.which} rect={open.rect} focusFirst={open.viaKeyboard} scope={scope} human={human} waits={waits} now={Date.now()} onClose={close}
      onHumanAction={item => { close(); runSidebarHumanAction(item, navigate) }} onOpenHuman={item => { close(); runSidebarHumanAction(item, navigate) }} onGoToAgent={item => { close(); if (item.paneId) navigate(item.paneId) }} onAgentWait={w => { close(); if (w.otherPaneId) navigate(w.otherPaneId) }}
      onWake={item => { close(); if (item.gone) void openWorkPaneInMap(item.gone.row).catch(() => {}) }}
      onOpenAll={() => { close(); void openHome().then(revealHomeWork) }} />, document.body)}
  </span>
}

/** Group row: `‹name› ●n ○n` as approved (left-pane-approved.png). No badges
 *  here: hand/hourglass roll-ups sit on the project row, the agent rows and
 *  Graphs (N). Fixed-width counts, so the name is never crushed. */
export function SidebarGroupStatus({ group, sessionIds, label }: { projectKey?: string; group: string; sessionIds: string[]; label?: string }) {
  const states = useAgentPaneStates()
  const suspended = useSuspendedSessionIds()
  // 416 (Reviewer r1 P2-2): the members' real hand membership, so a member with an item he can answer is never counted
  // as working, monitoring or idle here while its card and the bar say Needs you (an item also outranks asleep).
  const rows = useAgentPaneRows()
  const hands = useHandMap()
  const items = useMemo(() => {
    const bySession = new Map(rows.map(r => [r.sessionId, r]))
    const owns = (id: string) => paneHasRow(hands, bySession.get(id)?.paneId)
    const counted = sessionIds.filter(id => !suspended.has(id) || owns(id))
    return stateIconItems(counted.map(id => states[id] ?? 'gone'), sessionIds.length - counted.length, i => owns(counted[i]), i => bySession.get(counted[i])?.availability, i => !!bySession.get(counted[i])?.handoffWait)
  }, [sessionIds.join('|'), states, suspended, rows, hands])
  return <span className="sidebar-row-status" data-sidebar-status="group">
    <IconRow items={items} subject={label ?? group} size={12} />
  </span>
}

/** Project row: the rolled-up badges only (unique items across its groups). */
export function SidebarProjectBadges({ projectKey, name }: { projectKey: string; name: string }) {
  const { human, waits } = useBadgeItems(projectBadgeKey(projectKey))
  if (!human.length && !waits.length) return null
  return <span className="sidebar-row-status" data-sidebar-status="project"><Badges human={human} waits={waits} scope={name} /></span>
}

/** Agent (tab) row: the badges of its panes, unique. */
export function SidebarPaneBadges({ paneIds, name }: { paneIds: string[]; name: string }) {
  const keys = useMemo(() => paneIds.map(paneKey), [paneIds.join('|')])
  const { human, waits } = useBadgeItemsFor(keys)
  if (!human.length && !waits.length) return null
  return <span className="sidebar-row-status" data-sidebar-status="pane"><Badges human={human} waits={waits} scope={name} /></span>
}

/** The lock glyph on a locked project (mock board 1, §4.1): nothing can move
 *  or resize it on the map. Read from the constraints Home publishes. */
export function SidebarLockGlyph({ projectKey }: { projectKey: string }) {
  const locked = useHomeConstraints(s => s.locked.has(`project:${projectKey}`))
  if (!locked) return null
  return <span className="sidebar-row-status sidebar-lock" data-sidebar-status="lock" role="img" aria-label="Locked: nothing can move or resize it" title="Locked · nothing can move or resize it">
    <svg className="hi" data-tone="faint" width={12} height={12} viewBox="0 0 24 24" strokeWidth={2} aria-hidden><rect x={4} y={11} width={16} height={10} rx={2} /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
  </span>
}

/** Graphs (N) row: the hand badge for run holds only, from the project's
 *  published items; `count` is the catalog's own number when Home has not
 *  published yet (the badge then lists nothing but still shows the count). */
export function SidebarHoldBadges({ projectKey, count }: { projectKey: string; count: number }) {
  const { human } = useBadgeItems(projectBadgeKey(projectKey))
  const holds = useMemo(() => human.filter(h => h.kind === 'hold'), [human])
  if (holds.length) return <Badges human={holds} waits={[]} scope="Graphs" />
  if (!count) return null
  return <span className="home-dep-badges-inline sidebar-dep-badges"><span className="home-dep-pill" data-which="human" role="img" aria-label={`${count} ${count === 1 ? 'run needs' : 'runs need'} you`} title={`${count} ${count === 1 ? 'run needs' : 'runs need'} you`}><HomeIcon id="waits-human" size={12} /><span>{count}</span></span></span>
}
