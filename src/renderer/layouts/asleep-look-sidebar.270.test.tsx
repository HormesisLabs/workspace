/** 270: asleep agents in the sidebar tree, Recent and the Home dock header wear the moon; a click on the row (or the
 *  dock's moon) wakes them. Archived shells keep the archive box and are not woken by opening. Map: views/asleep-look.270.test.tsx. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarTabRow } from './WorkspaceLayout'
import { HomeDockHeader } from './HomeDockHeader'
import { RecentAgents, type RecentAgentRow } from '../components/sidebar/RecentAgents'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { useHome } from '../lib/open-home'
import { DOT_SLOT } from './sidebarSlots'
import type { LeafNode, SplitNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

const HINT = 'Asleep: its conversation is saved. Click to wake.'
const archived = { at: Date.now() - 2 * 3600_000, reason: 'idle' as const }
const leaf = (id: string, over: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode)
const split = (a: SplitNode, b: SplitNode): SplitNode => ({ kind: 'branch', id: `b-${a.id}-${b.id}`, direction: 'right', a, b } as SplitNode)
const tab = (id: string, tree: SplitNode, over: Partial<TerminalTab> = {}): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title: id, tree, activePaneId: 'p1', ...over })
const words = (el: Element) => [el.textContent ?? '', ...[el, ...el.querySelectorAll('*')].flatMap(e => [e.getAttribute('title') ?? '', e.getAttribute('aria-label') ?? ''])].join('\n')

let unarchivePane: ReturnType<typeof vi.fn>
let paneRows: Array<Record<string, unknown>> = []
beforeEach(() => {
  paneRows = []
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  useHome.setState({ open: false, terminal: undefined })
  unarchivePane = vi.fn(async () => ({ ok: true }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => paneRows),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {}, unarchivePane, renamePane: vi.fn() },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})
afterEach(() => cleanup())

describe('sidebar tree rows (270)', () => {
  it('an asleep agent row wears the moon in the dot slot, says it is asleep, and never "no process"', () => {
    const { container } = render(<SidebarTabRow tab={tab('scraper', leaf('p1', { archived }))} active={false} onClick={() => {}} />)
    const row = container.querySelector('button')!
    const glyph = row.querySelector('[data-state="asleep"]')!
    expect(glyph).toBeTruthy()
    expect(glyph.querySelector('[data-icon="asleep"]')).toBeTruthy()
    expect(glyph.getAttribute('aria-label')).toBe('asleep')
    expect(glyph.className).toContain(DOT_SLOT)
    expect(row.querySelector('[data-icon="archived"], .sidebar-archive-glyph')).toBeNull()
    expect(row.title).toMatch(/asleep 2h ago · idle/)
    expect(row.title).toMatch(/Its conversation is saved\. Click to wake\./)
    expect(row.hasAttribute('data-asleep')).toBe(true)
    expect(words(row)).not.toMatch(/no process/i)
  })

  it('a click on the asleep row opens it AND wakes its agent; a live row and an archived shell are not woken', () => {
    const onClick = vi.fn()
    render(<SidebarTabRow tab={tab('scraper', split(leaf('p1', { archived }), leaf('sh', { paneKind: 'shell', archived })))} active={false} onClick={onClick} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(unarchivePane).toHaveBeenCalledTimes(1) // the agent; its helper shell resumes when shown
    expect(unarchivePane).toHaveBeenCalledWith('scraper', 'p1')
    cleanup(); unarchivePane.mockClear()
    render(<SidebarTabRow tab={tab('live', leaf('p2'))} active={false} onClick={onClick} />)
    fireEvent.click(screen.getByRole('button'))
    expect(unarchivePane).not.toHaveBeenCalled()
    cleanup()
    const { container } = render(<SidebarTabRow tab={tab('shell', leaf('p3', { paneKind: 'shell', archived }))} active={false} onClick={onClick} />)
    expect(container.querySelector('[data-state="asleep"]')).toBeNull()
    expect(container.querySelector('[data-archived-glyph]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(unarchivePane).not.toHaveBeenCalled()
  })
})

describe('r2: suspended panes are asleep in the sidebar too', () => {
  const row = (sessionId: string, state: string, availability?: string) => ({ sessionId, tabId: 'x', paneId: 'x', projectId: 'd1', projectName: 'P', title: 'agent', state, ...(availability ? { availability } : {}) })
  it('a tab whose live agent is suspended (whatever it last reported) wears the moon; a click opens it and unarchives nothing', async () => {
    paneRows = [row('s-p1', 'blocked', 'suspended')]
    const onClick = vi.fn()
    const { container } = render(<SidebarTabRow tab={tab('sus', leaf('p1'))} active={false} onClick={onClick} />)
    const btn = container.querySelector('button')!
    await waitFor(() => expect(btn.querySelector('[data-state="asleep"] [data-icon="asleep"]')).toBeTruthy())
    expect(btn.hasAttribute('data-asleep')).toBe(true)
    expect(btn.querySelector('[data-state="blocked"], [data-state="awaiting"]')).toBeNull()
    expect(btn.title).toMatch(/asleep\. Its conversation is saved\. Click to wake\./)
    fireEvent.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(unarchivePane).not.toHaveBeenCalled()
  })
  // the agent (VERDICT-r2 P2-2): a suspended sibling must not mask the running agent's state (tree row and Recent).
  it('Reviewer r2: a mixed row shows the running agent, not the suspended sibling', async () => {
    paneRows = [row('s-p1', 'unknown', 'suspended'), row('s-p2', 'idle')]
    const { container } = render(<SidebarTabRow tab={tab('mix', split(leaf('p1'), leaf('p2')))} active={false} onClick={() => {}} />)
    await waitFor(() => expect(container.querySelector('[data-state="idle"]')).not.toBeNull())
    expect(container.querySelector('[data-state="unknown"]')).toBeNull()
    expect(container.querySelector('[data-state="asleep"]')).toBeNull()
  })
  it('Reviewer r2 (Recent twin): a mixed Recent row shows the running agent, not the suspended sibling', async () => {
    paneRows = [row('s-p1', 'unknown', 'suspended'), row('s-p2', 'idle')]
    useTerminalStore.getState().hydrate({ tabs: { mix: tab('mix', split(leaf('p1'), leaf('p2'))) }, tabsByDomain: { d1: ['mix'] }, activeTabByDomain: {} })
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => [{ tabId: 'mix', domainId: 'd1', projectName: 'BirdBite', title: 'mix', lastInteractionAt: 1, sessionIds: ['s-p1', 's-p2'] }]) })
    const { container } = render(<RecentAgents domains={[{ id: 'd1', name: 'BirdBite' } as Domain]} onOpen={() => {}} />)
    await waitFor(() => expect(container.querySelector('[data-recent-row="mix"] [data-state="idle"]')).not.toBeNull())
    expect(container.querySelector('[data-recent-row="mix"] [data-state="unknown"]')).toBeNull()
  })
  it('Reviewer r2: sidebar hover and wheel do not wake or open', () => {
    const onClick = vi.fn()
    render(<SidebarTabRow tab={tab('quiet', leaf('p1', { archived }))} active={false} onClick={onClick} />)
    const btn = screen.getByRole('button')
    fireEvent.mouseEnter(btn); fireEvent.pointerOver(btn); fireEvent.wheel(btn, { deltaY: 30 }); fireEvent.scroll(btn)
    expect(onClick).not.toHaveBeenCalled(); expect(unarchivePane).not.toHaveBeenCalled()
  })
  it('a live, running agent keeps its live glyph', async () => {
    paneRows = [row('s-p1', 'working')]
    const { container } = render(<SidebarTabRow tab={tab('run', leaf('p1'))} active={false} onClick={() => {}} />)
    await waitFor(() => expect(container.querySelector('[data-state="working"]')).toBeTruthy())
    expect(container.querySelector('[data-state="asleep"]')).toBeNull()
  })
  it('a suspended Recent row wears the moon', async () => {
    paneRows = [row('s-p1', 'working', 'suspended')]
    useTerminalStore.getState().hydrate({ tabs: { sus: tab('sus', leaf('p1')) }, tabsByDomain: { d1: ['sus'] }, activeTabByDomain: {} })
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => [{ tabId: 'sus', domainId: 'd1', projectName: 'BirdBite', title: 'sus', lastInteractionAt: 1, sessionIds: ['s-p1'] }]) })
    const { container } = render(<RecentAgents domains={[{ id: 'd1', name: 'BirdBite' } as Domain]} onOpen={() => {}} />)
    await waitFor(() => expect(container.querySelector('[data-recent-row="sus"] [data-state="asleep"]')).toBeTruthy())
  })
  it('a suspended docked agent shows the moon as a mark (showing it in the dock starts it)', async () => {
    paneRows = [row('s-solo-p', 'working', 'suspended')]
    useTerminalStore.getState().hydrate({ tabs: { solo: tab('solo', leaf('solo-p', { userTitle: 'Scraper' }), { title: 'Scraper' }) }, tabsByDomain: { d1: ['solo'] }, activeTabByDomain: { d1: 'solo' } })
    render(<SidebarTabRow tab={tab('x', leaf('zz'))} active={false} onClick={() => {}} />) // starts the pane-row poll
    render(<HomeDockHeader terminal={{ tabId: 'solo', paneId: 'solo-p', title: 'Scraper' }} />)
    const moon = await screen.findByRole('img', { name: /Scraper is asleep/ })
    expect(moon.querySelector('[data-icon="asleep"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /is asleep/ })).toBeNull()
  })
})

describe('Recent rows (270)', () => {
  it('an asleep Recent row wears the moon, and the click that opens it wakes it', async () => {
    const t = tab('scraper', leaf('p1', { archived }))
    useTerminalStore.getState().hydrate({ tabs: { scraper: t }, tabsByDomain: { d1: ['scraper'] }, activeTabByDomain: {} })
    const rows: RecentAgentRow[] = [{ tabId: 'scraper', domainId: 'd1', projectName: 'BirdBite', title: 'scraper', lastInteractionAt: 1, sessionIds: ['s-p1'] }]
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => rows) })
    const onOpen = vi.fn()
    const { container } = render(<RecentAgents domains={[{ id: 'd1', name: 'BirdBite' } as Domain]} onOpen={onOpen} />)
    const row = await waitFor(() => { const el = container.querySelector('[data-recent-row="scraper"]'); if (!el) throw new Error('row not rendered'); return el as HTMLElement })
    expect(row.querySelector('[data-state="asleep"] [data-icon="asleep"]')).toBeTruthy()
    expect(words(row)).not.toMatch(/no process/i)
    fireEvent.click(row)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(unarchivePane).toHaveBeenCalledWith('scraper', 'p1')
  })
})

describe('Home dock header (270)', () => {
  const hydrate = (tree: SplitNode) => useTerminalStore.getState().hydrate({ tabs: { solo: tab('solo', tree, { title: 'Scraper' }) }, tabsByDomain: { d1: ['solo'] }, activeTabByDomain: { d1: 'solo' } })
  it('an asleep docked agent shows the moon beside its name; a click on it wakes it', async () => {
    hydrate(leaf('solo-p', { archived, userTitle: 'Scraper' }))
    render(<HomeDockHeader terminal={{ tabId: 'solo', paneId: 'solo-p', title: 'Scraper' }} />)
    const moon = screen.getByRole('button', { name: /is asleep: its conversation is saved\. Click to wake\./ })
    expect(moon.getAttribute('title')).toBe(HINT)
    expect(moon.querySelector('[data-icon="asleep"]')).toBeTruthy()
    await act(async () => { fireEvent.click(moon) })
    expect(unarchivePane).toHaveBeenCalledWith('solo', 'solo-p')
  })
  it('a live docked agent has no moon', () => {
    hydrate(leaf('solo-p', { userTitle: 'Scraper' }))
    render(<HomeDockHeader terminal={{ tabId: 'solo', paneId: 'solo-p', title: 'Scraper' }} />)
    expect(document.querySelector('[data-icon="asleep"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /asleep/i })).toBeNull()
  })
})
