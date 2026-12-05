/** 319 (founder pick 4 Oct, option B: "nothing moves when agents leave"; replaces 266 A3's reflow). Sleepers that fold off
 *  the map keep their room in their project: the group they leave just ends sooner (its own box may shrink), and no project
 *  or other group moves — not at the fold, not at a later settle, not when they wake. A woken agent is back in its own slot.
 *  Same app path as 216c / 266 A3 (reconcile → arrangeHome → compress) on the five layout fixtures. */
import { describe, expect, it } from 'vitest'
import { FIXTURES, mount, rawModel, type Scene } from '../home-layout-invariants.fixtures'
import { reconcileHomeMembership } from '../home-layout-engine'
import { arrangeHome, headerLayoutKey, nodeLayoutKey, type HomeLayout } from '../home-layout'
import { homeContainers } from '../home-containers'
import { homeCompress } from '../home-compress'
import { contentBox, type Rect } from '../home-traffic'
import type { HomeAgent, HomeMapModel } from '../home-map-model'
import { asleepGroupKey } from './fold-rule'

const containers = (m: HomeMapModel, layout: HomeLayout) => new Map<string, Rect>(homeContainers(homeCompress(m, layout).model, layout.sizes).filter(c => c.kind !== 'run').map(c => [c.key, c as Rect] as const))
const cards = (m: HomeMapModel, layout: HomeLayout) => new Map<string, Rect>(homeCompress(m, layout).model.nodes.filter(n => n.kind === 'agent').map(n => [nodeLayoutKey(n), contentBox(n)] as const))
const cardKey = (a: HomeAgent) => `node:${JSON.stringify(['pane', a.paneId])}`
/** What the map passes as folded (HomeActivityMap `foldedKeys`): each folded card and its group header. */
const foldedKeys = (gone: HomeAgent[]) => new Set(gone.flatMap(a => [cardKey(a), headerLayoutKey('group', asleepGroupKey(a))]))
const moved = (a: Rect, b: Rect) => Math.abs(a.top - b.top) > 0.5 || Math.abs(a.left - b.left) > 0.5
const settle = (raw: (s: Scene) => HomeMapModel, s: Scene, prev: HomeLayout) => { s.layout = reconcileHomeMembership(raw(s), prev); arrangeHome(raw(s), s.layout); return arrangeHome(raw(s), s.layout) }

function run(s: Scene, pick: (a: HomeAgent[]) => HomeAgent[]) {
  const rest = mount(s), c0 = containers(rest.model, s.layout), n0 = cards(rest.model, s.layout)
  const gone = pick(s.agents), ids = new Set(gone.map(a => a.paneId))
  // Only a group that VANISHES (every member folded) is exempt from "did not move"; a group with survivors keeps its place.
  const groups = new Set(gone.map(a => headerLayoutKey('group', asleepGroupKey(a))).filter(k => !s.agents.some(a => !ids.has(a.paneId) && headerLayoutKey('group', asleepGroupKey(a)) === k)))
  const folded = (sc: Scene) => ({ ...rawModel(sc), folded: foldedKeys(gone) })
  // 1. the fold
  const s1 = { ...s, agents: s.agents.filter(a => !ids.has(a.paneId)) }, m1 = settle(folded, s1, s.layout), c1 = containers(m1, s1.layout)
  const atFold = [...c0].filter(([k, b]) => !groups.has(k) && c1.has(k) && moved(b, c1.get(k)!)).map(([k]) => k)
  // 2. a later, unrelated membership change forces a fresh settle: the held room must survive it
  const other = s1.agents.find(a => !groups.has(headerLayoutKey('group', asleepGroupKey(a))) && a.projectId !== gone[0]?.projectId)
  const s2 = { ...s1, agents: s1.agents.filter(a => a !== other) }, m2 = settle(folded, s2, s1.layout), c2 = containers(m2, s2.layout)
  const otherKeys = other ? new Set([headerLayoutKey('group', asleepGroupKey(other)), headerLayoutKey('project', other.projectId ?? other.projectName ?? '')]) : new Set<string>()
  const later = [...c1].filter(([k, b]) => !otherKeys.has(k) && c2.has(k) && moved(b, c2.get(k)!)).map(([k]) => k)
  // 3. they wake: nothing is folded any more
  const s3 = { ...s2, agents: [...s2.agents, ...gone] }, m3 = settle(rawModel, s3, s2.layout), c3 = containers(m3, s3.layout), n3 = cards(m3, s3.layout)
  const offSlot = gone.map(cardKey).filter(k => n0.has(k) && n3.has(k) && moved(n0.get(k)!, n3.get(k)!))
  const wakeMoved = [...c2].filter(([k, b]) => k.startsWith('header:["group"') && !groups.has(k) && c3.has(k) && moved(b, c3.get(k)!)).map(([k]) => k)
  return { gone: gone.length, atFold, later, offSlot, wakeMoved }
}

const nonLead = (a: HomeAgent[]) => a.filter(x => !/lead/i.test(x.group ?? ''))
const byGroup = (a: HomeAgent[]) => { const m = new Map<string, HomeAgent[]>(); for (const x of nonLead(a)) m.set(asleepGroupKey(x), [...(m.get(asleepGroupKey(x)) ?? []), x]); return m }
const firstGroup = (a: HomeAgent[]) => { const k = asleepGroupKey(a.find(x => x.group && !/lead/i.test(x.group)) ?? a[0]); return a.filter(x => asleepGroupKey(x) === k) }
const PICKS: Record<string, (a: HomeAgent[]) => HomeAgent[]> = {
  'the whole group': firstGroup,
  'its tail half (the group ends sooner)': a => { const g = firstGroup(a); return g.slice(Math.ceil(g.length / 2)) },
  'every other member': a => firstGroup(a).filter((_, i) => i % 2 === 1),
  // r2 (verifier's shapes, VERDICT.md): the oldest agents sit first and sleep first; whole groups fold below a sibling.
  'the head half of EVERY group (survivors must not reflow up)': a => [...byGroup(a).values()].flatMap(g => g.slice(0, Math.ceil(g.length / 2))),
  'the LAST group of each project, whole (no sibling above is pushed)': a => { const last = new Map<string, string>(); for (const x of nonLead(a)) last.set(x.projectId ?? '', asleepGroupKey(x)); return a.filter(x => last.get(x.projectId ?? '') === asleepGroupKey(x)) },
  'a MIDDLE group of each project, whole': a => { const keys = new Map<string, string[]>(); for (const x of nonLead(a)) { const k = asleepGroupKey(x), l = keys.get(x.projectId ?? '') ?? []; if (!l.includes(k)) l.push(k); keys.set(x.projectId ?? '', l) } const mid = new Set([...keys.values()].filter(l => l.length >= 3).map(l => l[Math.floor(l.length / 2)])); return a.filter(x => mid.has(asleepGroupKey(x))) },
  '70 % of every group at once, all projects': a => nonLead(a).filter((_, i) => i % 10 < 7),
}

describe('319 · sleepers leave the map and nothing moves', () => {
  for (const fx of FIXTURES) for (const [name, pick] of Object.entries(PICKS)) it(`${fx.id} · ${name} folds: no project or other group moves, then or later; on wake each is back in its slot`, () => {
    const r = run(fx.build(), pick)
    if (!r.gone) return // a shape this fixture does not have (no project with three groups)
    expect(r.atFold, 'moved at the fold').toEqual([])
    expect(r.later, 'moved at a later settle').toEqual([])
    expect(r.offSlot, 'woken cards not in their own slot').toEqual([])
    expect(r.wakeMoved, 'other groups moved on wake').toEqual([])
  })
})
