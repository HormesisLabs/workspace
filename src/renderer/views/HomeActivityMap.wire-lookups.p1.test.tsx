/** P1 W5 (358, the founder's 4 Dec capture: `unitBox` 0.95 s self of 30 s): the map's per-render passes over wires,
 *  packets and port marks look each end up by id, not by scanning every node. Behaviour is unchanged (the wire, packet and
 *  port tests cover what is drawn); this pins the cost: one poll's render reads the node list a bounded number of times,
 *  whatever the number of wires and packets. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import { __resetTraceMemo } from './home/trace-routing'

const now = 1_800_000_000_000
const N = 60
const agents = () => Array.from({ length: N }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}`, state: i % 3 ? 'idle' : 'working', projectId: 'project', projectName: 'Project', group: ['Backend', 'Frontend', 'Testing'][i % 3], lastOutputAt: now - 1000, kind: 'claude' }))
const end = (i: number) => ({ sessionId: `s${i}`, paneId: `p${i}`, tabId: `t${i}`, projectId: 'project', title: `Agent ${i}` })
/** Messages in flight between many pairs: each is a packet on the map and a wire between its two cards. */
const receipts = Array.from({ length: 80 }, (_, k) => ({ id: `m${k}`, at: now - 1000 - k, updatedAt: now - 1000 - k, source: end(k % N), target: end((k * 7 + 1) % N), kind: 'message', status: 'delivered', text: `Brief ${k}`, truncated: false }))
const props = { runs: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }

const domain = { id: 'project', name: 'Project', createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 } as unknown as Domain
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain] }); __resetTraceMemo()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

/** One poll's render with `messages` messages in flight: the node-list scans it makes, and the wires it draws. */
function pollScans(messages: number): { scans: number; wires: number } {
  const tree = (rows = agents()) => <HomeActivityMap {...props} agents={rows as never} receipts={receipts.slice(0, messages) as never} />
  const r = render(tree())
  r.rerender(tree())
  const wires = r.container.querySelectorAll('[data-trace]').length
  // Count every Array.prototype.find the map component itself (HomeActivityMap.tsx) runs over its node list (map nodes: an
  // id, a kind and a placed x) or its agent list during one poll's render. (The model builder's per-message work is
  // separate: it runs only when a poll changes a state, and is not this change.)
  const find = Array.prototype.find
  const isNode = (v: unknown) => !!v && typeof v === 'object' && 'id' in v && 'kind' in v && 'x' in v
  const isAgent = (v: unknown) => !!v && typeof v === 'object' && 'paneId' in v && 'sessionId' in v && 'state' in v
  let scans = 0
  vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], ...args: Parameters<typeof find>) { if (this.length >= N && (isNode(this[0]) || isAgent(this[0])) && /HomeActivityMap\.tsx/.test(new Error().stack?.split('\n').slice(2, 4).join('\n') ?? '')) scans++; return find.apply(this, args) })
  r.rerender(tree(agents().map((a, i) => i ? a : { ...a, state: 'working' })))
  vi.mocked(Array.prototype.find).mockRestore()
  cleanup(); __resetTraceMemo()
  return { scans, wires }
}

describe('P1 W5 · wire ends are looked up, not searched for', () => {
  it('four times the messages (more wires, more packets) cost a poll no more node-list scans in the map', () => {
    const few = pollScans(20), many = pollScans(80)
    expect(many.wires - few.wires, 'fixture check: more messages draw more wires').toBeGreaterThan(10)
    // Base: two scans per drawn wire, per hover candidate and per packet end, on every render: on his map, tens of thousands.
    expect(many.scans - few.scans, `node-list scans: ${few.scans} at ${few.wires} wires, ${many.scans} at ${many.wires}`).toBeLessThanOrEqual(2)
  })
})
