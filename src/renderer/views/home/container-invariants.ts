/** 266c (founder 1 Oct, 167.png "Timo N. spills out of BirdBite Backend"; 168.png "Leads covers Design"): the map's container
 *  invariants, measured on the DRAWN geometry (`homeCompress` then `homeContainers`, exactly what the map paints):
 *  every card inside its group, every group inside its project, no two sibling groups (or two projects) overlap.
 *  Measured on his saved layout (tmp/next191/266-sidebar-count/266c-probe-base.json), two causes broke them:
 *  1. The saved geometry document is reused while its edits and membership match, but what a card is DRAWN at also
 *     depends on live state the document doesn't key on (`importantMember`: idle may be a chip, working is a full card;
 *     a card's width follows its name). A pinned group captured with chips kept its chip-sized box when its cards
 *     turned working: they repacked full size outside it. `storedGeometryFits` makes such a document stale.
 *  2. Settle collides on each card's SAVED slot (`restingSlot`, the saved width) but the map draws the live width, so a
 *     group that grew wider/taller was drawn over its sibling. `separateContainers` resolves overlaps on drawn boxes. */
import { homeCompress } from '../home-compress'
import { homeContainers, type HomeContainer } from '../home-containers'
import { headerLayoutKey, nodeLayoutKey, type HomeLayout } from '../home-layout'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { contentBox, type Rect } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'

/** Containers may touch; a sub-pixel touch is not an overlap (as settle's CONTAINER_TOUCH). */
const TOUCH = 1
const hits = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > TOUCH && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > TOUCH
const exceeds = (inner: Rect, outer: Rect, e = 0.5) => inner.left < outer.left - e || inner.top < outer.top - e || inner.right > outer.right + e || inner.bottom > outer.bottom + e

/** The boxes the map draws for `model` (no stored document): the same calls the render makes. */
export const drawnContainers = (model: HomeMapModel, layout: HomeLayout): HomeContainer[] =>
  homeContainers(homeCompress({ ...model, containerGeometry: undefined }, layout).model, layout.sizes)

const groupKeyOf = (n: HomeMapNode) => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`

/** A reused document still holds what is drawn now: every card, at the slot it is drawn at now (after the render's own
 *  compression), lies inside its group's stored box. The stored boxes themselves were captured contained and apart, so
 *  this is the one thing live state can break. (Disclosure is the document's own business: a collapsed group draws its
 *  strip in the stored slot and has no cards, so it is never a reason to settle again.) */
export function storedGeometryFits(model: HomeMapModel, layout: HomeLayout, stored: readonly HomeContainer[]): boolean {
  const byKey = new Map(stored.map(c => [c.key, c])), collapsed = new Set(model.groups.filter(g => g.kind === 'group' && g.collapsed).map(g => g.key))
  return homeCompress(model, layout).model.nodes.every(n => {
    if (n.kind !== 'agent' || collapsed.has(groupKeyOf(n))) return true
    const s = byKey.get(headerLayoutKey('group', groupKeyOf(n)))
    return !s || s.sizeKey.endsWith(':collapsed') || !exceeds(contentBox(n), s)
  })
}

/** Moves a set of nodes (with their run subtrees and regions) and headers by (dx, dy), in place on a copied model. */
function shift(model: HomeMapModel, nodes: Set<HomeMapNode>, headers: Set<HomeMapModel['groups'][number]>, dx: number, dy: number) {
  // A run card under a moved card moves with it (its region too), as settle's subtree does.
  for (let grew = true; grew;) { grew = false; for (const n of model.nodes) if (!nodes.has(n) && n.parentCard && [...nodes].some(p => p.id === n.parentCard)) { nodes.add(n); grew = true } }
  for (const n of nodes) { n.x += dx; n.y += dy }
  for (const g of headers) { g.x = (g.x ?? 0) + dx; g.y += dy }
  const ids = new Set([...nodes].map(n => n.id))
  for (const r of model.regions) if (ids.has(r.key)) { r.left += dx; r.right += dx; r.top += dy; r.bottom += dy }
}

/** The shortest way out: down below, or right of, everything it hits (`gap` beyond), whichever moves it less. */
function wayOut(box: Rect, placed: Rect[], gap: number, downOnly = false): { dx: number; dy: number } | undefined {
  let b = box, dx = 0, dy = 0
  for (let guard = 0; guard <= placed.length; guard++) {
    const blockers = placed.filter(p => hits(p, b))
    if (!blockers.length) return dx || dy ? { dx, dy } : undefined
    const down = Math.max(...blockers.map(p => p.bottom)) + gap - b.top, right = Math.max(...blockers.map(p => p.right)) + gap - b.left
    if (downOnly || down <= right) { dy += down; b = { ...b, top: b.top + down, bottom: b.bottom + down } } else { dx += right; b = { ...b, left: b.left + right, right: b.right + right } }
  }
  return { dx, dy }
}

/** Resolves every overlap between sibling groups (in each project) and between projects, on the drawn boxes. The upper
 *  (then left) one keeps its place and the other is pushed by exactly what clears it plus the tree's gap (238 push-not-pin),
 *  down or right whichever is shorter; a hand-placed project only down (266c r4: it keeps its x);
 *  a project grows around its pushed groups by itself (it hugs its children). Nothing that doesn't overlap moves, so a
 *  second call is a no-op. Returns a new model (the input is not mutated) and whether anything moved. */
export function separateContainers(input: HomeMapModel, layout: HomeLayout): { model: HomeMapModel; moved: boolean } {
  const model: HomeMapModel = { ...input, nodes: input.nodes.map(n => ({ ...n })), groups: input.groups.map(g => ({ ...g })), regions: input.regions.map(r => ({ ...r })) }
  let moved = false
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    const drawn = drawnContainers(model, layout)
    // 1. Sibling groups inside each project.
    const byProject = new Map<string, HomeContainer[]>()
    for (const c of drawn) if (c.kind === 'group') { const l = byProject.get(c.projectKey); if (l) l.push(c); else byProject.set(c.projectKey, [c]) }
    for (const list of byProject.values()) {
      const placed: Rect[] = []
      for (const c of list.toSorted((a, b) => a.top - b.top || a.left - b.left || (a.key < b.key ? -1 : 1))) {
        const out = wayOut(c, placed, TREE_GAPS.groupGap)
        if (out) {
          const g = model.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === c.key)
          if (g) {
            const nodes = new Set(model.nodes.filter(n => (n.kind === 'agent' && n.projectKey === g.projectKey && groupKeyOf(n) === g.key) || (n.kind === 'group' && n.group?.key === g.key)))
            shift(model, nodes, new Set([g]), out.dx, out.dy); changed = true
          }
        }
        placed.push(out ? { left: c.left + out.dx, top: c.top + out.dy, right: c.right + out.dx, bottom: c.bottom + out.dy } : c)
      }
    }
    if (changed) { moved = true; continue }
    // 2. Projects at the root (each hugs its groups, so this runs once the groups are clear).
    const placed: Rect[] = []
    for (const c of drawn.filter(c => c.kind === 'project').toSorted((a, b) => a.top - b.top || a.left - b.left || (a.key < b.key ? -1 : 1))) {
      // 266c r4 (PM ruling on VERDICT-266c-r3 F2): a hand-placed project keeps its x; pushed, it only ever moves down.
      const out = wayOut(c, placed, TREE_GAPS.rootGap, layout.positions[c.key]?.manual === true)
      if (out) {
        const key = c.projectKey
        const nodes = new Set(model.nodes.filter(n => (n.projectKey ?? '') === key))
        shift(model, nodes, new Set(model.groups.filter(g => g.kind === 'project' ? g.key === key : g.projectKey === key)), out.dx, out.dy); changed = true
      }
      placed.push(out ? { left: c.left + out.dx, top: c.top + out.dy, right: c.right + out.dx, bottom: c.bottom + out.dy } : c)
    }
    if (!changed) break
    moved = true
  }
  return { model: moved ? model : input, moved }
}

/** Test/diagnostic: every invariant break on the drawn geometry of a RENDERED model (stored boxes included). */
export function containerViolations(rendered: HomeMapModel, layout: HomeLayout): string[] {
  const cs = homeContainers(rendered, layout.sizes), byKey = new Map(cs.map(c => [c.key, c])), out: string[] = []
  const r0 = (r: Rect) => [r.left, r.top, r.right - r.left, r.bottom - r.top].map(Math.round).join(',')
  for (const n of rendered.nodes) if (n.kind === 'agent') {
    const g = byKey.get(headerLayoutKey('group', groupKeyOf(n)))
    if (g && !g.sizeKey.endsWith(':collapsed')) { const b = contentBox(n); if (exceeds(b, g)) out.push(`card ${nodeLayoutKey(n)} ${r0(b)} outside ${g.key} ${r0(g)}`) }
  }
  for (const c of cs) if (c.kind === 'group') { const p = byKey.get(headerLayoutKey('project', c.projectKey)); if (p && exceeds(c, p)) out.push(`group ${c.key} ${r0(c)} outside ${p.key} ${r0(p)}`) }
  cs.forEach((a, i) => cs.slice(i + 1).forEach(b => {
    if (a.kind !== b.kind || a.kind === 'run' || (a.kind === 'group' && a.projectKey !== b.projectKey)) return
    if (hits(a, b)) out.push(`overlap ${a.key} ${r0(a)} × ${b.key} ${r0(b)}`)
  }))
  return out
}
