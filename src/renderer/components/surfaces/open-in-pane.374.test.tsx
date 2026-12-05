import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Surface } from '../../../shared/surfaces'
import type { TerminalTab } from '../../stores/terminalStore'
import { openSurfaceInPane, planOpenInPane, type HumanView, type OpenInPaneDeps } from './open-in-pane'
import { PREVIEW_REVEAL_EVENT, PREVIEW_REVEAL_PENDING_MS, usePreviewDock } from '../../layouts/usePreviewDock'

/**
 * Lane 374 (founder, 8 Oct): "open in pane here doesn't seem to work". The pop-out created a dock tab owned by the
 * agent's tab and closed itself; the dock only shows the tab on screen, and nothing brought that tab on screen or
 * opened the dock — from Home, where agent cards live, the click had no visible effect.
 */

const leaf = (id: string, paneKind: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: id, paneKind, ...extra })
const agentTab = (id: string, paneId: string, domainId = 'roboshop'): TerminalTab => ({ id, domainId, cwd: '/w', title: id, tree: leaf(paneId, 'claude'), activePaneId: paneId } as unknown as TerminalTab)
const surfaceTab = (id: string, surfaceId: string, over: Partial<TerminalTab> = {}): TerminalTab =>
  ({ id, domainId: 'roboshop', cwd: '/w', title: id, tree: leaf(`${id}-leaf`, 'view', { viewKind: 'surface', viewState: { surfaceId } }), activePaneId: `${id}-leaf`, ...over } as unknown as TerminalTab)
const index = (...t: TerminalTab[]) => Object.fromEntries(t.map(x => [x.id, x]))
const surface = (over: Partial<Surface['provenance']> = {}): Pick<Surface, 'id' | 'title' | 'provenance'> => ({
  id: 'batch', title: 'Batch: before / after',
  provenance: { paneId: 'pm-pane', sessionId: null, tabId: 'pm-tab', agentName: 'PM Roboshop Claude', provider: 'claude', group: null, projectId: 'roboshop', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/w', git: null, ...over },
})

function harness(tabs: Record<string, TerminalTab>, homeOpen: boolean) {
  const events: Array<{ type: string; detail: unknown }> = []
  const inspected: unknown[] = []
  const view: HumanView = { home: homeOpen ? 'home' : 'tab', project: 'roboshop', tab: 'somewhere', focus: 'human' }
  const deps: OpenInPaneDeps = {
    view: () => ({ ...view }),
    tabs: () => tabs,
    createViewPane: vi.fn(async () => ({ id: 'new-tab' })),
    homeInspect: (t) => { if (!homeOpen) return false; inspected.push(t); return true },
    dispatch: (e) => { events.push({ type: e.type, detail: (e as CustomEvent).detail }) },
  }
  return { deps, events, inspected, view }
}

/** createViewPane that resolves when the test says so (the human can act in between). */
function slowCreate(h: ReturnType<typeof harness>) {
  let finish!: () => void
  h.deps.createViewPane = vi.fn(() => new Promise<{ id: string }>((resolve) => { finish = () => resolve({ id: 'new-tab' }) }))
  return () => finish()
}

describe('374: Open in pane lands where the human can see it', () => {
  it('from Home: a dock tab for the agent, the agent inspected in Home, its dock revealed (follow)', async () => {
    const h = harness(index(agentTab('pm-tab', 'pm-pane')), true)
    const r = await openSurfaceInPane(surface(), h.deps)
    expect(h.deps.createViewPane).toHaveBeenCalledWith(expect.objectContaining({ viewKind: 'surface', domainId: 'roboshop', initialState: { surfaceId: 'batch' }, region: 'right', ownerTabId: 'pm-tab' }))
    expect(h.inspected).toEqual([{ tabId: 'pm-tab', paneId: 'pm-pane', title: 'pm-tab' }])
    expect(h.events.map(e => e.type)).toEqual(['workspace-preview-activate', PREVIEW_REVEAL_EVENT])
    expect(h.events[1].detail).toMatchObject({ ownerTabId: 'pm-tab', follow: true })
    expect(r.tabId).toBe('new-tab')
  })

  it('outside Home: navigates to the agent\'s tab, then selects and reveals its dock', async () => {
    const h = harness(index(agentTab('pm-tab', 'pm-pane')), false)
    await openSurfaceInPane(surface(), h.deps)
    expect(h.events.map(e => e.type)).toEqual(['workspace-navigate', 'workspace-preview-activate', PREVIEW_REVEAL_EVENT])
    expect(h.events[0].detail).toEqual({ domainId: 'roboshop', tabId: 'pm-tab' })
  })

  it('finds the agent by its pane when it moved to another tab since publishing', () => {
    expect(planOpenInPane(index(agentTab('moved', 'pm-pane')), surface())).toEqual({ mode: 'new-dock', ownerTabId: 'moved', ownerDomainId: 'roboshop' })
  })

  it('reuses the surface already in that dock instead of opening a duplicate', async () => {
    const tabs = index(agentTab('pm-tab', 'pm-pane'), surfaceTab('dock-1', 'batch', { region: 'right', ownerTabId: 'pm-tab' } as Partial<TerminalTab>))
    const h = harness(tabs, false)
    const r = await openSurfaceInPane(surface(), h.deps)
    expect(h.deps.createViewPane).not.toHaveBeenCalled()
    expect(r.tabId).toBe('dock-1')
    expect(h.events[1].detail).toMatchObject({ tabId: 'dock-1', ownerTabId: 'pm-tab' })
  })

  it('the agent\'s tab is gone: its own tab in the agent\'s project, and the app goes there (never an ownerless dock tab)', async () => {
    const h = harness({}, true)
    const r = await openSurfaceInPane(surface(), h.deps)
    expect(h.deps.createViewPane).toHaveBeenCalledWith({ viewKind: 'surface', domainId: 'roboshop', title: 'Batch: before / after', initialState: { surfaceId: 'batch' } })
    expect(h.events).toEqual([{ type: 'workspace-navigate', detail: { domainId: 'roboshop', tabId: 'new-tab' } }])
    expect(r.plan.mode).toBe('new-tab')
    // …and a second click reuses that tab.
    expect(planOpenInPane(index(surfaceTab('new-tab', 'batch')), surface())).toEqual({ mode: 'reuse-tab', tabId: 'new-tab', domainId: 'roboshop' })
  })
})

describe('374 r2: a click that resolves late never overrules where the human went meanwhile', () => {
  it('dock branch: another agent selected in Home while the pane was being created → nothing inspected, activated or revealed', async () => {
    const h = harness(index(agentTab('pm-tab', 'pm-pane')), true)
    const finish = slowCreate(h)
    const pending = openSurfaceInPane(surface(), h.deps)
    h.view.home = 'home|another-agent'
    finish()
    const r = await pending
    expect(r).toMatchObject({ tabId: 'new-tab', shown: false })
    expect(h.inspected).toEqual([])
    expect(h.events).toEqual([])
  })

  it('dock branch: the human changed tab meanwhile → no navigation back', async () => {
    const h = harness(index(agentTab('pm-tab', 'pm-pane')), false)
    const finish = slowCreate(h)
    const pending = openSurfaceInPane(surface(), h.deps)
    h.view.tab = 'their-other-tab'
    finish()
    expect((await pending).shown).toBe(false)
    expect(h.events).toEqual([])
  })

  it('standalone-tab branch: the human moved on → the tab exists, the app stays', async () => {
    const h = harness({}, true)
    const finish = slowCreate(h)
    const pending = openSurfaceInPane(surface(), h.deps)
    h.view.home = 'tab'
    finish()
    expect(await pending).toMatchObject({ tabId: 'new-tab', shown: false })
    expect(h.events).toEqual([])
  })

  it('the created pane becoming its project\'s tab is not the human moving: still shown', async () => {
    const h = harness({}, true)
    const finish = slowCreate(h)
    const pending = openSurfaceInPane(surface(), h.deps)
    h.view.tab = 'new-tab'
    finish()
    expect((await pending).shown).toBe(true)
    expect(h.events).toEqual([{ type: 'workspace-navigate', detail: { domainId: 'roboshop', tabId: 'new-tab' } }])
  })
})

describe('374 r3: the guard follows the human\'s VISIBLE view, not every project\'s remembered tab', () => {
  it('a project-only switch (its remembered tab unchanged, Home unchanged) cancels a late open — dock and tab branches', async () => {
    for (const tabs of [index(agentTab('pm-tab', 'pm-pane')), {}]) {
      const h = harness(tabs, false)
      const finish = slowCreate(h)
      const pending = openSurfaceInPane(surface(), h.deps)
      h.view.project = 'another-project'
      h.view.tab = 'somewhere'
      finish()
      expect((await pending).shown).toBe(false)
      expect(h.events).toEqual([])
      expect(h.inspected).toEqual([])
    }
  })

  it('a tab change in the visible project that no human made (agent, hydration) does not cancel', async () => {
    const h = harness(index(agentTab('pm-tab', 'pm-pane')), false)
    const finish = slowCreate(h)
    const pending = openSurfaceInPane(surface(), h.deps)
    h.view.tab = 'opened-by-an-agent'
    h.view.focus = 'agent'
    finish()
    expect((await pending).shown).toBe(true)
    expect(h.events.map(e => e.type)).toEqual(['workspace-navigate', 'workspace-preview-activate', PREVIEW_REVEAL_EVENT])
  })
})

describe('374 r3: live view snapshot (terminal store + Home + the project on screen)', () => {
  const owner = { id: 'owner', domainId: 'project-a', cwd: '/w', title: 'Agent A', activePaneId: 'agent-a', tree: leaf('agent-a', 'claude') } as unknown as TerminalTab
  const s = { id: 'surface-a', title: 'Review', provenance: { ...surface().provenance, paneId: 'agent-a', tabId: 'owner', projectId: 'project-a' } }
  async function live(during: () => void) {
    const { useTerminalStore } = await import('../../stores/terminalStore')
    const { useHome } = await import('../../lib/open-home')
    localStorage.clear(); localStorage.setItem('workspace.activeDomainId', 'project-a')
    useTerminalStore.setState({ tabs: { owner }, activeTabByDomain: { 'project-a': 'owner', 'project-b': 'remembered-b' }, lastFocusSource: 'human' })
    useHome.setState({ open: false, terminal: undefined, inspectionRequest: 0 })
    let finish!: (v: { id: string }) => void
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { createViewPane: vi.fn(() => new Promise((resolve) => { finish = resolve })) } }
    const navigated: unknown[] = []
    const on = (e: Event) => navigated.push((e as CustomEvent).detail)
    window.addEventListener('workspace-navigate', on)
    try {
      const pending = openSurfaceInPane(s)
      during()
      finish({ id: 'new-dock' })
      return { result: await pending, navigated }
    } finally {
      window.removeEventListener('workspace-navigate', on)
    }
  }

  it('the human switches to project B (as App.selectDomain does): no navigation back to A', async () => {
    const r = await live(() => { localStorage.setItem('workspace.activeDomainId', 'project-b') })
    expect(r.navigated).toEqual([])
    expect(r.result.shown).toBe(false)
  })

  it('a background project gains its first remembered tab: the open still lands', async () => {
    const { useTerminalStore } = await import('../../stores/terminalStore')
    const r = await live(() => { useTerminalStore.setState({ activeTabByDomain: { ...useTerminalStore.getState().activeTabByDomain, 'background-project': 'background-tab' }, lastFocusSource: 'agent' }) })
    expect(r.navigated).toContainEqual({ domainId: 'project-a', tabId: 'owner' })
    expect(r.result.shown).toBe(true)
  })

  it('a background project\'s tab changes while the last focus was the human\'s: still lands (it is not their view)', async () => {
    const { useTerminalStore } = await import('../../stores/terminalStore')
    const r = await live(() => { useTerminalStore.setState({ activeTabByDomain: { ...useTerminalStore.getState().activeTabByDomain, 'project-b': 'other-b' } }) })
    expect(r.result.shown).toBe(true)
  })
})

describe('374: a follow reveal waits for its tab to come on screen', () => {
  const tabs = index(agentTab('home-agent', 'x'), agentTab('pm-tab', 'pm-pane'), surfaceTab('dock-1', 'batch', { region: 'right', ownerTabId: 'pm-tab' } as Partial<TerminalTab>))
  const mount = (owner: string | null) => renderHook((o: string | null) => usePreviewDock({ tabs, ownerTabId: o, domainId: 'roboshop', homeOpen: true }), { initialProps: owner })
  const reveal = (detail: Record<string, unknown>) => act(() => { window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT, { detail })) })

  it('opens the dock when the requested tab arrives (Home inspects asynchronously)', () => {
    localStorage.clear()
    const hook = mount('home-agent')
    reveal({ ownerTabId: 'pm-tab', requestedAt: performance.now(), follow: true })
    expect(hook.result.current.previewOpen).toBe(false)
    hook.rerender('pm-tab')
    expect(hook.result.current.previewOpen).toBe(true)
  })

  it('without follow, a reveal for another tab is still dropped (terminal-link semantics unchanged)', () => {
    localStorage.clear()
    const hook = mount('home-agent')
    reveal({ ownerTabId: 'pm-tab', requestedAt: performance.now() })
    hook.rerender('pm-tab')
    expect(hook.result.current.previewOpen).toBe(false)
  })

  it('a human close after the request wins; a stale request is dropped', () => {
    localStorage.clear()
    const hook = mount('home-agent')
    reveal({ ownerTabId: 'pm-tab', requestedAt: performance.now(), follow: true })
    act(() => hook.result.current.setPreviewOpenUser(false))
    hook.rerender('pm-tab')
    expect(hook.result.current.previewOpen).toBe(false)
    hook.unmount()

    vi.useFakeTimers({ toFake: ['performance', 'Date'] })
    try {
      const h2 = mount('home-agent')
      reveal({ ownerTabId: 'pm-tab', requestedAt: performance.now(), follow: true })
      vi.advanceTimersByTime(PREVIEW_REVEAL_PENDING_MS + 1)
      h2.rerender('pm-tab')
      expect(h2.result.current.previewOpen).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
