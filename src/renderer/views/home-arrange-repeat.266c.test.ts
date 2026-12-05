/** 266c r3 (verifier, VERDICT-266c-r2): a repeated Layout → Arrange or Re-arrange all must write nothing after the first click,
 *  on every sequence of what happens on the map in between. F1: on his 06:03 layout (seed 28) every settle pass moved the map
 *  +28 px (the root origin was taken at a project's header − padding, but a project whose content reaches out left of its
 *  header measures wider, so the root packed first landed 28 px right of where it stood, every pass), and a second click moved
 *  389 positions by up to 196 px. F2: Re-arrange all had no settle loop at all (seeds 22, 23, 26). Note 2: after Re-arrange
 *  all the leads group was stored up to 440 px wider than its cards (not changed in r3: see DELIVERY-266c-r3.md, a PM decision).
 *  The verifier's probe (vr2-266c.probe.test.ts.txt), on his real layout anonymised (home-captured-266c.data.ts), with the
 *  exact hook options and its seeds: random state / arrive / rename / resize / drag / dragProject / collapse / leave steps,
 *  and after every Arrange and Re-arrange all a second click that must write nothing, byte for byte. */
import { expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { homeCompress } from './home-compress'
import { arrangeHomeLayout, forgetUnsettledArrangements, homeLayoutTree, layoutWriteChanges, rearrangeAllHomeLayout, settleArrangement } from './home-layout-engine'
import { agent, birdBite, drag, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { containerViolations } from './home/container-invariants'
import { captured266c } from './home-captured-266c.data'

const AREA = { width: 1272, height: 845 }
function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function founder(state: (i: number) => string): Scene {
  const { layout, membership, projects } = captured266c
  const agents = membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project, (layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, state(i), { title: `Agent ${i}`, projectName: projects[project] ?? project }))
  return scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 }, layout: readLayout(JSON.stringify(layout)) })
}
const render = (s: Scene) => homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model
// Exactly useHomeLayout: autoArrange {pinned: manual || constraint, held: constraint, mode: 'tree'}; rearrangeAll {pinned: constraint}.
const arrange = (s: Scene) => arrangeHomeLayout(rawModel(s), s.layout, AREA, { pinned: k => s.layout.positions[k]?.manual === true, held: () => false, mode: 'tree' }).layout
const rearrangeAll = (s: Scene) => rearrangeAllHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree', pinned: () => false }).layout
const docOf = (l: HomeLayout) => JSON.stringify({ p: l.positions, s: l.sizes, f: l.fit ?? {} })
function sequence(seed: number): { ops: string; fails: string[] } {
  const r = rng(seed), pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  let s = founder(() => pick(['idle', 'idle', 'working', 'awaiting']))
  const groupKeys = () => rawModel(s).groups.filter(g => g.kind === 'group').map(g => g.key)
  let n = 0, f = mount(s)
  const log: string[] = [], fails: string[] = []
  const twice = (name: string, fn: (s: Scene) => HomeLayout) => {
    s.layout = fn(s); mount(s)
    // The arrangement's own fixed point: the backstop (below) would also stop a second write, so it is set aside here.
    forgetUnsettledArrangements()
    const d1 = docOf(s.layout), again = fn(s)
    if (layoutWriteChanges(s.layout, again, { manual: true })) fails.push(`second ${name} writes after ${log.join('>')}`)
    else if (docOf(again) !== d1) fails.push(`second ${name} changes the document bytes after ${log.join('>')}`)
  }
  const ops: Array<[string, () => void]> = [
    ['state', () => { s = { ...s, agents: s.agents.map(a => r() < .4 ? { ...a, state: pick(['idle', 'working', 'awaiting', 'blocked']) } : a) } }],
    ['arrive', () => { const g = pick(groupKeys()), [p, name] = g.split('::'); const proto = s.agents.find(a => a.projectId === p); s = { ...s, agents: [...s.agents, ...Array.from({ length: 1 + Math.floor(r() * 6) }, () => agent(`v-${seed}-${n++}`, p, name === '@leadership' ? 'Lead' : name === 'Ungrouped' ? null : name, pick(['idle', 'working']), { title: `Arrival ${n}`, projectName: proto?.projectName ?? p }))] } }],
    ['rename', () => { s = { ...s, agents: s.agents.map(a => r() < .25 ? { ...a, title: `${a.title}${' longer'.repeat(1 + Math.floor(r() * 6))}` } : a) } }],
    ['resize', () => { const k = headerLayoutKey('group', pick(groupKeys())); s.layout.sizes = { ...s.layout.sizes, [`${k}:expanded`]: { width: 240 + r() * 500, height: 100 + r() * 400, pinned: true } } }],
    ['drag', () => { s = drag(s, f.model, headerLayoutKey('group', pick(groupKeys())), { x: (r() - .5) * 800, y: (r() - .5) * 800 }) }],
    ['dragProject', () => { const p = pick(rawModel(s).groups.filter(g => g.kind === 'project')); s = drag(s, f.model, headerLayoutKey('project', p.key), { x: (r() - .5) * 900, y: (r() - .5) * 900 }) }],
    ['collapse', () => { const g = pick(groupKeys()); const c = new Set(s.options.collapsedGroups ?? []); if (c.has(g)) c.delete(g); else c.add(g); s = { ...s, options: { ...s.options, collapsedGroups: [...c] } } }],
    ['leave', () => { s = { ...s, agents: s.agents.filter(() => r() > .1) } }],
    ['arrange', () => twice('arrange', arrange)],
    ['rearrangeAll', () => twice('rearrangeAll', rearrangeAll)],
  ]
  for (let step = 0; step < 24; step++) {
    const [name, op] = pick(ops)
    op(); log.push(name)
    const bad = containerViolations(render(s), s.layout)
    if (bad.length) fails.push(`after ${log.join('>')}: ${bad.slice(0, 2).join(' | ')}`)
    f = mount(s)
  }
  return { ops: log.join('>'), fails }
}

// The verifier's seeds (22, 23, 26 and 28 failed on r2 on his full layouts) and more of the same generator.
it.each([21, 22, 23, 24, 25, 26, 27, 28, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('seed %i: every second Arrange and Re-arrange all writes nothing, containers hold', seed => {
  expect(sequence(seed).fails).toEqual([])
}, 120_000)

it.each([['idle', () => 'idle'], ['mixed', (i: number) => i % 3 ? 'idle' : 'working']] as const)('his layout (%s): Re-arrange all twice, then Arrange twice: only the first click writes', (_name, state) => {
  const s = founder(state); mount(s)
  s.layout = rearrangeAll(s); mount(s)
  for (const fn of [rearrangeAll, arrange, arrange]) {
    forgetUnsettledArrangements()
    const bytes = docOf(s.layout), next = fn(s)
    expect(layoutWriteChanges(s.layout, next, { manual: true })).toBe(false)
    expect(docOf(next)).toBe(bytes)
    s.layout = next; mount(s)
  }
})

/** F1's mechanism, minimal: a project whose content reaches out left of its header (a hand-placed group dragged there) is the
 *  leftmost root. Before r3 each Arrange re-packed it `content overhang` px to the right, and everything not held with it. */
it('a project whose hand-placed group reaches out left of its header does not creep right on a second Arrange', () => {
  const s = birdBite(); mount(s)
  const g = rawModel(s).groups.find(v => v.kind === 'group')!
  const out = drag(s, mount(s).model, headerLayoutKey('group', g.key), { x: -160, y: 0 }); mount(out)
  const once = arrange(out); out.layout = once; mount(out)
  expect(containerViolations(render(out), out.layout)).toEqual([])
  forgetUnsettledArrangements()
  const again = arrange(out)
  expect(layoutWriteChanges(once, again, { manual: true })).toBe(false)
  expect(again).toBe(once)
})

/** The PM's backstop: an arrangement whose passes never converge (here: every pass moves every card 28 px right) writes its last
 *  settled pass, and the next click on exactly that input writes nothing. Any other input arranges normally. */
it('backstop: a non-converging arrangement writes its last settled pass, and the next identical click writes nothing', () => {
  forgetUnsettledArrangements()
  const s = birdBite(); mount(s)
  const raw = rawModel(s), opts = { mode: 'tree' as const, pinned: () => false }
  const ratchet = (l: HomeLayout): HomeLayout => ({ ...l, positions: Object.fromEntries(Object.entries(l.positions).map(([k, e]) => [k, k.startsWith('node:') ? { ...e, x: e.x + 28 } : e])) })
  const first = settleArrangement('rearrangeAll', raw, s.layout, AREA, opts, ratchet(structuredClone(s.layout)), ratchet)
  expect(layoutWriteChanges(s.layout, first, { manual: true })).toBe(true)
  // The write is a settled layout: drawing it changes nothing.
  const drawn = structuredClone(first); arrangeHome(raw, drawn)
  expect(layoutWriteChanges(first, drawn, { manual: true })).toBe(false)
  // The next click on what was written: no write, the same object back.
  const second = settleArrangement('rearrangeAll', raw, first, AREA, opts, ratchet(structuredClone(first)), ratchet)
  expect(second).toBe(first)
  // A different input (one card more) is arranged again.
  const more = { ...s, agents: [...s.agents, agent('backstop-new', s.agents[0].projectId ?? '', s.agents[0].group ?? null, 'idle', { title: 'New', projectName: s.agents[0].projectName })] }
  const raw2 = rawModel(more)
  expect(homeLayoutTree(raw2, first).items.length).toBeGreaterThan(0)
  expect(settleArrangement('rearrangeAll', raw2, first, AREA, opts, ratchet(structuredClone(first)), ratchet)).not.toBe(first)
})
