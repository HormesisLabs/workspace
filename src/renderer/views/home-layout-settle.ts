import { homeContainers } from './home-containers'
import { fitsInside, homeCompress } from './home-compress'
import { headerLayoutKey, nodeLayoutKey, type HomeLayout } from './home-layout'
import type { HomeMapModel, HomeMapNode } from './home-map-model'
import { contentBox, restingSlot, type Rect } from './home-traffic'
import { collapseBands } from './home/compaction'
import { handPlacedProject } from './home/project-position'
import { strictProjects } from './home/group-slots'
import { TREE_GAPS as TREE } from './home-tree-metrics'

/** Display-time settling of saved anchors (founder.140, tightened in 141). Saved anchors are never rewritten here; drags
 * and arrangements materialise what is displayed. Guarantees, deterministic and idempotent:
 *  - a header is always its container's top: nothing is drawn above it, and the first child sits directly under it
 *    (141: saved 138/139/140 anchors could leave a project header floating hundreds of px above its groups);
 *  - inside a group, cards stay in the group's column and follow the rows above them: a card never overlaps
 *    another and never floats more than `MAX_GAP` below the row (or header) above it;
 *  - inside a project, groups and run containers do the same, so a collapsed group (just its header) leaves no
 *    blank area and an expanding group pushes what is below it down instead of drawing over it;
 *  - projects never overlap: a project that would is pushed below the one above it.
 * Only automatic anchors are pulled up; anchors the user placed (`manual`) stay where they were dropped, and are
 * pushed only when they would otherwise overlap. Default layouts are left exactly as authored. */
const MAX_GAP = 320
/** Overlap resolution inside a group: a card overlapping another is pushed below it by this much. It stays 56: saved
 *  layouts drawn with it must keep their exact rects (PM ruling for Cards D: nothing at rest moves). Arrivals use the member
 *  gap instead (see the strays below). */
const CARD_GAP = 56
const CONTAINER_GAP = 32
const ROOT_GAP = 48
/** Cards whose shadows touch are not overlapping: saved layouts from earlier builds keep their exact card rects.
 * Containers are strict. */
const CARD_TOLERANCE = 4
/** GAPS 23: where the tree puts a project's first row (below the header strip). */
const PROJECT_HEAD_GAP = TREE.groupGap
/** r6: containers may touch (gap 0); a sub-pixel touch is not an overlap, so settle never nudges a just-touching (or pinned) container. */
const CONTAINER_TOUCH = 1

/** `firm`: the user sized it, or placed a card inside it. It keeps its place ahead of automatic siblings and is not
 * pulled up; unlike `manual` it is still an automatic anchor for Auto-arrange. `seq`: arrival order (0 = oldest); among
 * equals an older unit keeps its place and a newer one makes way (L2c: an arrival never displaces what was there). */
/** `natural`: the size a resize-compressed container holds for its neighbours (founder 19 Sep): overlaps are resolved on the
 *  drawn `box` (drops into the space it freed stay), but closing gaps measures from its natural extent (shrinking pulls nothing). */
/** `held`: the human has placed something INSIDE this unit (root pass only). It outranks every other claim, so a
 * project that grew because of a drop keeps its place and its neighbours make way — never the reverse. */
/** `ghost` (216c): the saved extent of something that departed. It is never moved and never pushes anything; it only stops
 *  a pull (a unit is not pulled up into the room a departure left). */
interface Unit { key: string; box: Rect; manual: boolean; firm?: boolean; held?: boolean; seq?: number; natural?: { w: number; h: number }; ghost?: boolean }
const overlapsX = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right
const rect = (r: Rect) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })
const hits = (a: Rect, b: Rect, tolerance: number) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance

/** Vertical offsets for siblings under `floor` (the bottom of their container's header). Nothing, not even a dropped
 * unit, starts above the floor. `pull` false: only overlaps are resolved (root). `maxGap`: how far an automatic unit may
 * float below what is above it before it closes up. */
export function stack(units: Unit[], floor: number | undefined, gap: number, pull = true, tolerance = 0, maxGap = MAX_GAP, anchorFirst = false, wide: ReadonlySet<string> = new Set(), grew: ReadonlySet<string> = new Set()): Map<string, number> {
  const placed: Array<Rect & { reach: Rect; ghost?: boolean }> = [], moves = new Map<string, number>()
  const reachOf = (u: Unit, top: number): Rect => { const w = Math.max(u.natural?.w ?? 0, u.box.right - u.box.left), h = Math.max(u.natural?.h ?? 0, u.box.bottom - u.box.top); return { left: u.box.left, top, right: u.box.left + w, bottom: top + h } }
  // Placed by the user first: an automatic sibling makes way for a dropped one, never the reverse.
  // Containers (`anchorFirst`): the first unit in a column (nothing above overlaps its span) sits directly under the
  // header (141), unless the user dropped it there. A `wide` unit (a leads band) counts as spanning the whole row
  // here, so nothing is ever pulled up beside it (GAPS 23: the band hugs its cards, not the row).
  // A newer arrival above an older unit does not take its place as first (L2c): the older one stays under the header.
  const first = new Set(!anchorFirst ? [] : units.filter(u => !u.manual && !units.some(o => o !== u && (o.seq ?? 0) <= (u.seq ?? 0) && (wide.has(o.key) || o.box.left < u.box.right + gap && u.box.left < o.box.right + gap) && o.box.top < u.box.top)).map(u => u.key))
  const ordered = units.toSorted((a, b) => Number(!!b.ghost) - Number(!!a.ghost) || Number(!!b.held) - Number(!!a.held) || Number(b.manual) - Number(a.manual) || Number(!!b.firm) - Number(!!a.firm) || (a.seq ?? 0) - (b.seq ?? 0) || a.box.top - b.box.top || a.box.left - b.box.left || (a.key < b.key ? -1 : 1))
  // 313 r4 (266c: a grow pushes a neighbour down; the grower stays): a unit that GREW in place (`grew`) is placed right after
  // what stands above it in its span, so it keeps its top and every unit overlapping below its top makes way down,
  // hand-placed (`manual`/`firm`) or not. It was placed by rank: a firm neighbour below went first and pushed the grower
  // under itself (VERDICT-r3: the founder's hand-placed Testing group drawn 575 px under its hand placement).
  for (const g of units.filter(u => grew.has(u.key) && !u.ghost).toSorted((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)) {
    const rest = ordered.filter(u => u !== g)
    const above = rest.reduce((at, u, i) => !u.ghost && u.box.top < g.box.top && overlapsX(u.box, g.box) ? i : at, -1)
    rest.splice(Math.max(above + 1, rest.filter(u => u.ghost).length), 0, g)
    ordered.splice(0, ordered.length, ...rest)
  }
  for (const unit of ordered) {
    if (unit.ghost) { placed.push({ ...unit.box, reach: unit.box, ghost: true }); continue }
    const blockers = placed.filter(p => overlapsX(p.reach, unit.box) && p.top <= unit.box.top)
    const ref = blockers.length ? Math.max(...blockers.map(p => p.reach.bottom)) : floor
    let top = unit.box.top
    if (ref !== undefined && pull && !blockers.length && first.has(unit.key) && top > ref + Math.min(maxGap, gap)) top = ref
    else if (ref !== undefined && pull && !unit.manual && !unit.firm && top > ref + maxGap) top = ref + (blockers.length ? gap : 0)
    if (floor !== undefined && top < floor - tolerance) top = floor
    const height = unit.box.bottom - unit.box.top
    for (let guard = 0; guard <= placed.length; guard++) {
      const box = { ...unit.box, top, bottom: top + height }, blocker = placed.filter(p => !p.ghost && hits(p, box, tolerance))
      if (!blocker.length) break
      top = Math.max(...blocker.map(p => p.bottom)) + gap
    }
    if (top !== unit.box.top) moves.set(unit.key, top - unit.box.top)
    placed.push({ ...unit.box, top, bottom: top + height, reach: reachOf(unit, top) })
  }
  return moves
}

const groupKeyOf = (n: HomeMapNode) => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`

/** 216 / 216b (PM rulings 26 Sep, 216-saved-groups-at-rest/RULING.md): one ladder for every newcomer, a card or a new
 *  group: 1) free space → 2) compress in place (a held group) → 3) release219's make-way, by exactly release219's amount.
 *  A first pass finds the groups where neither 1 nor 2 works; the next pass runs those groups on release219's path, and
 *  again with any group that pass leaves with neither (until none is new). */
export function settleHome(model: HomeMapModel, layout: HomeLayout, paintedCollisions = false): HomeMapModel {
  // §13: during a move session nothing re-lays out; the session's base already holds the settled anchors.
  if (layout.frozen) return model
  const first = settleOnce(model, layout, new Set(), paintedCollisions)
  // 216c: the second pass keeps the first pass's root ORDER (`restOrder`): a step-3 push that moves a project down must not
  // let the project that stood below it stay behind at its raw anchor, above it (founder layout: −976 px). Only the order
  // is kept, not the first pass's amounts: band collapse (GAPS 23) still closes what pass 2 really left empty, as any later
  // settle would (a clamp to pass-1 amounts was not a fixed point after a drag).
  // A group that takes step 3 changes what is free for the others, so a later pass can find new groups with neither free
  // space nor a hold: they join step 3 too, until no pass finds a new one (each pass only adds groups, so this ends).
  let legacy = first.stepThree, last = first
  for (let pass = 0; legacy.size && pass < 8; pass++) {
    last = settleOnce(model, layout, legacy, paintedCollisions, first.rootRest)
    const more = [...last.stepThree].filter(k => !legacy.has(k))
    if (!more.length) break
    legacy = new Set([...legacy, ...more])
  }
  return last.model
}

function settleOnce(model: HomeMapModel, layout: HomeLayout, legacy: ReadonlySet<string>, paintedCollisions: boolean, restOrder?: ReadonlyMap<string, Rect>): { model: HomeMapModel; stepThree: Set<string>; rootMoves: Map<string, number>; rootRest: Map<string, Rect> } {
  const stepThree = new Set<string>()
  // 313 r2: each project is drawn at least as big as it was last drawn (`geometry.floors`; Arrange drops a project's floor).
  const floors = layout.geometry?.floors ?? {}
  const nodes = model.nodes.map(n => ({ ...n })), groups = model.groups.map(g => { const f = g.kind === 'project' ? floors[headerLayoutKey('project', g.key)] : undefined; return f ? { ...g, floorSize: f } : { ...g } }), regions = model.regions.map(r => ({ ...r }))
  // 216c: what departed, as ghost extents (never drawn): no saved container is pulled into the room it left.
  const G = ghostsOf(layout, nodes, groups, model.folded)
  // Entries saved before the manual flag existed have none: treat them as placed by the user and never pull them. A container
  // a Reset pushed aside (235c r4, `pushed`) is held the same way.
  const manual = (key: string) => !!layout.positions[key] && (layout.positions[key].manual !== false || layout.positions[key].pushed === true)
  // 245: an explicitly placed group is no longer a newcomer, even if its saved entry
  // still carries arrival metadata. Reset/drop pushes must win over the free-slot ladder;
  // keep `pushed` distinct from manual so a later Arrange can still repack the group.
  const placedGroups = new Set(groups.filter(g => g.kind === 'group' && manual(headerLayoutKey('group', g.key))).map(g => headerLayoutKey('group', g.key)))
  const borrowed = new Set(groups.filter(g => g.kind === 'group' && g.reserveOf).map(g => headerLayoutKey('group', g.key)))
  let moved = groups.some(g => g.floorSize)
  // 368 (PM ruling 9 Oct, strict): a project arranged under 368 is drawn where its saved anchors say, every time. Its groups
  // are slots (fixed boxes; a group without one is not drawn, `homeMapModel`), so no arrival, departure, regroup, sleep or
  // wake changes a box, and here nothing is pulled, closed up or placed: only a real overlap (a human drop) makes way.
  // 368b: a project an Arrange BEFORE 368 left with its reserved cell is held like one arranged under 368, with no
  // exception (r2, the agent REVIEW b1 P1-3: r1 let a whole project settle the old way for one stale group). A group whose saved
  // place is stale is put into free room by the membership pass (`withStaleGroupsPlaced`), alone.
  const compact = strictProjects(layout)
  // Indexes: every lookup below is by map, so a render of a large fleet stays linear.
  // 209 r3: cards stack on the slot the saved layout was made with (`restingSlot`), so a saved card never moves at rest. A card
  // that an arrange, a push or an arrival placed has no reserve, so for it this IS its class box.
  const box = new Map(nodes.map(n => [n, restingSlot(n)]))
  const shift = (n: HomeMapNode, dy: number) => { n.y += dy; const b = box.get(n)!; box.set(n, { ...b, top: b.top + dy, bottom: b.bottom + dy }); moved = true }
  const cardsOf = new Map<string, HomeMapNode[]>(), collapsedOf = new Map<string, HomeMapNode[]>(), byProject = new Map<string, HomeMapNode[]>(), children = new Map<string, HomeMapNode[]>()
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]) }
  for (const n of nodes) {
    if (n.kind === 'agent') push(cardsOf, groupKeyOf(n), n)
    if (n.kind === 'group' && n.group) push(collapsedOf, n.group.key, n)
    push(byProject, n.projectKey ?? '', n)
    if (n.parentCard) push(children, n.parentCard, n)
  }

  // 216 (PM, 26 Sep: saved GROUPS never re-stack at rest): an ARRIVAL is placed in FREE space and never grows the box settle
  // stacks, so it can never push a saved group or project. A stray (a card that changed group) is placed as release219
  // placed it. Both are found first, so the obstacles (every other container and card, on the saved slots) are measured
  // without them.
  const homeRect = (g: typeof groups[number]) => ({ left: (g.x ?? 0) + 16, floor: g.y + 36 })
  // An arrival: an automatic card anchor this build created after the layout existed (`arrival: 1`; an explicit write that
  // stores where the card is drawn clears it). Anchors saved before 216 carry only `seq` and are drawn exactly as release219
  // drew them, so a saved layout never changes on install (REST).
  const seqOf = (n: HomeMapNode) => layout.positions[nodeLayoutKey(n)]?.seq ?? 0
  // Only into a SAVED group: a new group (or project) is itself the newcomer and makes way as a whole (stack orders by seq).
  const savedHeader = (key: string) => !!layout.positions[key] && !layout.positions[key].arrival
  // 331: a card in a group's slot sits in its cell (arrangeSaved): never an arrival, never a stray, never re-stacked.
  const arrival = (n: HomeMapNode) => n.kind === 'agent' && !n.slotted && layout.positions[nodeLayoutKey(n)]?.arrival === 1 && layout.positions[nodeLayoutKey(n)]?.manual === false && !legacy.has(groupKeyOf(n))
    && savedHeader(headerLayoutKey('group', groupKeyOf(n))) && savedHeader(headerLayoutKey('project', n.projectKey ?? ''))
  const strayOf = new Map<string, HomeMapNode[]>(), strays = new Set<HomeMapNode>()
  /** r4 (VERDICT-r3: a departure re-gridded Testing's arrivals, one into the hole above it): an arrival keeps the cell it was
   *  last DRAWN in (the geometry document, relative to its group's drawn header), while that cell is still free. Its anchor
   *  stays the far arrival anchor, so without this every membership change re-placed it from scratch. Not in a held group
   *  (216b: compression places those). */
  const keptMemo = new Map<HomeMapNode, { left: number; top: number } | undefined>()
  const keptAt = (n: HomeMapNode, g: typeof groups[number]): { left: number; top: number } | undefined => {
    if (keptMemo.has(n)) return keptMemo.get(n)
    const geo = layout.geometry, an = geo && arrival(n) ? geo.nodes[nodeLayoutKey(n)] : undefined, gh = an ? geo!.groups[headerLayoutKey('group', g.key)] : undefined
    const at = !gh || layout.sizes?.[`${headerLayoutKey('group', g.key)}:expanded`]?.pinned ? undefined : { left: an!.x + (g.x ?? 0) - gh.x + contentBox(n).left - n.x, top: an!.y + g.y - gh.y + box.get(n)!.top - n.y }
    keptMemo.set(n, at)
    return at
  }
  for (const g of groups) {
    if (g.kind !== 'group' || g.collapsed || g.slot) continue
    const { left, floor } = homeRect(g), cards = (cardsOf.get(g.key) ?? []).filter(n => n.projectKey === g.projectKey)
    // 313 r2: any card anchored as a newcomer (`arrival`, a regrouped card in a hand-placed project included) is placed here.
    const newcomer = (n: HomeMapNode) => arrival(n) || layout.positions[nodeLayoutKey(n)]?.arrival === 1 && layout.positions[nodeLayoutKey(n)]?.manual === false
    const mine = cards.filter(n => !manual(nodeLayoutKey(n)) && (newcomer(n) || !(n.x > left && box.get(n)!.top >= floor - CARD_TOLERANCE)))
      .toSorted((a, b) => Number(arrival(a)) - Number(arrival(b)) || Number(!keptAt(a, g)) - Number(!keptAt(b, g)) || (arrival(a) ? seqOf(a) - seqOf(b) : 0) || a.y - b.y || a.x - b.x)
    strayOf.set(g.key, mine); for (const n of mine) strays.add(n)
  }
  // An arrival with no free spot (`crowded`) joins its group's grid and the group is held at its saved box (216b, below).
  const crowdedSet = new Set<HomeMapNode>()
  /** 313 r2: arrivals that opened a new row under their group. They grow the group, so they are in the boxes settle stacks:
   *  the group below in the project and the projects below make way down (never sideways). */
  const growing = new Set<HomeMapNode>()
  const settledNodes = () => nodes.filter(n => !strays.has(n) || !arrival(n) || growing.has(n))
  const obstacleContainers = strays.size ? homeContainers({ ...model, nodes: settledNodes(), groups, regions }, layout.sizes, undefined, undefined, restingSlot) : []

  // 1. Cards inside each expanded group (331: a group with a slot has its cards in its cells already).
  for (const g of groups) {
    if (g.kind !== 'group' || g.collapsed || g.slot) continue
    const cards = (cardsOf.get(g.key) ?? []).filter(n => n.projectKey === g.projectKey)
    if (!cards.length) continue
    // A card left of or above its group's header (it changed group, or arrived relative to another anchor) joins its own
    // group instead of stretching the group across its neighbours. Tight by default (D1; PM ruling for Cards D, 25 Sep):
    // it takes the next slot of the group's last row when that row has room within the group's width, else it opens a
    // new row under everything, left-aligned, at the member gap the r4 pack uses (TREE.cardGap). It was the bottom of the
    // shortest column + 56 px, which drew every arrival a loose row of its own. Only the stray is placed: no card already
    // there moves.
    const { floor } = homeRect(g), mine = strayOf.get(g.key) ?? []
    if (mine.length) {
      const placed = cards.filter(n => !strays.has(n)).map(c => box.get(c)!)
      const groupKey = headerLayoutKey('group', g.key)
      // 313 r2: a group the human sized ("content to container", or a resize) keeps its box: a newcomer with no free cell
      // inside joins its grid and the group is HELD (216b compression). Any other group grows by one row for it.
      const sized = !!layout.sizes?.[`${groupKey}:expanded`]?.pinned
      const held = [...placed, ...(G.cards.get(groupKey) ?? []).map(r => ({ left: r.left + TREE.cardPad, top: r.top + TREE.cardPad, right: r.right - TREE.cardPad, bottom: r.bottom - TREE.cardPad }))]
      const restRoom = held.length ? { left: Math.min(...held.map(r => r.left)), top: Math.min(...held.map(r => r.top)), right: Math.max(...held.map(r => r.right)), bottom: Math.max(...held.map(r => r.bottom)) } : undefined
      for (const n of mine) {
        const b = contentBox(n), w = b.right - b.left, h = box.get(n)!.bottom - box.get(n)!.top
        // Free = clear of the group's own cards by the card gap. (What stands below the group makes way: settle's stack.)
        const clearOfOwn = (a: { left: number; top: number }) => !placed.some(r => hits(r, { left: a.left - TREE.cardGap + 1, top: a.top - TREE.cardGap + 1, right: a.left + w + TREE.cardGap - 1, bottom: a.top + h + TREE.cardGap - 1 }, 0))
        let at: { left: number; top: number }
        const kept = keptAt(n, g)
        if (kept && clearOfOwn(kept)) at = kept
        else if (!placed.length) at = { left: (g.x ?? 0) + 150 - w / 2, top: floor }
        else {
          // 313 r2 (founder 3–4 Oct: the Frontend row of 9, the Lanes card drawn at x 6406): a newcomer takes its group's NEXT
          // FREE SLOT — the first free cell of the group's grid in reading order (a hole a departure left, then the end of the
          // last row), else a new row under the group. Never a new column: the grid keeps the columns it has, so a group (and
          // its project) never widens for an arrival; it grows down by one row at most, and what is below makes way down
          // (settle's stack, the projects' grow-push). It was: the end of the last row, a new row only if the project needn't
          // lengthen, else a NEW COLUMN RIGHT of the group, on every row, which widened the rightmost project without bound.
          // The grid is the group's as it was laid out: its cards AND the slots its departed cards held (216c ghosts), so a
          // departure never narrows the grid or moves its columns. Ghost slots hold no card: they are the first free cells.
          const departed = (G.cards.get(groupKey) ?? []).map(r => ({ left: r.left + TREE.cardPad, top: r.top + TREE.cardPad, right: r.right - TREE.cardPad, bottom: r.bottom - TREE.cardPad }))
          const frame = [...placed, ...departed]
          const left0 = Math.min(...frame.map(r => r.left)), widest = Math.max(...frame.map(r => r.right))
          // The grid's column pitch is the one its cards already use (the narrowest step between two columns that still holds
          // this card), else the card + the member gap.
          const lefts = [...new Set(frame.map(r => Math.round(r.left)))].toSorted((a, c) => a - c)
          const steps = lefts.slice(1).map((l, i) => l - lefts[i]).filter(d => d >= w + TREE.cardGap - 1)
          const pitch = steps.length ? Math.min(...steps) : w + TREE.cardGap, cols = Math.max(1, Math.floor((widest - left0 - w + 1e-6) / pitch) + 1)
          // Rows as drawn: tops within half a card of each other are one row.
          const rows: number[] = []
          for (const top of frame.map(r => r.top).toSorted((a, c) => a - c)) if (!rows.length || top - rows.at(-1)! > h / 2) rows.push(top)
          // r4: a row the grid skips (a departed slot two rows down, the row between it and the cards now empty) is a row of
          // the grid too, at its row pitch: the next arrival takes it, not the departed slot under it (VERDICT-r3, Testing).
          const rowSteps = rows.slice(1).map((t, i) => t - rows[i]).filter(d => d >= h + TREE.cardGap - 1)
          const rowPitch = Math.min(h + TREE.cardGap, ...rowSteps)
          for (let i = 1; i < rows.length; i++) if (rows[i] - rows[i - 1] >= 2 * rowPitch - 1) rows.splice(i, 0, rows[i - 1] + rowPitch)
          const cells = rows.flatMap(top => Array.from({ length: cols }, (_, c) => ({ left: left0 + c * pitch, top })))
          const found = cells.find(clearOfOwn)
          const below = { left: left0, top: Math.max(...frame.map(r => r.bottom)) + TREE.cardGap }
          if (found) at = found
          // A stray (a card that changed group) is placed as release219 placed it: settle's stack makes room for it.
          else if (!arrival(n)) at = below
          else if (sized) { const last = placed.filter(r => r.top > rows.at(-1)! - h / 2); crowdedSet.add(n); at = { left: last.length ? Math.max(...last.map(r => r.right)) + TREE.cardGap : left0, top: rows.at(-1)! } }
          else at = below
        }
        n.x += at.left - b.left; box.set(n, restingSlot(n)); moved = true; shift(n, at.top - box.get(n)!.top)
        // r3: an arrival placed OUTSIDE the room its group held at rest (its saved members and departed slots) grows the group,
        // so it is in the boxes settle stacks — also when the group holds only newcomers (no saved member: the empty branch, and
        // every cell built on it). Left out, the drawn project was taller than the stacked one; separateContainers then pushed
        // the next project down, the grow-push stored it, and two projects pushed each other down without end
        // (project-position.313 seed 10 on 269: Beta to y 2.8 M).
        const s = box.get(n)!
        if (arrival(n) && !crowdedSet.has(n) && !(restRoom && s.left >= restRoom.left - 1 && s.right <= restRoom.right + 1 && s.top >= restRoom.top - 1 && s.bottom <= restRoom.bottom + 1)) growing.add(n)
        // A crowded arrival's spot is only provisional (compression places it): it is not room the next candidate builds on.
        if (!crowdedSet.has(n)) placed.push(box.get(n)!)
      }
    }
    // The header is the group's top-left: no card, not even a dropped one, starts left of it (141).
    for (const n of cards) { const dx = (g.x ?? 0) - 20 - box.get(n)!.left; if (dx > 0) { n.x += dx; const b = box.get(n)!; box.set(n, { ...b, left: b.left + dx, right: b.right + dx }); moved = true } }
    // 216c: cards that departed from this group stay as ghosts, so no saved card is pulled up into their room.
    const ghostCards: Unit[] = (G.cards.get(headerLayoutKey('group', g.key)) ?? []).map((r, i) => ({ key: `ghost:${g.key}:${i}`, box: r, manual: true, ghost: true }))
    const moves = stack([...ghostCards, ...cards.map(n => ({ key: n.id, box: box.get(n)!, manual: manual(nodeLayoutKey(n)), seq: layout.positions[nodeLayoutKey(n)]?.seq }))], floor, CARD_GAP, true, CARD_TOLERANCE)
    if (moves.size) for (const n of cards) { const dy = moves.get(n.id); if (dy) shift(n, dy) }
    // 216b: an arrival with no free space → the group is HELD at its box as settled without its crowded arrivals (its saved
    // box, grown only by arrivals that took free space), when `homeCompress` can fit every member's slot inside it
    // (important and working cards stay full size). Otherwise (a leads row, an all-working group) step 3: the second pass
    // runs this group exactly as release219 did. Measured after the card stack, on the members as they are drawn at rest.
    const crowdedHere = cards.filter(n => crowdedSet.has(n))
    if (crowdedHere.length) {
      const rest = homeContainers({ ...model, nodes: cards.filter(n => !crowdedSet.has(n)), groups: [g], regions: [] }, layout.sizes, undefined, undefined, restingSlot).find(c => c.key === headerLayoutKey('group', g.key))
      // …and the held box must stay clear of every other container (by the group gap), or it is step 3.
      const clear = rest && !obstacleContainers.some(c => c.key !== rest.key && !(c.kind === 'project' && c.projectKey === g.projectKey) && hits(c, { left: rest.left - TREE.groupGap, top: rest.top - TREE.groupGap, right: rest.right + TREE.groupGap, bottom: rest.bottom + TREE.groupGap }, 0))
      if (rest && clear && fitsInside(cards, rest)) { g.holdSize = { width: rest.right - rest.left, height: rest.bottom - rest.top }; for (const n of crowdedHere) n.heldArrival = true }
      else stepThree.add(g.key)
    }
  }

  // 2. Groups and top-level run containers inside each project.
  const ids = new Set(nodes.map(n => n.id))
  const subtree = (card: HomeMapNode): HomeMapNode[] => {
    const out = [card], runIds = new Set([card.run?.runId])
    for (let i = 0; i < out.length; i++) for (const c of children.get(out[i].id) ?? []) { out.push(c); if (c.kind === 'run') runIds.add(c.run?.runId) }
    return [...out, ...nodes.filter(n => n.kind === 'node' && runIds.has(n.run?.runId) && !out.includes(n))]
  }
  // Founder 19 Sep: containers separate on the DRAWN boxes — a group resized smaller than its cards is drawn compressed
  // (homeCompress), so settling around its uncompressed cards pushed neighbours out of space that looks empty.
  // 245-r2: an old card's unpainted detail reserve is not a collision. Keep the saved horizontal slot (a rename must
  // not move neighbours), but collide on its painted bottom. Natural extents below still retain the reserve for pulls.
  // Otherwise a Reset's legal 12px gap can be rejected by 32px of invisible reserve and pushed another 32px down.
  // 216: the boxes settle stacks never include a stray (above): a newcomer can grow its group's DRAWN box, never push.
  const collisionSlot = (n: HomeMapNode): Rect => paintedCollisions ? { ...restingSlot(n), bottom: contentBox(n).bottom } : restingSlot(n)
  const drawnBoxes = () => homeContainers(homeCompress({ ...model, nodes: settledNodes(), groups, regions }, layout).model, layout.sizes, undefined, undefined, collisionSlot)
  let drawn = drawnBoxes()
  // Gaps collapse on the NATURAL size, though: shrinking a group must not pull its neighbours into the space it freed
  // (L2c — the map never moves more than the change). Compression anchors top-left, so natural = drawn top-left + natural size.
  let naturalSize = new Map(homeContainers({ ...model, nodes: settledNodes(), groups, regions }, layout.sizes, undefined, undefined, restingSlot).map(c => [c.key, { w: c.right - c.left, h: c.bottom - c.top }]))
  const natural = (key: string, b: Rect): Rect => { const n = naturalSize.get(key); return n ? { ...b, right: b.left + Math.max(n.w, b.right - b.left), bottom: b.top + Math.max(n.h, b.bottom - b.top) } : b }
  // 216: band collapse only ever PULLS, so it measures what is drawn, arrivals placed in free space included: a saved
  // container is never pulled into the room an arrival took. (Stacking, which pushes, measures without them: `naturalSize`.)
  const allSize = () => new Map(homeContainers({ ...model, nodes, groups, regions }, layout.sizes, undefined, undefined, restingSlot).map(c => [c.key, { w: c.right - c.left, h: c.bottom - c.top }]))
  let bandSize = allSize()
  const band = (key: string, b: Rect): Rect => { const n = bandSize.get(key); return n ? { ...b, right: b.left + Math.max(n.w, b.right - b.left), bottom: b.top + Math.max(n.h, b.bottom - b.top) } : b }
  const containerBox = new Map(drawn.map(c => [c.key, c as Rect]))
  // r4: the groups a newcomer grew in place (step 1's `growing`): they keep their top in the project's stack.
  const grown = new Set([...growing].map(n => headerLayoutKey('group', groupKeyOf(n))))
  let inner = false
  for (const p of groups.filter(g => g.kind === 'project')) {
    const units: Array<Unit & { apply: (dy: number) => void; applyX: (dx: number) => void }> = []
    for (const g of groups) if (g.kind === 'group' && g.projectKey === p.key) {
      const key = headerLayoutKey('group', g.key), rect = containerBox.get(key)
      // A group holding a card the user just placed keeps its place, so the card stays under the pointer.
      const placedInside = (cardsOf.get(g.key) ?? []).some(n => n.projectKey === g.projectKey && layout.positions[nodeLayoutKey(n)]?.manual === true)
      // 319: a group whose members folded keeps their room in the project's stack (its drawn box ends sooner).
      const held = G.foldedRoom.get(key), room = rect && held ? { left: Math.min(rect.left, held.left), top: Math.min(rect.top, held.top), right: Math.max(rect.right, held.right), bottom: Math.max(rect.bottom, held.bottom) } : rect
      if (rect && room) units.push({ key, box: room, natural: naturalSize.get(key), manual: manual(key), seq: layout.positions[key]?.seq, firm: placedInside || !!layout.sizes?.[`${key}:expanded`]?.pinned, applyX: dx => { g.x = (g.x ?? 0) + dx; for (const n of [...(cardsOf.get(g.key) ?? []), ...(collapsedOf.get(g.key) ?? [])]) if (n.projectKey === g.projectKey) { n.x += dx; const b = box.get(n)!; box.set(n, { ...b, left: b.left + dx, right: b.right + dx }) } }, apply: dy => { g.y += dy; moved = true; for (const n of [...(cardsOf.get(g.key) ?? []), ...(collapsedOf.get(g.key) ?? [])]) if (n.projectKey === g.projectKey) shift(n, dy) } })
    }
    for (const card of byProject.get(p.key) ?? []) if (card.kind === 'run' && !(card.parentCard && ids.has(card.parentCard))) {
      const key = nodeLayoutKey(card), rect = containerBox.get(key) ?? box.get(card)!
      units.push({ key, box: rect, manual: manual(key), seq: layout.positions[key]?.seq, firm: !!layout.sizes?.[`${key}:expanded`]?.pinned, applyX: dx => { const members = subtree(card), memberIds = new Set(members.map(n => n.id)); for (const n of members) { n.x += dx; const b = box.get(n)!; box.set(n, { ...b, left: b.left + dx, right: b.right + dx }) } for (const r of regions) if (memberIds.has(r.key)) { r.left += dx; r.right += dx } }, apply: dy => { const members = subtree(card), memberIds = new Set(members.map(n => n.id)); for (const n of members) shift(n, dy); for (const r of regions) if (memberIds.has(r.key)) { r.top += dy; r.bottom += dy } } })
    }
    if (compact(p.key)) {
      // On the slot boxes themselves (never a folded member's last drawn box: a card that changed group was last drawn in
      // the group it left, and that "room" reached over it).
      const own = units.map(u => ({ ...u, box: containerBox.get(u.key) ?? u.box, natural: undefined }))
      const moves = stack(own, undefined, CONTAINER_GAP, false, CONTAINER_TOUCH)
      for (const unit of units) { const dy = moves.get(unit.key); if (dy) { unit.apply(dy); inner = true } }
      continue
    }
    // The header is the project's top-left: nothing starts left of its content edge, not even a dropped group (141).
    // Loose on the left (the header must stay the box's top-left, within 60), strict on the top (never over a header).
    const edge = (p.x ?? 0) - 20
    const leadsKeys = new Set(groups.filter(g => g.kind === 'group' && g.projectKey === p.key && g.leadership).map(g => headerLayoutKey('group', g.key)))
    for (const unit of units) {
      const dx = edge - unit.box.left
      if (dx <= 0) continue
      unit.applyX(dx); moved = true; inner = true
      unit.box = { ...unit.box, left: unit.box.left + dx, right: unit.box.right + dx }
    }
    // 216 (PM ruling 02:40): a NEW group in a saved project is a newcomer. Step 1: free space inside the project, right of
    // the last group column (the project grows right) else below every group, clear of the project's other containers by
    // the group gap and of every other project by its padding + the root gap. Otherwise release219's stacking places it.
    // 216 (PM ruling 02:40): a NEW group in a saved project is a newcomer. It stays out of the stack and the band collapse
    // (it can never push or pull a saved group) and is placed AFTER them, against the saved groups as drawn (below).
    const groupKeyOfUnit = (u: typeof units[number]) => u.key.startsWith('header:["group"') ? JSON.parse(u.key.slice('header:'.length))[1] as string : ''
    // 331 r2: a group drawn in its project's reserved cell is placed (room the project kept for it), never a newcomer.
    const fresh = savedHeader(headerLayoutKey('project', p.key)) ? units.filter(u => groupKeyOfUnit(u) && layout.positions[u.key]?.arrival === 1 && !placedGroups.has(u.key) && !borrowed.has(u.key) && !legacy.has(groupKeyOfUnit(u))) : []
    const settledUnits = units.filter(u => !fresh.includes(u))
    // 216c: what departed from this project (cards, groups) stays as ghost extents in its stack and band collapse.
    const ghostUnits: Unit[] = (G.groups.get(p.key) ?? []).map((r, i) => ({ key: `ghost:${p.key}:${i}`, box: r, manual: true, ghost: true }))
    const moves = stack([...ghostUnits, ...settledUnits], p.y + 8, CONTAINER_GAP, true, CONTAINER_TOUCH, MAX_GAP, true, leadsKeys, grown)
    for (const unit of settledUnits) { const dy = moves.get(unit.key); if (dy) { unit.apply(dy); unit.box = { ...unit.box, top: unit.box.top + dy, bottom: unit.box.bottom + dy }; inner = true } }
    // GAPS 23: empty bands between the project's groups / runs collapse to the tree's group gap — rows up to the
    // header, columns toward the leftmost unit (the authored inset is kept). A leads band counts as full-width (141:
    // nothing is pulled up beside it).
    // 313 r2: a group's COLUMN band also spans the slots its departed cards held (216c card ghosts): its grid's next arrivals
    // refill them, so a neighbour pulled sideways into that room would be pushed back out (and its project widened) when they
    // do. r3: x only — rows keep 319's fold rule (a y band over folded cards' slots moved sibling groups at the fold,
    // fold-hold.319 home131).
    const cardGhosts = (u: typeof units[number]) => { const gs = G.cards.get(u.key) ?? []; return gs.length ? { left: Math.min(...gs.map(r => r.left)), top: Math.min(...gs.map(r => r.top)), right: Math.max(...gs.map(r => r.right)), bottom: Math.max(...gs.map(r => r.bottom)) } : undefined }
    const bandBoxX = (u: typeof units[number]) => { const b = band(u.key, u.box), g = cardGhosts(u); return g ? { left: Math.min(b.left, g.left), top: Math.min(b.top, g.top), right: Math.max(b.right, g.right), bottom: Math.max(b.bottom, g.bottom) } : b }
    for (const [key, dy] of collapseBands([...settledUnits.map(u => ({ key: u.key, ...rect(band(u.key, u.box)), fixed: u.manual })), ...ghostUnits.map(g => ({ key: g.key, ...rect(g.box), fixed: true, ghost: true }))], 'y', TREE.groupGap, p.y + 8, PROJECT_HEAD_GAP)) { const u = units.find(v => v.key === key)!; u.apply(dy); u.box = { ...u.box, top: u.box.top + dy, bottom: u.box.bottom + dy }; inner = true }
    for (const [key, dx] of collapseBands([...settledUnits.map(u => ({ key: u.key, ...rect(bandBoxX(u)), fixed: u.manual })), ...ghostUnits.map(g => ({ key: g.key, ...rect(g.box), fixed: true, ghost: true }))], 'x', TREE.groupGap)) { const u = units.find(v => v.key === key)!; u.applyX(dx); u.box = { ...u.box, left: u.box.left + dx, right: u.box.right + dx }; inner = true; moved = true }
    // 216 · step 1 for a new group: free space inside the project, right of the last group column (the project grows right)
    // else below every group, clear of the project's other containers by the group gap and of every other project by its
    // padding + the root gap. Measured on the saved groups' natural extents after they settled. No free space: step 3 (the
    // second pass stacks it exactly as release219 did).
    if (fresh.length) {
      const others = [...settledUnits], projects = [...containerBox.entries()].filter(([k]) => k.startsWith('header:["project"') && k !== headerLayoutKey('project', p.key)).map(([, r]) => r)
      for (const u of fresh) {
        if (!others.length) { stepThree.add(groupKeyOfUnit(u)); continue }
        const w = u.box.right - u.box.left, h = u.box.bottom - u.box.top, gap = TREE.groupGap, far = TREE.padding + ROOT_GAP
        // 313 r2: what departed holds its room here too (a group's departed cards, a departed group): its newcomers refill it.
        // …and a run container nested under a card (not a unit of this stack) holds its room as it stands now.
        const nested = homeContainers({ ...model, nodes: settledNodes(), groups, regions }, layout.sizes, undefined, undefined, restingSlot).filter(c => c.kind === 'run' && c.projectKey === p.key && !units.some(v => v.key === c.key))
        const nat = [...others.map(o => { const b = natural(o.key, o.box), g = cardGhosts(o); return g ? { left: Math.min(b.left, g.left), top: Math.min(b.top, g.top), right: Math.max(b.right, g.right), bottom: Math.max(b.bottom, g.bottom) } : b }), ...ghostUnits.map(g => g.box), ...nested]
        // 313 r2: right of the last group column only while that stays inside the project's width (a project never widens for
        // a newcomer); otherwise below every group: the project grows down by the group, and what is below makes way down.
        // The project's width as it stands without its newcomers: its settled groups, or the box it was last drawn at.
        const maxRight = Math.max(...nat.map(o => o.right), p.floorSize ? (p.x ?? 0) + p.floorSize.width - TREE.padding : -Infinity)
        // Under = below what stands in ITS column (the first column), as the stack would pull it, not below the project's
        // tallest column elsewhere (a later render's pull lifted it, and a drop then landed 324 px off: captured-138).
        const left0 = Math.min(...nat.map(o => o.left)), column = nat.filter(o => o.left < left0 + w && left0 < o.right)
        const right = { left: Math.max(...nat.map(o => o.right)) + gap, top: Math.min(...nat.map(o => o.top)) }, under = { left: left0, top: Math.max(...column.map(o => o.bottom)) + gap }
        const clear = (c: { left: number; top: number }) => { const r = { left: c.left, top: c.top, right: c.left + w, bottom: c.top + h }
          return !nat.some(o => hits(o, { left: r.left - gap, top: r.top - gap, right: r.right + gap, bottom: r.bottom + gap }, 0)) && !projects.some(q => hits(q, { left: r.left - far, top: r.top - far, right: r.right + far, bottom: r.bottom + far }, 0)) }
        const at = right.left + w <= maxRight && clear(right) ? right : under
        u.applyX(at.left - u.box.left); u.apply(at.top - u.box.top)
        u.box = { left: at.left, top: at.top, right: at.left + w, bottom: at.top + h }; others.push(u); inner = true; moved = true
      }
    }
  }

  // 3. Projects never overlap each other (overlaps only; the root keeps its authored gaps).
  if (inner) { drawn = drawnBoxes(); naturalSize = new Map(homeContainers({ ...model, nodes: settledNodes(), groups, regions }, layout.sizes, undefined, undefined, restingSlot).map(c => [c.key, { w: c.right - c.left, h: c.bottom - c.top }])) ; bandSize = allSize() }
  // Founder 19 Sep, "a project gets moved by moving another project": a project is never relocated by an overlap that
  // exists ONLY because the human placed something inside it. `core` is the project as it would be drawn without the
  // containers the human placed (same padding); a project whose CORE clears the neighbour it now touches is `held`, so
  // the stack keeps its place and the neighbour makes way instead. With no hand-placed container core === box and this
  // is inert, so a map nobody has arranged by hand settles exactly as before.
  const core = new Map<string, Rect>()
  for (const p of drawn) if (p.kind === 'project') {
    const kids = drawn.filter(c => c.kind !== 'project' && c.projectKey === p.projectKey)
    const free = kids.filter(c => layout.positions[c.key]?.manual !== true && layout.positions[c.key]?.pushed !== true)
    if (!kids.length || free.length === kids.length) continue
    const pad = (edge: 'right' | 'bottom') => p[edge] - Math.max(...kids.map(c => c[edge]))
    core.set(p.projectKey, free.length
      ? { left: p.left, top: p.top, right: Math.max(...free.map(c => c.right)) + pad('right'), bottom: Math.max(...free.map(c => c.bottom)) + pad('bottom') }
      : { left: p.left, top: p.top, right: p.left, bottom: p.top })
  }
  const projectBoxes = drawn.filter(c => c.kind === 'project')
  const held = new Set(projectBoxes.filter(p => core.has(p.projectKey)
    && projectBoxes.some(o => o !== p && hits(p, o, CONTAINER_TOUCH) && !hits(core.get(p.projectKey)!, o, CONTAINER_TOUCH))).map(p => p.projectKey))
  const roots = drawn.filter(c => c.kind === 'project').map(c => ({ key: c.projectKey, box: c as Rect, manual: manual(c.key), seq: layout.positions[c.key]?.seq, firm: !!layout.sizes?.[c.sizeKey]?.pinned, held: held.has(c.projectKey) || compact(c.projectKey) }))
  // Founder ruling Q2=B (21 Sep): "siblings make way" is a rule about NOT RE-FLOWING THE MAP, not about direction. It
  // was written for siblings stacked in a column; a neighbour standing BESIDE a project that grew has no reason to
  // travel the height of the map to clear it. Shoving BirdBite 3583 px down to avoid a 105 px slide IS the re-flow the
  // rule exists to prevent, so a neighbour beside a `held` project makes way SIDEWAYS when that is the shorter move —
  // and anything it then touches does the same, left to right. `held` is empty on a map nobody has arranged by hand,
  // so this is inert there and every other case still stacks downward.
  const slides = new Map<string, number>()
  const drops = new Map<string, number>()
  const drawnBefore = new Map((layout.geometry?.containers ?? []).filter(c => c.kind === 'project').map(c => [c.projectKey, c]))
  // r8 (PM ruling on VERDICT-266c-r7 F1): GROWTH only. Both projects stand where they were last drawn (same top-left: a refit, an
  // arrival or a rename grows a project downward from its header); a project the human dragged has moved, and that overlap makes
  // way as Q2=B rules (seed 163: a project dragged onto `id047` pushed it 310 px down; the dragged one now makes way again).
  const unmoved = (now: Rect, was: Rect) => Math.abs(now.left - was.left) < .5 && Math.abs(now.top - was.top) < .5
  const grewDownInto = (upper: string, lower: string, upperNow: Rect, lowerNow: Rect) => { const a = drawnBefore.get(upper), b = drawnBefore.get(lower); return !!a && !!b && a.bottom <= b.top + CONTAINER_TOUCH && a.left < b.right && b.left < a.right && unmoved(upperNow, a) && unmoved(lowerNow, b) }
  const slid = (r: { key: string; box: Rect }): Rect => { const dx = slides.get(r.key) ?? 0; return dx ? { ...r.box, left: r.box.left + dx, right: r.box.right + dx } : r.box }
  for (let pass = 0; pass < roots.length && held.size; pass++) {
    let again = false
    for (const p of roots.toSorted((a, b) => slid(a).left - slid(b).left)) {
      if (!held.has(p.key) && !slides.has(p.key)) continue
      const pb = slid(p)
      for (const n of roots) {
        if (n === p) continue
        const nb = slid(n)
        // Beside, not below: `stack` already owns the neighbour that sits under the grown project.
        if (nb.left <= pb.left || !hits(pb, nb, CONTAINER_TOUCH)) continue
        const right = pb.right + ROOT_GAP - nb.left
        if (right <= 0 || right >= pb.bottom + ROOT_GAP - nb.top) continue
        // 266c r7 (VERDICT-266c-r6 F1, seed 236): a hand-placed project that was drawn clear ABOVE the held one (the stored
        // geometry) and now reaches into it is not beside it: it grew down into it (a refit, F2(a)). It keeps its x (r4, PM
        // ruling on VERDICT-266c-r3 F2) and the held one below moves down by the overlap plus the root gap (it slid 130 px
        // right). Any other overlap (a drag, one that was there before) still makes way sideways as above.
        if (grewDownInto(n.key, p.key, nb, pb) && layout.positions[headerLayoutKey('project', n.key)]?.manual === true) { drops.set(p.key, Math.max(drops.get(p.key) ?? 0, nb.bottom + ROOT_GAP - pb.top)); continue }
        // 313 (founder map rule, 266c: hand-placed projects never move sideways): a hand-placed neighbour is not slid; `stack`
        // below pushes it down by the overlap instead. Only automatic projects make way sideways (Q2=B).
        if (handPlacedProject(layout, headerLayoutKey('project', n.key)) || compact(n.key)) continue
        slides.set(n.key, (slides.get(n.key) ?? 0) + right); again = true
      }
    }
    if (!again) break
  }
  for (const r of roots) r.box = slid(r)
  const rootBase = new Map(roots.map(r => [r.key, r.box]))
  for (const r of roots) { const dy = drops.get(r.key); if (dy) r.box = { ...r.box, top: r.box.top + dy, bottom: r.box.bottom + dy } }
  const rootMoves = stack(roots, undefined, ROOT_GAP, false, CONTAINER_TOUCH)
  // GAPS 23: empty bands between project rows collapse to the tree's root gap. Rows only: a project never slides
  // sideways because a neighbour shrank (L2c — the map must not move on its own more than the change itself).
  for (const [k, dy] of rootMoves) { const r = roots.find(v => v.key === k)!; r.box = { ...r.box, top: r.box.top + dy, bottom: r.box.bottom + dy } }
  for (const [k, dy] of drops) rootMoves.set(k, (rootMoves.get(k) ?? 0) + dy)
  // 216c/216d (PM rulings 26 Sep 04:25, 08:50): a later pass never LIFTS a saved project above where it rests. Stacking only
  // resolves overlaps, so a project whose upper neighbour make-way pushed past it would stay at its raw anchor, above its
  // rest spot (founder layout: −976). Only such a project keeps its rest order: it stays below the saved projects that stood
  // above it at rest (overlapping horizontally), by at most the root gap. Any other project may be PASSED by a make-way-moved
  // neighbour (as release219 lets it) and is never pushed down after it.
  if (restOrder) {
    const byRest = roots.filter(r => restOrder.has(r.key) && !compact(r.key) && savedHeader(headerLayoutKey('project', r.key))).toSorted((a, b) => restOrder.get(a.key)!.top - restOrder.get(b.key)!.top)
    for (const b of byRest) {
      const rb = restOrder.get(b.key)!
      if (b.box.top >= rb.top - 0.5) continue
      let top = b.box.top
      for (const a of byRest) { const ra = restOrder.get(a.key)!; if (a !== b && ra.left < rb.right && rb.left < ra.right && ra.bottom <= rb.top) top = Math.max(top, a.box.bottom + Math.min(ROOT_GAP, rb.top - ra.bottom)) }
      // …and clear of whatever now stands where it lands (a project that passed it keeps its place; the lifted one goes on).
      for (let guard = 0, again = true; again && guard <= roots.length; guard++) {
        again = false
        const at = { ...b.box, top, bottom: b.box.bottom + top - b.box.top }
        for (const c of roots) if (c !== b && c.box.left < at.right && at.left < c.box.right && c.box.top < at.bottom + ROOT_GAP && at.top < c.box.bottom + ROOT_GAP && c.box.bottom + ROOT_GAP > top) { top = c.box.bottom + ROOT_GAP; again = true }
      }
      if (top > b.box.top) { rootMoves.set(b.key, (rootMoves.get(b.key) ?? 0) + top - b.box.top); b.box = { ...b.box, top, bottom: b.box.bottom + top - b.box.top } }
    }
  }
  // 216c (PM rulings 26 Sep, RULING.md): a DEPARTURE never pulls a saved project up. What left (a project, or cards and groups
  // of a project still here) keeps its saved extent in the collapse as a GHOST, from its saved anchors: a departed project
  // is a fixed band of its own, a project still here spans its departed members too. Ghosts only ever stop a pull; they
  // are never drawn, stacked or pushed.
  const ghosts = G
  const rootBand = (r: typeof roots[number]) => { const b = band(headerLayoutKey('project', r.key), r.box), g = ghosts.present.get(r.key); return g ? { left: Math.min(b.left, g.left), top: Math.min(b.top, g.top), right: Math.max(b.right, g.right), bottom: Math.max(b.bottom, g.bottom) } : b }
  for (const [k, dy] of collapseBands([...roots.map(r => ({ key: r.key, ...rect(rootBand(r)), fixed: r.manual || compact(r.key) })), ...[...ghosts.departed].map(([k, g]) => ({ key: `ghost:${k}`, ...rect(g), fixed: true }))], 'y', TREE.rootGap)) if (!k.startsWith('ghost:')) rootMoves.set(k, (rootMoves.get(k) ?? 0) + dy)
  const rootRest = new Map(roots.map(r => { const b = rootBase.get(r.key)!, dy = rootMoves.get(r.key) ?? 0; return [r.key, { ...b, top: b.top + dy, bottom: b.bottom + dy }] }))
  for (const projectKey of new Set([...rootMoves.keys(), ...slides.keys()])) {
    const dy = rootMoves.get(projectKey) ?? 0, dx = slides.get(projectKey) ?? 0
    for (const g of groups) if (g.kind === 'project' ? g.key === projectKey : g.projectKey === projectKey) { g.y += dy; g.x = (g.x ?? 0) + dx }
    const mine = byProject.get(projectKey) ?? [], memberIds = new Set(mine.map(n => n.id))
    for (const n of mine) { if (dy) shift(n, dy); if (dx) { n.x += dx; const b = box.get(n)!; box.set(n, { ...b, left: b.left + dx, right: b.right + dx }); moved = true } }
    for (const r of regions) if (memberIds.has(r.key)) { r.top += dy; r.bottom += dy; r.left += dx; r.right += dx }
  }
  if (!moved) return { model, stepThree, rootMoves, rootRest }
  // Collapsed group nodes draw from their header object: keep it the moved copy.
  const headers = new Map(groups.filter(g => g.kind === 'group').map(g => [g.key, g]))
  for (const n of nodes) if (n.kind === 'group' && n.group) n.group = headers.get(n.group.key) ?? n.group
  return { model: { ...model, nodes, groups, regions, height: Math.max(model.height, ...nodes.map(n => box.get(n)!.bottom + 16)) }, stepThree, rootMoves, rootRest }
}

type Ghosts = { cards: Map<string, Rect[]>; groups: Map<string, Rect[]>; departed: Map<string, Rect>; present: Map<string, Rect>; foldedRoom: Map<string, Rect> }
/** 216c: the extents of what DEPARTED, in settle's starting frame (raw anchors). From the geometry document when there is one:
 *  a departed card as it was last drawn, a departed group or project as its last drawn box (and its carried `ghosts`), each
 *  moved by its container's offset between drawn and saved. Without a document, from the saved anchors (groups and projects
 *  only: a card's saved anchor is not where it was drawn). `cards`: per present group; `groups`: per present project;
 *  `departed`: whole projects; `present`: per present project, the union of its departed groups; `foldedRoom`: per present
 *  group, the union of its folded cards' last drawn boxes (319: the room the group keeps in its project's stack). */
function ghostsOf(layout: HomeLayout, nodes: HomeMapNode[], groups: HomeMapModel['groups'], folded?: ReadonlySet<string>): Ghosts {
  const out: Ghosts = { cards: new Map(), groups: new Map(), departed: new Map(), present: new Map(), foldedRoom: new Map() }
  // 319 (founder 4 Oct, option B: "nothing moves when agents leave"; replaces 266 A3's reflow): a folded card holds no room
  // inside its own group, so the group just ends sooner, but its last drawn box stays a ghost in its PROJECT's stack and band
  // collapse, so no sibling group is pulled up into the room it left. A group whose every member folded keeps its box the
  // same way (it is not `here`). Measured on the fixtures: with A3, a folded tail pulled forty's Docs/Frontend/Testing up 432 px.
  const foldedCards = new Set([...(folded ?? [])].filter(k => k.startsWith('node:')))
  const here = new Set([...nodes.map(nodeLayoutKey), ...groups.map(g => headerLayoutKey(g.kind, g.key)), ...foldedCards])
  const header = new Map(groups.map(g => [headerLayoutKey(g.kind, g.key), g])), doc = layout.geometry
  const push = (m: Map<string, Rect[]>, k: string, r: Rect) => { const l = m.get(k); if (l) l.push(r); else m.set(k, [r]) }
  const union = (m: Map<string, Rect>, k: string, r: Rect) => { const o = m.get(k); m.set(k, o ? { left: Math.min(o.left, r.left), top: Math.min(o.top, r.top), right: Math.max(o.right, r.right), bottom: Math.max(o.bottom, r.bottom) } : r) }
  const move = (r: Rect, dx: number, dy: number): Rect => ({ left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy })
  const drawnHeader = (k: string) => doc?.groups[k] ?? doc?.ghosts?.headers[k]
  const offset = (k: string, raw?: { x?: number; y: number }) => { const d = drawnHeader(k); return d && raw ? [(raw.x ?? 0) - d.x, raw.y - d.y] : [0, 0] }
  const projectOf = (k: string) => JSON.parse(k.slice('header:'.length))[1] as string
  if (doc) {
    const drawnNodes = { ...doc.ghosts?.nodes, ...doc.nodes }
    for (const [key, a] of Object.entries(drawnNodes)) {
      const e = layout.positions[key], g = e?.parents[1], fold = foldedCards.has(key)
      if ((here.has(key) && !fold) || !g || !header.has(g)) continue
      const [dx, dy] = offset(g, header.get(g)), w = a.width || 224
      const r = move({ left: a.x - w / 2 - TREE.cardPad, top: a.y - 44 - TREE.cardPad, right: a.x + w / 2 + TREE.cardPad, bottom: a.y + 44 + (a.detailHeight ?? 0) + TREE.cardPad }, dx, dy)
      // 319 r2: a folded card also holds its own slot inside its group (as a departure's does, 216c), so the group's other
      // cards never reflow up into a folded HEAD: the group keeps its extent and `foldedRoom` keeps it in the project stack.
      push(out.cards, g, r)
      if (fold) union(out.foldedRoom, g, r)
    }
    const boxes = { ...doc.ghosts?.containers, ...Object.fromEntries(doc.containers.filter(c => c.kind !== 'run').map(c => [c.key, c])) }
    for (const [key, c] of Object.entries(boxes)) {
      if (here.has(key)) continue
      const p = headerLayoutKey('project', c.projectKey), r = { left: c.left, top: c.top, right: c.right, bottom: c.bottom }
      if (c.kind === 'group' && header.has(p)) { const [dx, dy] = offset(p, header.get(p)), m = move(r, dx, dy); push(out.groups, c.projectKey, m); union(out.present, c.projectKey, m) }
      else if (c.kind === 'project') { const e = layout.positions[key], [dx, dy] = offset(key, e); union(out.departed, projectOf(key), move(r, dx, dy)) }
    }
    return out
  }
  for (const [key, e] of Object.entries(layout.positions)) {
    if (here.has(key) || !key.startsWith('header:')) continue
    const project = key.startsWith('header:["project"') ? projectOf(key) : e.parents[0]?.startsWith('header:["project"') ? projectOf(e.parents[0]) : undefined
    if (project === undefined) continue
    const r = key.startsWith('header:["project"') ? { left: e.x, top: e.y - 26, right: e.x + 296, bottom: e.y + 60 } : { left: e.x + 16, top: e.y - 8, right: e.x + 16 + 296, bottom: e.y + 36 }
    if (header.has(headerLayoutKey('project', project))) { push(out.groups, project, r); union(out.present, project, r) } else union(out.departed, project, r)
  }
  return out
}
