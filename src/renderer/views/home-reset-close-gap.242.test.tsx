/** 242 (the founder on card f8af383f, "why does the before look more compacted?"; PM ruling, tight-by-default): when a Reset makes a group
 *  smaller, the groups below it move up to close the gap (and those to its right move left): by exactly the space it freed, no further,
 *  within the same project, keeping their order and layout; the project then shrinks to fit. Symmetric with 235c's push. Before, the
 *  siblings kept their place and a void stayed under the reset group (LogRaven: Testing 324 → 156 high, Design 170 px below it). */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { homeCompress } from './home-compress'
import { homeContainers, type HomeContainer } from './home-containers'
import { HOME_LAYOUT_KEY, arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { reconcileHomeMembership } from './home-layout-engine'
import { FIXTURES, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import type { HomeMapModel } from './home-map-model'
import { useHomeLayout } from './useHomeLayout'

const AREA = { width: 1272, height: 845 }
afterEach(() => { cleanup(); localStorage.clear() })
function drawnContainers(raw: HomeMapModel, doc: HomeLayout): Map<string, HomeContainer> {
  const layout = reconcileHomeMembership(raw, structuredClone(doc))
  return new Map(homeContainers(homeCompress(arrangeHome(raw, layout), layout).model, layout.sizes).map(c => [c.key, c]))
}
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
const CASES: Array<[string, () => Scene]> = [['founder layout (captured140)', founder], ...FIXTURES.map(f => [f.name, f.build] as [string, () => Scene])]
const groupsOf = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'group' && !g.collapsed).map(g => headerLayoutKey('group', g.key))
const overlapX = (a: HomeContainer, b: HomeContainer) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5
const overlapY = (a: HomeContainer, b: HomeContainer) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5
const hit = (a: HomeContainer, b: HomeContainer) => overlapX(a, b) && overlapY(a, b)

function resetOnce(s: Scene, key: string) {
  const raw = rawModel(s), before = drawnContainers(raw, s.layout)
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
  act(() => result.current.toggleSelected(key))
  act(() => result.current.resetScope!(AREA))
  const doc = localStorage.getItem(HOME_LAYOUT_KEY)!
  unmount(); localStorage.clear()
  return { before, after: drawnContainers(raw, readLayout(doc)), doc }
}

describe('242: when a Reset makes a group smaller, the groups below move up to close the gap', () => {
  let shrinks = 0
  it.each(CASES)('%s: every expanded group: the gap under (and beside) a shrunk group closes by what it freed; nothing else moves; no overlap; the project shrinks to fit', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of groupsOf(probe)) {
      const s = build(); mount(s)
      const { before, after } = resetOnce(s, key)
      const b = before.get(key), a = after.get(key)
      if (!b || !a) continue
      const freed = { x: Math.max(0, b.right - a.right), y: Math.max(0, b.bottom - a.bottom) }
      if (freed.y > .5 || freed.x > .5) shrinks++
      const sibs = [...before.values()].filter(c => c.key !== key && c.kind !== 'project' && c.projectKey === b.projectKey)
      // Below: the whole column under the reset group (its horizontal span) moves up together; right: the row beside it moves left.
      const below = sibs.filter(c => c.top >= b.bottom - .5 && overlapX(c, b)), right = sibs.filter(c => c.left >= b.right - .5 && overlapY(c, b))
      const grew = { x: Math.max(0, a.right - b.right), y: Math.max(0, a.bottom - b.bottom) }
      for (const n of sibs) {
        const na = after.get(n.key); if (!na) continue
        const dx = na.left - n.left, dy = na.top - n.top
        // Up/left: only what sits below/right, by no more than was freed (a pull may stop short at something that stays).
        // Down/right: 235c's push, by no more than the reset group grew.
        const minY = below.includes(n) ? -freed.y : 0, minX = right.includes(n) ? -freed.x : 0
        if (dy < minY - .5 || dx < minX - .5 || dy > grew.y + .5 || dx > grew.x + .5) bad.push(`${key}: sibling ${n.key} moved (${Math.round(dx)},${Math.round(dy)}); freed (${Math.round(freed.x)},${Math.round(freed.y)}), grew (${Math.round(grew.x)},${Math.round(grew.y)})`)
      }
      // The gap closes: the nearest group below keeps the gap it had to the reset group (unless something that stays blocks it).
      const next = below.toSorted((p, q) => p.top - q.top)[0]
      if (next && freed.y > .5) {
        const na = after.get(next.key)!, blocked = sibs.some(t => !below.includes(t) && overlapX(t, next) && t.bottom <= next.top + .5 && t.bottom > next.top - freed.y - .5)
        if (!blocked && Math.abs((na.top - a.bottom) - (next.top - b.bottom)) > .5) bad.push(`${key}: gap to ${next.key} was ${Math.round(next.top - b.bottom)}, now ${Math.round(na.top - a.bottom)}`)
      }
      for (const n of sibs) { const na = after.get(n.key); if (na && hit(a, na)) bad.push(`${key}: overlaps ${n.key} after Reset`) }
      for (const [i, p] of sibs.entries()) for (const q of sibs.slice(i + 1)) { const pa = after.get(p.key), qa = after.get(q.key); if (pa && qa && hit(pa, qa) && !hit(p, q)) bad.push(`${key}: ${p.key} now overlaps ${q.key}`) }
      // Never across projects: other projects' groups move only with their project.
      for (const n of before.values()) {
        if (n.kind === 'project' || n.projectKey === b.projectKey) continue
        const na = after.get(n.key), p = before.get(headerLayoutKey('project', n.projectKey)), pa = after.get(headerLayoutKey('project', n.projectKey))
        if (na && p && pa && (Math.abs(na.left - n.left - (pa.left - p.left)) > .5 || Math.abs(na.top - n.top - (pa.top - p.top)) > .5)) bad.push(`${key}: ${n.key} of another project moved`)
      }
      // The project shrinks to fit (never grows from a shrink).
      const P = before.get(headerLayoutKey('project', b.projectKey)), Pa = after.get(headerLayoutKey('project', b.projectKey))
      if (P && Pa && freed.y > .5 && a.right <= b.right + .5 && Pa.bottom > P.bottom + .5) bad.push(`${key}: project grew ${Math.round(P.bottom - P.top)} → ${Math.round(Pa.bottom - Pa.top)}`)
    }
    expect(bad.slice(0, 12), `${bad.length} violations`).toEqual([])
  }, 300_000)
  it('the probe is not vacuous: some Resets shrank a group', () => expect(shrinks).toBeGreaterThan(0))
})

describe('242: when a resize makes a group smaller, the groups below move up to close the gap', () => {
  let shrinks = 0
  it.each(CASES)('%s: every expanded group resized 60 px shorter (⌥, packing its cards): the gap under it closes by what it freed; no overlap', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of groupsOf(probe)) {
      const s = build(); mount(s)
      const raw = rawModel(s), before = drawnContainers(raw, s.layout), b = before.get(key)
      if (!b) continue
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
      const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
      act(() => result.current.resizeContainer(`${key}:expanded`, b.right - b.left, b.bottom - b.top - 60, true))
      const after = drawnContainers(raw, readLayout(localStorage.getItem(HOME_LAYOUT_KEY)))
      unmount(); localStorage.clear()
      const a = after.get(key)!, freed = Math.max(0, b.bottom - a.bottom)
      if (freed < .5) continue
      shrinks++
      const sibs = [...before.values()].filter(c => c.key !== key && c.kind !== 'project' && c.projectKey === b.projectKey)
      const below = sibs.filter(c => c.top >= b.bottom - .5 && overlapX(c, b)), next = below.toSorted((p, q) => p.top - q.top)[0]
      if (next) {
        const na = after.get(next.key)!, blocked = sibs.some(t => !below.includes(t) && overlapX(t, next) && t.bottom <= next.top + .5 && t.bottom > next.top - freed - .5)
        if (!blocked && Math.abs((na.top - a.bottom) - (next.top - b.bottom)) > .5) bad.push(`${key}: gap to ${next.key} was ${Math.round(next.top - b.bottom)}, now ${Math.round(na.top - a.bottom)} (freed ${Math.round(freed)})`)
      }
      for (const n of sibs) { const na = after.get(n.key); if (na && hit(a, na)) bad.push(`${key}: overlaps ${n.key} after the resize`) }
    }
    expect(bad.slice(0, 12), `${bad.length} violations`).toEqual([])
  }, 300_000)
  it('the probe is not vacuous: some resizes shrank a group', () => expect(shrinks).toBeGreaterThan(0))
})

describe('242: pullInto (pure)', () => {
  const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
  it('the column under a shrunk box moves up by exactly what it freed; the row beside it left; nothing else', async () => {
    const { pullInto } = await import('./home/reset-in-place')
    const was = r(0, 0, 300, 400), now = r(0, 0, 200, 200)
    const out = pullInto(was, now, [
      { key: 'below', rect: r(0, 412, 300, 100) }, { key: 'under-below', rect: r(250, 524, 300, 100) },
      { key: 'beside', rect: r(312, 0, 100, 150) }, { key: 'elsewhere', rect: r(600, 700, 100, 100) },
    ])
    expect(out.get('below')).toEqual({ x: 0, y: -200 })
    expect(out.get('under-below')).toEqual({ x: 0, y: -200 })
    expect(out.get('beside')).toEqual({ x: -100, y: 0 })
    expect(out.has('elsewhere')).toBe(false)
  })
  it('a sibling that stays in the way stops the pull at the render\'s gap between groups, never closer', async () => {
    const { pullInto } = await import('./home/reset-in-place')
    const was = r(0, 0, 300, 400), now = r(0, 0, 300, 100)
    // "stays" is above "below" (it overlaps it horizontally) but not under the box: it stays, 63 px above "below".
    const out = pullInto(was, now, [{ key: 'below', rect: r(200, 463, 300, 100) }, { key: 'stays', rect: r(320, 100, 200, 300) }])
    expect(out.get('below')).toEqual({ x: 0, y: -51 })
  })
})
describe('242: pullInto never moves a sibling that stays (a collapsed group\'s chip)', () => {
  it('a collapsed sibling below keeps its place and blocks the column behind it', async () => {
    const { pullInto } = await import('./home/reset-in-place')
    const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
    const out = pullInto(r(0, 0, 300, 400), r(0, 0, 300, 100), [{ key: 'chip', rect: r(0, 412, 300, 44), stays: true }, { key: 'under', rect: r(0, 468, 300, 100) }])
    expect(out.has('chip')).toBe(false)
    expect(out.has('under')).toBe(false)
  })
})
