import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectTabTree } from './WorkspaceLayout'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { useHome } from '../lib/open-home'
import type { LeafNode, SplitNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

/**
 * Retired tabs (docs/PLAN-AUTO-RETIRE.md) stay under their group as one
 * collapsed "Retired · N" row; idle-archived tabs still go to the project's
 * Archived group. Resume unarchives every archived leaf and opens the tab.
 */

const retired = { at: Date.now() - 3 * 3600_000, reason: 'retire' as const }
const idle = { at: Date.now() - 3 * 3600_000, reason: 'idle' as const }

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode
}
function tab(id: string, tree: SplitNode, over: Partial<TerminalTab> = {}): TerminalTab {
  return { id, domainId: 'd1', cwd: '/w', title: id, tree, activePaneId: 'p1', ...over }
}

let unarchivePane: ReturnType<typeof vi.fn>

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  useHome.setState({ open: false, terminal: undefined })
  unarchivePane = vi.fn(async () => ({ ok: true, sessionId: 'fresh' }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {}, unarchivePane },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})

afterEach(() => cleanup())

const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain

function hydrate(tabs: TerminalTab[], active: string | null = null) {
  useTerminalStore.getState().hydrate({
    tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
    tabsByDomain: { d1: tabs.map((t) => t.id) },
    activeTabByDomain: { d1: active },
  })
}

describe('ProjectTabTree — the group\'s Retired row', () => {
  it('keeps retired tabs under their group as a collapsed count; Archived-tier ones still fall to Archived', () => {
    hydrate([
      tab('live', leaf('p1'), { group: 'Backend' }),
      tab('ret-a', leaf('p1', { archived: retired }), { group: 'Backend' }),
      tab('ret-b', leaf('p1', { archived: retired }), { group: 'Backend' }),
      // 319: an idle-archived (asleep) agent falls to Archived once it is in the Archived tier (a day asleep, nothing open).
      tab('old', leaf('p1', { archived: { ...idle, archivedTierAt: Date.now() } }), { group: 'Backend' }),
    ])
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(screen.getByTitle('Backend')).toBeTruthy()
    const row = screen.getByRole('button', { name: /Retired\s*2/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-retired-row]')?.getAttribute('data-count')).toBe('2')
    // Collapsed: the retired rows are not listed; the live neighbour is; the idle one is in Archived.
    expect(container.querySelector('[data-tab-row="ret-a"]')).toBeNull()
    expect(container.querySelector('[data-tab-row="live"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Archived\s*1/ })).toBeTruthy()

    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-tab-row="ret-a"]')).toBeTruthy()
    expect(container.querySelector('[data-tab-row="ret-b"]')).toBeTruthy()
  })

  it('a group with only retired members still renders, with its Retired row', () => {
    hydrate([tab('ret-a', leaf('p1', { archived: retired }), { group: 'QA' })])
    render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(screen.getByTitle('QA')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Retired\s*1/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Archived\s*\d/ })).toBeNull()
  })

  it('an ungrouped retired tab has no group to sit under: it goes to Archived like before', () => {
    hydrate([tab('ret-a', leaf('p1', { archived: retired }))])
    render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(screen.queryByRole('button', { name: /Retired/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Archived\s*1/ })).toBeTruthy()
  })

  it('Resume unarchives each archived leaf of that tab and opens it', async () => {
    hydrate([
      tab('ret-a', leaf('p1', { archived: retired }), { group: 'Backend' }),
      tab('ret-b', leaf('p1', { archived: retired }), { group: 'Backend' }),
    ])
    const setActive = vi.spyOn(useTerminalStore.getState(), 'setActiveTab').mockResolvedValue(undefined as never)
    render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Retired\s*2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Resume ret-b' }))
    await waitFor(() => expect(unarchivePane).toHaveBeenCalledWith('ret-b', 'p1'))
    expect(unarchivePane).toHaveBeenCalledTimes(1)
    // 359 N1: an agent opens beside the map: Home with the resumed agent docked, never the full tab view.
    await waitFor(() => expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 'ret-b', paneId: 'p1' } }))
    expect(setActive).not.toHaveBeenCalled()
    setActive.mockRestore()
  })

  it('a refused resume says so in the row instead of opening the tab', async () => {
    unarchivePane.mockResolvedValue({ ok: false, error: 'terminal budget' })
    hydrate([tab('ret-a', leaf('p1', { archived: retired }), { group: 'Backend' })])
    const setActive = vi.spyOn(useTerminalStore.getState(), 'setActiveTab').mockResolvedValue(undefined as never)
    render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Retired\s*1/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Resume ret-a' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/ret-a: terminal budget/))
    expect(setActive).not.toHaveBeenCalled()
    setActive.mockRestore()
  })
})
