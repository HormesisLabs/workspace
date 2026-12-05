import { render, cleanup, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { useHome } from '../lib/open-home'
import type { LeafNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

/**
 * 456 s2 (release316, 2,091 tabs): every `tab:changed` re-rendered every sidebar row of every expanded project, and each
 * row's `useSuspendedSessionIds` re-derived its set from all pane rows. On the rig that was ~139 ms of blocked renderer
 * per tab change (echo p95 2.9 → 89.5 ms while tabs changed). A change to ONE tab now renders that tab's row only.
 */

const labelCalls = vi.hoisted(() => ({ byTab: new Map<string, number>() }))
vi.mock('./sidebar-label', async (orig) => {
  const actual = await orig<typeof import('./sidebar-label')>()
  return {
    ...actual,
    sidebarTabLabel: (tab: TerminalTab, opts: Parameters<typeof actual.sidebarTabLabel>[1]) => {
      labelCalls.byTab.set(tab.id, (labelCalls.byTab.get(tab.id) ?? 0) + 1)
      return actual.sidebarTabLabel(tab, opts)
    },
  }
})
const { ProjectTabTree } = await import('./WorkspaceLayout')

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode
}
function tab(id: string, over: Partial<TerminalTab> = {}): TerminalTab {
  return { id, domainId: 'd1', cwd: '/w', title: id, tree: leaf(`p-${id}`), activePaneId: `p-${id}`, ...over }
}
const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  labelCalls.byTab.clear()
  useHome.setState({ open: false, terminal: undefined })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})
afterEach(() => cleanup())

describe('456 s2: a tab change renders only its own sidebar row', () => {
  it('50 rows; one tab changes; the other 49 rows do not render again', () => {
    const tabs = Array.from({ length: 50 }, (_, i) => tab(`t${i}`, { group: i % 2 ? 'Backend' : undefined }))
    useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), tabsByDomain: { d1: tabs.map((t) => t.id) }, activeTabByDomain: { d1: 't0' } })
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(container.querySelectorAll('[data-tab-row]').length).toBe(50)
    labelCalls.byTab.clear()

    // What reconcileTab does for an 'updated' broadcast: the changed tab is a new object, every other keeps its own.
    act(() => useTerminalStore.setState((s) => ({ tabs: { ...s.tabs, t7: { ...s.tabs.t7, title: 'renamed' } } })))

    expect(container.querySelector('[data-tab-row="t7"]')?.textContent).toContain('renamed')
    expect(labelCalls.byTab.get('t7')).toBeGreaterThan(0)
    const others = [...labelCalls.byTab.keys()].filter((id) => id !== 't7')
    expect(others).toEqual([])
  })

  it('selection still moves with a stable click handler (latest project and callbacks)', () => {
    // Shell rows: 359 N1 docks an agent row in Home without selecting the project, and this test is about the stable
    // handler reaching the LATEST project and callbacks, which only a navigating row shows.
    const tabs = Array.from({ length: 5 }, (_, i) => tab(`t${i}`, { tree: leaf(`p-t${i}`, { paneKind: 'shell' }) }))
    useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), tabsByDomain: { d1: tabs.map((t) => t.id) }, activeTabByDomain: { d1: 't0' } })
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab } as never)
    const first = vi.fn(), second = vi.fn()
    const { container, rerender } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={first} />)
    rerender(<ProjectTabTree domain={{ ...domain, name: 'Renamed' }} isActiveProject onSelectProject={second} />)
    act(() => { (container.querySelector('[data-tab-row="t3"]') as HTMLButtonElement).click() })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ name: 'Renamed' }))
    expect(setActiveTab).toHaveBeenCalledWith('d1', 't3')
  })
})
