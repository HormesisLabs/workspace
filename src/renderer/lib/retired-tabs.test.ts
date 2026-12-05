import { describe, expect, it } from 'vitest'
import { isRetiredTab, retiredCountsByGroup } from './retired-tabs'
import type { TerminalTab } from '../stores/terminalStore'
import type { LeafNode, SplitNode } from '../../shared/splitTree'

const leaf = (id: string, over: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode)
const split = (a: SplitNode, b: SplitNode): SplitNode => ({ kind: 'branch', id: `b-${a.id}-${b.id}`, direction: 'right', a, b } as SplitNode)
const tab = (id: string, tree: SplitNode, over: Partial<TerminalTab> = {}): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title: id, tree, activePaneId: 'p1', ...over })
const retired = { at: 1, reason: 'retire' as const }
const idle = { at: 1, reason: 'idle' as const }

describe('isRetiredTab', () => {
  it('is a fully archived tab whose every archived leaf was retired', () => {
    expect(isRetiredTab(tab('a', leaf('p1', { archived: retired })))).toBe(true)
    expect(isRetiredTab(tab('b', split(leaf('p1', { archived: retired }), leaf('p2', { archived: retired }))))).toBe(true)
  })
  it('is not: idle-archived, mixed reasons, a live agent beside, a graph-run worker, a live tab', () => {
    expect(isRetiredTab(tab('a', leaf('p1', { archived: idle })))).toBe(false)
    expect(isRetiredTab(tab('b', split(leaf('p1', { archived: retired }), leaf('p2', { archived: idle }))))).toBe(false)
    expect(isRetiredTab(tab('c', split(leaf('p1', { archived: retired }), leaf('p2'))))).toBe(false)
    expect(isRetiredTab(tab('d', leaf('p1', { archived: retired }), { graphRun: { id: 'r', name: 'g' } as TerminalTab['graphRun'] }))).toBe(false)
    expect(isRetiredTab(tab('e', leaf('p1')))).toBe(false)
  })
  it('a retired agent with a live helper shell still reads retired (the agent is what the row stands for)', () => {
    expect(isRetiredTab(tab('a', split(leaf('p1', { archived: retired }), leaf('sh', { paneKind: 'shell' }))))).toBe(true)
  })
})

describe('retiredCountsByGroup', () => {
  it('counts per project::group, ungrouped under Ungrouped, skipping projects without a key', () => {
    const tabs = [
      tab('a', leaf('p1', { archived: retired }), { group: 'Backend' }),
      tab('b', leaf('p1', { archived: retired }), { group: 'Backend' }),
      tab('c', leaf('p1', { archived: retired })),
      tab('d', leaf('p1', { archived: idle }), { group: 'Backend' }),
      tab('e', leaf('p1', { archived: retired }), { group: 'QA', domainId: null }),
    ]
    expect(retiredCountsByGroup(tabs)).toEqual({ 'd1::Backend': 2, 'd1::Ungrouped': 1 })
    expect(retiredCountsByGroup(tabs, () => 'P')).toEqual({ 'P::Backend': 2, 'P::Ungrouped': 1, 'P::QA': 1 })
  })
})
