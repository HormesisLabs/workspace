import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'

// 317 r2: a selected card's actions open from its "···" pill (an overlay; selecting never adds a row). Idempotent.
const openActions = () => { const b = screen.queryAllByRole('button', { name: /^Actions for / }).find(x => x.getAttribute('aria-expanded') !== 'true'); if (b) fireEvent.click(b) }
const original = window.workspace
afterEach(() => { Object.assign(window, { workspace: original }) })
it('changes the inspected receipt when the selected interaction is filtered out', async () => {
  const source = { sessionId: 's1', projectId: 'a', title: 'Lead' }
  const base = { updatedAt: 10, kind: 'message', status: 'delivered', truncated: false, source }
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([
      { ...base, id: 'local', at: 20, target: { sessionId: 's2', projectId: 'a', title: 'Local worker' }, text: 'Local-only request' },
      { ...base, id: 'cross', at: 10, target: { sessionId: 's3', projectId: 'b', title: 'Other project' }, text: 'Cross-project request' },
    ]),
    agentPanes: vi.fn().mockResolvedValue([]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
  } })
  const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Message log' }))
  await screen.findByText('Lead → Local worker')
  expect(screen.getByText('Local-only request')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Cross-project only' }))
  expect(screen.queryByText('Local-only request')).toBeNull()
  expect(screen.getByText('Cross-project request')).toBeInTheDocument()
  view.unmount()
})

it('shows independent projects and recorded handoffs without navigating on refresh', async () => {
  const activate = vi.fn()
  Object.assign(window, { workspace: {
    ...original,
    agentInteractions: vi.fn().mockResolvedValue([{ id: 'm1', at: 10, updatedAt: 10, kind: 'review', status: 'delivered', text: 'Verify the queue fix', truncated: false,
      source: { sessionId: 's1', paneId: 'p1', projectId: 'a', title: 'Workspace lead' }, target: { sessionId: 's2', paneId: 'p2', projectId: 'b', title: 'BirdBite lead' } }]),
    agentPanes: vi.fn().mockResolvedValue([{ sessionId: 's2', paneId: 'p2', tabId: 't2', projectId: 'b', projectName: 'BirdBite', title: 'BirdBite lead', state: 'awaiting' }]),
    graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    tabs: { setActivePane: activate },
  } })
  const view = render(<AgentInteractions tabId="home" paneId="home-pane" visible state={{}} />)
  // A historical assignment does not prove who owes the current answer. 416: nor does the awaiting state: with no
  // Needs-you row the card waits quietly, never "Needs you" (the toolbar's 0 need you says the same).
  expect(await screen.findByRole('button', { name: /^BirdBite lead · Waiting/ })).toBeInTheDocument()
  expect(screen.getByText(/need you/).closest('span')).toHaveTextContent('0 need you')
  expect(activate).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: 'Message log' }))
  expect(screen.getByLabelText('Cross-project interaction map')).toBeInTheDocument()
  expect(screen.getByText('No linked reply')).toBeInTheDocument()
  expect(screen.getByText('Verify the queue fix')).toBeInTheDocument()
  expect(activate).not.toHaveBeenCalled()
  view.unmount()
})

// Hidden idle was removed (orchestrator, hr-runs): every non-archived agent is a map member; hr-lod compresses low-relevance
// members in place. Search highlights, never changes membership. 266 rule C (PM 30 Sep): an idle agent nobody touched and
// with no output in the fold window folds into its group's chip (AgentInteractions.chip.266.test.tsx); these were active.
it('keeps a large idle fleet on the map as members and searches by project without changing membership', async () => {
  const agents = Array.from({ length: 98 }, (_, n) => ({ sessionId: `s${n}`, paneId: `p${n}`, title: `Worker ${n}`, projectId: n ? 'b' : 'a', projectName: n ? 'Other' : 'BirdBite', state: n === 0 ? 'working' : 'idle', lastOutputAt: Date.now() - 60_000 }))
  Object.assign(window, { workspace: { ...original, agentInteractions: vi.fn().mockResolvedValue([]), agentPanes: vi.fn().mockResolvedValue(agents), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) } } })
  const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  expect(await screen.findByRole('button',{name:'Worker 0 · Working'})).toBeInTheDocument()
  expect(await screen.findByRole('button',{name:'Worker 97 · Idle'})).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /other agents/ })).toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: 'Search Home' }), { target: { value: 'BirdBite' } })
  expect(screen.getByRole('button',{name:'Worker 97 · Idle'})).toBeInTheDocument()
  expect(screen.getByRole('button',{name:'Worker 0 · Working'})).toBeInTheDocument()
  view.unmount()
})

it('reveals recorded evidence and terminal action on demand without navigating', async () => {
  const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
  const activate = vi.fn()
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([{ id: 'handoff', at: 10, updatedAt: 10, kind: 'review', status: 'delivered', truncated: false, source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 'worker', paneId: 'worker', title: 'Review queue' }, text: 'Check retry ownership against the incident evidence.' }]),
    agentPanes: vi.fn().mockResolvedValue([{ sessionId: 'worker', paneId: 'worker', title: 'Review queue', projectName: 'BirdBite', state: 'working' }]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) }, tabs: { setActivePane: activate },
  } })
  const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: 'Review queue · Working' })
  // The unanswered review stays discoverable as an open request: a count chip in the toolbar row that opens a drawer (223);
  // nothing is rendered below the map any more.
  expect(document.querySelector('.home-open-requests')).toBeNull()
  expect(screen.queryByRole('button', { name: /past runs ·/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '1 open' }))
  expect(screen.getByRole('dialog', { name: 'Open requests' })).toHaveTextContent('Requesting review · Delivered')
  fireEvent.click(screen.getByRole('button', { name: 'Close Open requests' }))
  expect(screen.queryByRole('dialog', { name: 'Open requests' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open terminal' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review queue · Working' }))
  expect((openActions(), screen.getByRole('button', { name: 'View messages' }))).toBeInTheDocument()
  // §17 / 317 r2: Open terminal is in the same "···" panel as the primary actions (one overlay, no second line).
  expect(screen.getByRole('button', { name: 'Open terminal' })).toBeInTheDocument()
  expect(screen.queryByText('Check retry ownership against the incident evidence.')).toBeNull()
  fireEvent.click((openActions(), screen.getByRole('button', { name: 'View messages' })))
  expect(slot.querySelector('[aria-label="Selected messages"]')).toHaveTextContent('Check retry ownership against the incident evidence.')
  slot.remove();useHomeDetailSlot.setState({element:null})
  expect(screen.getByLabelText('Workspace activity map')).toBeInTheDocument()
  expect(activate).not.toHaveBeenCalled()
  view.unmount()
})

it('selects an existing terminal for Home and can reopen the same preview without navigation', async () => {
  const { useHome } = await import('../lib/open-home')
  useHome.setState({ open: true, terminal: undefined })
  const activate = vi.fn()
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]),
    agentPanes: vi.fn().mockResolvedValue([{ sessionId: 'session-distinct', paneId: 'pane-distinct', tabId: 'tab-distinct', projectId: 'b', title: 'Dock worker', state: 'working' }]),
    graph: { status: vi.fn().mockResolvedValue({ runs: [] }) }, tabs: { setActivePane: activate },
  } })
  const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  const worker = await screen.findByRole('button', { name: 'Dock worker · Working' })
  fireEvent.click(worker)
  expect(useHome.getState().terminal).toEqual({ tabId: 'tab-distinct', paneId: 'pane-distinct', title: 'Dock worker' })
  useHome.getState().inspect(undefined)
  fireEvent.click(worker)
  expect(useHome.getState().terminal?.paneId).toBe('pane-distinct')
  expect(useHome.getState().open).toBe(true)
  expect(activate).not.toHaveBeenCalled()
  view.unmount()
  // Leaving Home keeps the dock's place (dock fix); only an explicit close clears it.
  expect(useHome.getState().terminal?.paneId).toBe('pane-distinct')
})

// Direct-map tests supply the same host slot as the real terminal dock.
beforeEach(() => { const element = document.createElement('div'); element.dataset.testDockSlot = 'true'; document.body.appendChild(element); useHomeDetailSlot.setState({ element }) })
afterEach(() => { useHomeDetailSlot.setState({ element: null }); document.querySelectorAll('[data-test-dock-slot]').forEach(n => n.remove()) })

it('reports archived panes beside the live totals, never inside them', async () => {
  // Main's pane list holds LIVE panes only; the 4 archived ones arrive through
  // the archive counts and must not appear as working agents.
  const { __resetArchiveCounts } = await import('../stores/archiveCounts')
  __resetArchiveCounts()
  const agents = [{ sessionId: 's1', paneId: 'p1', tabId: 't1', title: 'Live worker', projectId: 'a', projectName: 'BirdBite', state: 'working' }]
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]), agentPanes: vi.fn().mockResolvedValue(agents), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    archive: { counts: vi.fn().mockResolvedValue({ total: 4, byProject: { a: 4 }, pty: { used: 5, max: 511, level: 'ok' } }) },
  } })
  const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  const archivedTotal = await screen.findByText(/archived/, { selector: '[data-archived-total]' })
  expect(archivedTotal).toHaveTextContent('4 archived')
  expect(screen.getByText(/working/, { selector: '.home-totals > span' })).toHaveTextContent('1 working')
  expect(screen.getByText(/agents/, { selector: '.home-checked' })).toHaveTextContent(/^1 agents/)
  view.unmount()
})
