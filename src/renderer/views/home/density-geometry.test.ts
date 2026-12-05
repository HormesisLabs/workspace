import { expect, it } from 'vitest'
import { homeMapModel } from '../home-map-model'
import { arrangeHome } from '../home-layout'
import { PROJECT_VOID_TRADE, resetHomeLayout, reconcileHomeMembership, TREE } from '../home-layout-engine'
import type { ProjectVoid } from './void-metric'
import { homeContainers } from '../home-containers'
import { layoutVoids } from './void-metric'
import { live1215 } from './geometry-live1215.data'

/** A2 fix 2 (brief: "score shape first, void second"; founder on card c1b1da0b): a project is dense (GAPS 23, void ≤ 25 %),
 *  or it left at most PROJECT_VOID_TRADE more to keep a landscape shape instead of a column or a strip. */
const dense = (p: ProjectVoid) => p.void <= TREE.projectVoidMax + 1e-6 || p.void <= TREE.projectVoidMax + PROJECT_VOID_TRADE + 1e-6 && p.width >= p.height

it('reset enforces density on live-1215, not just the older captured140 fixture', () => {
  const raw = homeMapModel([], structuredClone(live1215), [], { layoutWidth: 1488, now: 1_790_081_000_000 })
  const layout = resetHomeLayout(raw, undefined, { width: 1488, height: 800 }, { mode: 'tree' })
  const model = arrangeHome(raw, layout), voids = layoutVoids(model, homeContainers(model, layout.sizes))
  expect(voids).toHaveLength(18)
  expect(voids.flatMap(p => p.groups)).toHaveLength(41)
  for (const p of voids) {
    expect.soft(dense(p), `${p.title}: void ${p.void.toFixed(3)}, ${Math.round(p.width)} × ${Math.round(p.height)}`).toBe(true)
    for (const g of p.groups) expect.soft(g.void, `${p.title}/${g.title}`).toBeLessThanOrEqual(TREE.groupVoidMax + 1e-6)
  }
})


it('genuine arrival and departure enforce density; activity alone is a byte-identical no-op', () => {
  const modelOf = (agents: typeof live1215) => homeMapModel([], agents, [], { layoutWidth: 1488, now: 1_790_081_000_000 })
  const agents = structuredClone(live1215), raw = modelOf(agents)
  let layout = resetHomeLayout(raw, undefined, { width: 1488, height: 800 }, { mode: 'tree' })
  arrangeHome(raw, layout)
  const bytes = JSON.stringify(layout)
  expect(reconcileHomeMembership(modelOf(agents.map(a => ({ ...a, state: 'working', lastOutputAt: 1_790_081_000_000 }))), layout)).toBe(layout)
  expect(JSON.stringify(layout)).toBe(bytes)
  const target = agents.find(a => a.group === 'Backend')!
  const arrived = [...agents, { ...target, paneId: 'density-arrival', sessionId: 'density-arrival' }]
  const backendKey = `header:${JSON.stringify(['group', `${target.projectId}::Backend`])}`
  const backendBox = () => { const m = arrangeHome(modelOf(agents), structuredClone(layout)); return homeContainers(m, layout.sizes).find(c => c.key === backendKey)! }
  const before = backendBox()
  for (const members of [arrived, agents]) {
    const next = modelOf(members)
    layout = reconcileHomeMembership(next, layout)
    const drawn = arrangeHome(next, layout)
    const p = layoutVoids(drawn, homeContainers(drawn, layout.sizes)).find(p => p.key.includes(target.projectId!))!
    expect(p.void).toBeLessThanOrEqual(TREE.projectVoidMax + 1e-6)
    // 313 r2 (PM, 3 Oct: a new card takes its group's next free slot; the project grows only enough to fit it): an arrival in
    // a full group opens ONE new row, so that group's last row is partly empty until the next arrivals fill it. It was held
    // and drawn compressed (release266), which piled cards on top of each other in the founder's 60-card Frontend group.
    for (const g of p.groups) if (!(members === arrived && g.title === 'Backend')) expect(g.void, g.title).toBeLessThanOrEqual(TREE.groupVoidMax + 1e-6)
    if (members === arrived) { const now = homeContainers(drawn, layout.sizes).find(c => c.key === backendKey)!; expect(now.right - now.left).toBeCloseTo(before.right - before.left, 3); expect(now.bottom - now.top - (before.bottom - before.top)).toBeLessThanOrEqual(TREE.cardGap + 160) }
    expect(Object.values(layout.positions).some(p => p.manual === true)).toBe(false)
  }
})

it.each([1, 2, 3, 5, 7, 11, 17, 23])('reset enforces density for %i members across uneven groups', count => {
  const agents = Array.from({ length: count }, (_, i) => ({ paneId: `density-${i}`, sessionId: `session-${i}`, title: `Agent ${i}`, projectId: 'density', group: i < Math.ceil(count / 3) ? 'Small' : 'Large', state: i % 2 ? 'working' : 'idle' }))
  const raw = homeMapModel([], agents, [], { layoutWidth: 1488, now: 1_790_081_000_000 })
  const layout = resetHomeLayout(raw, undefined, { width: 1488, height: 800 }, { mode: 'tree' })
  const model = arrangeHome(raw, layout)
  for (const p of layoutVoids(model, homeContainers(model, layout.sizes))) {
    expect(dense(p), `void ${p.void.toFixed(3)}, ${Math.round(p.width)} × ${Math.round(p.height)}`).toBe(true)
    for (const g of p.groups) expect(g.void, g.title).toBeLessThanOrEqual(TREE.groupVoidMax + 1e-6)
  }
})
