import { describe, it, expect } from 'vitest'
import { regionTabsForOwner } from './PreviewPanel'
import type { TerminalTab } from '../../stores/terminalStore'

/**
 * TASK AN — the dock shows the previews of the tab you are looking at.
 *
 * The panel used to render every region tab that existed, so the last file
 * anyone previewed sat in the dock across every tab and every project, going
 * stale and reading as though the agent on screen had just produced it.
 */

let n = 0
function tab(over: Partial<TerminalTab>): TerminalTab {
  const id = over.id ?? `tab-${++n}`
  return {
    id,
    domainId: null,
    cwd: '/w',
    title: id,
    tree: { id: `${id}-leaf`, kind: 'leaf', sessionId: `${id}-leaf` } as TerminalTab['tree'],
    activePaneId: `${id}-leaf`,
    ...over,
  }
}

function index(tabs: TerminalTab[]): Record<string, TerminalTab> {
  return Object.fromEntries(tabs.map((t) => [t.id, t]))
}

describe('preview dock scoping (TASK AN)', () => {
  it('shows only the previews owned by the tab on screen', () => {
    const tabs = index([
      tab({ id: 'p-a1', region: 'right', ownerTabId: 'A' }),
      tab({ id: 'p-a2', region: 'right', ownerTabId: 'A' }),
      tab({ id: 'p-b1', region: 'right', ownerTabId: 'B' }),
    ])
    expect(regionTabsForOwner(tabs, 'right', 'A').map((t) => t.id)).toEqual(['p-a1', 'p-a2'])
    expect(regionTabsForOwner(tabs, 'right', 'B').map((t) => t.id)).toEqual(['p-b1'])
  })

  it('shows nothing for a tab that never opened one', () => {
    const tabs = index([tab({ id: 'p-b1', region: 'right', ownerTabId: 'B' })])
    expect(regionTabsForOwner(tabs, 'right', 'C')).toEqual([])
  })

  it('never shows a main-grid tab in the dock', () => {
    // Main tabs have no region. Owner alone must not pull one in.
    const tabs = index([
      tab({ id: 'main-A', ownerTabId: 'A' }),
      tab({ id: 'p-a1', region: 'right', ownerTabId: 'A' }),
    ])
    expect(regionTabsForOwner(tabs, 'right', 'A').map((t) => t.id)).toEqual(['p-a1'])
  })

  it('does not show an ownerless preview to anybody', () => {
    // The behaviour being replaced: a region tab with no owner used to appear
    // in every dock. It belongs to no tab, so it is shown in none.
    const tabs = index([
      tab({ id: 'legacy', region: 'right' }),
      tab({ id: 'p-a1', region: 'right', ownerTabId: 'A' }),
    ])
    expect(regionTabsForOwner(tabs, 'right', 'A').map((t) => t.id)).toEqual(['p-a1'])
    expect(regionTabsForOwner(tabs, 'right', 'B')).toEqual([])
  })

  it('shows nothing when no tab is active', () => {
    const tabs = index([tab({ id: 'p-a1', region: 'right', ownerTabId: 'A' })])
    expect(regionTabsForOwner(tabs, 'right', null)).toEqual([])
  })
})
