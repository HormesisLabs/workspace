/** hr-live-2 §2: one readiness model for Home's load — loading → hydrating → live — and the entry/exit bookkeeping. */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../stores/terminalStore'
import { ENTER_MS, HYDRATION_BUDGET_MS, STAGGER_MS, enterOrder, expectedAgentPanes, homeReadiness, pendingAgents, useArrivals } from './readiness'

const leaf = (id: string, paneKind: string, extra: Record<string, unknown> = {}) => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind, ...extra })
const tab = (id: string, domainId: string | null, group: string | undefined, panes: unknown[]): TerminalTab => ({
  id, domainId, cwd: '/w', title: `Tab ${id}`, group, activePaneId: 'x',
  tree: panes.reduce((a, b, i) => ({ kind: 'branch', id: `br-${id}-${i}`, direction: 'horizontal', a, b })),
} as unknown as TerminalTab)
const tabs = [
  tab('a', 'd1', 'Frontend', [leaf('p1', 'claude'), leaf('p2', 'codex'), leaf('sh', 'shell')]),
  tab('b', 'd1', 'Lead', [leaf('p3', 'claude', { agentIdentity: { name: 'PM', role: 'Lead', source: 'user' } })]),
  tab('c', null, undefined, [leaf('p4', 'claude', { archived: { at: 1 } }), leaf('v', 'view')]),
]

describe('homeReadiness', () => {
  const base = { tabsHydrated: true, expected: 3, arrived: 0, snapshot: true, firstSnapshotAt: 1000, now: 1000 }
  it('is loading until the tab store and the first full snapshot are both in', () => {
    expect(homeReadiness({ ...base, tabsHydrated: false })).toBe('loading')
    expect(homeReadiness({ ...base, snapshot: false, firstSnapshotAt: null })).toBe('loading')
  })
  it('hydrates while saved agents are still to arrive, live once they all have', () => {
    expect(homeReadiness(base)).toBe('hydrating')
    expect(homeReadiness({ ...base, arrived: 2, now: 1400 })).toBe('hydrating')
    expect(homeReadiness({ ...base, arrived: 3 })).toBe('live')
    expect(homeReadiness({ ...base, arrived: 5 })).toBe('live')
  })
  it('goes live when the budget is spent, whoever is missing (< 1.5 s from first paint)', () => {
    expect(HYDRATION_BUDGET_MS).toBeLessThanOrEqual(1500)
    expect(homeReadiness({ ...base, now: 1000 + HYDRATION_BUDGET_MS - 1 })).toBe('hydrating')
    expect(homeReadiness({ ...base, now: 1000 + HYDRATION_BUDGET_MS })).toBe('live')
  })
  it('a layout with no saved agents is live with its first snapshot', () => {
    expect(homeReadiness({ ...base, expected: 0 })).toBe('live')
  })
})

describe('expectedAgentPanes / pendingAgents', () => {
  it('counts claude and codex leaves that are not archived; shells, views and archived panes never arrive', () => {
    const e = expectedAgentPanes(tabs)
    expect(e.total).toBe(3); expect([...e.paneIds].sort()).toEqual(['p1', 'p2', 'p3'])
  })
  it('placeholders carry pane id, project, group and identity so the card lands where the agent will', () => {
    const p = pendingAgents(tabs, ['p2'], id => (id === 'd1' ? 'Billy' : null))
    expect(p.map(a => a.paneId)).toEqual(['p1', 'p3'])
    expect(p[0]).toMatchObject({ sessionId: 'p1', tabId: 'a', projectId: 'd1', projectName: 'Billy', group: 'Frontend', state: 'pending', pending: true, title: 'Tab a' })
    expect(p[1]).toMatchObject({ group: 'Lead', title: 'PM', agentIdentity: { name: 'PM', role: 'Lead' } })
  })
  it('nothing pending once every saved pane has reported', () => {
    expect(pendingAgents(tabs, ['p1', 'p2', 'p3'])).toEqual([])
  })
})

describe('enterOrder', () => {
  it('reads top-to-bottom then left-to-right', () => {
    const o = enterOrder([{ id: 'c', x: 10, y: 100 }, { id: 'a', x: 300, y: 0 }, { id: 'b', x: 0, y: 0 }])
    expect([...o.entries()].sort((x, y) => x[1] - y[1]).map(e => e[0])).toEqual(['b', 'a', 'c'])
  })
})

describe('useArrivals', () => {
  const n = (id: string, x: number, y: number) => ({ id, x, y })
  it('a batch enters together, staggered 20 ms per agent in layout order, and settles after the animation', () => {
    let t = 10_000
    const first = [n('late', 0, 200), n('top-right', 300, 0), n('top-left', 0, 0)]
    const { result, rerender } = renderHook(({ nodes, ready }: { nodes: typeof first; ready: boolean }) => useArrivals(nodes, ready, () => t), { initialProps: { nodes: first, ready: true } })
    expect(result.current.entering('top-left')).toEqual({ delayMs: 0 })
    expect(result.current.entering('top-right')).toEqual({ delayMs: STAGGER_MS })
    expect(result.current.entering('late')).toEqual({ delayMs: 2 * STAGGER_MS })
    expect(STAGGER_MS).toBe(20); expect(ENTER_MS).toBe(220)
    t += ENTER_MS + 2 * STAGGER_MS + 1
    rerender({ nodes: first, ready: true })
    expect(result.current.entering('late')).toBeNull(); expect(result.current.entering('top-left')).toBeNull()
  })
  it('nothing enters while loading; a late arrival after live enters alone with no delay', () => {
    let t = 10_000
    const a = [n('a', 0, 0)]
    const { result, rerender } = renderHook(({ nodes, ready }: { nodes: typeof a; ready: boolean }) => useArrivals(nodes, ready, () => t), { initialProps: { nodes: a, ready: false } })
    expect(result.current.entering('a')).toBeNull()
    rerender({ nodes: a, ready: true })
    expect(result.current.entering('a')).toEqual({ delayMs: 0 })
    t += 5000
    rerender({ nodes: [...a, n('b', 500, 500)], ready: true })
    expect(result.current.entering('a')).toBeNull(); expect(result.current.entering('b')).toEqual({ delayMs: 0 })
  })
  it('a removed agent is kept as a leaving ghost at its last box for the exit animation, then dropped', async () => {
    const both = [n('a', 0, 0), n('b', 100, 0)]
    const { result, rerender } = renderHook(({ nodes }: { nodes: typeof both }) => useArrivals(nodes, true), { initialProps: { nodes: both } })
    expect(result.current.leaving).toEqual([])
    rerender({ nodes: [both[0]] })
    expect(result.current.leaving).toEqual([{ id: 'b', x: 100, y: 0 }])
    await act(() => new Promise(r => setTimeout(r, ENTER_MS + 80)))
    expect(result.current.leaving).toEqual([])
    // Coming back is an arrival again.
    rerender({ nodes: both })
    expect(result.current.entering('b')).toEqual({ delayMs: 0 })
  })
})
