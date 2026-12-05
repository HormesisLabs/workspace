/** 674 · the sidebar's "Asleep (N)" row (PM ruling 2): agents asleep a day or more, with nothing waiting on them, fold
 *  into one collapsed row per project; a real lead only when its project has no live agent; the main lead, a permanent
 *  agent and an open lane's owner never. Under a day an asleep tab stays in its group with the moon, as before. The
 *  same rule as Home's ☾ chip (lib/asleep-age.ts). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectTabTree } from './WorkspaceLayout'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { lanesStore } from '../stores/lanes'
import { useHome } from '../lib/open-home'
import type { LeafNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'
import type { LaneRecord } from '../../shared/lanes'

const H = 3_600_000, D = 24 * H
const asleep = (ago: number) => ({ at: Date.now() - ago, reason: 'suspend' as const })
const leaf = (id: string, over: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over }) as LeafNode
const tab = (id: string, l: LeafNode, group: string | undefined): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title: id, tree: l, activePaneId: l.id, ...(group ? { group } : {}) })
const who = (role: string, source: 'user' | 'automatic' = 'automatic') => ({ name: `X — ${role}`, role, source })
const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain

function hydrate(tabs: TerminalTab[]) {
  useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), tabsByDomain: { d1: tabs.map((t) => t.id) }, activeTabByDomain: { d1: null } })
}
const inAsleepRow = (container: HTMLElement, id: string) => !!container.querySelector(`[data-asleep-row] [data-tab-row="${id}"]`)
const listed = (container: HTMLElement, id: string) => !!container.querySelector(`[data-tab-row="${id}"]`)

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  lanesStore.__set([])
  useHome.setState({ open: false, terminal: undefined })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []), archive: { counts: vi.fn(async () => null) }, tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})
afterEach(() => cleanup())

const fleet = (o: { live?: boolean } = {}) => [
  tab('big', leaf('big', o.live === false ? { archived: asleep(3 * D), mainLead: true } as Partial<LeafNode> : {}), 'Lead'),
  tab('v41', leaf('v41', { agentIdentity: who('v41.1 Lead', 'user'), spawnedByPaneId: 'big', archived: asleep(13 * D) }), 'Lead'),
  tab('ui', leaf('ui', { agentIdentity: who('UI Lead (mail client)', 'user'), spawnedByPaneId: 'big', archived: asleep(2 * D) }), 'Lead'),
  tab('consultant', leaf('consultant', { agentIdentity: who('Consultant (Fable)'), spawnedByPaneId: 'big', archived: asleep(3 * D) }), 'Lead'),
  tab('planner', leaf('planner', { agentIdentity: who('Planner'), spawnedByPaneId: 'big', archived: asleep(2 * H) }), 'Lead'),
  tab('owner', leaf('owner', { agentIdentity: who('Owner'), permaAgentId: 'morning-card', archived: asleep(3 * D) }), 'Ops'),
  tab('builder', leaf('builder', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', archived: asleep(4 * D) }), 'Backend'),
  tab('reviewer', leaf('reviewer', { agentIdentity: who('Reviewer (Codex)'), spawnedByPaneId: 'big', archived: asleep(4 * D) }), 'Testing'),
]

describe('674 · the sidebar Asleep row', () => {
  it('a live project: helpers and workers asleep a day, and leads asleep a week (founder pick c759faa9), fold into one collapsed row; leads asleep under a week, recent sleepers, perma and an open lane\'s owner stay', () => {
    lanesStore.__set([{ id: 'auto/x', state: 'working', owner: { paneId: 'builder' }, reviewer: { paneId: 'pending:reviewer' } } as unknown as LaneRecord])
    hydrate(fleet())
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    const header = screen.getByRole('button', { name: /Asleep\s*3/ })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    for (const id of ['big', 'ui', 'planner', 'owner', 'builder']) expect(listed(container, id), id).toBe(true)
    expect(listed(container, 'consultant')).toBe(false)
    fireEvent.click(header)
    expect(inAsleepRow(container, 'consultant')).toBe(true)
    expect(inAsleepRow(container, 'reviewer')).toBe(true)
    expect(inAsleepRow(container, 'v41')).toBe(true)
    expect(inAsleepRow(container, 'ui')).toBe(false)
  })

  it('a pane the human pinned on Home ("Keep visible") never folds', () => {
    localStorage.setItem('home-pinned-agents', JSON.stringify(['reviewer']))
    hydrate(fleet())
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    // The consultant, the builder (no open lane here) and the week-old lead fold; the pinned reviewer stays.
    expect(screen.getByRole("button", { name: /Asleep\s*3/ })).toBeTruthy()
    expect(listed(container, 'reviewer')).toBe(true)
  })

  it('a project with no live agent: its real leads asleep a day fold too; the main lead does not', () => {
    hydrate(fleet({ live: false }))
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Asleep\s*\d/ }))
    expect(inAsleepRow(container, 'ui')).toBe(true)
    expect(inAsleepRow(container, 'big')).toBe(false)
    expect(listed(container, 'big')).toBe(true)
  })
})

describe('674 r2 (review) · the sidebar Asleep row', () => {
  it('a pending message keeps both its ends out of the Asleep row once the receipts are read', async () => {
    const receipt = { id: 'held', kind: 'message', status: 'pending', at: Date.now(), source: { paneId: 'big' }, target: { paneId: 'builder' } }
    Object.assign(window.workspace, { agentInteractions: vi.fn(async () => [receipt]) })
    hydrate(fleet())
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    await waitFor(() => expect(listed(container, 'builder')).toBe(true))
    expect(screen.getByRole('button', { name: /Asleep\s*3/ })).toBeTruthy()
  })

  it('an in-flight lane keeps its assigned reviewer as well as its owner', () => {
    lanesStore.__set([{ id: 'open', state: 'working', owner: { paneId: 'builder' }, reviewer: { paneId: 'reviewer' } } as unknown as LaneRecord])
    hydrate(fleet())
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(listed(container, 'builder')).toBe(true)
    expect(listed(container, 'reviewer')).toBe(true)
  })

  it('a live Antigravity agent makes the project live: its lead asleep two days stays in place', () => {
    const tabs = fleet({ live: false })
    tabs.push(tab('agy', leaf('agy', { paneKind: 'antigravity' } as Partial<LeafNode>), 'Agents'))
    hydrate(tabs)
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(listed(container, 'ui')).toBe(true)
  })

  it('a mounted tree re-files a sleeper when it crosses a day asleep, with nothing else changing', async () => {
    vi.useFakeTimers()
    try {
      const t0 = new Date('2026-11-20T12:00:00Z').getTime()
      vi.setSystemTime(t0)
      hydrate([tab('big', leaf('big'), 'Lead'), tab('soon', leaf('soon', { archived: { at: t0 - D + 60_000, reason: 'suspend' } }), 'Backend')])
      const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
      expect(listed(container, 'soon')).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000) })
      expect(listed(container, 'soon')).toBe(false)
      expect(screen.getByRole('button', { name: /Asleep\s*1/ })).toBeTruthy()
    } finally { vi.useRealTimers() }
  })
})
