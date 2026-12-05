/** 235c: Reset within the selection (Layout ▸ "Reset <project>", useHomeLayout.resetScope) is idempotent, like Arrange (235):
 *  it returns the selection to the authored defaults and tidies it with the tree's sizing, once. A second and third Reset
 *  write nothing — no commit, no undo entry, no toast — and the saved document does not change. Driven through the real hook. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { homeCompress } from './home-compress'
import { homeContainers, type HomeContainer } from './home-containers'
import { HOME_LAYOUT_KEY, arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { reconcileHomeMembership } from './home-layout-engine'
import type { HomeMapModel } from './home-map-model'
import { drag, FIXTURES, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { useHomeLayout } from './useHomeLayout'

const AREA = { width: 1272, height: 845 }
afterEach(() => { cleanup(); localStorage.clear() })

function resetsThroughHook(s: Scene, key: string, clicks = 3) {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const raw = rawModel(s)
  const { result } = renderHook(() => useHomeLayout(raw, true))
  act(() => result.current.toggleSelected(key))
  const commits: boolean[] = [], saved: string[] = []
  for (let n = 1; n <= clicks; n++) {
    const before = result.current.lastAction?.id
    act(() => result.current.resetScope!(AREA))
    commits.push(result.current.lastAction?.id !== before)
    saved.push(JSON.stringify((JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY) ?? '{}') as { positions?: unknown }).positions ?? null))
  }
  let undos = 0
  while (result.current.canUndo && undos < 20) { act(() => result.current.undo()); undos++ }
  return { commits, saved, undos }
}

/** r2 (verifier F): every project and group, of the founder capture and every fixture, as placed and after 4 fractional drags. */
const NUDGES: Array<{ x: number; y: number } | null> = [null, { x: 0, y: 7.4 }, { x: -13.6, y: 0 }, { x: 21.25, y: -9.5 }, { x: 0.3, y: 0.2 }]
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
const CASES: Array<[string, () => Scene]> = [['founder layout (captured140)', founder], ...FIXTURES.map(f => [f.name, f.build] as [string, () => Scene])]
const targets = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'project' || g.kind === 'group').map(g => headerLayoutKey(g.kind as never, g.key))

describe('235c: Reset within the selection writes once, then never again', () => {
  it.each(CASES)('%s: Reset every project and group ×3, as placed and nudged — clicks 2–3 write nothing', (_name, build) => {
    const probe = build(); mount(probe)
    for (const key of targets(probe)) for (const nudge of NUDGES) {
      let s = build(); const m = mount(s)
      if (nudge) { s = drag(s, m.model, key, nudge); mount(s) }
      const { commits, saved, undos } = resetsThroughHook(s, key)
      expect(commits.slice(1), `${key} nudge ${JSON.stringify(nudge)}: commits per click ${JSON.stringify(commits)}`).toEqual([false, false])
      expect(saved[2], `${key} nudge ${JSON.stringify(nudge)}: the saved document changed after the first Reset`).toBe(saved[0])
      expect(undos).toBe(commits.filter(Boolean).length)
    }
  }, 180_000)
  // r2 (the founder, card 8af52239: "they seem less tidy?"): Reset must forget hand placement INSIDE the selection. A group dragged
  // by hand is a manual anchor; the reset tidy still treated it as pinned (it read the pre-Reset flags), so it stayed a rigid block
  // with its old spread-out cards (LogRaven's Testing on the founder's map).
  it.each(FIXTURES.map(f => [f.name] as [string]))('%s: after Reset, a project whose group was dragged by hand is laid out exactly as an untouched one', name => {
    const f = FIXTURES.find(x => x.name === name)!
    const fresh = f.build(); const m0 = mount(fresh)
    const project = rawModel(fresh).groups.find(g => g.kind === 'project')!
    const pkey = headerLayoutKey('project', project.key)
    const group = rawModel(fresh).groups.find(g => g.kind === 'group' && g.projectKey === project.key && !g.collapsed)
    if (!group) return
    const gkey = headerLayoutKey('group', group.key)
    let moved = f.build(); const m1 = mount(moved)
    moved = drag(moved, m1.model, gkey, { x: 37, y: 53 }); mount(moved)
    expect(moved.layout.positions[gkey]?.manual, 'the drag made the group a manual anchor').toBe(true)
    void m0
    // Inside the project, relative to its header: every saved anchor after one Reset.
    const interior = (doc: string) => { const P = (JSON.parse(doc) as Record<string, { x: number; y: number; parents?: string[] }>), h = P[pkey]; return Object.fromEntries(Object.entries(P).filter(([, v]) => v.parents?.includes(pkey)).map(([k, v]) => [k, [Math.round(v.x - h.x), Math.round(v.y - h.y)]])) }
    const a = resetsThroughHook(fresh, pkey, 1), b = resetsThroughHook(moved, pkey, 1)
    expect(interior(b.saved[0])).toEqual(interior(a.saved[0]))
  })
})

// r3 (PM, option B): Reset tidies the selection IN PLACE. The reset container's header stays where it was drawn; when the tidy
// makes it bigger, the neighbours it now overlaps move aside, only as far as needed and within their own parent; nothing jumps.
// (r2 forgot hand placement, so a reset container that no longer fitted its slot was re-placed by the render: LogRaven went
// y 152 → 3784 on the founder's map.)
/** Every container as the render draws the saved document (useHomeLayout's pipeline: reconcile, arrange, compress). */
function drawnContainers(raw: HomeMapModel, doc: HomeLayout): Map<string, HomeContainer> {
  const layout = reconcileHomeMembership(raw, structuredClone(doc))
  const shown = homeCompress(arrangeHome(raw, layout), layout).model
  return new Map(homeContainers(shown, layout.sizes).map(c => [c.key, c]))
}
const siblingsOf = (all: Map<string, HomeContainer>, k: HomeContainer) => [...all.values()].filter(c => c.key !== k.key && (k.kind === 'project' ? c.kind === 'project' : c.kind !== 'project' && c.projectKey === k.projectKey))
const hit = (a: HomeContainer, b: HomeContainer) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5

describe('235c r3: Reset tidies the selection in place; neighbours move aside to make room', () => {
  it.each(CASES)('%s: every project and group keeps its header; a neighbour moves only by what the reset container grew', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of targets(probe)) for (const nudge of [null, { x: 21.25, y: -9.5 }]) {
      let s = build(); const m = mount(s)
      if (nudge) { s = drag(s, m.model, key, nudge); mount(s) }
      const raw = rawModel(s), before = drawnContainers(raw, s.layout)
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
      const { result } = renderHook(() => useHomeLayout(raw, true))
      act(() => result.current.toggleSelected(key))
      act(() => result.current.resetScope!(AREA))
      const after = drawnContainers(raw, readLayout(localStorage.getItem(HOME_LAYOUT_KEY)))
      cleanup(); localStorage.clear()
      const b = before.get(key), a = after.get(key), tag = `${key}${nudge ? ' nudged' : ''}`
      if (!b || !a) continue
      if (Math.abs(a.left - b.left) > .5 || Math.abs(a.top - b.top) > .5) bad.push(`${tag}: header moved (${Math.round(b.left)},${Math.round(b.top)}) → (${Math.round(a.left)},${Math.round(a.top)})`)
      // A neighbour moves right or down, by no more than the box it makes room for grew (a push is the overlap), or (242) up/left by no more than a reset group freed; at the reset
      // container's level, and at its project's when a group's growth grew the project.
      const levels = [b, ...(b.kind !== 'project' ? [before.get(b.projectKey)].filter((c): c is HomeContainer => !!c) : [])]
      for (const box of levels) {
        const now = after.get(box.key)!, grew = { x: Math.max(0, now.right - box.right), y: Math.max(0, now.bottom - box.bottom) }
        // 242: a reset group that came out smaller closes its gap, so its own siblings may also move up/left, by no more than it
        // freed (home-reset-close-gap.242.test.tsx checks the pull exactly). A project that shrinks never pulls other projects.
        const freed = box.key === key && box.kind !== 'project' ? { x: Math.max(0, box.right - now.right), y: Math.max(0, box.bottom - now.bottom) } : { x: 0, y: 0 }
        for (const n of siblingsOf(before, box)) {
          const na = after.get(n.key); if (!na) continue
          if (na.projectKey !== n.projectKey) bad.push(`${tag}: ${n.key} changed project`)
          const dx = na.left - n.left, dy = na.top - n.top
          if (dx < -freed.x - .5 || dy < -freed.y - .5 || dx > grew.x + 1 || dy > grew.y + 1) bad.push(`${tag}: neighbour ${n.key} of ${box.key} moved (${Math.round(dx)},${Math.round(dy)}), ${box.key} grew (${Math.round(grew.x)},${Math.round(grew.y)}) freed (${Math.round(freed.x)},${Math.round(freed.y)})`)
        }
      }
      for (const n of siblingsOf(after, a)) if (hit(a, n)) bad.push(`${tag}: overlaps ${n.key} after Reset`)
      // Elsewhere nothing re-flows: a group of another project moves only with its project, as one piece (the founder's map:
      // resetting LogRaven's Testing re-flowed Design and Research of the project beside it, 32 and 64 px up).
      for (const n of before.values()) {
        if (n.kind === 'project' || n.projectKey === b.projectKey || n.key === key) continue
        const na = after.get(n.key), p = before.get(n.projectKey), pa = after.get(n.projectKey)
        if (!na || !p || !pa) continue
        const dx = na.left - n.left - (pa.left - p.left), dy = na.top - n.top - (pa.top - p.top)
        if (Math.abs(dx) > .5 || Math.abs(dy) > .5) bad.push(`${tag}: ${n.key} moved (${Math.round(dx)},${Math.round(dy)}) inside ${n.projectKey}`)
      }
    }
    expect(bad.slice(0, 12), `${bad.length} violations`).toEqual([])
  }, 300_000)
})


// r4 (PM ruling, verifier F check 4): what the Reset writes OUTSIDE the selection must not bind the next map-wide Arrange. r3 held
// pushed neighbours as manual pins, and pinnedOf made Arrange pack around them (worse in 20/34, up to ×2.07). They are now
// `pushed`: held by the render, ignored by Arrange. The next Arrange is no worse with those flags than without them.
describe('235c r4: a Reset\'s pushed neighbours never bind the next Arrange', () => {
  type Pos = Record<string, { parents?: string[]; manual?: boolean; pushed?: true }>
  function arrangeFrom(raw: HomeMapModel, doc: string) {
    localStorage.clear(); localStorage.setItem(HOME_LAYOUT_KEY, doc)
    const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
    act(() => result.current.autoArrange(AREA as never))
    const saved = localStorage.getItem(HOME_LAYOUT_KEY)!
    unmount()
    const cs = [...drawnContainers(raw, readLayout(saved)).values()]
    const area = (Math.max(...cs.map(c => c.right)) - Math.min(...cs.map(c => c.left))) * (Math.max(...cs.map(c => c.bottom)) - Math.min(...cs.map(c => c.top)))
    const overlaps = cs.flatMap((a, i) => cs.slice(i + 1).filter(b => a.kind === b.kind && (a.kind === 'project' || a.projectKey === b.projectKey) && hit(a, b))).length
    return { boxes: cs.map(c => [c.key, Math.round(c.left), Math.round(c.top), Math.round(c.right), Math.round(c.bottom)].join()).sort(), saved, area: Math.round(area), overlaps }
  }
  let pushedSeen = 0
  it.each(CASES)('%s: every project and group: no new manual pin outside, and Arrange after Reset is no worse than with those flags stripped', (_name, build) => {
    const probe = build(); mount(probe)
    const bad: string[] = []
    for (const key of targets(probe)) {
      const s = build(); mount(s)
      const raw = rawModel(s), start = s.layout.positions as Pos
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
      const { result, unmount } = renderHook(() => useHomeLayout(raw, true))
      act(() => result.current.toggleSelected(key))
      act(() => result.current.resetScope!(AREA))
      const doc = localStorage.getItem(HOME_LAYOUT_KEY)!
      unmount(); localStorage.clear()
      const P = (JSON.parse(doc) as { positions: Pos }).positions
      const inside = (k: string) => k === key || (start[k]?.parents ?? []).includes(key)
      const pins = Object.keys(P).filter(k => P[k].manual === true && start[k]?.manual !== true && !inside(k))
      if (pins.length) bad.push(`${key}: new manual pins outside the selection: ${pins.slice(0, 3).join(' ')}`)
      const flagged = Object.keys(P).filter(k => P[k].pushed && !inside(k))
      pushedSeen += flagged.length
      if (!flagged.length && !pins.length) continue
      const stripped = JSON.parse(doc) as { positions: Pos }
      for (const k of [...flagged, ...pins]) { delete stripped.positions[k].pushed; delete stripped.positions[k].manual }
      const a = arrangeFrom(raw, doc), b = arrangeFrom(raw, JSON.stringify(stripped))
      // Not worse (the verifier's measure): the footprint within 1 %, no overlap added. Arrange packs from what is drawn, and the
      // stripped state draws the neighbours re-flowed, so the inner order may differ; the flags must not cost room.
      if (a.area > b.area * 1.01 || a.overlaps > b.overlaps) bad.push(`${key}: the next Arrange differs with the Reset's ${flagged.length} pushed flags: area ${a.area} vs ${b.area} (×${(a.area / b.area).toFixed(3)}), overlaps ${a.overlaps} vs ${b.overlaps}`)
      const left = Object.entries((JSON.parse(a.saved) as { positions: Pos }).positions).filter(([, v]) => v.pushed).map(([k]) => k)
      if (left.length) bad.push(`${key}: Arrange left ${left.length} pushed flags`)
    }
    expect(bad.slice(0, 12), `${bad.length} violations`).toEqual([])
  }, 300_000)
  it('the probe is not vacuous: Resets across the cases pushed neighbours', () => expect(pushedSeen).toBeGreaterThan(0))
})

describe('235c r4: a pushed container becomes a normal manual anchor when the human moves or resizes it', () => {
  // Alpha/Beta: resetting alpha grows it into beta, which is pushed aside.
  function pushedBeta() {
    const f = FIXTURES.find(x => x.name.startsWith('Alpha/Beta'))!
    const s = f.build(); mount(s)
    const raw = rawModel(s), alpha = headerLayoutKey('project', 'alpha'), beta = headerLayoutKey('project', 'beta')
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
    const hook = renderHook(() => useHomeLayout(raw, true))
    act(() => hook.result.current.toggleSelected(alpha))
    act(() => hook.result.current.resetScope!(AREA))
    act(() => hook.result.current.toggleSelected(alpha))
    const saved = () => readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions[beta]
    expect(saved(), 'beta was pushed aside, as pushed (not manual)').toMatchObject({ pushed: true, manual: false })
    return { hook, raw, beta, saved }
  }
  it('the saved document keeps the flag (readLayout)', () => { pushedBeta() })
  it('a nudge (drag) makes it manual', () => {
    const { hook, beta, saved } = pushedBeta()
    act(() => hook.result.current.toggleSelected(beta))
    act(() => { hook.result.current.nudge(16, 0) })
    expect(saved().manual).toBe(true); expect(saved().pushed).toBeUndefined()
  })
  it('a resize makes it manual', () => {
    const { hook, raw, beta, saved } = pushedBeta()
    const box = drawnContainers(raw, readLayout(localStorage.getItem(HOME_LAYOUT_KEY))).get(beta)!
    act(() => hook.result.current.resizeContainer(`${beta}:expanded`, box.right - box.left + 40, box.bottom - box.top + 40))
    expect(saved().manual).toBe(true); expect(saved().pushed).toBeUndefined()
  })
})
