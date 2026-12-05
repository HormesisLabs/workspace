import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SidebarGroupStatus, SidebarPaneBadges, SidebarProjectBadges, groupBadgeKey, navigateToPane, runSidebarHumanAction, stateIconItems } from './SidebarBadges'
import { publishDependencyBadges, useDependencyBadges } from '../../views/home/dependency-badges-store'
import { useTerminalStore } from '../../stores/terminalStore'
import { useHome } from '../../lib/open-home'
import type { AgentWait, HumanAction } from '../../views/home/human-actions'

// 196: the badge pop-out resolves the waited-on agent's provider mark from the live rows (631: through their provider projection).
vi.mock('../../stores/agentPaneStates', () => ({ useAgentPaneStates: () => ({ s1: 'working', s2: 'idle', s3: 'idle' }), useAgentPaneRows: () => [], useAgentProviderRows: () => [], useSuspendedSessionIds: () => new Set<string>() }))
// 416: these are unit tests of the badges' rendering over a given badge map; the app-level producer (hand-set.ts) that
// fills it in the app is covered by one-set.416 and surfaces-nils.416, so it stays inert here.
vi.mock('../../views/home/hand-set', () => ({ subscribeHands: () => () => {} }))

const h = (id: string, over: Partial<HumanAction> = {}): HumanAction => ({ id, kind: 'question', paneId: 'p1', owner: 'Nora', text: `Nora asks: ${id}`, verb: 'Answer in pane', projectKey: 'd1', groupKey: 'd1::Backend', ...over })
const w = (id: string): AgentWait => ({ id, kind: 'handoff', paneId: 'p2', otherPaneId: 'p1', otherName: 'Nora', text: 'Waiting for Nora: review', projectKey: 'd1', groupKey: 'd1::Backend' })

beforeEach(() => useDependencyBadges.setState({ human: new Map(), hands: [], waits: new Map(), at: 0 }))
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('stateIconItems', () => {
  // 416: monitoring and starting are their own counts (founder's pick, card fc90687e; PM: starting is never working).
  it('counts working, monitoring, starting, idle and no-updates apart; blocked and gone are not counted', () => {
    expect(stateIconItems(['working', 'monitoring', 'starting', 'idle', 'idle', 'unknown', 'blocked', 'awaiting', 'gone'])).toEqual([
      { icon: 'working', n: 1 }, { icon: 'monitoring', n: 1 }, { icon: 'starting', n: 1 }, { icon: 'idle', n: 2 }, { icon: 'no-updates', n: 0 },
    ])
    expect(stateIconItems(['unknown', 'unknown', 'blocked'])).toEqual([{ icon: 'working', n: 0 }, { icon: 'monitoring', n: 0 }, { icon: 'starting', n: 0 }, { icon: 'idle', n: 0 }, { icon: 'no-updates', n: 2 }])
    expect(groupBadgeKey('d1', '  ')).toBe('group:d1::Ungrouped')
    expect(groupBadgeKey('d1', 'Backend')).toBe('group:d1::Backend')
  })
})

describe('sidebar badges', () => {
  it('shows a group row as icon counts only (badges belong to project, agent and Graphs rows)', () => {
    act(() => publishDependencyBadges(new Map([['group:d1::Backend', [h('a'), h('b')]]]), new Map([['group:d1::Backend', [w('x')]]])))
    render(<SidebarGroupStatus projectKey="d1" group="Backend" sessionIds={['s1', 's2', 's3']} />)
    expect(screen.getByRole('img', { name: 'Backend: 1 working, 2 idle' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('renders nothing for a project or pane with no items, and unions a tab\'s panes', () => {
    const { container } = render(<><SidebarProjectBadges projectKey="d1" name="HW" /><SidebarPaneBadges paneIds={['p1', 'p2']} name="Nora" /></>)
    expect(container.querySelector('[data-sidebar-status]')).toBeNull()
    act(() => publishDependencyBadges(new Map([['project:d1', [h('a')]], ['pane:p1', [h('a')]], ['pane:p2', [h('a'), h('c', { paneId: 'p2' })]]]), new Map()))
    expect(screen.getByRole('button', { name: /HW, 1 thing needs you/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nora, 2 things need you/ })).toBeInTheDocument()
  })

  it('opens the list on click and takes the person to the agent pane (beside the map), the judge viewer or Work', () => {
    useTerminalStore.getState().hydrate({ tabs: {
      t1: { id: 't1', domainId: 'd1', cwd: '/w', title: 'Nora', tree: { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude' }, activePaneId: 'p1' } as never,
      t2: { id: 't2', domainId: 'd1', cwd: '/w', title: 'zsh', tree: { kind: 'leaf', id: 'p2', sessionId: 's2', paneKind: 'shell' }, activePaneId: 'p2' } as never,
    }, tabsByDomain: { d1: ['t1', 't2'] }, activeTabByDomain: { d1: 't1' } })
    useHome.setState({ open: false, bootDefault: false, terminal: undefined })
    const navigated: unknown[] = []
    window.addEventListener('workspace-navigate', e => navigated.push((e as CustomEvent).detail))
    const opened: string[] = []
    for (const ev of ['workspace-open-judge', 'workspace-open-decisions']) window.addEventListener(ev, e => opened.push((e as CustomEvent).detail.cardId ?? (e as CustomEvent).detail.scope?.cardId))
    // 359 N1: an agent opens beside the map (Home shown, the agent docked), never the full tab view.
    expect(navigateToPane('p1')).toBe(true)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 't1', paneId: 'p1' } })
    expect(navigated).toEqual([])
    // Any other pane keeps the jump to its tab.
    expect(navigateToPane('p2')).toBe(true)
    expect(navigated).toEqual([{ domainId: 'd1', tabId: 't2', paneId: 'p2' }])
    expect(useHome.getState().open).toBe(false)
    expect(navigateToPane('missing')).toBe(false)
    runSidebarHumanAction(h('j', { judgeCardId: 'card-1' }), () => { throw new Error('not a pane') })
    expect(opened).toEqual(['card-1'])
    publishDependencyBadges(new Map([['pane:p1', [h('a')]]]), new Map())
    render(<SidebarPaneBadges paneIds={['p1']} name="Nora" />)
    fireEvent.click(screen.getByRole('button', { name: /Nora, 1 thing needs you/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Nora asks: a')
    fireEvent.click(screen.getByRole('button', { name: 'Answer in pane' }))
    expect(navigated).toHaveLength(1)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { paneId: 'p1' } })
  })
})

describe('group row at the approved width', () => {
  it('renders `●n ○n` as a fixed-width status with no badges and nothing hidden, beside a name that may shrink but keeps its slot', () => {
    act(() => publishDependencyBadges(new Map([['group:d1::Backend', [h('a'), h('b')]]]), new Map([['group:d1::Backend', [w('x')]]])))
    const { container } = render(<div style={{ width: 290, display: 'flex' }}><span className="truncate flex-1 min-w-0">Backend</span><SidebarGroupStatus projectKey="d1" group="Backend" sessionIds={['s1', 's2', 's3']} /></div>)
    const status = container.querySelector('[data-sidebar-status="group"]')!
    expect(status.querySelectorAll('.home-dep-pill')).toHaveLength(0)
    expect([...status.querySelectorAll('.hi-count')].map(e => e.getAttribute('data-icon'))).toEqual(['working', 'idle'])
    expect([...status.querySelectorAll('.hi-num')].map(e => e.textContent)).toEqual(['1', '2'])
    expect(status.className).toContain('sidebar-row-status')
  })
})
