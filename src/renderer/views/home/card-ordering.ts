/**
 * GUIDELINES §11.3d — the saved layout stores an ORDERING, and every zoom stop derives its own arrangement from it.
 *
 * Founder, 21 Sep (`DESIGN-card-sizing.md`, "per-stop layout, no cross-stop reservation"): ONE world layout served
 * every zoom, so a lead's slot had to be big enough for its MID card (463×187) even at Near, where the card is 258×104.
 * The leftover is visible emptiness — the arranged fleet grew 1408 → 2598 world tall and BirdBite's void went 22 % →
 * 31 %, past his own 25 % rule. "Tight by default" and "a lead is big at Mid" cannot both hold in a single layout.
 *
 * So the saved layout stores **who is in which group, in what order among its siblings, and any manual placement as a
 * CELL** — not one set of world rectangles that every stop must live with. Each stop then packs its own cells at its
 * own class sizes (`card-class.ts`), and **its group and project boxes hug what it is actually drawing**. That is the
 * half that was missing: members already repacked per stop, but the box stayed at its Near size, which is precisely
 * what forced the reservation. No stop reserves room for a form it is not drawing, so `LEAD_SLOT` disappears.
 *
 * NEAR IS THE REFERENCE, not a derived stop. The ordering is read OUT of the saved Near anchors, so at Near every card
 * keeps the exact rect it has today (asserted rect-by-rect in `stop-layout.test.ts` — the founder's arrangement must
 * not move under him). What the ordering drives is the PACKED stops, where the sizes differ and the old layout had to
 * choose whose size to reserve. Group and project boxes do tighten at Near, because the reservation they were padded
 * with is gone; that is the void this change is here to remove, and it is asserted as shrink-or-equal, never growth.
 *
 * Stability within a stop is unchanged (§11.3b): selection, hover, polls and arrivals never move a rect. Only crossing
 * a zoom stop re-packs, animated as today.
 */
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { headerLayoutKey } from '../home-layout'
import { contentBox } from '../home-traffic'

/** A member's place in the ordering: its group, its cell, and whether the human put it there. */
export interface CardCell {
  id: string
  /** Column among its siblings, 0-based, left to right. */
  col: number
  /** Row among its siblings, 0-based, top to bottom. */
  row: number
  /** The human dragged this card: the cell is a PIN and survives every stop (founder: "manual placement as a CELL,
   *  not world coordinates", so your arrangement rides the size changes instead of drifting when they happen). */
  manual?: boolean
}

export interface GroupOrdering {
  /** The group container's layout key. */
  key: string
  projectKey: string
  /** Reading order, row-major. */
  cells: CardCell[]
  /** Columns in the widest row — the grid every stop lays out. */
  cols: number
  rows: number
}

export interface Ordering {
  groups: GroupOrdering[]
  /** Node id → its cell, for callers that hold a node rather than a group. */
  cellOf: Map<string, CardCell>
}

export const groupKeyOf = (n: HomeMapNode) =>
  headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)

/**
 * The ordering a saved layout implies — the migration, run once on read: existing world anchors are converted to the
 * NEAREST cell ordering (founder: "existing saved anchors are read once and converted to the nearest cell ordering").
 *
 * Rows are found by clustering the members' card TOPS rather than by rounding to a fixed pitch, because a saved layout
 * is not on a uniform grid: a row is a run of cards whose tops sit within half the tallest card of each other, which is
 * how a person reads "these are side by side". Within a row, columns are left-to-right by the card's left edge. Ties
 * (two cards at the same left, which a drag can produce) break on id so the ordering is deterministic — the same layout
 * always migrates to the same cells, which is what makes the Near-identical test meaningful rather than lucky.
 */
export function cardOrdering(model: HomeMapModel, manual: (id: string) => boolean = () => false): Ordering {
  const byGroup = new Map<string, HomeMapNode[]>()
  for (const n of model.nodes) {
    if (n.kind !== 'agent' || n.agent?.pending) continue
    const key = groupKeyOf(n)
    const list = byGroup.get(key)
    if (list) list.push(n)
    else byGroup.set(key, [n])
  }
  const groups: GroupOrdering[] = []
  const cellOf = new Map<string, CardCell>()
  for (const [key, nodes] of byGroup) {
    const boxed = nodes.map((n) => ({ n, b: contentBox(n) }))
    // Row bands: sort by top, then start a new row when the next card's top clears the current row's by more than half
    // the tallest card in it. A tolerance tied to the cards themselves survives a layout whose rows are not aligned to
    // the pixel, which every hand-dragged layout is.
    boxed.sort((a, b) => a.b.top - b.b.top || a.b.left - b.b.left || (a.n.id < b.n.id ? -1 : 1))
    const rows: Array<Array<(typeof boxed)[number]>> = []
    for (const item of boxed) {
      const row = rows[rows.length - 1]
      const tallest = row ? Math.max(...row.map((r) => r.b.bottom - r.b.top)) : 0
      if (row && item.b.top - row[0].b.top <= tallest / 2) row.push(item)
      else rows.push([item])
    }
    const cells: CardCell[] = []
    rows.forEach((row, r) => {
      row.sort((a, b) => a.b.left - b.b.left || (a.n.id < b.n.id ? -1 : 1))
      row.forEach(({ n }, c) => {
        const cell: CardCell = { id: n.id, col: c, row: r, ...(manual(n.id) ? { manual: true } : {}) }
        cells.push(cell)
        cellOf.set(n.id, cell)
      })
    })
    groups.push({ key, projectKey: nodes[0].projectKey ?? '', cells, cols: Math.max(0, ...rows.map((r) => r.length)), rows: rows.length })
  }
  groups.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return { groups, cellOf }
}

/**
 * The same reading, one level up: which groups a project holds and in what order, and the order of the projects
 * themselves. Read out of the saved HEADER anchors (`model.groups`), never out of the drawn containers — the
 * containers are what a stop's boxes are FOR, so taking the ordering from them would close a cycle.
 *
 * A packed stop needs this because its boxes hug: at Mid every card is its screen class ÷ the 0.45 pack zoom, i.e.
 * ~1.8× its Near world size, so a box that hugs GROWS and the saved neighbour positions no longer clear it. The stop
 * therefore re-places the groups inside their project and the projects on the map, from this ordering — the
 * arrangement keeps its shape and only its sizes change.
 */
export interface HeaderOrdering {
  /** Project key → its group container keys as ROWS (top to bottom; left to right within a row). */
  groups: Map<string, string[][]>
  /** The projects as rows, same reading. */
  projects: string[][]
}

/** Row-major reading order over a set of anchors, banded on `rowHeight` exactly as `cardOrdering` bands cards. */
function readingRows<T>(items: Array<{ key: T; x: number; y: number; h: number }>): T[][] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x || (String(a.key) < String(b.key) ? -1 : 1))
  const rows: Array<typeof sorted> = []
  for (const item of sorted) {
    const row = rows[rows.length - 1]
    const tallest = row ? Math.max(...row.map((r) => r.h)) : 0
    if (row && item.y - row[0].y <= tallest / 2) row.push(item)
    else rows.push([item])
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x || (String(a.key) < String(b.key) ? -1 : 1)).map((r) => r.key))
}

export function headerOrdering(model: HomeMapModel): HeaderOrdering {
  const byProject = new Map<string, Array<{ key: string; x: number; y: number; h: number }>>()
  for (const g of model.groups) {
    if (g.kind !== 'group') continue
    const list = byProject.get(g.projectKey ?? '')
    const entry = { key: headerLayoutKey('group', g.key), x: g.x ?? 0, y: g.y, h: 44 }
    if (list) list.push(entry)
    else byProject.set(g.projectKey ?? '', [entry])
  }
  const groups = new Map([...byProject].map(([k, list]) => [k, readingRows(list)]))
  const projects = readingRows(model.groups.filter((g) => g.kind === 'project').map((p) => ({ key: p.key, x: p.x ?? 0, y: p.y, h: 86 })))
  return { groups, projects }
}
