import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { SidebarTabRow } from './WorkspaceLayout'
import { interruptedStore } from '../stores/interruptedAgents'
import type { TerminalTab } from '../stores/terminalStore'

/**
 * D38: a tab whose agent the restart cut off wears the Interrupted glyph as a
 * TRAILING badge — after the label, like keep-alive — so no label moves, and
 * the state dot keeps saying what the agent is doing now (an overlay, not a
 * state). It clears with the mark.
 */

function tab(over: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: 't1', domainId: 'dom-1', cwd: '/x', title: 'Ada',
    tree: { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude' } as TerminalTab['tree'],
    activePaneId: 'p1',
    ...over,
  }
}

const report = (paneIds: string[]) => ({
  bootAt: 1, scannedAt: 2, runs: [],
  agents: paneIds.map((paneId) => ({ paneId, sessionId: `s-${paneId}`, tabId: 't1', projectId: 'dom-1', group: null, kind: 'claude' as const, title: paneId, conversationId: null, cutAt: 1, reason: 'x', detectedAt: 2, source: 'transcript' as const })),
})

beforeEach(() => {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {}
  interruptedStore.__set(report([]))
})

describe('sidebar row — Interrupted badge', () => {
  it('shows the trailing glyph only while one of the row\'s panes is marked, after the label', () => {
    const { container } = render(<SidebarTabRow tab={tab()} active={false} onClick={() => {}} />)
    expect(container.querySelector('[data-interrupted]')).toBeNull()
    act(() => interruptedStore.__set(report(['p1'])))
    const glyph = container.querySelector('[data-interrupted]')!
    expect(glyph).not.toBeNull()
    expect(glyph.getAttribute('aria-label')).toMatch(/Interrupted by the restart/)
    const button = container.querySelector('button')!
    const label = button.querySelector('span.truncate')!
    expect(label.compareDocumentPosition(glyph) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    act(() => interruptedStore.__set(report(['other'])))
    expect(container.querySelector('[data-interrupted]')).toBeNull()
  })
})
