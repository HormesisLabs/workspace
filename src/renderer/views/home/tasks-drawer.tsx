/**
 * 272b · The Tasks drawer: the task view on the map (founder, 1 Oct: "where the heck is the task view?").
 *
 * A lead card has room for its task COUNT, not its task rows: the lead class is 104 world px tall and a rows form needs
 * a header plus 26 px per row (`card-layout.ts`), and a card never grows for its content (K2, the 186 audit's
 * acceptance). So the rows live where every other Home list lives since 223: a count chip in the toolbar row and a
 * drawer in the inspector's slot (`HomeDrawer`). It lists EVERY task the map knows (`taskRows`, the one definition of a
 * task), grouped by the lead that hosts it, in the mock's row grammar (tmp/next137/tasks-in-lead/mock.html): the square
 * state glyph, the title, then state · who it waits on · age. Opening it moves no rect.
 *
 * Click a row: the task is selected on the map (its assignees light, the rest dims) and the camera brings its lead into
 * view. Double-click (or ⌘/Ctrl+Enter): the task opens in Work, as the card's own row does. Each group head keeps the
 * 213 E path to Work.
 *
 * 399 r2 (founder, 10 Oct: "what's confusing is you open it nd it shows all tasks for all agents"): the drawer shows the
 * tasks of what he opened. A card's chip, header and `+N more` open it SCOPED to that card (`scope`): only its tasks,
 * titled "<lead> · tasks", with a quiet "All tasks" link. The toolbar chip opens every host as a COLLAPSED row with its
 * count; only the selected agent's group (`expandedHost`) starts open, and his own toggles (`toggled`) win after that.
 * One line under the title says what the list is ("What this agent has handed out"); Work, in the sidebar, is everything.
 */
import type { HomeAgent } from '../home-map-model'
import { workOwnerName } from '../home-work-model'
import { TASK_STATE_WORD, taskAge, taskStateRank, type HomeTaskRow } from '../home-task-rows'
import type { HomeDrawerGroup, HomeDrawerSpec } from './HomeDrawer'
import { TaskGlyph } from './LeadTasks'

export interface TasksDrawerInput {
  rows: readonly HomeTaskRow[]
  agents: readonly HomeAgent[]
  now: number
  /** The lead whose chip opened the drawer: its group comes first. */
  firstHost?: string
  /** The task selected on the map: its row is marked here too. */
  selectedId?: string
  /** Build the rows only while the drawer is open: closed, the toolbar chip needs the count alone, and the map renders
   *  this every frame of a drag (A/B on drag500: +18–36 % test time when the rows were built every render). */
  open?: boolean
  onSelect: (row: HomeTaskRow) => void
  onOpenInWork: (row: HomeTaskRow) => void
  /** 213 E, kept: the whole list for one lead in the Work rail. */
  onOpenHostInWork?: (hostPaneId: string) => void
  /** 399 r2: the card whose chip opened the drawer: ONLY its tasks are listed. */
  scope?: string
  /** 399 r2: from a scoped drawer to the whole list. */
  onAllTasks?: () => void
  /** 399 r2: the selected agent: the one group that starts open in the whole list. */
  expandedHost?: string
  /** 399 r2: groups he opened or closed himself, by group key; these win over `expandedHost`. */
  toggled?: Readonly<Record<string, boolean>>
  /** 399 r2: given, the whole list is collapsed rows (one per host) and a head asks to open or close its group. */
  onToggleHost?: (key: string, open: boolean) => void
}

export const TASKS_DRAWER_ID = 'tasks'

/** Open tasks are everything but `Done today`; the chip counts those (213 B: closed work is listed, never counted). */
export const openTaskCount = (rows: readonly HomeTaskRow[]) => rows.filter(r => r.state !== 'Done today').length

export function tasksDrawerSpec({ rows, agents, now, firstHost, selectedId, open: listed = true, onSelect, onOpenInWork, onOpenHostInWork, scope, onAllTasks, expandedHost, toggled, onToggleHost }: TasksDrawerInput): HomeDrawerSpec {
  const open = openTaskCount(rows)
  const base = { id: TASKS_DRAWER_ID, unit: open === 1 ? 'task' : 'tasks', title: 'Tasks', icon: 'running' as const, count: open,
    hint: 'open tasks on the map, by the lead that hosts them', empty: 'No tasks. A lead hosts a task when it delegates work, opens a lane or runs a graph.' }
  if (!listed) return { ...base, groups: [] }
  const byPane = new Map(agents.map(a => [a.paneId, a]))
  // A row has one line for who it waits on: the identity's role suffix ("the agent — Agent") is the same word on every row.
  const nameOf = (paneId: string | undefined) => {
    if (!paneId) return ''
    const a = byPane.get(paneId)
    const name = workOwnerName(a ?? { paneId }), role = a?.agentIdentity?.role
    return role && name.endsWith(` — ${role}`) ? name.slice(0, -(role.length + 3)) : name
  }
  const byHost = new Map<string, HomeTaskRow[]>()
  for (const r of rows) { const k = r.hostPaneId ?? ''; byHost.set(k, [...(byHost.get(k) ?? []), r]) }
  const needs = (rs: HomeTaskRow[]) => rs.filter(r => r.state === 'Needs you').length
  // First the lead that asked, then whoever has work blocked on the human, then the most open work; "No lead" last.
  const hosts = [...byHost.keys()].filter(h => scope === undefined || h === scope).sort((a, b) =>
    Number(b === firstHost) - Number(a === firstHost) || Number(a === '') - Number(b === '') ||
    needs(byHost.get(b)!) - needs(byHost.get(a)!) || openTaskCount(byHost.get(b)!) - openTaskCount(byHost.get(a)!) ||
    nameOf(a).localeCompare(nameOf(b)))
  const groups: HomeDrawerGroup[] = hosts.map(host => {
    const list = [...byHost.get(host)!].sort((a, b) => taskStateRank(a.state) - taskStateRank(b.state))
    const name = host ? nameOf(host) : 'No lead'
    const n = needs(list)
    const key = host || 'no-lead'
    // 399 r2: the whole list is one collapsed row per host; the selected agent's starts open, his own toggle wins.
    const folds = scope === undefined && !!onToggleHost
    const isOpen = !folds || (toggled?.[key] ?? (!!host && host === expandedHost))
    const done = list.length - openTaskCount(list)
    return {
      key, collapsed: !isOpen,
      head: <span className="home-tasks-drawer-head" data-first={host === firstHost || undefined}>
        {scope !== undefined ? <span className="home-tasks-drawer-host">{openTaskCount(list)} open{done > 0 ? ` · ${done} done today` : ''}</span>
          : folds ? <button type="button" className="home-tasks-drawer-fold" aria-expanded={isOpen}
            aria-label={`${name}, ${list.length} ${list.length === 1 ? 'task' : 'tasks'}${n ? `, ${n} blocked on you` : ''}`}
            title={isOpen ? `Hide ${name}'s tasks` : `Show ${name}'s tasks`} onClick={() => onToggleHost!(key, !isOpen)}>
            <span className="home-tasks-drawer-chev" aria-hidden>{isOpen ? '▾' : '▸'}</span><span className="home-tasks-drawer-host">{name}</span>
          </button>
          : <span className="home-tasks-drawer-host">{name}</span>}
        {n > 0 && <span className="home-tasks-drawer-needs"><TaskGlyph state="needs-you" label="blocked on you" />{n}</span>}
        {host && onOpenHostInWork && <button type="button" className="home-tasks-drawer-work" title={`Open ${name}'s tasks in Work`}
          aria-label={`Open ${name}'s tasks in Work`} onClick={e => { e.stopPropagation(); onOpenHostInWork(host) }}>Work</button>}
      </span>,
      rows: list.map(r => {
        const who = r.assignees.map(p => nameOf(p)).filter(Boolean)
        const age = taskAge(r.at, now)
        // E1 (357): a lane's row says what its debtor does ("waiting: the agent (3) asleep since 28 Nov", "stopped: …"); that
        // sentence names who, so it carries no "waiting on". "running" is left only for work someone is doing now.
        const state = r.word ?? TASK_STATE_WORD[r.state]
        const waits = r.word && r.direction === 'out' ? '' : r.direction === 'out' ? (who.length ? `waiting on ${who.join(', ')}` : r.reason ?? 'no assignee') : who.length ? `from ${who.join(', ')}` : ''
        return {
          id: r.id,
          text: [r.title, state, name, ...who].join(' '),
          node: <button type="button" className="home-tasks-drawer-row" data-task={r.id} data-state={r.glyph} aria-pressed={r.id === selectedId}
            aria-label={`Task: ${r.title}, ${state}${who.length ? `, ${r.direction === 'out' ? 'assigned to' : 'from'} ${who.join(', ')}` : ''}${age ? `, ${age}` : ''}`}
            onClick={() => onSelect(r)} onDoubleClick={() => onOpenInWork(r)}
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onOpenInWork(r) } }}>
            <span className="home-drawer-line"><TaskGlyph state={r.glyph} label={state} /><span className="home-tasks-drawer-title">{r.title}</span></span>
            <span className="home-drawer-meta"><span>{state}</span>{waits && <span className="home-tasks-drawer-who">· {waits}</span>}{age && <span className="home-drawer-age">{age}</span>}</span>
          </button>,
        }
      }),
    }
  })
  // 399 r2: one line that says what this list is, so "Tasks" (what a lead handed out) is not read as "Work" (everything).
  if (scope !== undefined) {
    const who = scope ? nameOf(scope) : 'No lead'
    return { ...base, groups, heading: `${who} · tasks`, listed: openTaskCount(byHost.get(scope) ?? []), empty: `${who} has no tasks now.`,
      sub: <>{scope ? "What this agent has handed out" : 'Tasks no lead hosts'}{onAllTasks && <button type="button" className="home-tasks-drawer-all" onClick={onAllTasks}>All tasks</button>}</> }
  }
  return { ...base, groups, sub: <>What each lead has handed out</> }
}
