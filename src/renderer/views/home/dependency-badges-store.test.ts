import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { publishDependencyBadges, sameLists, useBadgeItems, useBadgeItemsFor, useDependencyBadges } from './dependency-badges-store'
import type { AgentWait, HumanAction } from './human-actions'

// 416: unit tests of the store's reads over a given map; the app-level producer that fills it (hand-set.ts) is covered by
// one-set.416 and surfaces-nils.416, so it stays inert here.
vi.mock('./hand-set', () => ({ subscribeHands: () => () => {} }))

const h = (id: string, paneId = 'p1'): HumanAction => ({ id, kind: 'question', paneId, owner: 'Nora', text: `Nora asks: ${id}`, verb: 'Answer in pane', projectKey: 'hw', groupKey: 'hw::Backend' })
const w = (id: string, paneId = 'p1'): AgentWait => ({ id, kind: 'handoff', paneId, otherName: 'Lior', text: 'Waiting for Lior', projectKey: 'hw', groupKey: 'hw::Backend' })

beforeEach(() => useDependencyBadges.setState({ human: new Map(), hands: [], waits: new Map(), at: 0 }))

describe('dependency-badges-store', () => {
  it('publishes once per change and skips identical lists', () => {
    const human = new Map([['pane:p1', [h('a')]], ['group:hw::Backend', [h('a')]]])
    publishDependencyBadges(human, new Map(), 100)
    expect(useDependencyBadges.getState().at).toBe(100)
    publishDependencyBadges(new Map([['pane:p1', [h('a')]], ['group:hw::Backend', [h('a')]]]), new Map(), 200)
    expect(useDependencyBadges.getState().at).toBe(100)
    publishDependencyBadges(new Map([['pane:p1', [h('a'), h('b')]]]), new Map(), 300)
    expect(useDependencyBadges.getState().at).toBe(300)
    expect(sameLists(new Map([['k', [h('a')]]]), new Map([['k', [h('b')]]]))).toBe(false)
    expect(sameLists(new Map([['k', []]]), new Map())).toBe(false)
  })

  it('reads one key with stable empties and unions several keys uniquely', () => {
    publishDependencyBadges(new Map([['pane:p1', [h('a'), h('b')]], ['pane:p2', [h('b', 'p2'), h('c', 'p2')]]]), new Map([['pane:p1', [w('x')]]]))
    const one = renderHook(() => useBadgeItems('pane:p1'))
    expect(one.result.current.human.map(i => i.id)).toEqual(['a', 'b'])
    expect(one.result.current.waits.map(i => i.id)).toEqual(['x'])
    const none = renderHook(() => useBadgeItems('pane:none'))
    const before = none.result.current
    none.rerender()
    expect(none.result.current.human).toBe(before.human)
    const union = renderHook(() => useBadgeItemsFor(['pane:p1', 'pane:p2']))
    expect(union.result.current.human.map(i => i.id)).toEqual(['a', 'b', 'c'])
    const first = union.result.current.human
    union.rerender()
    expect(union.result.current.human).toBe(first)
  })
})
