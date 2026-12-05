import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { arrangeHome, arrangeSaved, headerLayoutKey, nodeLayoutKey, HOME_LAYOUT_KEY, readLayout, saveLayout } from './home-layout'
import { arrangeHomeLayout, homeLayoutTree, layoutWriteChanges, reconcileHomeMembership, selectItems, translateHomeLayout } from './home-layout-engine'
import { homeCompress } from './home-compress'
import { agent, mount, rawModel, scene } from './home-layout-invariants.fixtures'
import { useHomeLayout } from './useHomeLayout'
import { homeContainers } from './home-containers'

const key = headerLayoutKey('group', 'workspace::Backend')
function fixture(collapsed = true) {
  const s = scene({ runs: [], receipts: [], agents: [agent('infra', 'workspace', 'Infra'), agent('backend', 'workspace', 'Backend')], options: { collapsedGroups: collapsed ? ['workspace::Backend'] : [] } })
  mount(s)
  s.layout.positions[key] = { ...s.layout.positions[key], x: 600, y: 500, manual: false }
  return s
}
const pick = (m: ReturnType<typeof rawModel>) => {
  const g = m.groups.find(g => g.key === 'workspace::Backend')!
  const n = m.nodes.find(n => n.kind === 'group' && n.group?.key === g.key)!
  if (g.collapsed) expect({ x: n.x, y: n.y }).toEqual({ x: g.x, y: g.y })
  return { x: g.x, y: g.y }
}
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

it.each(['manual', 'pushed', 'legacy'] as const)('245-r2: an expanded %s group outranks stale arrival metadata', mode => {
  const s = fixture(false), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], arrival: 1, manual: mode === 'manual', ...(mode === 'pushed' ? { pushed: true as const } : {}) }
  if (mode === 'legacy') delete s.layout.positions[key].manual
  const before = structuredClone(s.layout.positions)
  expect(pick(arrangeSaved(raw, structuredClone(s.layout)))).toEqual({ x: 600, y: 500 })
  expect(pick(homeCompress(arrangeHome(raw, s.layout), s.layout).model)).toEqual({ x: 600, y: 500 })
  expect(pick(arrangeHome(raw, s.layout))).toEqual({ x: 600, y: 500 })
  expect(s.layout.positions).toEqual(before)
})

// Reduced from the real 27 Sep fleet replay: Backend below Infra (and Frontend below Ops) was
// pushed 52px past a legal 12px gap: 32px invisible reserve - 12px gap + 32px collision separation.
function reservedNeighbour(y = 218) {
  const s = scene({ runs: [], receipts: [], agents: [agent('infra', 'workspace', 'Infra', 'idle'), agent('backend', 'workspace', 'Backend', 'idle')] })
  mount(s)
  for (const [group, top] of [['Infra', 66], ['Backend', y]] as const) {
    const k = headerLayoutKey('group', 'workspace::' + group)
    s.layout.positions[k] = { ...s.layout.positions[k], x: 0, y: top, manual: true }
    const n = rawModel(s).nodes.find(n => n.agent?.group === group)!
    const nk = nodeLayoutKey(n)
    s.layout.positions[nk] = { ...s.layout.positions[nk], x: 128, y: top + 80, w: 224, detailHeight: group === 'Infra' ? 32 : 0, manual: true }
  }
  return s
}

it('245-r2: invisible card reserve does not reject a placed neighbour in visible free space', () => {
  const s = reservedNeighbour()
  s.layout.geometry!.paintedCollisions = true // exercise collision settling after an explicit edit
  const raw = rawModel(s), before = structuredClone(s.layout.positions)
  expect(pick(arrangeSaved(raw, structuredClone(s.layout)))).toEqual({ x: 0, y: 218 })
  const shown = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  expect(pick(shown)).toEqual({ x: 0, y: 218 })
  const boxes = homeContainers(shown, s.layout.sizes)
  const a = boxes.find(c => c.title === 'Infra')!, b = boxes.find(c => c.title === 'Backend')!
  expect(b.top - a.bottom).toBe(12)
  expect(s.layout.positions).toEqual(before) // reserve remains available to the gap/pull calculation
  expect(pick(arrangeHome(raw, s.layout))).toEqual({ x: 0, y: 218 })
})

it('245-r2: a real visible overlap still pushes a placed neighbour clear', () => {
  const s = reservedNeighbour(186)
  s.layout.geometry!.paintedCollisions = true
  const raw = rawModel(s)
  const shown = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const boxes = homeContainers(shown, s.layout.sizes)
  const a = boxes.find(c => c.title === 'Infra')!, b = boxes.find(c => c.title === 'Backend')!
  expect(b.top - a.bottom).toBe(32)
})

it('245-r2: a legacy document keeps its rest frame until an explicit move, including a move back to its saved anchor', () => {
  const s = reservedNeighbour(), raw = rawModel(s)
  delete s.layout.geometry
  expect(pick(arrangeHome(raw, s.layout))).toEqual({ x: 0, y: 270 })
  const tree = homeLayoutTree(raw, s.layout)
  const next = translateHomeLayout(s.layout, tree, [key], { x: 0, y: -52 })
  expect(layoutWriteChanges(s.layout, next)).toBe(true)
  expect(pick(homeCompress(arrangeHome(raw, next), next).model)).toEqual({ x: 0, y: 218 })
  const loaded = readLayout(JSON.stringify(next))
  expect(loaded.geometry?.paintedCollisions).toBe(true)
  const arrival = rawModel({ ...s, agents: [...s.agents, agent('extra', 'workspace', 'Other', 'idle')] })
  const joined = reconcileHomeMembership(arrival, loaded)
  expect(pick(homeCompress(arrangeHome(arrival, joined), joined).model)).toEqual({ x: 0, y: 218 })
  expect(joined.geometry?.paintedCollisions).toBe(true)
})

it('245-r2: adding a newcomer to a legacy document is not an explicit layout edit', () => {
  const s = reservedNeighbour()
  delete s.layout.geometry
  arrangeHome(rawModel(s), s.layout)
  const arrival = rawModel({ ...s, agents: [...s.agents, agent('extra', 'workspace', 'Other', 'idle')] })
  const joined = reconcileHomeMembership(arrival, s.layout)
  expect(pick(arrangeHome(arrival, joined))).toEqual({ x: 0, y: 270 })
  expect(joined.geometry?.paintedCollisions).toBeUndefined()
})

it.each(['manual', 'pushed'] as const)('245: saved %s chip anchor survives every rendering stage', mode => {
  const s = fixture(), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], manual: mode === 'manual', ...(mode === 'pushed' ? { pushed: true as const } : {}) }
  const before = structuredClone(s.layout.positions)
  expect(pick(arrangeSaved(raw, structuredClone(s.layout)))).toEqual({ x: 600, y: 500 })
  const arranged = arrangeHome(raw, s.layout)
  expect(pick(arranged)).toEqual({ x: 600, y: 500 })
  expect(pick(homeCompress(arranged, s.layout).model)).toEqual({ x: 600, y: 500 })
  expect(pick(arrangeHome(raw, s.layout))).toEqual({ x: 600, y: 500 }) // cached next frame
  expect(selectItems(homeLayoutTree(raw, s.layout), [key])[0].anchor).toEqual({ x: 600, y: 500 })
  expect(s.layout.positions).toEqual(before)
})

it.each(['manual', 'pushed', 'legacy'] as const)('245: an explicitly %s chip outranks stale arrival metadata', mode => {
  const s = fixture(), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], arrival: 1, manual: mode === 'manual', ...(mode === 'pushed' ? { pushed: true as const } : {}) }
  if (mode === 'legacy') delete s.layout.positions[key].manual
  const saved = structuredClone(s.layout.positions[key])
  expect(pick(arrangeSaved(raw, structuredClone(s.layout)))).toEqual({ x: 600, y: 500 })
  expect(pick(homeCompress(arrangeHome(raw, s.layout), s.layout).model)).toEqual({ x: 600, y: 500 })
  expect(pick(arrangeHome(raw, s.layout))).toEqual({ x: 600, y: 500 })
  expect(s.layout.positions[key]).toEqual(saved)
})

it.each([true, false])('245: a genuinely new automatic group still takes free space (collapsed=%s)', collapsed => {
  const s = fixture(collapsed)
  s.layout.positions[key].arrival = 1
  // 313 r2 (PM: a project grows only enough to fit a newcomer, never wider): right of the last group column only inside the
  // project's width; here that would widen it, so the new group takes the free space under the groups (was x 282, y 66).
  expect(pick(arrangeHome(rawModel(s), s.layout))).toEqual({ x: 16, y: 218 })
})

it.each([true, false])('245: keeping a group during render does not pin it against an explicit Arrange (collapsed=%s)', collapsed => {
  const s = fixture(collapsed), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], pushed: true, arrival: 1 }
  const next = arrangeHomeLayout(raw, s.layout, { width: 1272, height: 845 }, { mode: 'tree' }).layout
  expect(next.positions[key].manual).toBe(false)
  expect({ x: next.positions[key].x, y: next.positions[key].y }).not.toEqual({ x: 600, y: 500 })
  expect(pick(arrangeHome(raw, next))).toEqual({ x: next.positions[key].x, y: next.positions[key].y })
})

it.each([true, false])('245: a group nudge uses one write and one undo, restoring its saved position (collapsed=%s)', collapsed => {
  const s = fixture(collapsed), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], pushed: true, arrival: 1 }
  arrangeHome(raw, s.layout)
  saveLayout(s.layout)
  const { result } = renderHook(() => useHomeLayout(raw, true))
  expect(pick(result.current.model)).toEqual({ x: 600, y: 500 })
  act(() => result.current.toggleSelected(key))
  const start = localStorage.getItem(HOME_LAYOUT_KEY)
  const writes = vi.spyOn(localStorage, 'setItem')
  act(() => { result.current.nudge(20, 10) })
  expect(pick(result.current.model)).toEqual({ x: 620, y: 510 })
  expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(1)
  expect(result.current.canUndo).toBe(true)
  act(() => result.current.undo())
  expect(pick(result.current.model)).toEqual({ x: 600, y: 500 })
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(start)
  expect(result.current.canUndo).toBe(false)
})

it.each([true, false])('245: Reset of a placed arrival group is idempotent and undoes in one step (collapsed=%s)', collapsed => {
  const s = fixture(collapsed), raw = rawModel(s)
  s.layout.positions[key] = { ...s.layout.positions[key], pushed: true, arrival: 1 }
  arrangeHome(raw, s.layout)
  saveLayout(s.layout)
  const { result } = renderHook(() => useHomeLayout(raw, true))
  expect(pick(result.current.model)).toEqual({ x: 600, y: 500 })
  const start = localStorage.getItem(HOME_LAYOUT_KEY)
  const box = () => { const c = homeContainers(result.current.model, result.current.sizes).find(c => c.key === key)!; return { x: c.left, y: c.top } }
  const beforeBox = box()
  act(() => result.current.toggleSelected(key))
  const writes = vi.spyOn(localStorage, 'setItem')
  act(() => result.current.resetScope({ width: 1272, height: 845 }))
  expect(box()).toEqual(beforeBox)
  const first = localStorage.getItem(HOME_LAYOUT_KEY)
  act(() => result.current.resetScope({ width: 1272, height: 845 }))
  act(() => result.current.resetScope({ width: 1272, height: 845 }))
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(first)
  expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(1)
  act(() => result.current.undo())
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(start)
  expect(result.current.canUndo).toBe(false)
})
