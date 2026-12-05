/** 240B: a drop's pushed containers never bind the next Arrange (the same rule as 235c r4 for a Reset). What the human moved is a manual
 *  anchor; a container the drop pushed aside or held in place is `pushed`: the render holds it, map-wide Arrange may re-pack it. Before,
 *  they were manual pins, and pinnedOf made the next Arrange pack around them. Driven through the real hook (a nudge is a committed drop). */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { homeCompress } from './home-compress'
import { homeContainers, type HomeContainer } from './home-containers'
import { HOME_LAYOUT_KEY, arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { reconcileHomeMembership } from './home-layout-engine'
import { FIXTURES, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import type { HomeMapModel } from './home-map-model'
import { HOME_SNAP, useHomeLayout } from './useHomeLayout'

const AREA = { width: 1272, height: 845 }
afterEach(() => { cleanup(); localStorage.clear() })
type Pos = Record<string, { parents?: string[]; manual?: boolean; pushed?: true }>

function drawnContainers(raw: HomeMapModel, doc: HomeLayout): HomeContainer[] {
  const layout = reconcileHomeMembership(raw, structuredClone(doc))
  return homeContainers(homeCompress(arrangeHome(raw, layout), layout).model, layout.sizes)
}
const hit = (a: HomeContainer, b: HomeContainer) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5
function arrangeFrom(raw: HomeMapModel, doc: string) {
  localStorage.clear(); localStorage.setItem(HOME_LAYOUT_KEY, doc)
  const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
  act(() => result.current.autoArrange(AREA as never))
  const saved = localStorage.getItem(HOME_LAYOUT_KEY)!
  unmount()
  const cs = drawnContainers(raw, readLayout(saved))
  const area = (Math.max(...cs.map(c => c.right)) - Math.min(...cs.map(c => c.left))) * (Math.max(...cs.map(c => c.bottom)) - Math.min(...cs.map(c => c.top)))
  const overlaps = cs.flatMap((a, i) => cs.slice(i + 1).filter(b => a.kind === b.kind && (a.kind === 'project' || a.projectKey === b.projectKey) && hit(a, b))).length
  return { saved, area, overlaps }
}
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
const CASES: Array<[string, () => Scene]> = [['founder layout (captured140)', founder], ...FIXTURES.map(f => [f.name, f.build] as [string, () => Scene])]
const targets = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'project' || g.kind === 'group').map(g => headerLayoutKey(g.kind as never, g.key))
const STEPS: Array<[number, number]> = [[40 * HOME_SNAP, 0], [0, 40 * HOME_SNAP]]

describe('240B: a drop\'s pushed containers never bind the next Arrange', () => {
  let flaggedSeen = 0
  it.each(CASES)('%s: nudge every project and group right / down: no new manual pin but the moved one, and the next Arrange is no worse than with the drop\'s flags stripped', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of targets(probe)) for (const [dx, dy] of STEPS) {
      const s = build(); mount(s)
      const raw = rawModel(s), start = s.layout.positions as Pos
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
      const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
      act(() => result.current.toggleSelected(key))
      act(() => { result.current.nudge(dx, dy) })
      const doc = localStorage.getItem(HOME_LAYOUT_KEY)!
      unmount(); localStorage.clear()
      const P = (JSON.parse(doc) as { positions: Pos }).positions
      const moved = (k: string) => k === key || (start[k]?.parents ?? []).includes(key)
      const pins = Object.keys(P).filter(k => P[k].manual === true && start[k]?.manual !== true && !moved(k))
      if (pins.length) bad.push(`${key} +(${dx},${dy}): new manual pins outside the moved item: ${pins.slice(0, 3).join(' ')}`)
      const flagged = Object.keys(P).filter(k => P[k].pushed && !start[k]?.pushed)
      flaggedSeen += flagged.length
      if (!flagged.length && !pins.length) continue
      const stripped = JSON.parse(doc) as { positions: Pos }
      for (const k of [...flagged, ...pins]) { delete stripped.positions[k].pushed; delete stripped.positions[k].manual }
      const a = arrangeFrom(raw, doc), b = arrangeFrom(raw, JSON.stringify(stripped))
      // Not worse (the verifier's measure for 235c r4): the footprint within 1 %, no overlap added.
      if (a.area > b.area * 1.01 || a.overlaps > b.overlaps) bad.push(`${key} +(${dx},${dy}): the next Arrange is worse with the drop's ${flagged.length + pins.length} flags: area ×${(a.area / b.area).toFixed(3)}, overlaps ${a.overlaps} vs ${b.overlaps}`)
      const left = Object.entries((JSON.parse(a.saved) as { positions: Pos }).positions).filter(([, v]) => v.pushed).map(([k]) => k)
      if (left.length) bad.push(`${key}: Arrange left ${left.length} pushed flags`)
    }
    expect(bad.slice(0, 12), `${bad.length} violations`).toEqual([])
  }, 600_000)
  it('the probe is not vacuous: the drops pushed or held containers', () => expect(flaggedSeen).toBeGreaterThan(0))
})
