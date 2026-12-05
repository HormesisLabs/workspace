import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'
import { orgDisplayName } from '../../shared/secrets'

/**
 * N6 (359). The founder (5 Dec), on the sidebar row "Hormesis Labs": "is this where we generally keep the keys? It's not
 * obvious at all lol ..... Why is it called Hormesis labs?" Every way in to the Org page says what it holds, "Keys" with a
 * key, in both builds: the sidebar row, the rail button and the tab it opens. The org's name is the page's heading only.
 * Through the REAL WorkspaceLayout, as OrgSidebarRow.439.
 */
vi.mock('../components/terminal/TerminalGrid', () => ({ TerminalGrid: () => <div data-testid="grid" /> }))
vi.mock('../components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || p === 'agentPanesPoll' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { useTerminalStore } = await import('../stores/terminalStore')
const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, projectPath: '/robo' } as Domain
const ORG_NAMES = [orgDisplayName(true), orgDisplayName(false)]
/** The key glyph's bow (Icons.tsx keyGlyph); the layers glyph the row wore before has no circle. */
const hasKeyGlyph = (el: Element) => !!el.querySelector('svg circle[cx="8"][cy="15"][r="4"]')
let created: unknown[]

beforeEach(() => {
  localStorage.clear()
  created = []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useTerminalStore.getState().hydrate({ tabs: { 'robo-1': { id: 'robo-1', domainId: 'd-robo', cwd: '/robo', title: 'robo lead', activePaneId: 'robo-1-p',
    tree: { kind: 'leaf', id: 'robo-1-p', sessionId: 'robo-1-s', paneKind: 'claude' } as SplitNode } }, tabsByDomain: { 'd-robo': ['robo-1'] }, activeTabByDomain: { 'd-robo': 'robo-1' } })
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    'settings.get': () => ({ ui: {} }),
    'tabs.createViewPane': ((args: unknown) => { created.push(args); return { id: 'tab-org' } }) as (...a: never[]) => unknown,
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

it('the sidebar row reads "Keys" with a key, never the org\'s name, and its tab is "Keys"', async () => {
  render(<WorkspaceLayout domains={[ROBO]} activeDomain={ROBO} onSelectDomain={() => {}} />)
  await settle()
  const row = screen.getByText('Keys', { selector: '.sb-nav-label' }).closest('button')!
  expect(row.closest('.sb-nav')).not.toBeNull()
  expect(hasKeyGlyph(row)).toBe(true)
  for (const name of ORG_NAMES) {
    expect(row.textContent).not.toContain(name)
    expect(row.getAttribute('title') ?? '').not.toContain(name)
  }
  expect(row.getAttribute('title')).toMatch(/keys/i)
  await act(async () => { fireEvent.click(row) })
  expect(created).toEqual([{ viewKind: 'org', domainId: 'd-robo', title: 'Keys' }])
})

it('the collapsed rail\'s button is "Keys" with the same key, and opens the same tab', async () => {
  localStorage.setItem('hw.sidebar.collapsed', '1')
  render(<WorkspaceLayout domains={[ROBO]} activeDomain={ROBO} onSelectDomain={() => {}} />)
  await settle()
  const btn = screen.getByRole('button', { name: 'Keys' })
  expect(btn.querySelector('.sb-nav-label')).toBeNull()
  expect(hasKeyGlyph(btn)).toBe(true)
  for (const name of ORG_NAMES) expect(btn.getAttribute('title') ?? '').not.toContain(name)
  await act(async () => { fireEvent.click(btn) })
  expect(created).toEqual([{ viewKind: 'org', domainId: 'd-robo', title: 'Keys' }])
})
