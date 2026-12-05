import { render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalTabs } from './components/terminal/TerminalTabs'
import { SidebarTabRow } from './layouts/WorkspaceLayout'
import { RecentAgents, type RecentAgentRow } from './components/sidebar/RecentAgents'
import { __resetAgentPaneStates } from './stores/agentPaneStates'
import type { TerminalTab } from './stores/terminalStore'
import type { Domain } from '../shared/types'

vi.mock('./lib/agent-availability', () => ({ useAgentAvailable: () => true, fetchAgentAvailability: async () => [] }))
vi.mock('./lib/show-groups-in-strip', () => ({ useShowGroupsInTabStrip: () => false }))

/**
 * N3 (359, founder 5 Dec: "why am I not seeing the marketing agent, or which is it?"). the agent's real shape: a lead with a
 * recorded role ("Marketing Lead", source user) whose tab title is Claude Code's own terminal title, her last task. The
 * tab strip, Recent and the project tree's hover named her by that task. Now they name her by her role; the task is
 * secondary (hover), and a name the human set always wins.
 */
const UMA_ID = { name: 'Uma D. — Marketing Lead', role: 'Marketing Lead', source: 'user' as const }
const uma = (over: Partial<TerminalTab> = {}, leaf: Record<string, unknown> = { agentIdentity: UMA_ID }): TerminalTab => ({
  id: 'f1f20815', domainId: 'mk', cwd: '/Work/HomeroomMarketing', title: '✳ Hormesis Marketing format study', group: 'Lead',
  activePaneId: '4253f5ae', tree: { kind: 'leaf', id: '4253f5ae', sessionId: 's-uma', paneKind: 'claude', ...leaf } as TerminalTab['tree'], ...over,
})
const strip = { activeId: 'f1f20815', onSelect: vi.fn(), onClose: vi.fn() }

beforeEach(() => {
  __resetAgentPaneStates()
  try { localStorage.clear() } catch { /* private mode */ }
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {}
  Element.prototype.scrollIntoView = vi.fn()
})

describe('N3: the tab strip names a role lead by its role', () => {
  it('her chip reads "Uma D. — Marketing Lead"; the task is in its hover', () => {
    render(<TerminalTabs {...strip} tabs={[uma()]} />)
    expect(screen.getByText('Uma D. — Marketing Lead')).toBeInTheDocument()
    expect(screen.queryByText(/Hormesis Marketing format study/)).toBeNull()
    expect(screen.getByText('Uma D. — Marketing Lead').closest('[title]')!.getAttribute('title')).toBe('Last task: Hormesis Marketing format study\n/Work/HomeroomMarketing')
  })

  it('a promotion with no new title re-renders the chip (identity is part of the strip key)', () => {
    const { rerender } = render(<TerminalTabs {...strip} tabs={[uma({}, {})]} />)
    expect(screen.getByText('✳ Hormesis Marketing format study')).toBeInTheDocument()
    rerender(<TerminalTabs {...strip} tabs={[uma()]} />)
    expect(screen.getByText('Uma D. — Marketing Lead')).toBeInTheDocument()
  })

  it("r1: the tab's only agent names it in either split order; several agents keep the composite title", () => {
    const lead = uma().tree
    const shell = { kind: 'leaf', id: 'sh', sessionId: 's-sh', paneKind: 'shell' }
    const worker = { kind: 'leaf', id: 'cx', sessionId: 's-cx', paneKind: 'codex', agentIdentity: { name: 'Ben G. — Billing tests', role: 'Billing tests', source: 'automatic' } }
    const split = (a: unknown, b: unknown) => ({ kind: 'branch', id: 'sp', direction: 'right', a, b }) as unknown as TerminalTab['tree']
    render(<TerminalTabs {...strip} tabs={[
      uma({ id: 't-lead-shell', title: 'Launch copy', tree: split(lead, shell) }),
      uma({ id: 't-shell-lead', title: 'Launch copy', tree: split(shell, lead) }),
      uma({ id: 't-two-agents', title: 'Launch copy · Billing tests', tree: split(lead, worker) }),
    ]} />)
    expect(screen.getAllByText('Uma D. — Marketing Lead')).toHaveLength(2)
    for (const chip of screen.getAllByText('Uma D. — Marketing Lead')) expect(chip.closest('[title]')!.getAttribute('title')).toBe('Last task: Launch copy\n/Work/HomeroomMarketing')
    const composite = screen.getByText('Launch copy · Billing tests')
    expect(composite.closest('[title]')!.getAttribute('title')).toBe('/Work/HomeroomMarketing')
  })

  it('a name the human set wins, and a worker keeps its title', () => {
    render(<TerminalTabs {...strip} tabs={[uma({ title: 'BirdBite marketing', userRenamed: true }),
      uma({ id: 'a49fdaca', title: 'BirdBite marketing (reports to Uma)', group: 'Marketing' }, { id: 'b0f61c79', agentIdentity: { name: 'Uma A. (4) — BirdBite marketing', role: 'BirdBite marketing', source: 'automatic' } })]} />)
    expect(screen.getByText('BirdBite marketing')).toBeInTheDocument()
    expect(screen.getByText('BirdBite marketing (reports to Uma)')).toBeInTheDocument()
    expect(screen.queryByText('Uma D. — Marketing Lead')).toBeNull()
  })
})

describe('N3: the project tree row keeps her name and moves the task to its hover', () => {
  it('hover: her name, then "Last task: …" (it was the bare task)', () => {
    const { container } = render(<SidebarTabRow tab={uma()} active={false} onClick={() => {}} />)
    const row = container.querySelector('[data-tab-row="f1f20815"]')!
    expect(row.textContent).toContain('Uma D. — Marketing Lead')
    expect(row.getAttribute('title')).toBe('Uma D. — Marketing Lead\nLast task: Hormesis Marketing format study')
  })

  it('a tab the human renamed keeps his name, in the row and in its hover', () => {
    const { container } = render(<SidebarTabRow tab={uma({ title: 'BirdBite marketing', userRenamed: true })} active={false} onClick={() => {}} />)
    const row = container.querySelector('[data-tab-row="f1f20815"]')!
    expect(row.textContent).toContain('BirdBite marketing')
    expect(row.getAttribute('title')).toBe('BirdBite marketing')
  })
})

describe('N3: Recent shows the row main names, with the last task in the hover', () => {
  const DOMAINS = [{ id: 'mk', name: 'HomeroomMarketing', icon: null }] as Domain[]
  it('her row reads her role name; the hover adds "Last task: …"', async () => {
    const rows: RecentAgentRow[] = [{ tabId: 'f1f20815', domainId: 'mk', projectName: 'HomeroomMarketing', title: 'Uma D. — Marketing Lead', task: 'Hormesis Marketing format study', lastInteractionAt: 1, sessionIds: ['s-uma'] }]
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { recentAgentTabs: vi.fn(async () => rows), agentPanes: vi.fn(async () => []) }
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await waitFor(() => expect(container.querySelector('[data-recent-row="f1f20815"]')).not.toBeNull())
    const row = container.querySelector('[data-recent-row="f1f20815"]')!
    expect(row.textContent).toContain('Uma D. — Marketing Lead')
    expect(row.getAttribute('title')).toBe('HomeroomMarketing · Uma D. — Marketing Lead\nLast task: Hormesis Marketing format study')
  })
})
