import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { HomeDrawer } from './HomeDrawer'
import { tasksDrawerSpec } from './tasks-drawer'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import type { HomeTaskRow } from '../home-task-rows'
import type { HomeAgent } from '../home-map-model'

/**
 * 399 r2 · The Tasks drawer shows the tasks of what he opened (founder, 10 Oct: "The tasks idea was good tho but what's
 * confusing is you open it nd it shows all tasks for all agents"). A lead's "N tasks" chip listed every lead's tasks
 * with that lead merely first. Now: from a card's chip, only that card's tasks, titled "<lead> · tasks", with a quiet
 * "All tasks" link; from the toolbar chip, every lead as a collapsed row with its count, only the selected agent's open.
 * One line under the title says what the drawer is, next to Work in the sidebar.
 */
afterEach(cleanup)
const agents: HomeAgent[] = [
  { paneId: 'pm', sessionId: 's0', title: 'Hormesis Workpace PM', displayName: 'Hormesis Workpace PM' } as HomeAgent,
  { paneId: 'kip', sessionId: 's1', title: 'x', displayName: 'Kip L. — Agent', agentIdentity: { name: 'Kip L. — Agent', role: 'Agent' } } as HomeAgent,
  { paneId: 'bb', sessionId: 's2', title: 'BirdBite BigLead', displayName: 'BirdBite BigLead' } as HomeAgent,
]
const row = (id: string, host: string | undefined, state: HomeTaskRow['state'], glyph: HomeTaskRow['glyph'], title = id): HomeTaskRow =>
  ({ id, workRowIds: [`w:${id}`], title, state, glyph, direction: 'out', hostPaneId: host, assignees: ['kip'], at: 0, orderKey: 0 } as unknown as HomeTaskRow)
const rows = [
  row('a', 'pm', 'Working', 'working', '273 · zoom ramp'), row('b', 'pm', 'Done today', 'done', 'old patch'),
  row('c', 'bb', 'Needs you', 'needs-you', 'billing form'), row('e', 'bb', 'Working', 'working', 'invoice pdf'), row('d', undefined, 'Working', 'working', 'stray'),
]
const spec = (extra: Partial<Parameters<typeof tasksDrawerSpec>[0]> = {}) =>
  tasksDrawerSpec({ rows, agents, now: 0, onSelect: vi.fn(), onOpenInWork: vi.fn(), ...extra })
const taskButtons = () => screen.queryAllByRole('button', { name: /^Task: / }).map(b => b.getAttribute('data-task'))

describe('399 r2 · opened from a card: only that card\'s tasks', () => {
  it('lists the one host, titled "<lead> · tasks", counting its open tasks; the toolbar chip still counts them all', () => {
    const s = spec({ scope: 'bb', onAllTasks: vi.fn() })
    expect(s.groups.map(g => g.key)).toEqual(['bb'])
    expect(s.heading).toBe('BirdBite BigLead · tasks')
    expect(s.listed).toBe(2)
    expect(s.count, 'the chip').toBe(4)
    render(<HomeDrawer spec={s} onClose={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: 'BirdBite BigLead · tasks' })
    expect(taskButtons()).toEqual(['c', 'e'])
    expect(dialog.textContent).not.toContain('273 · zoom ramp')
    expect(dialog.textContent).not.toContain('stray')
  })
  it('says what it is in one line, and offers "All tasks" quietly', () => {
    const onAllTasks = vi.fn()
    render(<HomeDrawer spec={spec({ scope: 'bb', onAllTasks })} onClose={() => {}} />)
    const sub = document.querySelector('.home-drawer-sub')!
    expect(sub.textContent).toContain('What this agent has handed out')
    fireEvent.click(within(sub as HTMLElement).getByRole('button', { name: 'All tasks' }))
    expect(onAllTasks).toHaveBeenCalledTimes(1)
  })
  it('a card whose tasks are all gone says so, and still offers the rest', () => {
    render(<HomeDrawer spec={spec({ scope: 'kip', onAllTasks: vi.fn() })} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Kip L. · tasks' }).textContent).toContain('Kip L. has no tasks now.')
    expect(screen.getByRole('button', { name: 'All tasks' })).toBeTruthy()
    expect(taskButtons()).toEqual([])
  })
  // r3 (review, the agent): the title counts OPEN tasks; emptiness and the search's "n of m" count the ROWS shown.
  it('r3: a card with only a finished task is not "no tasks": the row is listed, the title counts 0 open', () => {
    const done = [row('fin', 'pm', 'Done today', 'done', 'completed-item'), row('x', 'bb', 'Working', 'working', 'elsewhere')]
    render(<HomeDrawer spec={spec({ scope: 'pm', rows: done })} onClose={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: 'Hormesis Workpace PM · tasks' })
    expect(taskButtons()).toEqual(['fin'])
    expect(dialog.textContent).not.toMatch(/has no tasks now/)
    expect(dialog.querySelector('.home-drawer-n')!.textContent).toBe('0')
    expect(dialog.querySelector('.home-drawer-group')!.textContent).toContain('0 open · 1 done today')
  })
  it('r3: a search reads "n of <rows shown>", finished rows included, in a scope and in the whole list', () => {
    render(<HomeDrawer spec={spec({ scope: 'pm' })} onClose={() => {}} />)
    const n = () => screen.getByRole('dialog').querySelector('.home-drawer-n')!.textContent
    expect(n(), 'one open, one finished: the title counts the open one').toBe('1')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search Tasks' }), { target: { value: 'old patch' } })
    expect(taskButtons()).toEqual(['b'])
    expect(n()).toBe('1 of 2')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search Tasks' }), { target: { value: 'nothing like this' } })
    expect(n()).toBe('0 of 2')
    expect(screen.getByRole('dialog').textContent).toContain('No match for')
    expect(screen.getByRole('dialog').textContent).not.toMatch(/has no tasks now/)
    cleanup()
    render(<HomeDrawer spec={spec({ onToggleHost: vi.fn() })} onClose={() => {}} />)
    expect(n(), 'the whole list: 4 open').toBe('4')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search Tasks' }), { target: { value: 'old patch' } })
    expect(n(), 'of the 5 rows it holds').toBe('1 of 5')
  })
})

describe('399 r2 · opened from the toolbar: every lead a collapsed row, never one long list', () => {
  it('each host is one row with its count; no task is listed until a host is opened', () => {
    render(<HomeDrawer spec={spec({ onToggleHost: vi.fn() })} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Tasks' })).toBeTruthy()
    expect(taskButtons()).toEqual([])
    const heads = screen.getAllByRole('button', { expanded: false })
    expect(heads.map(h => h.getAttribute('aria-label'))).toEqual(['BirdBite BigLead, 2 tasks, 1 blocked on you', 'Hormesis Workpace PM, 2 tasks', 'No lead, 1 task'])
    expect(document.querySelector('.home-drawer-sub')!.textContent).toContain('What each lead has handed out')
  })
  it('only the selected agent\'s group is open; a click asks to toggle; his own toggle wins over the selection', () => {
    const onToggleHost = vi.fn()
    const { rerender } = render(<HomeDrawer spec={spec({ onToggleHost, expandedHost: 'pm' })} onClose={() => {}} />)
    expect(taskButtons()).toEqual(['a', 'b'])
    fireEvent.click(screen.getByRole('button', { name: 'BirdBite BigLead, 2 tasks, 1 blocked on you' }))
    expect(onToggleHost).toHaveBeenCalledWith('bb', true)
    fireEvent.click(screen.getByRole('button', { name: 'Hormesis Workpace PM, 2 tasks' }))
    expect(onToggleHost).toHaveBeenLastCalledWith('pm', false)
    rerender(<HomeDrawer spec={spec({ onToggleHost, expandedHost: 'pm', toggled: { pm: false, bb: true } })} onClose={() => {}} />)
    expect(taskButtons()).toEqual(['c', 'e'])
  })
  it('the search still finds a task inside a collapsed group', () => {
    render(<HomeDrawer spec={spec({ onToggleHost: vi.fn() })} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search Tasks' }), { target: { value: 'invoice' } })
    expect(taskButtons()).toEqual(['e'])
  })
})

describe('399 r2 · on the map (the founder\'s BirdBite BigLead)', () => {
  const mount = () => {
    const s = birdBite()
    // Two hosts: the BirdBite lead hands three briefs to its content agents, a Workspace agent hands one to its peer.
    const end = (paneId: string) => { const a = s.agents.find(x => x.paneId === paneId)!; return { paneId, sessionId: a.sessionId, title: a.title, projectId: a.projectId } }
    const brief = (id: string, from: string, to: string, text: string) => ({ id, kind: 'delegation', status: 'delivered', source: end(from), target: end(to), text, at: NOW - 600_000, updatedAt: NOW - 600_000, truncated: false })
    const receipts = [...s.receipts, brief('t1', 'bb-lead', 'bb-content-0', 'Reel script for October'), brief('t2', 'bb-lead', 'bb-content-1', 'Caption pass'), brief('t3', 'bb-lead', 'bb-content-2', 'Thumbnail set'),
      brief('t4', 'hw-core-0', 'hw-core-1', 'Port the queue test')]
    render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={receipts as never} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  }
  it('the toolbar keeps its Tasks chip; it opens every lead collapsed', () => {
    mount()
    fireEvent.click(document.querySelector('.home-drawer-chip[data-drawer="tasks"]')!)
    const dialog = screen.getByRole('dialog', { name: 'Tasks' })
    expect(within(dialog).queryAllByRole('button', { name: /^Task: / })).toEqual([])
    expect(within(dialog).getAllByRole('button', { expanded: false }).length).toBeGreaterThan(0)
  })
  it('a lead card\'s chip opens only that lead\'s tasks; "All tasks" goes to the collapsed list', () => {
    mount()
    const chip = document.querySelector<HTMLElement>('.home-tasks-chip[data-opens-tasks], .home-tasks-head[data-opens-tasks]')!
    expect(chip, 'a card with a tasks chip').toBeTruthy()
    const host = chip.getAttribute('title')!.match(/^Show (.+)'s \d+ tasks?$/)![1]
    fireEvent.click(chip)
    const dialog = screen.getByRole('dialog', { name: `${host} · tasks` })
    expect(within(dialog).getAllByRole('button', { name: /^Task: / }).length).toBeGreaterThan(0)
    expect(dialog.querySelectorAll('section')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'All tasks' }))
    const all = screen.getByRole('dialog', { name: 'Tasks' })
    expect(within(all).queryAllByRole('button', { name: /^Task: / })).toEqual([])
  })
})
