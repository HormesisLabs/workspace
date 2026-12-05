/** 266 A3 (PM ruling 30 Sep) released a fold's room at rest; 319 (founder pick 4 Oct, option B: "nothing moves when agents
 *  leave") replaces it: a fold keeps its room exactly like a real departure (216c), so nothing saved is pulled up, and the
 *  folded keys are carried as ghosts until an explicit write. Same app path as 216c's tests (reconcile → arrangeHome →
 *  compress). The full "nothing moves" matrix (tail, every other member, later settles, wake) is home/fold-hold.319.test.ts. */
import { describe, expect, it } from 'vitest'
import { FIXTURES, mount, rawModel, type Scene } from '../home-layout-invariants.fixtures'
import { reconcileHomeMembership } from '../home-layout-engine'
import { arrangeHome, headerLayoutKey, nodeLayoutKey, type HomeLayout } from '../home-layout'
import { homeContainers } from '../home-containers'
import { homeCompress } from '../home-compress'
import { contentBox, type Rect } from '../home-traffic'
import type { HomeAgent, HomeMapModel } from '../home-map-model'
import { asleepGroupKey } from './fold-rule'

const rects = (m: HomeMapModel, layout: HomeLayout) => new Map<string, Rect>([
  ...homeContainers(homeCompress(m, layout).model, layout.sizes).filter(c => c.kind !== 'run').map(c => [c.key, c as Rect] as const),
  ...homeCompress(m, layout).model.nodes.filter(n => n.kind === 'agent' || n.kind === 'node').map(n => [nodeLayoutKey(n), contentBox(n)] as const)])
const foldedKeys = (gone: HomeAgent[]) => new Set(gone.flatMap(a => [`node:${JSON.stringify(['pane', a.paneId])}`, headerLayoutKey('group', asleepGroupKey(a))]))

/** `pick` leaves the map, folded (the owner passes their keys) or closed (a real departure). */
function leave(s: Scene, pick: (a: HomeAgent[]) => HomeAgent[], folded: boolean) {
  const rest = mount(s), before = rects(rest.model, s.layout)
  const gone = pick(s.agents), ids = new Set(gone.map(a => a.paneId)), s2 = { ...s, agents: s.agents.filter(a => !ids.has(a.paneId)) }
  const raw = (sc: Scene) => folded ? { ...rawModel(sc), folded: foldedKeys(gone) } : rawModel(sc)
  s2.layout = reconcileHomeMembership(raw(s2), s.layout)
  // The map arranges its raw model twice before rest (as `mount` does); folded, that model carries the folded keys.
  arrangeHome(raw(s2), s2.layout)
  const after = rects(arrangeHome(raw(s2), s2.layout), s2.layout)
  const lifted = [...before].filter(([k, b]) => after.has(k) && after.get(k)!.top < b.top - 1e-6).map(([k]) => k)
  const manualMoved = [...before].filter(([k, b]) => s.layout.positions[k]?.manual && after.has(k) && (Math.abs(after.get(k)!.top - b.top) > 1e-6 || Math.abs(after.get(k)!.left - b.left) > 1e-6)).map(([k]) => k)
  return { gone: gone.length, lifted, manualMoved, ghosts: Object.keys(s2.layout.geometry?.ghosts?.nodes ?? {}).filter(k => foldedKeys(gone).has(k)) }
}
const firstGroup = (a: HomeAgent[]) => { const k = asleepGroupKey(a[0]); return a.filter(x => asleepGroupKey(x) === k) }

describe('319 (was 266 A3) · a fold keeps its room, like a real departure', () => {
  for (const fx of FIXTURES) it(`${fx.id} · a group's members fold: nothing is pulled up, no hand-placed card moves, the folded keys are held as ghosts; closed: the same`, () => {
    const fold = leave(fx.build(), firstGroup, true), close = leave(fx.build(), firstGroup, false)
    expect(fold.gone).toBeGreaterThan(0)
    expect(close.lifted, '216c holds for a real departure').toEqual([])
    expect(fold.lifted, '319: and for a fold').toEqual([])
    expect(fold.manualMoved, 'hand-placed cards stay').toEqual([])
    expect(fold.ghosts.length, 'the folded cards are carried as ghosts (their room is held)').toBeGreaterThan(0)
  })
})
