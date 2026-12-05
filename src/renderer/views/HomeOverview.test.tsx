import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeDetailCard, HomeDetailControl } from './HomeDetailControl'
import { HomeGroupCounts } from './HomeGroupCounts'
import { HomeOverview, useOverviewDisclosure } from './HomeOverview'
import { OVERVIEW_DISCLOSURE_KEY, homeOverview, type OverviewAgentInput, type OverviewDoneInput, type OverviewProjectInput } from './home-overview-model'

const NOW = 1_800_000_000_000
const projects: OverviewProjectInput[] = [{ id: 'billy', name: 'BirdBite', createdAt: '2026-05-01' }, { id: 'hw', name: 'HormesisWorkspace', createdAt: '2026-06-01' }]
const active = [
  { paneId: 'lead', sessionId: 's-lead', tabId: 't-lead', title: 'Lead', projectId: 'billy', group: 'Team', state: 'working' },
  { paneId: 'rev', sessionId: 's-rev', tabId: 't-rev', title: 'Reviewer', projectId: 'billy', group: 'Team', state: 'blocked' },
]
const inventory: OverviewAgentInput[] = [...active, ...Array.from({ length: 32 }, (_, i) => ({ paneId: `idle-${i}`, sessionId: `old-${i}`, tabId: `t-${i}`, title: `Quiet ${i}`, projectId: 'billy', group: 'Team', state: 'idle' }))]

function callbacks() {
  return { onSelectAgent: vi.fn(), onAddProject: vi.fn(), onStartAgent: vi.fn(), onShowOnMap: vi.fn(), onToggleGroup: vi.fn(), onRevealGroup: vi.fn(), onToggleDoneToday: vi.fn() }
}

/** The host composition the map seam will use: persisted disclosure → pure descriptor → component. */
function Host({ agents, list = projects, recent, doneToday, spies }: { agents: OverviewAgentInput[]; list?: OverviewProjectInput[]; recent?: Record<string, number>; doneToday?: OverviewDoneInput[]; spies: ReturnType<typeof callbacks> }) {
  const disclosure = useOverviewDisclosure()
  const overview = homeOverview({ projects: list, agents, recent, doneToday, now: NOW, disclosure: disclosure.value })
  return <HomeOverview overview={overview} now={NOW} {...spies} onToggleGroup={disclosure.toggleGroup} onRevealGroup={disclosure.revealGroup} onToggleDoneToday={disclosure.toggleDoneToday} />
}
const agentRows = () => screen.queryAllByRole('button', { name: /^(Lead|Reviewer|Quiet \d+)/ }).filter(b => b.classList.contains('home-overview-agent'))

beforeEach(() => localStorage.clear())

describe('HomeOverview', () => {
  it('offers the two host actions with zero projects and launches nothing by itself', () => {
    const spies = callbacks()
    const spawn = vi.fn(); window.addEventListener('workspace-agent-spawn-request', spawn)
    render(<Host agents={[]} list={[]} spies={spies} />)
    expect(screen.getByText('No projects yet')).toBeVisible()
    expect(spies.onAddProject).not.toHaveBeenCalled(); expect(spies.onStartAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^Add a project/ }))
    expect(spies.onAddProject).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /^Start an agent/ }))
    expect(spies.onStartAgent).toHaveBeenCalledWith()
    expect(spawn).not.toHaveBeenCalled(); expect(window.workspace.createDomain).not.toHaveBeenCalled()
    window.removeEventListener('workspace-agent-spawn-request', spawn)
  })

  it('never renders empty for 2 projects with 0 agents, and replaces the actions on first project arrival', () => {
    const spies = callbacks()
    const view = render(<Host agents={[]} list={[]} spies={spies} />)
    view.rerender(<Host agents={[]} list={[projects[0]]} spies={spies} />)
    expect(screen.queryByText('No projects yet')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Projects' })).getByText('BirdBite')).toBeVisible()
    view.rerender(<Host agents={[]} spies={spies} />)
    const cards = within(screen.getByRole('list', { name: 'Projects' })).getAllByRole('listitem')
    expect(cards.map(c => c.querySelector('.home-overview-project-name')?.textContent)).toEqual(['BirdBite', 'HormesisWorkspace'])
    expect(screen.getByText(/Nothing open\./)).toBeVisible(); expect(screen.getByRole('img', { name: '2 projects' })).toHaveTextContent('2')
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Start an agent' }))
    expect(spies.onStartAgent).toHaveBeenCalledWith('hw')
  })

  it('D13: reveals 32 retained idle panes without selecting or moving anything, and persists through collapse and reload', () => {
    const spies = callbacks()
    let view = render(<Host agents={inventory} spies={spies} />)
    const toggle = screen.getByRole('button', { name: 'Team 1 working, 1 waiting, 32 idle', expanded: false })
    expect(agentRows()).toHaveLength(0)
    fireEvent.click(toggle)
    expect(agentRows()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show 32 idle agents in Team' }))
    expect(agentRows()).toHaveLength(34)
    expect(screen.queryByRole('button', { name: /^Show 32 idle/ })).toBeNull()
    expect(spies.onShowOnMap).not.toHaveBeenCalled(); expect(spies.onSelectAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Team 1 working, 1 waiting, 32 idle', expanded: true }))
    expect(agentRows()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Team 1 working, 1 waiting, 32 idle', expanded: false }))
    expect(agentRows()).toHaveLength(34)
    // Reload: panes resumed under new PTY sessions keep the same disclosure.
    view.unmount()
    view = render(<Host agents={inventory.map(a => ({ ...a, sessionId: `resumed-${a.paneId}` }))} spies={spies} />)
    expect(agentRows()).toHaveLength(34)
    expect(Object.keys(localStorage)).toEqual([OVERVIEW_DISCLOSURE_KEY])
    fireEvent.click(screen.getByRole('button', { name: 'Show idle agents in Team on map' }))
    expect(spies.onShowOnMap).toHaveBeenCalledWith('idle-0')
    expect(spies.onSelectAgent).not.toHaveBeenCalled()
    view.unmount()
  })

  it('selects the real recorded pane from Recent agents', () => {
    const spies = callbacks()
    render(<Host agents={inventory} recent={{ 't-3': NOW - 120_000, 't-rev': NOW - 10_000 }} spies={spies} />)
    const recent = within(screen.getByRole('region', { name: 'Recent agents' })).getAllByRole('button')
    expect(recent.map(b => b.textContent)).toEqual(['ReviewerNeeds you · just now', 'Quiet 3Idle · 2m ago'])
    fireEvent.click(recent[1])
    expect(spies.onSelectAgent).toHaveBeenCalledWith(inventory[5])
  })

  it('keeps Done today secondary and collapsed until opened, and remembers it', () => {
    const spies = callbacks()
    const doneToday = [{ id: 'd1', task: 'Ship statusbar nits', at: NOW - 1000 }]
    const view = render(<Host agents={[]} doneToday={doneToday} spies={spies} />)
    const toggle = screen.getByRole('button', { name: 'Done today · 1' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Ship statusbar nits')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('Ship statusbar nits')).toBeVisible()
    view.unmount()
    render(<Host agents={[]} doneToday={doneToday} spies={spies} />)
    expect(screen.getByRole('button', { name: 'Done today · 1' })).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('group counts and Details chrome', () => {
  it('shows an explicit mixed reveal and keeps pointer presses away from the map', () => {
    const spies = callbacks()
    render(<HomeGroupCounts groupKey="p::Team" title="Team" counts={{ total: 4, active: 1, idle: 2, unknown: 1 }} expanded
      reveal={{ hidden: 3, noun: 'more', label: 'Show 3 more', ariaLabel: 'Show 3 more agents in Team' }} onToggle={spies.onToggleGroup} onReveal={spies.onRevealGroup} />)
    const surface = vi.fn()
    document.body.addEventListener('pointerdown', surface)
    const reveal = screen.getByRole('button', { name: 'Show 3 more agents in Team' })
    fireEvent.pointerDown(reveal); fireEvent.click(reveal)
    expect(surface).not.toHaveBeenCalled()
    expect(spies.onRevealGroup).toHaveBeenCalledWith('p::Team')
    expect(screen.getByRole('button', { name: 'Team 1 working, 2 idle, 1 with no updates yet' })).toHaveAttribute('aria-expanded', 'true')
    document.body.removeEventListener('pointerdown', surface)
  })

  it('labels the Details control in both states and never repeats the wait reason', () => {
    const toggle = vi.fn()
    const view = render(<HomeDetailCard title="design review" state="Waiting" reason="Waiting for design" expanded={false} onToggle={toggle}><pre>Full assignment text</pre></HomeDetailCard>)
    const control = screen.getByRole('button', { name: 'Expand details' })
    expect(control).toHaveTextContent('Details'); expect(control).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(control.getAttribute('aria-controls')!)).not.toBeVisible()
    fireEvent.click(control); expect(toggle).toHaveBeenCalledTimes(1)
    view.rerender(<HomeDetailCard title="design review" state="Waiting" reason="Waiting for design" expanded onToggle={toggle}><pre>Full assignment text</pre></HomeDetailCard>)
    expect(screen.getByRole('button', { name: 'Collapse details' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Full assignment text')).toBeVisible()
    expect(screen.getAllByText(/Waiting for design/)).toHaveLength(1)
    expect(screen.queryByText(/Open requests/)).toBeNull()
    view.rerender(<HomeDetailControl onClick={toggle} />)
    expect(screen.getByRole('button', { name: 'Expand details' })).toHaveAttribute('aria-expanded', 'false')
  })
})
