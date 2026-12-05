import { render, screen, cleanup } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

/**
 * TASK AN — LEAKAGE. The preview region is part of ONE workspace tab.
 *
 * The complaint is not "the wrong document is foreground". It is that the
 * region held a single shared collection, so every agent's artefacts piled up
 * in the same strip: while reading agent A's tab, B's and C's documents sat
 * one click away, and the newest of them read as though A had produced it.
 *
 * So these assert the panel's WHOLE contents, not the selected item. A test
 * that only checked the foreground document would pass with the bug fully
 * present — the pile would still be there, one tab-click away.
 *
 * The pane body is stubbed to a marker carrying its path: this is a test about
 * WHICH documents the panel mounts, and the real body drags in xterm through
 * TerminalSplitTree. The marker proves presence in the DOM, which is the
 * stronger claim (a hidden-but-mounted pane would still match it).
 */

vi.mock('./TerminalSplitTree', () => ({
  TerminalSplitTree: ({ node }: { node: { viewState?: { path?: string } } }) => (
    <div data-testid="preview-body">{node.viewState?.path ?? '(no path)'}</div>
  ),
}))

import { PreviewPanel } from './PreviewPanel'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

function previewTab(id: string, ownerTabId: string, path: string): TerminalTab {
  return {
    id,
    domainId: null,
    cwd: '/w',
    title: path.split('/').pop()!,
    region: 'right',
    ownerTabId,
    tree: {
      id: `${id}-leaf`,
      kind: 'leaf',
      sessionId: `${id}-leaf`,
      paneKind: 'view',
      viewKind: 'preview',
      viewState: { path },
    } as unknown as TerminalTab['tree'],
    activePaneId: `${id}-leaf`,
  }
}

function mainTab(id: string): TerminalTab {
  return {
    id,
    domainId: 'd1',
    cwd: '/w',
    title: id,
    tree: { id: `${id}-leaf`, kind: 'leaf', sessionId: `${id}-leaf` } as TerminalTab['tree'],
    activePaneId: `${id}-leaf`,
  }
}

/** Every document the panel currently holds — foreground and background. */
function documentsInPanel(): string[] {
  return screen
    .queryAllByTestId('preview-body')
    .map((el) => el.textContent ?? '')
    .sort()
}

/** Every entry in the panel's OWN tab strip — what is one click away. */
function stripTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[role="tab"], [draggable="true"]'))
    .map((el) => el.textContent ?? '')
    .filter(Boolean)
}

const AGENT_A = 'tab-agent-A'
const AGENT_B = 'tab-agent-B'

beforeEach(() => {
  // The real tab strip asks which agent CLIs exist (for its "+" menu).
  const w = window.workspace as unknown as Record<string, unknown>
  w.listAgentAdapters = vi.fn(async () => [])
  useTerminalStore.getState().hydrate({
    tabs: {
      [AGENT_A]: mainTab(AGENT_A),
      [AGENT_B]: mainTab(AGENT_B),
      // Agent A produced two documents; agent B produced two of its own.
      'p-a1': previewTab('p-a1', AGENT_A, '/w/a-report.md'),
      'p-a2': previewTab('p-a2', AGENT_A, '/w/a-chart.png'),
      'p-b1': previewTab('p-b1', AGENT_B, '/w/b-secret.md'),
      'p-b2': previewTab('p-b2', AGENT_B, '/w/b-notes.md'),
    },
    tabsByDomain: { d1: [AGENT_A, AGENT_B], __global__: ['p-a1', 'p-a2', 'p-b1', 'p-b2'] },
    activeTabByDomain: { d1: AGENT_A },
  })
})

afterEach(() => cleanup())

describe('preview panel leakage (TASK AN)', () => {
  it("holds ONLY the active tab's documents — nothing of another agent's", () => {
    render(<PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />)
    expect(documentsInPanel()).toEqual(['/w/a-chart.png', '/w/a-report.md'])
    // The specific failure: B's artefacts present but backgrounded.
    expect(documentsInPanel()).not.toContain('/w/b-secret.md')
    expect(documentsInPanel()).not.toContain('/w/b-notes.md')
  })

  it('swaps the WHOLE collection when the workspace tab changes', () => {
    const { rerender } = render(
      <PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />,
    )
    expect(documentsInPanel()).toEqual(['/w/a-chart.png', '/w/a-report.md'])

    rerender(<PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_B} />)
    expect(documentsInPanel()).toEqual(['/w/b-notes.md', '/w/b-secret.md'])

    rerender(<PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />)
    expect(documentsInPanel()).toEqual(['/w/a-chart.png', '/w/a-report.md'])
  })

  it("keeps the other agent's documents out of the tab STRIP", () => {
    // Not merely hidden behind the foreground one: not clickable, not listed.
    const { container } = render(
      <PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />,
    )
    const titles = stripTitles(container).join(' ')
    expect(titles).toContain('a-report.md')
    expect(titles).not.toContain('b-secret.md')
    expect(titles).not.toContain('b-notes.md')
  })

  it('shows an empty panel for a tab that never opened a preview', () => {
    // Never the leftovers of whatever you looked at last.
    render(<PreviewPanel activeDomainId="d1" activeMainTabId="tab-fresh" />)
    expect(documentsInPanel()).toEqual([])
    expect(screen.getByText('Open file…')).toBeInTheDocument() // the launcher
  })

  it('does not leak when a NEW preview arrives for another agent', () => {
    // An agent working in the background produces an artefact while you read a
    // different tab. It belongs to its own tab and must not appear here.
    const { rerender } = render(
      <PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />,
    )
    useTerminalStore.setState((s) => ({
      tabs: { ...s.tabs, 'p-b3': previewTab('p-b3', AGENT_B, '/w/b-fresh.md') },
    }))
    rerender(<PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_A} />)
    expect(documentsInPanel()).toEqual(['/w/a-chart.png', '/w/a-report.md'])
  })

  it('shows a document to the tab that owns it, once it is that tab', () => {
    // The other half of the invariant: scoping must not hide a tab's own work.
    render(<PreviewPanel activeDomainId="d1" activeMainTabId={AGENT_B} />)
    expect(documentsInPanel()).toContain('/w/b-secret.md')
  })
})
