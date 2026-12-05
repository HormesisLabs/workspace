import { chooseSlots331 } from './legacy-slots.331.fixture'
/** 331 property test: once every group has a slot (an Arrange), no sequence of automatic events — arrivals, departures (a
 *  mass archive of 30+ included), a group's last awake agent going to sleep, a wake into an all-asleep group, bursts over
 *  capacity, card-state flips, regroups into an existing group, restarts and re-renders — changes any project's drawn box
 *  or moves any project. The day replay (tmp/next191/331-stable-map/replay.py) counted 4 moves and 55 size changes under
 *  release268's rules on the founder's layout. */
import { describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { homeLayoutTree, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import type { HomeAgent, HomeMapModel } from '../home-map-model'
import { cardWidthOf, isLeadCard } from '../home-traffic'
import { drawnProjects, growPushed, guardProjectWrite } from './project-position'
import { slotLookup } from './group-slots'

const P = (id: string) => headerLayoutKey('project', id)
type Folded = { projectId: string | null; projectTitle: string; group: string; count: number }
const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const PROJECTS = ['alpha', 'beta', 'gamma', 'delta'], GROUPS = ['Dev', 'Ops', 'Design']

function model(s: Scene, folded: Folded[], all = false): HomeMapModel {
  s.options = { ...s.options, foldedGroups: folded, allFoldedGroups: all, slotOf: slotLookup(s.layout) }
  const m = rawModel(s)
  return m.capped?.length ? { ...m, folded: new Set(m.capped) } : m
}
function render(s: Scene, folded: Folded[]) {
  const raw = model(s, folded)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout }
  const reconciled = reconcileHomeMembership(raw, s.layout)
  if (reconciled !== s.layout) write(reconciled, 'membership')
  const m = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const pushed = growPushed(s.layout, drawnProjects(m.groups)); if (pushed) write(pushed, 'render')
  return { drawn: drawnProjects(m.groups), boxes: new Map(homeContainers(m, s.layout.sizes).filter(c => c.kind === 'project').map(c => [c.key, [c.left, c.top, c.right, c.bottom].map(Math.round).join()])) }
}
const mount = (s: Scene, folded: Folded[]) => { render(s, folded); return render(s, folded) }

function run(seed: number, steps: number): string[] {
  const r = rng(seed), pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  let n = 0
  const fresh = (p: string, g: string, k: number): HomeAgent[] => Array.from({ length: k }, () => agent(`p${n++}`, p, g, r() < .3 ? 'working' : r() < .1 ? 'awaiting' : 'idle'))
  const s = scene({ runs: [], receipts: [], agents: PROJECTS.flatMap(p => [agent(`${p}-lead`, p, 'Lead', 'idle'), ...GROUPS.slice(0, 2).flatMap(g => fresh(p, g, 1 + Math.floor(r() * 3)))]) })
  // Sleepers per group (the fold); a group may be all asleep from the start (it keeps its slot).
  const asleep = new Map<string, number>(PROJECTS.map(p => [`${p}::Design`, 3 + Math.floor(r() * 20)]))
  const folded = (): Folded[] => [...asleep].filter(([, c]) => c > 0).map(([k, c]) => { const [p, g] = k.split('::'); return { projectId: p, projectTitle: p[0].toUpperCase() + p.slice(1), group: g, count: c } })
  // His map: hand-placed projects in two rows, tight. Then the one Arrange that gives every group a slot.
  const m0 = mount(s, folded()).boxes
  void m0
  const widthOf = (x: HomeMapModel['nodes'][number]) => cardWidthOf({ ...x, cellWidth: undefined }, isLeadCard(x))
  s.layout = { ...s.layout, slots: chooseSlots331(model(s, folded(), true), s.layout, () => 1 + Math.floor(r() * 6), widthOf) }
  const placed = mount(s, folded())
  let col = 0
  PROJECTS.forEach((p, i) => {
    const b = placed.boxes.get(P(p))!.split(',').map(Number)
    s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [P(p)], { x: (i % 2) * 1500 - b[0], y: Math.floor(i / 2) * 1200 - b[1] })
    col++
  })
  void col
  const base = mount(s, folded())
  const log: string[] = []
  for (let step = 0; step < steps; step++) {
    const kind = pick(['arrive', 'arrive', 'burst', 'depart', 'archive', 'sleep-group', 'wake', 'state', 'regroup', 'boot'] as const)
    const live = s.agents.filter(a => !a.paneId!.endsWith('-lead'))
    const leads = s.agents.filter(a => a.paneId!.endsWith('-lead'))
    if (kind === 'arrive') s.agents = [...s.agents, ...fresh(pick(PROJECTS), pick(GROUPS.slice(0, 2)), 1)]
    if (kind === 'burst') s.agents = [...s.agents, ...fresh(pick(PROJECTS), pick(GROUPS.slice(0, 2)), 4 + Math.floor(r() * 8))]
    if (kind === 'depart' && live.length) { const gone = pick(live); s.agents = s.agents.filter(a => a !== gone); const k = `${gone.projectId}::${gone.group}`; asleep.set(k, (asleep.get(k) ?? 0) + 1) }
    if (kind === 'archive') { const p = pick(PROJECTS); s.agents = [...s.agents, ...fresh(p, 'Dev', 32)]; mount(s, folded()); s.agents = s.agents.filter((a, i) => a.projectId !== p || a.paneId!.endsWith('-lead') || i % 7 === 0) }
    // The last awake agents of a group go to sleep: the group is all asleep and keeps its slot.
    if (kind === 'sleep-group') { const p = pick(PROJECTS), g = pick(GROUPS.slice(0, 2)), k = `${p}::${g}`; const out = s.agents.filter(a => a.projectId === p && a.group === g); s.agents = s.agents.filter(a => !out.includes(a)); if (out.length) asleep.set(k, (asleep.get(k) ?? 0) + out.length) }
    if (kind === 'wake') { const [k] = pick([...asleep].filter(([, c]) => c > 0)) ?? []; if (k) { const [p, g] = k.split('::'); asleep.set(k, asleep.get(k)! - 1); s.agents = [...s.agents, ...fresh(p, g, 1)] } }
    if (kind === 'state') s.agents = s.agents.map(a => r() < .3 ? { ...a, state: a.state === 'working' ? 'idle' : a.state === 'idle' ? 'awaiting' : 'working' } : a)
    if (kind === 'regroup' && live.length) { const a = pick(live); s.agents = s.agents.map(b => b === a ? { ...b, group: pick(GROUPS.slice(0, 2)) } : b) }
    if (kind === 'boot') s.layout = readLayout(JSON.stringify(s.layout))
    void leads
    const now = mount(s, folded())
    for (const p of PROJECTS) {
      if (now.boxes.get(P(p)) !== base.boxes.get(P(p))) log.push(`seed ${seed} step ${step} ${kind}: ${p} box ${base.boxes.get(P(p))} → ${now.boxes.get(P(p))}`)
      const a = base.drawn.get(P(p))!, b = now.drawn.get(P(p))!
      if (Math.abs(a.x - b.x) > .5 || Math.abs(a.y - b.y) > .5) log.push(`seed ${seed} step ${step} ${kind}: ${p} moved (${Math.round(b.x - a.x)}, ${Math.round(b.y - a.y)})`)
    }
  }
  return log
}

describe('property: with slots, no automatic event changes a project\'s size or moves a project', () => {
  it.each(Array.from({ length: 16 }, (_, i) => i + 1))('seed %i, 24 steps', seed => {
    expect(run(seed, 24)).toEqual([])
  }, 60_000)
})
