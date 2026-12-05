import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ComponentStage, stageComponent, useComponentStage } from './ComponentStage'
import { stagePane, stagePartner } from './component-stage-model'
import { registerView, type ViewPaneProps } from '../../views/registry'
import { inspectHomeNotification } from '../../lib/home-notification-navigation'
import { useHome } from '../../lib/open-home'
import { notificationCenter, type WorkspaceNotification } from '../../stores/notificationCenter'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { HomeWorkRail, readWorkRail } from '../../views/HomeWorkRail'
import { workRows, type WorkPrompt } from '../../views/home-work-model'
import { humanActions } from '../../views/home/human-actions'
import { componentForHumanNotice } from '../../../shared/component-for-human'

/**
 * 222b · the founder wants to stay in the map. A "Look at: <name>" item (222) opened the component's TAB and left
 * Home. Now it opens on the map's open-large surface, with the gallery the agent opened for the same review beside
 * it: the 26 Sep case is the BirdBite "v41 UI approval" component (tab 1bd8787e, beside the integrator agent) and its
 * "v41 UI rows (prod | release)" Gallery, which sat in a global tab of its own. Esc goes back to the map.
 */

const COMPONENT = 'cmp-pane'
const GALLERY = 'gal-pane'
const AGENT = 'agent-pane'
const integrator: TerminalTab = {
  id: 'integ-tab', domainId: 'birdbite', cwd: '/w', title: '◐ v41 release integration', activePaneId: COMPONENT,
  tree: { kind: 'branch', id: 'split', direction: 'right',
    a: { kind: 'leaf', id: AGENT, sessionId: 'agent-live', paneKind: 'claude' },
    b: { kind: 'leaf', id: COMPONENT, sessionId: '', paneKind: 'view', viewKind: 'dynamic', viewState: { name: 'v41 UI approval', spec: {} } } },
} as TerminalTab
const galleryTab: TerminalTab = {
  id: 'gal-tab', domainId: null, cwd: '/', title: 'v41 UI rows (prod | release)', activePaneId: GALLERY,
  tree: { kind: 'leaf', id: GALLERY, sessionId: '', paneKind: 'view', viewKind: 'gallery', viewState: { dir: '/w/fe/rows', index: 2 } },
} as TerminalTab
const otherGallery: TerminalTab = {
  id: 'other-tab', domainId: 'birdbite', cwd: '/', title: 'Screenshots', activePaneId: 'other-gal',
  tree: { kind: 'leaf', id: 'other-gal', sessionId: '', paneKind: 'view', viewKind: 'gallery', viewState: { dir: '/w/shots' } },
} as TerminalTab

const lookAt = (): WorkspaceNotification => {
  const n = componentForHumanNotice({ name: 'v41 UI approval', domainId: 'birdbite', tabId: integrator.id, paneId: COMPONENT, agent: { name: 'Jules D.', paneId: AGENT, sessionId: 'agent-live' } })
  return { id: 'look-1', createdAt: 900, pending: true, severity: n.severity, title: n.title, detail: n.detail, source: n.source, agentNotice: n.agentNotice,
    intendedResponder: { kind: 'human', reason: n.detail } } as unknown as WorkspaceNotification
}

// Stand-ins for the registered views: the stage must mount the pane's own view with the pane's own state.
beforeAll(() => {
  registerView({ kind: 'dynamic', displayName: 'Component', initialState: () => ({}), component: ({ paneId, state }: ViewPaneProps) => <div data-testid={`view-${paneId}`}>component {String(state?.name)}<button>Approve</button></div> })
  registerView({ kind: 'gallery', displayName: 'Gallery', initialState: () => ({}), component: ({ paneId, state, visible }: ViewPaneProps) => <div data-testid={`view-${paneId}`} data-visible={visible}>gallery {String(state?.dir)} #{String(state?.index)}<div tabIndex={-1} data-testid={`body-${paneId}`} /></div> })
})
let map: SVGSVGElement
beforeEach(() => {
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  useTerminalStore.setState({ tabs: { [integrator.id]: integrator, [galleryTab.id]: galleryTab, [otherGallery.id]: otherGallery } })
  useComponentStage.setState({ staged: null })
  notificationCenter.reset()
  map = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); map.setAttribute('aria-label', 'Workspace activity map'); map.setAttribute('tabindex', '-1'); document.body.appendChild(map)
})
afterEach(() => { cleanup(); map.remove(); localStorage.clear(); delete (window as unknown as { workspace?: unknown }).workspace })
const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())) })

describe('pairing (component-stage-model)', () => {
  const tabs = () => useTerminalStore.getState().tabs
  it('the v41 case: the gallery in another (global) tab pairs by its first two words', () => {
    expect(stagePartner(tabs(), stagePane(tabs(), COMPONENT)!)?.paneId).toBe(GALLERY)
  })
  it('a gallery in the component\'s own tab wins over a name match', () => {
    const own = { ...integrator, tree: { kind: 'branch', id: 's', direction: 'right', a: (integrator.tree as { b: unknown }).b, b: { kind: 'leaf', id: 'own-gal', sessionId: '', paneKind: 'view', viewKind: 'gallery', viewState: {} } } } as unknown as TerminalTab
    useTerminalStore.setState({ tabs: { ...tabs(), [integrator.id]: own } })
    expect(stagePartner(tabs(), stagePane(tabs(), COMPONENT)!)?.paneId).toBe('own-gal')
  })
  it('no shared name → no partner; a gallery on the stage stands alone; an agent terminal is not stageable', () => {
    const renamed = { ...galleryTab, title: 'Screens', tree: { ...galleryTab.tree } } as TerminalTab
    useTerminalStore.setState({ tabs: { ...tabs(), [galleryTab.id]: renamed } })
    expect(stagePartner(tabs(), stagePane(tabs(), COMPONENT)!)).toBeNull()
    expect(stagePartner(tabs(), stagePane(tabs(), GALLERY)!)).toBeNull()
    expect(stagePane(tabs(), AGENT)).toBeNull()
  })
})

describe('the Look-at toast / bell click on Home', () => {
  it('opens the component on the map: Home stays, no dock, no tab navigation', () => {
    expect(inspectHomeNotification({ origin: 'notification', tabId: integrator.id, paneId: COMPONENT })).toBe(true)
    expect(useHome.getState().open).toBe(true)
    expect(useHome.getState().terminal).toBeUndefined()
    expect(useComponentStage.getState().staged).toEqual({ paneId: COMPONENT })
  })
  it('outside Home it keeps today\'s path to the tab', () => {
    useHome.getState().hide()
    expect(inspectHomeNotification({ origin: 'notification', tabId: integrator.id, paneId: COMPONENT })).toBe(false)
    expect(useComponentStage.getState().staged).toBeNull()
  })
})

describe('the stage', () => {
  it('large, over the map: the gallery beside the component, both the panes\' own views and state', async () => {
    render(<ComponentStage />)
    act(() => { stageComponent({ paneId: COMPONENT }) })
    const dialog = screen.getByRole('dialog', { name: 'Look at: v41 UI approval' })
    expect(dialog).toHaveAttribute('data-size', 'large')
    expect(dialog).toHaveAttribute('data-paired')
    expect(screen.getByTestId(`view-${COMPONENT}`)).toHaveTextContent('component v41 UI approval')
    expect(screen.getByTestId(`view-${GALLERY}`)).toHaveTextContent('gallery /w/fe/rows #2')
    expect(screen.getByTestId(`view-${GALLERY}`)).toHaveAttribute('data-visible', 'true') // its ← → and poll run
    // Gallery first (the wide column), the component's buttons in the side column.
    const body = dialog.querySelector('.component-stage-body')!
    expect([...body.children].map(c => c.className)).toEqual(['component-stage-partner', 'component-stage-main'])
    await settle()
    expect(document.activeElement).toBe(screen.getByTestId(`body-${GALLERY}`)) // ← → at once
  })
  it('live: a re-render of the component (its viewState) shows on the stage', () => {
    render(<ComponentStage />)
    act(() => { stageComponent({ paneId: COMPONENT }) })
    const tree = integrator.tree as unknown as { a: object; b: object }
    const next = { ...integrator, tree: { ...tree, b: { ...tree.b, viewState: { name: 'v41 UI approval (v2)', spec: {} } } } } as unknown as TerminalTab
    act(() => { useTerminalStore.setState({ tabs: { ...useTerminalStore.getState().tabs, [integrator.id]: next } }) })
    expect(screen.getByTestId(`view-${COMPONENT}`)).toHaveTextContent('component v41 UI approval (v2)')
  })
  it('Beside: the founder can pick another gallery or none', () => {
    render(<ComponentStage />)
    act(() => { stageComponent({ paneId: COMPONENT }) })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'other-gal' } })
    expect(screen.getByTestId('view-other-gal')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } })
    expect(screen.queryByTestId('view-other-gal')).toBeNull()
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-paired')
  })
  it('Esc closes it and hands the keyboard back to the map; Home and the map stay', async () => {
    render(<ComponentStage />)
    act(() => { stageComponent({ paneId: COMPONENT }) })
    await settle()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await settle()
    expect(document.activeElement).toBe(map)
    expect(useHome.getState().open).toBe(true)
  })
  it('seeing it on the stage closes its Look-at item', () => {
    notificationCenter.record(lookAt())
    expect(notificationCenter.getState().pending).toHaveLength(1)
    stageComponent({ paneId: COMPONENT })
    expect(notificationCenter.getState().pending).toHaveLength(0)
  })
  it('leaving Home or closing the pane ends the stage', () => {
    render(<ComponentStage />)
    act(() => { stageComponent({ paneId: COMPONENT }) })
    act(() => { useHome.getState().hide() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useComponentStage.getState().staged).toBeNull()
  })
})

describe('the Home Work row and the map badge', () => {
  const prompt = (): WorkPrompt => ({ ...(lookAt() as unknown as WorkPrompt) })
  it('the Look-at row carries the component and its Open stages it (no dock, no tab)', async () => {
    const navigations: unknown[] = []; const onNav = (e: Event) => navigations.push((e as CustomEvent).detail)
    window.addEventListener('workspace-navigate', onNav)
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { snapshot: vi.fn(async () => ({ tabs: useTerminalStore.getState().tabs })), setActivePane: vi.fn() }, layout: { frame: vi.fn(async () => ({ ok: true })) } }
    const rows = workRows({ runs: [], agents: [], receipts: [], prompts: [prompt()], now: 1000 }).rows
    const row = rows.find(r => r.id.startsWith('prompt:'))!
    expect(row.component).toEqual({ paneId: COMPONENT })
    render(<><HomeWorkRail embedded rows={[row]} now={1000} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false}
      onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} /><ComponentStage /></>)
    fireEvent.click(screen.getAllByRole('button', { name: /^Open/ })[0])
    await settle()
    expect(screen.getByRole('dialog', { name: 'Look at: v41 UI approval' })).toBeInTheDocument()
    expect(useHome.getState().open).toBe(true)
    expect(useHome.getState().terminal).toBeUndefined()
    expect(navigations).toEqual([])
    window.removeEventListener('workspace-navigate', onNav)
  })
  it('the map badge item says Look at and carries the component', () => {
    const rows = workRows({ runs: [], agents: [], receipts: [], prompts: [prompt()], now: 1000 }).rows
    const item = humanActions({ rows, agents: [] }).find(h => h.id.startsWith('prompt:'))!
    expect(item.verb).toBe('Look at')
    expect(item.component).toEqual({ paneId: COMPONENT })
  })
  it('an ordinary question row carries no component', () => {
    const q = { ...prompt(), id: 'q', attentionKey: 'q', agentNotice: { ...prompt().agentNotice!, sourceEvent: 'stop-hook' } } as WorkPrompt
    expect(workRows({ runs: [], agents: [], receipts: [], prompts: [q], now: 1000 }).rows.find(r => r.id === 'prompt:q')?.component).toBeUndefined()
  })
})
