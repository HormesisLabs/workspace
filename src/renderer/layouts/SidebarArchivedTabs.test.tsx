import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarTabRow, ProjectTabTree } from './WorkspaceLayout'
import { RecentAgents, type RecentAgentRow } from '../components/sidebar/RecentAgents'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { useHome } from '../lib/open-home'
import { DOT_SLOT } from './sidebarSlots'
import type { LeafNode, SplitNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

/**
 * Archived tabs in the sidebar. An archived pane holds no process — which is
 * NOT the same as dead. The sidebar's live-state dot reads an archived pane's
 * (dead) session as 'gone', the red "not running" ring; the archived style has
 * to win over it, in the project tree and in Recent alike.
 */

const archived = { at: Date.now() - 2 * 3600_000, reason: 'idle' as const }

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode
}
function split(a: SplitNode, b: SplitNode): SplitNode {
  return { kind: 'branch', id: `b-${a.id}-${b.id}`, direction: 'right', a, b } as SplitNode
}
function tab(id: string, tree: SplitNode, over: Partial<TerminalTab> = {}): TerminalTab {
  return { id, domainId: 'd1', cwd: '/w', title: id, tree, activePaneId: 'p1', ...over }
}

let liveStates: Record<string, string> = {}

beforeEach(() => {
  try {
    localStorage.clear()
  } catch {
    /* private mode */
  }
  __resetAgentPaneStates()
  liveStates = {}
  useHome.setState({ open: false, terminal: undefined })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () =>
      Object.entries(liveStates).map(([sessionId, state]) => ({
        sessionId,
        tabId: 'x',
        paneId: 'x',
        projectId: 'd1',
        projectName: 'P',
        title: 'agent',
        state,
      })),
    ),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})

afterEach(() => cleanup())

describe('SidebarTabRow — archived style', () => {
  it('a fully archived tab is dimmed, wears the archive glyph in the dot slot, and explains itself', () => {
    const { container } = render(<SidebarTabRow tab={tab('scraper', leaf('p1', { archived }))} active={false} onClick={() => {}} />)
    const row = container.querySelector('button')!
    expect(row.className).toContain('sidebar-row-archived')
    const glyph = row.querySelector('[data-archived-glyph]')!
    expect(glyph).toBeTruthy()
    // The glyph occupies the SAME reserved slot as the dot — the label never moves.
    expect(glyph.className).toContain(DOT_SLOT)
    // 270: an archived agent row is asleep (moon, asleep-row tests in asleep-look-sidebar.270.test.tsx).
    expect(row.title).toMatch(/asleep 2h ago · idle/)
    expect(row.title).toMatch(/Click to wake/)
    // Not the red 'gone' dot.
    expect(row.querySelector('[class*="--err"]')).toBeNull()
  })

  it('a mixed tab keeps the live state dot of its live agent', async () => {
    liveStates = { 's-p2': 'working' }
    const { container } = render(
      <SidebarTabRow tab={tab('mixed', split(leaf('p1', { archived }), leaf('p2')))} active={false} onClick={() => {}} />,
    )
    const row = container.querySelector('button')!
    expect(row.className).not.toContain('sidebar-row-archived')
    expect(row.querySelector('[data-archived-glyph]')).toBeNull()
    await waitFor(() => expect(row.querySelector('.sidebar-state-glyph[data-state="working"]')).toBeTruthy())
    // 553: working is steady (no endless per-row pulse).
    expect(row.querySelector('.sidebar-state-glyph[data-state="working"]')!.className).not.toMatch(/animate-/)
  })

  it('shows a keep-alive badge with its reason', () => {
    render(
      <SidebarTabRow
        tab={tab('pinned', leaf('p1', { keepAlive: { reason: 'demo at 3pm', at: Date.now(), by: 'agent' } }))}
        active={false}
        onClick={() => {}}
      />,
    )
    expect(screen.getByRole('img', { name: 'Kept alive: demo at 3pm' })).toBeTruthy()
  })

  it('the active row is not dimmed, even when archived', () => {
    const { container } = render(<SidebarTabRow tab={tab('scraper', leaf('p1', { archived }))} active onClick={() => {}} />)
    expect(container.querySelector('button')!.className).not.toContain('sidebar-row-archived')
  })
})

describe('ProjectTabTree — "Archived (N)" group', () => {
  const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain

  function hydrate(tabs: TerminalTab[], active: string | null = null) {
    useTerminalStore.getState().hydrate({
      tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
      tabsByDomain: { d1: tabs.map((t) => t.id) },
      activeTabByDomain: { d1: active },
    })
  }

  it('collects Archived-tier tabs in a collapsed group at the bottom, remembering expansion; an asleep tab stays in its group', () => {
    // 319 (option B): only the Archived tier (a day asleep, nothing open: main's tier pass stamps `archivedTierAt`) leaves the
    // main list. An asleep agent stays in its group with the moon.
    const tier = { ...archived, archivedTierAt: Date.now() - 60_000 }
    hydrate([
      tab('live', leaf('p1')),
      // 514: the stamps are keyed by pane id (archiveTierStore), so each tab needs its own, as in the app.
      tab('old-a', leaf('pa', { archived: tier }), { group: 'Backend' }),
      tab('old-b', leaf('pb', { archived: tier })),
      tab('nap', leaf('pn', { archived }), { group: 'Ops' }),
    ])
    const { container, unmount } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    const header = screen.getByRole('button', { name: /Archived\s*2/ })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    // Collapsed: the archived rows are not listed; the live one is.
    expect(container.querySelector('[data-tab-row="old-a"]')).toBeNull()
    expect(container.querySelector('[data-tab-row="live"]')).toBeTruthy()
    // An archived tab left its named group — the group is gone with it.
    expect(screen.queryByTitle('Backend')).toBeNull()
    // The asleep one is in the main list, in Ops (not counted in Archived).
    expect(container.querySelector('[data-tab-row="nap"]')).toBeTruthy()

    fireEvent.click(header)
    expect(container.querySelector('[data-tab-row="old-a"]')).toBeTruthy()
    expect(container.querySelector('[data-tab-row="old-b"]')).toBeTruthy()
    unmount()

    render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(screen.getByRole('button', { name: /Archived\s*2/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the on-screen tab in place even when archived, and mixed tabs stay out of the group', () => {
    hydrate(
      [
        tab('on-screen', leaf('p1', { archived })),
        tab('mixed', split(leaf('p1', { archived }), leaf('p2'))),
      ],
      'on-screen',
    )
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(screen.queryByRole('button', { name: /Archived\s*\d/ })).toBeNull()
    expect(container.querySelector('[data-tab-row="on-screen"]')).toBeTruthy()
    expect(container.querySelector('[data-tab-row="mixed"]')).toBeTruthy()
  })
})

describe('RecentAgents — archived rows', () => {
  it('an archived Recent row wears the glyph, not the red "gone" dot', async () => {
    const t = tab('scraper', leaf('p1', { archived }))
    useTerminalStore.getState().hydrate({ tabs: { scraper: t }, tabsByDomain: { d1: ['scraper'] }, activeTabByDomain: {} })
    const rows: RecentAgentRow[] = [
      { tabId: 'scraper', domainId: 'd1', projectName: 'BirdBite', title: 'scraper', lastInteractionAt: 1, sessionIds: ['s-p1'] },
    ]
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => rows) })
    const { container } = render(<RecentAgents domains={[{ id: 'd1', name: 'BirdBite' } as Domain]} onOpen={() => {}} />)
    const row = await waitFor(() => {
      const el = container.querySelector('[data-recent-row="scraper"]')
      if (!el) throw new Error('row not rendered')
      return el as HTMLElement
    })
    expect(row.getAttribute('data-archived')).toBe('true')
    expect(row.className).toContain('sidebar-row-archived')
    expect(row.querySelector('[data-archived-glyph]')).toBeTruthy()
    expect(row.querySelector('[class*="--err"]')).toBeNull()
  })
})
