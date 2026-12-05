import { render, cleanup, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { useHome } from '../lib/open-home'
import type { LeafNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

/**
 * 456 s3 (c): each expanded project's tree regrouped its rows (a walk of every row's tree, `tabArchiveState` per row) on
 * every tab change anywhere: 371 ms per 120 changes on the 2,061-tab rig. A project regroups only when one of its own
 * tabs changed; the result is the same.
 */

const archiveCalls = vi.hoisted(() => ({ byPane: new Map<string, number>() }))
vi.mock('../lib/pane-archive', async (orig) => {
  const actual = await orig<typeof import('../lib/pane-archive')>()
  return {
    ...actual,
    tabArchiveState: (tree: Parameters<typeof actual.tabArchiveState>[0], now?: number) => {
      const id = tree && tree.kind === 'leaf' ? tree.id : '?'
      archiveCalls.byPane.set(id, (archiveCalls.byPane.get(id) ?? 0) + 1)
      return actual.tabArchiveState(tree, now)
    },
  }
})
const { ProjectTabTree } = await import('./WorkspaceLayout')

const leaf = (id: string): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude' } as LeafNode)
const tab = (id: string, domainId: string, over: Partial<TerminalTab> = {}): TerminalTab =>
  ({ id, domainId, cwd: '/w', title: id, tree: leaf(`p-${id}`), activePaneId: `p-${id}`, ...over })
const d1 = { id: 'd1', name: 'BirdBite', isActive: true } as Domain
const d2 = { id: 'd2', name: 'Roboshop', isActive: false } as Domain

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  archiveCalls.byPane.clear()
  useHome.setState({ open: false, terminal: undefined })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})
afterEach(() => cleanup())

it('a tab change in one project does not regroup another project; its own project shows the change', () => {
  const a = Array.from({ length: 40 }, (_, i) => tab(`a${i}`, 'd1', { group: i % 2 ? 'Backend' : undefined }))
  const b = Array.from({ length: 40 }, (_, i) => tab(`b${i}`, 'd2', { group: i % 3 ? 'Frontend' : undefined }))
  useTerminalStore.getState().hydrate({
    tabs: Object.fromEntries([...a, ...b].map((t) => [t.id, t])),
    tabsByDomain: { d1: a.map((t) => t.id), d2: b.map((t) => t.id) },
    activeTabByDomain: { d1: 'a0', d2: 'b0' },
  })
  const view = render(<>
    <ProjectTabTree domain={d1} isActiveProject onSelectProject={() => {}} />
    <ProjectTabTree domain={d2} isActiveProject={false} onSelectProject={() => {}} />
  </>)
  const rowsOf = (prefix: string) => [...view.container.querySelectorAll('[data-tab-row]')].filter((el) => (el.getAttribute('data-tab-row') ?? '').startsWith(prefix)).length
  const before = { a: rowsOf('a'), b: rowsOf('b') }
  archiveCalls.byPane.clear()

  // An 'updated' broadcast for a1 moves it to another group (a new object; every other tab keeps its own).
  act(() => useTerminalStore.setState((s) => ({ tabs: { ...s.tabs, a1: { ...s.tabs.a1, group: 'Docs' } } })))

  const regroupedB = [...archiveCalls.byPane.keys()].filter((id) => id.startsWith('p-b'))
  expect(regroupedB, 'the other project was regrouped').toEqual([])
  expect(view.container.textContent).toContain('Docs')
  expect({ a: rowsOf('a'), b: rowsOf('b') }).toEqual(before)
})
