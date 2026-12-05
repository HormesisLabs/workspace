import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { BUILTIN_VIEWERS, type Surface } from '../../../shared/surfaces'
import { SurfacesPopOut } from './SurfacesPopOut'

/** Lane 374: the pop-out's count means "now", and it opens what is current — not a pin from days ago. */

const surface = (id: string, updatedAt: string, over: Partial<Surface> = {}): Surface => ({
  id, viewer: 'document', kind: 'document', title: id, key: id, version: 1, supersedes: null, supersededBy: null, primary: false, live: false,
  content: { data: { markdown: `# ${id} body` } }, history: [],
  provenance: { paneId: 'pm', sessionId: null, tabId: 't', agentName: 'PM Roboshop Claude', provider: 'claude', group: null, projectId: 'r', projectName: 'R', runId: null, nodeId: null, cwd: '/w', git: null },
  createdAt: updatedAt, updatedAt, seenAt: 't', ...over,
})

beforeEach(() => {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    surfaces: { seen: vi.fn(async () => ({})), pin: vi.fn(async () => ({})) },
    tabs: { createViewPane: vi.fn(async () => ({ id: 'x' })) },
  }
})

it('counts current / earlier / older, opens the newest current (not the stale pin), and folds Earlier', () => {
  const list = [
    surface('Old pinned batch', '2026-10-01T08:00:00.000Z', { primary: true }),
    surface('Batch v1', '2026-10-08T05:00:00.000Z', { supersededBy: 'Batch v2' }),
    surface('Batch v2', '2026-10-08T06:00:00.000Z'),
  ]
  render(<SurfacesPopOut surfaces={list} viewers={BUILTIN_VIEWERS} agentName="PM Roboshop Claude" now={Date.parse('2026-10-08T07:00:00.000Z')} onClose={() => {}} />)
  expect(screen.getByText('1 current · 1 earlier · 1 older version')).toBeInTheDocument()
  expect(screen.getByText('Batch v2 body')).toBeInTheDocument()
  const rows = () => screen.getAllByRole('button').filter(b => b.className === 'surfaces-row').map(b => b.querySelector('strong')!.textContent)
  expect(rows()).toEqual(['Batch v2'])
  const toggle = screen.getByRole('button', { name: /Earlier \(1\)/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(toggle)
  expect(rows()).toEqual(['Batch v2', 'Old pinned batch'])
  fireEvent.click(screen.getAllByRole('button').find(b => b.textContent?.includes('Old pinned batch'))!)
  expect(screen.getByText('Old pinned batch body')).toBeInTheDocument()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(rows()).toEqual(['Batch v2'])
  expect(screen.getByText('Old pinned batch body')).toBeInTheDocument()
  fireEvent.click(toggle)
  expect(rows()).toEqual(['Batch v2', 'Old pinned batch'])
})

it('Open in pane from Home: the agent is inspected and its dock is revealed with the surface (base: only closed the pop-out)', async () => {
  const { useTerminalStore } = await import('../../stores/terminalStore')
  const { useHome } = await import('../../lib/open-home')
  const { act } = await import('@testing-library/react')
  useTerminalStore.setState({ tabs: { t: { id: 't', domainId: 'r', cwd: '/w', title: 'PM', tree: { id: 'pm', kind: 'leaf', sessionId: 'pm', paneKind: 'claude' }, activePaneId: 'pm' } } as never })
  useHome.setState({ open: true, terminal: undefined })
  const reveals: unknown[] = []
  const onReveal = (e: Event) => reveals.push((e as CustomEvent).detail)
  window.addEventListener('workspace-preview-reveal', onReveal)
  const onClose = vi.fn()
  try {
    render(<SurfacesPopOut surfaces={[surface('Batch v2', '2026-10-08T06:00:00.000Z')]} viewers={BUILTIN_VIEWERS} agentName="PM Roboshop Claude" now={Date.parse('2026-10-08T07:00:00.000Z')} onClose={onClose} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in pane' })) })
    expect(window.workspace.tabs.createViewPane).toHaveBeenCalledWith(expect.objectContaining({ region: 'right', ownerTabId: 't', initialState: { surfaceId: 'Batch v2' } }))
    expect(useHome.getState().terminal).toEqual({ tabId: 't', paneId: 'pm', title: 'PM' })
    expect(reveals).toEqual([expect.objectContaining({ ownerTabId: 't', follow: true })])
    expect(onClose).toHaveBeenCalled()
  } finally {
    window.removeEventListener('workspace-preview-reveal', onReveal)
  }
})

const rowTitles = () => screen.getAllByRole('button').filter(b => b.className === 'surfaces-row').map(b => b.querySelector('strong')!.textContent)
const selectedRow = () => screen.getAllByRole('button').find(b => b.className === 'surfaces-row' && b.getAttribute('data-selected') === 'true')?.querySelector('strong')?.textContent

it.each([['keyed', 'batch'], ['keyless', null]])('r2: a row the human clicked follows a %s republish to the newest, and what it replaced stays in History', (_n, key) => {
  const props = { viewers: BUILTIN_VIEWERS, agentName: 'PM', now: Date.parse('2026-10-08T07:00:00.000Z'), onClose: () => {} }
  const other = surface('Notes', '2026-10-08T06:30:00.000Z')
  const r1 = surface('Round 1', '2026-10-08T05:00:00.000Z', { key })
  const view = render(<SurfacesPopOut {...props} surfaces={[other, r1]} />)
  fireEvent.click(screen.getAllByRole('button').find(b => b.className === 'surfaces-row' && b.textContent?.includes('Round 1'))!)
  expect(screen.getByText('Round 1 body')).toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'History' })).toBeNull()

  const r2 = surface('Round 2', '2026-10-08T06:40:00.000Z', { key, version: 2, supersedes: 'Round 1' })
  view.rerender(<SurfacesPopOut {...props} surfaces={[r2, other, { ...r1, supersededBy: 'Round 2' }]} />)
  expect(screen.getByText('2 current · 1 older version')).toBeInTheDocument()
  expect(screen.getByText('Round 2 body')).toBeInTheDocument()
  expect(screen.queryByText('Round 1 body')).toBeNull()
  expect(selectedRow()).toBe('Round 2')
  expect(rowTitles()).toEqual(['Round 2', 'Notes'])

  // The counted older version has a usable control, and browsing it is explicit.
  const history = screen.getByRole('group', { name: 'History' })
  expect(history.textContent).toContain('v2')
  fireEvent.click(screen.getByTitle('Older'))
  expect(screen.getByText('Round 1 body')).toBeInTheDocument()
  expect(history.textContent).toContain('v1 (older)')
  expect(selectedRow()).toBe('Round 2')

  // A third round while browsing history: back to the newest.
  const r3 = surface('Round 3', '2026-10-08T06:50:00.000Z', { key, version: 3, supersedes: 'Round 2' })
  view.rerender(<SurfacesPopOut {...props} surfaces={[r3, other, { ...r2, supersededBy: 'Round 3' }, { ...r1, supersededBy: 'Round 2' }]} />)
  expect(screen.getByText('2 current · 2 older versions')).toBeInTheDocument()
  expect(screen.getByText('Round 3 body')).toBeInTheDocument()
  expect(selectedRow()).toBe('Round 3')
  fireEvent.click(screen.getByTitle('Older'))
  fireEvent.click(screen.getByTitle('Older'))
  expect(screen.getByText('Round 1 body')).toBeInTheDocument()
})

it('r2: Open in pane after a republish opens the newest, and from History the version on display', async () => {
  const { useTerminalStore } = await import('../../stores/terminalStore')
  const { useHome } = await import('../../lib/open-home')
  const { act } = await import('@testing-library/react')
  useTerminalStore.setState({ tabs: { t: { id: 't', domainId: 'r', cwd: '/w', title: 'PM', tree: { id: 'pm', kind: 'leaf', sessionId: 'pm', paneKind: 'claude' }, activePaneId: 'pm' } } as never })
  useHome.setState({ open: true, terminal: undefined })
  const props = { viewers: BUILTIN_VIEWERS, agentName: 'PM', now: Date.parse('2026-10-08T07:00:00.000Z'), onClose: () => {} }
  const r1 = surface('Round 1', '2026-10-08T05:00:00.000Z', { key: null })
  const view = render(<SurfacesPopOut {...props} surfaces={[r1]} />)
  fireEvent.click(screen.getAllByRole('button').find(b => b.className === 'surfaces-row')!)
  view.rerender(<SurfacesPopOut {...props} surfaces={[surface('Round 2', '2026-10-08T06:40:00.000Z', { key: null, version: 2, supersedes: 'Round 1' }), { ...r1, supersededBy: 'Round 2' }]} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in pane' })) })
  expect(window.workspace.tabs.createViewPane).toHaveBeenLastCalledWith(expect.objectContaining({ initialState: { surfaceId: 'Round 2' } }))
  fireEvent.click(screen.getByTitle('Older'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in pane' })) })
  expect(window.workspace.tabs.createViewPane).toHaveBeenLastCalledWith(expect.objectContaining({ initialState: { surfaceId: 'Round 1' } }))
})

it('r2: a pane created late does not pull Home back from the agent the human selected meanwhile', async () => {
  const { useTerminalStore } = await import('../../stores/terminalStore')
  const { useHome } = await import('../../lib/open-home')
  const { act } = await import('@testing-library/react')
  useTerminalStore.setState({ tabs: { t: { id: 't', domainId: 'r', cwd: '/w', title: 'PM', tree: { id: 'pm', kind: 'leaf', sessionId: 'pm', paneKind: 'claude' }, activePaneId: 'pm' } } as never })
  useHome.setState({ open: true, terminal: undefined })
  let finish!: (x: { id: string }) => void
  window.workspace.tabs.createViewPane = vi.fn(() => new Promise((resolve) => { finish = resolve })) as never
  const reveals: unknown[] = []
  const onReveal = (e: Event) => reveals.push((e as CustomEvent).detail)
  window.addEventListener('workspace-preview-reveal', onReveal)
  try {
    render(<SurfacesPopOut surfaces={[surface('Batch v2', '2026-10-08T06:00:00.000Z')]} viewers={BUILTIN_VIEWERS} agentName="PM" now={Date.parse('2026-10-08T07:00:00.000Z')} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in pane' }))
    act(() => useHome.getState().inspect({ tabId: 'other', paneId: 'other-agent', title: 'Human picked this' }, true))
    await act(async () => finish({ id: 'x' }))
    expect(useHome.getState().terminal?.paneId).toBe('other-agent')
    expect(reveals).toEqual([])
  } finally {
    window.removeEventListener('workspace-preview-reveal', onReveal)
  }
})

// 461: persisted decisions disappear on first render, with no new publish needed.
it('461: loaded decided permission/judge cards do not appear in Earlier', () => {
  const list = [surface('Current brief', '2026-10-08T06:00:00.000Z'), surface('Old document', '2026-10-01T08:00:00.000Z'),
    ...['approved', 'rejected', 'answered', 'withdrawn', 'expired', 'superseded'].map(state =>
      surface(`Allow agent ${state}`, '2026-10-01T08:00:00.000Z', { viewer: 'judge', content: { data: { state } } })),
  ]
  render(<SurfacesPopOut surfaces={list} viewers={BUILTIN_VIEWERS} agentName="PM" now={Date.parse('2026-10-08T07:00:00.000Z')} onClose={() => {}} />)
  expect(screen.getByText('1 current · 1 earlier')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /Earlier \(1\)/ }))
  expect(rowTitles()).toEqual(['Current brief', 'Old document'])
})

it('461: an initially selected Earlier document can collapse and stays collapsed on refresh', () => {
  const list = [surface('Current', '2026-10-08T06:00:00.000Z'), surface('Earlier document', '2026-10-01T08:00:00.000Z')]
  const props = { viewers: BUILTIN_VIEWERS, agentName: 'PM', initialId: 'Earlier document', now: 0, onClose: () => {} }
  const view = render(<SurfacesPopOut {...props} surfaces={list} />)
  const toggle = screen.getByRole('button', { name: /Earlier \(1\)/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(toggle)
  view.rerender(<SurfacesPopOut {...props} surfaces={[...list]} />)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(rowTitles()).toEqual(['Current'])
  expect(screen.getByText('Earlier document body')).toBeInTheDocument()
})
