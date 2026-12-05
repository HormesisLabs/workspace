/** 235c r3 (PM, option B): Reset within the selection tidies it IN PLACE. The tidy forgets hand placement inside the
 *  selection, so a reset container can come out bigger than the slot it had; the render then re-placed it wherever it fit
 *  (LogRaven y 152 → 3784 on the founder's map). Instead each reset container's box goes back to the top-left it was drawn
 *  at, and the siblings it now overlaps move aside with the drop's own mover (`resolveOverlaps`, as when a dropped container
 *  grows into its siblings): right or down, by the overlap, within their parent, then level by level up the tree. Like a
 *  drop, everything is planned in the frame drawn before the Reset (measured after settling, an overlapped sibling has
 *  already been stacked away). Pure. */
import { arrangeHome, type HomeLayout } from '../home-layout'
import { applyToHomeLayout, homeLayoutTree, selectItems, translate, type LayoutItem, type LayoutRect, type LayoutTree, type Placements } from '../home-layout-engine'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import type { HomeMapModel } from '../home-map-model'
import { resolveOverlaps } from './move-session'
import { TREE_GAPS } from '../home-tree-metrics'

/** Below this (world units) a box is where it was: float noise, not a move (the engine's SUBPIXEL). */
const STILL = .01
/** Levels a push may climb: a group's growth can push its sibling groups, then its project's growth the other projects. */
const PUSH_LEVELS = 4
/** Rounds of holding what settling still moves off its target (each round only adds held containers). */
const HOLD_TRIES = 3

/** Every container box as the render draws `layout` (arrange, compress, container geometry). */
export function drawnBoxes(raw: HomeMapModel, layout: HomeLayout): Map<string, LayoutRect> {
  const shown = homeCompress(arrangeHome(raw, structuredClone(layout)), layout).model
  return new Map(homeContainers(shown, layout.sizes).map(c => [c.key, { left: c.left, top: c.top, right: c.right, bottom: c.bottom }]))
}

/** Every item's rect as drawn: a container's drawn box, a card's own rect. */
export function drawnItemRects(raw: HomeMapModel, layout: HomeLayout, pinned: (key: string) => boolean): Map<string, LayoutRect> {
  const boxes = drawnBoxes(raw, layout), out = new Map<string, LayoutRect>()
  const walk = (items: LayoutItem[]) => { for (const item of items) { out.set(item.key, (item.children ? boxes.get(item.key) : undefined) ?? item.rect); if (item.children) walk(item.children) } }
  walk(homeLayoutTree(raw, layout, pinned).items)
  return out
}

function parents(tree: LayoutTree): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>()
  const index = (items: LayoutItem[], parent?: string) => { for (const item of items) { out.set(item.key, parent); if (item.children) index(item.children, item.key) } }
  index(tree.items)
  return out
}
const shift = (r: LayoutRect, d: { x: number; y: number }): LayoutRect => ({ left: r.left + d.x, top: r.top + d.y, right: r.right + d.x, bottom: r.bottom + d.y })
const spanX = (a: LayoutRect, b: LayoutRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5
const spanY = (a: LayoutRect, b: LayoutRect) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5

/** 242 (the founder, tight by default): the gap a smaller reset box `now` leaves where it `was` closes. The siblings below it (in its
 *  column) move up together by the height it freed, the siblings beside it (in its row) left by the width it freed: exactly that, never
 *  further, and one rigid step per side, so their order and layout hold. A sibling that stays and sits in the way stops the step short,
 *  at the render's gap between groups. A sibling marked `stays` never moves. Symmetric with the push (`resolveOverlaps`), which runs after it. */
export function pullInto(was: LayoutRect, now: LayoutRect, siblings: Array<{ key: string; rect: LayoutRect; stays?: boolean }>): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const side = (axis: 'y' | 'x') => {
    const freed = axis === 'y' ? was.bottom - now.bottom : was.right - now.right
    if (freed < STILL) return
    const rect = (s: { key: string; rect: LayoutRect }) => { const d = out.get(s.key); return d ? shift(s.rect, d) : s.rect }
    // The column (row) under (beside) the box, and whatever sits under (beside) those in turn: they move as one piece.
    const after = (a: LayoutRect, b: LayoutRect) => axis === 'y' ? b.top >= a.bottom - .5 && spanX(a, b) : b.left >= a.right - .5 && spanY(a, b)
    const set = siblings.filter(s => !s.stays && after(was, s.rect))
    for (let grew = true; grew;) { grew = false; for (const s of siblings) if (!s.stays && !set.includes(s) && set.some(m => after(m.rect, s.rect))) { set.push(s); grew = true } }
    if (!set.length) return
    const stays = siblings.filter(s => !set.includes(s))
    let step = freed
    for (const s of set) for (const t of stays) {
      const r = rect(s), q = rect(t)
      // Up to the render's gap between siblings, never closer (closer, settling stacks it back down).
      if (axis === 'y' && spanX(r, q) && q.bottom <= r.top + .5) step = Math.min(step, r.top - q.bottom - Math.min(TREE_GAPS.groupGap, r.top - q.bottom))
      if (axis === 'x' && spanY(r, q) && q.right <= r.left + .5) step = Math.min(step, r.left - q.right - Math.min(TREE_GAPS.groupGap, r.left - q.right))
    }
    if (step < STILL) return
    for (const s of set) { const d = out.get(s.key) ?? { x: 0, y: 0 }; out.set(s.key, axis === 'y' ? { x: d.x, y: d.y - step } : { x: d.x - step, y: d.y }) }
  }
  side('y'); side('x')
  return out
}
const moved = (a: LayoutRect, b: LayoutRect) => Math.abs(a.left - b.left) >= STILL || Math.abs(a.top - b.top) >= STILL

/** `tidied`: the reset selection, tidied and settled as rendered. `was`: every item's rect before the Reset (`drawnItemRects`).
 *  `settle`: the render's pipeline. Returns the settled layout with each reset container back at its drawn top-left and its
 *  neighbours out of the way. */
export function placeResetInPlace(raw: HomeMapModel, tidied: HomeLayout, keys: Iterable<string>, was: Map<string, LayoutRect>, pinned: (key: string) => boolean, settle: (layout: HomeLayout) => HomeLayout): HomeLayout {
  const selected = new Set(keys)
  let next = tidied
  const start = homeLayoutTree(raw, next, pinned), parentOf = parents(start)
  // The outermost reset containers: a container inside another selected one moves with it.
  const inSelected = (key: string) => { for (let p = parentOf.get(key); p; p = parentOf.get(p)) if (selected.has(p)) return true; return false }
  const roots = [...selected].filter(key => was.has(key) && selectItems(start, [key])[0]?.children && !inSelected(key))
  if (!roots.length) return next

  // Level by level: the grown boxes (the reset containers at their old top-left; then their parents as settled) are fixed;
  // each sibling goes where it was drawn before the Reset, pushed right or down by what it now overlaps. The reset containers
  // are placed (manual: the human put them there by resetting them); a neighbour the write moves or holds is `pushed` (r4):
  // settling holds it like a placed one, so it is neither pulled back under the box nor stacked away, but it is no pin, so
  // an explicit Arrange may re-pack it (r3 wrote manual pins, and the next map-wide Arrange packed around them).
  let level = new Map<string, 'reset' | 'grown'>(roots.map(key => [key, 'reset']))
  for (let depth = 0; level.size && depth < PUSH_LEVELS; depth++) {
    const tree = homeLayoutTree(raw, next, pinned), now = drawnItemRects(raw, next, pinned), up = parents(tree)
    const target = new Map<string, LayoutRect>(), pulls = new Map<string, { x: number; y: number }>()
    for (const [key, why] of level) {
      const b = now.get(key), a = was.get(key)
      if (!b || !a) continue
      // A reset container keeps its top-left at its new size; a grown parent is where it settled.
      target.set(key, why === 'reset' ? { left: a.left, top: a.top, right: a.left + b.right - b.left, bottom: a.top + b.bottom - b.top } : b)
    }
    const backs: Array<{ item: LayoutItem; d: { x: number; y: number }; back: (item: LayoutItem, d: { x: number; y: number }) => void }> = []
    for (const parent of new Set([...level.keys()].map(k => up.get(k)))) {
      const family = parent === undefined ? tree.items : selectItems(tree, [parent])[0]?.children ?? []
      const fixed = family.filter(i => target.has(i.key)).map(i => target.get(i.key)!)
      const siblings = family.filter(i => !level.has(i.key) && !i.hidden && was.has(i.key)).map(i => ({ key: i.key, kind: i.kind, rect: was.get(i.key)!, parent }))
      // 242: a reset container that came out smaller closes the gap it leaves (inside its parent only; never a top-level project).
      const resetHere = parent === undefined ? [] : family.filter(i => level.get(i.key) === 'reset')
      const pulled = resetHere.length === 1 ? pullInto(was.get(resetHere[0].key)!, target.get(resetHere[0].key)!, siblings) : new Map<string, { x: number; y: number }>()
      for (const [k, d] of pulled) pulls.set(k, d)
      for (const s of siblings) { const d = pulled.get(s.key); if (d) s.rect = shift(s.rect, d) }
      const pushed = resolveOverlaps(fixed, siblings, undefined, ['right', 'down'])
      for (const [k, d] of pulled) { const p = pushed.get(k) ?? { x: 0, y: 0 }; pushed.set(k, { x: p.x + d.x, y: p.y + d.y }) }
      // A sibling goes back whole: its own subtree too, each item where it was drawn, moved by the sibling's push (settling
      // re-flows an automatic project's groups when the map around it changes; putting back the project alone left them moved).
      const back = (item: LayoutItem, d: { x: number; y: number }) => {
        const r = was.get(item.key)
        if (r) target.set(item.key, { left: r.left + d.x, top: r.top + d.y, right: r.right + d.x, bottom: r.bottom + d.y })
        for (const child of item.children ?? []) if (!child.hidden) back(child, d)
      }
      for (const s of siblings) back(selectItems(tree, [s.key])[0], pushed.get(s.key) ?? { x: 0, y: 0 })
      backs.push(...siblings.map(s => ({ item: selectItems(tree, [s.key])[0], d: pushed.get(s.key) ?? { x: 0, y: 0 }, back })))
    }
    const containers = [...target.keys()].filter(k => selectItems(tree, [k])[0]?.children)
    const write = (hold: Iterable<string>) => {
      const placements: Placements = {}
      for (const [key, t] of target) { const b = now.get(key); if (b && moved(b, t)) Object.assign(placements, translate(selectItems(tree, [key]), t.left - b.left, t.top - b.top)) }
      const held = [...hold], placed = held.filter(k => level.get(k) === 'reset')
      const out = applyToHomeLayout(next, tree, placements, { sizes: 'keep' }, placed)
      // A hand-placed neighbour stays manual; any other held one is marked pushed.
      for (const k of held) { const e = out.positions[k]; if (e && level.get(k) !== 'reset' && e.manual === false) out.positions[k] = { ...e, pushed: true } }
      return settle(out)
    }
    // Placed: the reset containers, and every sibling this write moves. Then, while settling still moves a container off its
    // target (a group column re-flowing around the reset one), that container is held too, and nothing else.
    const siblingKeys = new Set([...level.keys()].flatMap(k => { const p = up.get(k); return (p === undefined ? tree.items : selectItems(tree, [p])[0]?.children ?? []).map(i => i.key) }))
    const hold = new Set(containers.filter(k => level.get(k) === 'reset' || (siblingKeys.has(k) && moved(now.get(k) ?? target.get(k)!, target.get(k)!))))
    let out = write(hold)
    for (let tries = 0; tries < HOLD_TRIES; tries++) {
      const drift = drawnItemRects(raw, out, pinned), off = containers.filter(k => !hold.has(k) && drift.get(k) && moved(drift.get(k)!, target.get(k)!))
      if (!off.length) break
      for (const k of off) hold.add(k)
      out = write(hold)
    }
    // 242: a sibling the render places by its own rule (it does not draw where the pull put it) is not pulled: the whole pulled set goes
    // back to where it was (plus any push), untouched rather than rewritten.
    // Only the members off target and what sits behind them (below / beside, as before the Reset) lose their pull; the rest keep it.
    const behind = (a: LayoutRect, b: LayoutRect) => (b.top >= a.bottom - .5 && spanX(a, b)) || (b.left >= a.right - .5 && spanY(a, b))
    for (let round = 0; pulls.size && round < 2; round++) {
      const drawn = drawnItemRects(raw, out, pinned), drop = new Set([...pulls.keys()].filter(k => drawn.get(k) && moved(drawn.get(k)!, target.get(k)!)))
      if (!drop.size) break
      for (let more = true; more;) { more = false; for (const k of pulls.keys()) if (!drop.has(k) && [...drop].some(d => behind(was.get(d)!, was.get(k)!))) { drop.add(k); more = true } }
      for (const b of backs) { const p = pulls.get(b.item.key); if (p && drop.has(b.item.key)) b.back(b.item, { x: b.d.x - p.x, y: b.d.y - p.y }) }
      for (const k of drop) { pulls.delete(k); if (!moved(now.get(k) ?? target.get(k)!, target.get(k)!)) hold.delete(k) }
      out = write(hold)
    }
    next = out
    level = new Map([...new Set([...level.keys()].map(k => up.get(k)).filter((k): k is string => !!k))].map(k => [k, 'grown' as const]))
  }
  return next
}
