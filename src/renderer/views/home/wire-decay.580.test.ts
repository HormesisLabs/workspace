/** 580: what stays on the map at rest. Age and state decide, never a count (founder, 5 Nov). */
import { describe, expect, it } from 'vitest'
import { WIRE_QUIET_MS } from '../../../shared/wire-quiet'
import type { HomeMapLink } from '../home-map-model'
import { nextRouteView, wireInView, wireStays } from './wire-decay'

const NOW = 1_800_000_000_000
const MIN = 60_000
const family = (over: Partial<HomeMapLink> & { lastAt?: number; plannedKinds?: string[] }): HomeMapLink => {
  const { lastAt, plannedKinds = [], ...rest } = over
  return { from: 'a', to: 'b', kind: 'message', planned: plannedKinds.map(kind => ({ from: 'a', to: 'b', kind })), connections: lastAt === undefined ? [] : [{ lastAt }], ...rest } as unknown as HomeMapLink
}

describe('wireStays', () => {
  it('a connection stays for the quiet window after its last message, then leaves', () => {
    expect(wireStays(family({ lastAt: NOW - WIRE_QUIET_MS }), NOW)).toBe(true)
    expect(wireStays(family({ lastAt: NOW - WIRE_QUIET_MS - 1 }), NOW)).toBe(false)
  })
  it('the newest message on a pair decides, across both directions', () => {
    const l = { ...family({ lastAt: NOW - 5 * WIRE_QUIET_MS }), connections: [{ lastAt: NOW - 5 * WIRE_QUIET_MS }, { lastAt: NOW - MIN }] } as unknown as HomeMapLink
    expect(wireStays(l, NOW)).toBe(true)
  })
  it('one message is enough: no count decides (the old rule asked for three)', () => {
    expect(wireStays(family({ lastAt: NOW - MIN, count: 1, emerging: false }), NOW)).toBe(true)
  })
  it('a request main says is still waiting stays past the window, and leaves once it is not', () => {
    const old = NOW - 10 * WIRE_QUIET_MS
    expect(wireStays(family({ lastAt: old, waited: true }), NOW)).toBe(true)
    expect(wireStays(family({ lastAt: old, unresolved: 2 }), NOW)).toBe(false)
  })
  it('a coordinator waiting on its run stays', () => {
    expect(wireStays(family({ plannedKinds: ['manages'], waiting: true }), NOW)).toBe(true)
  })
  it('run structure is state, not traffic: it never ages out', () => {
    for (const kind of ['manages', 'dependency', 'verification', 'contains']) expect(wireStays(family({ plannedKinds: [kind] }), NOW), kind).toBe(true)
  })
  it('a creator line follows the quiet rule; the switch keeps it for good', () => {
    const quiet = family({ plannedKinds: ['spawned'], lastAt: NOW - 2 * WIRE_QUIET_MS }), silent = family({ plannedKinds: ['spawned'] })
    expect(wireStays(quiet, NOW)).toBe(false)
    expect(wireStays(silent, NOW)).toBe(false)
    expect(wireStays(family({ plannedKinds: ['spawned'], lastAt: NOW - MIN }), NOW)).toBe(true)
    expect(wireStays(quiet, NOW, false)).toBe(true)
    expect(wireStays(silent, NOW, false)).toBe(true)
  })
})

describe('off-screen wires', () => {
  const box = (left: number, top: number, right = left + 100, bottom = top + 100) => ({ left, top, right, bottom })
  const view = box(0, 0, 1000, 1000)
  it('a wire is in view when the box around its two cards touches the view', () => {
    expect(wireInView(box(10, 10), box(5000, 5000), view)).toBe(true)
    expect(wireInView(box(-5000, 500), box(5000, 500), view), 'both ends off-screen, the line crosses').toBe(true)
    expect(wireInView(box(2000, 2000), box(3000, 3000), view)).toBe(false)
  })
  it('the routed area holds still inside its margin, so a small pan routes nothing and moves no wire', () => {
    const first = nextRouteView(undefined, view)
    expect(first).toEqual(box(-1000, -1000, 2000, 2000))
    expect(nextRouteView(first, box(400, 0, 1400, 1000))).toBe(first)
  })
  it('leaving the routed area re-centres it once', () => {
    const first = nextRouteView(undefined, view)
    expect(nextRouteView(first, box(1500, 0, 2500, 1000))).toEqual(box(500, -1000, 3500, 2000))
  })
  it('a map with no size yet culls nothing', () => {
    expect(nextRouteView(undefined, box(0, 0, 0, 0))).toBeUndefined()
    expect(wireInView(box(2000, 2000), box(3000, 3000), undefined)).toBe(true)
  })
})
