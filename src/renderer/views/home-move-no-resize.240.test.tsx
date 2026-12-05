/** 240A: a move never resizes. Nudging a container (the keyboard move: the drop path, one committed move) must leave every drawn
 *  container the same size: the moved one, its parent's other children, anything it pushes (a push moves, it does not re-fit).
 *  On the founder's live layout a plain ⇧→ of Frontend shrank it 569 → 503 and re-flowed its cards. Driven through the real hook. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { homeCompress } from './home-compress'
import { homeContainers, type HomeContainer } from './home-containers'
import { HOME_LAYOUT_KEY, arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { reconcileHomeMembership } from './home-layout-engine'
import { drag, FIXTURES, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import type { HomeMapModel } from './home-map-model'
import { HOME_SNAP, useHomeLayout } from './useHomeLayout'

afterEach(() => { cleanup(); localStorage.clear() })

/** Every container as the render draws the saved document (useHomeLayout's pipeline: reconcile, arrange, compress). */
function drawnContainers(raw: HomeMapModel, doc: HomeLayout): Map<string, HomeContainer> {
  const layout = reconcileHomeMembership(raw, structuredClone(doc))
  const shown = homeCompress(arrangeHome(raw, layout), layout).model
  return new Map(homeContainers(shown, layout.sizes).map(c => [c.key, c]))
}
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
const CASES: Array<[string, () => Scene]> = [['founder layout (captured140)', founder], ...FIXTURES.map(f => [f.name, f.build] as [string, () => Scene])]
const targets = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'project' || g.kind === 'group').map(g => headerLayoutKey(g.kind as never, g.key))
const STEPS: Array<[number, number]> = [[10 * HOME_SNAP, 0], [0, 10 * HOME_SNAP], [HOME_SNAP, 0]]

describe('240A: a move never resizes', () => {
  it.each(CASES)('%s: nudge every project and group (right, down, one step): no drawn container changes size', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of targets(probe)) for (const nudge of [null, { x: 21.25, y: -9.5 }]) for (const [dx, dy] of STEPS) {
      let s = build(); const m = mount(s)
      if (nudge) { s = drag(s, m.model, key, nudge); mount(s) }
      const raw = rawModel(s), before = drawnContainers(raw, s.layout)
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
      const { result } = renderHook(() => useHomeLayout(raw, true))
      act(() => result.current.toggleSelected(key))
      act(() => { result.current.nudge(dx, dy) })
      const after = drawnContainers(raw, readLayout(localStorage.getItem(HOME_LAYOUT_KEY)))
      cleanup(); localStorage.clear()
      // A parent may grow to hold what moved inside it; nothing else may change size.
      const own = before.get(key), parents = new Set(own && own.kind !== 'project' ? [headerLayoutKey('project', own.projectKey)] : [])
      for (const [k, b] of before) {
        const a = after.get(k); if (!a || parents.has(k)) continue
        const dw = (a.right - a.left) - (b.right - b.left), dh = (a.bottom - a.top) - (b.bottom - b.top)
        if (Math.abs(dw) > .5 || Math.abs(dh) > .5) bad.push(`${key}${nudge ? ' nudged' : ''} +(${dx},${dy}): ${k === key ? 'itself' : k} ${Math.round(b.right - b.left)}×${Math.round(b.bottom - b.top)} → ${Math.round(a.right - a.left)}×${Math.round(a.bottom - a.top)}`)
      }
    }
    expect(bad.slice(0, 12), `${bad.length} size changes`).toEqual([])
  }, 300_000)
})
