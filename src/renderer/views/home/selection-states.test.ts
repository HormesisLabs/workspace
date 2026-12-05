import { describe, expect, it } from 'vitest'
import type { HomeMapLink, HomeMapNode } from '../home-map-model'
import { headerLayoutKey } from '../home-layout'
import { relatedContainerCounts, selectionRelations } from './selection-states'

const agent = (id: string, title: string, group = 'Backend', projectKey = 'p'): HomeMapNode => ({ id, kind: 'agent', title, project: 'P', projectKey, x: 0, y: 0, state: 'working', agent: { paneId: id, sessionId: id, title, group } } as unknown as HomeMapNode)
const nodes = [agent('pm', 'PM', 'Lead'), agent('big', 'BIG LEAD', 'Lead'), agent('sam', 'Sam'), agent('kip', 'Kip'), agent('ivy', 'Ivy', 'Frontend')]
const traffic = (from: string, to: string): HomeMapLink => ({ from, to, kind: 'message', traffic: [{ from, to, kind: 'message' }] })
const dirs = (f: number, r: number) => () => ({ forward: f, reverse: r })

describe('selectionRelations (Addendum 10)', () => {
  it('returns nothing without a selection, and never relates the selection to itself', () => {
    expect(selectionRelations(undefined, nodes, [traffic('big', 'pm')], [], dirs(1, 0)).size).toBe(0)
    expect(selectionRelations('pm', nodes, [{ from: 'pm', to: 'pm', kind: 'manages' }], [], dirs(0, 0)).size).toBe(0)
  })
  it('reads message direction from the related object and says it in plain words', () => {
    const r = selectionRelations('pm', nodes, [traffic('big', 'pm')], [], dirs(2, 0))
    expect(r.get('big')).toEqual([{ kind: 'sends-to', sentence: 'BIG LEAD sent 2 messages to PM' }])
    const back = selectionRelations('pm', nodes, [traffic('pm', 'big')], [], dirs(1, 0))
    expect(back.get('big')![0]).toEqual({ kind: 'receives-from', sentence: 'PM sent 1 message to BIG LEAD' })
    expect(selectionRelations('pm', nodes, [traffic('pm', 'big')], [], dirs(2, 3)).get('big')![0].kind).toBe('messages')
  })
  it('maps structural links and waits, most urgent first', () => {
    const links: HomeMapLink[] = [{ from: 'sam', to: 'pm', kind: 'verification' }, { from: 'pm', to: 'kip', kind: 'manages' }, { from: 'ivy', to: 'pm', kind: 'dependency' }]
    const r = selectionRelations('pm', nodes, links, [{ from: 'pm', to: 'sam' }, { from: 'kip', to: 'pm' }], dirs(0, 0))
    expect(r.get('sam')!.map(x => x.kind)).toEqual(['blocks', 'reviews'])
    expect(r.get('sam')![1].sentence).toBe('Sam checks PM')
    expect(r.get('kip')!.map(x => x.kind)).toEqual(['blocked-by', 'coordinated-by'])
    expect(r.get('ivy')![0]).toEqual({ kind: 'needed-by', sentence: 'PM depends on Ivy' })
  })
  it('a collapsed group stands in for its members in plain words', () => {
    const group = { id: 'g', kind: 'group', title: 'Backend', project: 'P', projectKey: 'p', x: 0, y: 0, state: 'idle', group: { key: 'p::Backend' } } as unknown as HomeMapNode
    const r = selectionRelations('pm', [...nodes, group], [traffic('g', 'pm')], [], dirs(1, 0))
    expect(r.get('g')![0].sentence).toBe('Someone in Backend sent 1 message to PM')
  })
  it('ignores links that do not touch the selection', () => {
    expect(selectionRelations('pm', nodes, [traffic('sam', 'kip')], [{ from: 'sam', to: 'kip' }], dirs(1, 1)).size).toBe(0)
  })
})

describe('relatedContainerCounts', () => {
  it('counts related members per group and project container (no outline on containers, only a count)', () => {
    const r = selectionRelations('pm', nodes, [traffic('sam', 'pm'), traffic('kip', 'pm'), traffic('ivy', 'pm')], [], dirs(1, 0))
    const c = relatedContainerCounts(r, nodes)
    expect(c.get(headerLayoutKey('group', 'p::Backend'))).toBe(2)
    expect(c.get(headerLayoutKey('group', 'p::Frontend'))).toBe(1)
    expect(c.get(headerLayoutKey('project', 'p'))).toBe(3)
  })
})
