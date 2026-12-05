/**
 * GUIDELINES §11.3d — one ORDERING, one arrangement per zoom stop (`card-ordering.ts`, `stop-layout.ts`).
 *
 * Founder, 21 Sep: "per-stop layout, no cross-stop reservation". The claims this file holds, all measured on the
 * founder's own captured fleet (`captured140`, 83 members / 25 expanded groups / 13 projects), not on a toy fixture —
 * a reservation is only visible on a real arrangement:
 *
 *  NEAR IS THE REFERENCE. It is not derived: `stopBoxes` returns nothing for it, and a group box is exactly its
 *  members plus one padding, the SAME padding for a leads group as for a workers group. That single constant is the
 *  deleted reservation: `LEAD_SLOT` used to size a lead at 356×140 inside a Near layout that draws it at 258×136, and
 *  the 98×4 left over was the void.
 *
 *  A PACKED STOP DRAWS ITS CLASSES. At Mid every member is at its class, nothing steps down for want of room (the
 *  founder's "the busiest thing on the map is the smallest"), and the hugged box is a FIXED POINT — packing again
 *  inside it reproduces it. That is what makes "the container adapts to its cards" a property rather than a matching
 *  pair of constants that someone has to keep in agreement.
 *
 * Measured out of tree against the p1 lane copy (candidate 179 + `card-sizing-p1.patch`), 21 Sep, and recorded here
 * because an in-tree copy of 83 rects would be a golden file that rots:
 *  - every one of the 83 cards keeps its **exact size and its exact offset inside its group**, 83/83. The founder's
 *    arrangement — who sits where among their siblings — does not move under him.
 *  - 77 of the 83 do move in WORLD coordinates, because the containers move: every container that changes shrinks by
 *    exactly 98×4 (five leads groups, four projects), and the settle then closes the band that freed.
 *  - one container grows: the BirdBite project, +20 world of height, and it is not the reservation coming back — it is
 *    `shelf()`'s row-overlap fix (a row now starts under the TALLEST box above it) landing at arrange time instead of
 *    being patched up by the canvas settle afterwards.
 */
import { describe, expect, it } from 'vitest'
import { STOP_MID, STOP_NEAR, packBounds, packSlots, type LodGroup } from '../../lib/home-lod'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { readLayout } from '../home-layout'
import { mount, NOW, scene } from '../home-layout-invariants.fixtures'
import type { Rect } from '../home-traffic'
import { cardOrdering, headerOrdering } from './card-ordering'
import { lodScene } from './lod-groups'
import { stopBoxes } from './stop-layout'

const layout = readLayout(JSON.stringify(captured140.layout))
const s = scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout, options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups] } })
const f = mount(s)
const containers = homeContainers(f.model, s.layout.sizes)
const lod = lodScene(f.model, containers, NOW)
const ordering = cardOrdering(f.model)
const headers = headerOrdering(f.model)
const groupBox = new Map(containers.filter((c) => c.kind === 'group' && c.sizeKey.endsWith(':expanded')).map((c) => [c.key, c as Rect]))
const colsOf = (key: string) => ordering.groups.find((g) => g.key === key)?.cols ?? 1
/** A member's drawn box at Near: its saved card, centred on its anchor (`lod-groups` carries w/h from `contentBox`). */
const memberBox = (m: LodGroup['members'][number]): Rect => ({ left: m.x - (m.w ?? 0) / 2, top: m.y - (m.h ?? 0) / 2, right: m.x + (m.w ?? 0) / 2, bottom: m.y + (m.h ?? 0) / 2 })
const hits = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5

describe('Near is the reference, not a derived stop', () => {
  it('the fixture is the founder’s fleet, so these numbers mean something', () => {
    expect([lod.groups.length, lod.groups.reduce((n, g) => n + g.members.length, 0)]).toEqual([25, 83])
  })

  it('a stop derives nothing at Near: the saved layout IS the arrangement', () => {
    const near = stopBoxes(lod.groups, ordering, headers, STOP_NEAR)
    expect([near.groups.size, near.projects.size]).toEqual([0, 0])
  })

  it('every group box is its members plus ONE padding — the same for leads as for workers (LEAD_SLOT is gone)', () => {
    // A form-specific reservation shows up here as a leads group padded wider or taller than a workers group. One pair
    // of numbers across all 25 means every box is a pure function of what it draws.
    const pads = lod.groups.map((g) => {
      const box = groupBox.get(g.key)!
      const right = Math.max(...g.members.map((m) => memberBox(m).right)), bottom = Math.max(...g.members.map((m) => memberBox(m).bottom))
      return `${Math.round((box.right - right) * 10) / 10}/${Math.round((box.bottom - bottom) * 10) / 10}`
    })
    expect([...new Set(pads)]).toEqual(['8/8'])
  })

  it('no member is drawn outside its group box', () => {
    const out = lod.groups.flatMap((g) => { const box = groupBox.get(g.key)!
      return g.members.filter((m) => { const b = memberBox(m); return b.left < box.left - 0.5 || b.top < box.top - 0.5 || b.right > box.right + 0.5 || b.bottom > box.bottom + 0.5 }).map((m) => `${g.key}/${m.id}`) })
    expect(out).toEqual([])
  })
})

describe('a packed stop draws its classes, in a box that hugs them', () => {
  const boxes = stopBoxes(lod.groups, ordering, headers, STOP_MID)
  const sized = (g: LodGroup): LodGroup => { const b = boxes.groups.get(g.key)!; return { ...g, x: b.left, y: b.top, w: b.right - b.left, h: b.bottom - b.top } }

  it('every group and project gets a Mid box', () => {
    expect([boxes.groups.size, boxes.projects.size]).toEqual([25, 13])
  })

  it('all 83 members draw at their CLASS — nothing steps down for want of room', () => {
    const stepped = lod.groups.flatMap((g) =>
      [...packSlots(sized(g), STOP_MID, lod.winners.get(g.projectKey))].filter(([, p]) => !p.cls || !p.steps || p.cls !== p.steps[0]).map(([id, p]) => `${g.key}/${id} drawn ${p.cls} of ${p.steps?.join(' → ')}`))
    expect(stepped).toEqual([])
  })

  it('the hugged box is a FIXED POINT: packing again inside it reproduces it', () => {
    // Not a nicety — it is what lets the box be measured by running the pack itself rather than by a second formula
    // that would have to be kept in agreement with it.
    const drift = lod.groups.map((g) => { const a = packBounds(g, STOP_MID, colsOf(g.key)); const b = packBounds({ ...g, w: a.w, h: a.h }, STOP_MID, colsOf(g.key))
      return { key: g.key, dw: Math.abs(a.w - b.w), dh: Math.abs(a.h - b.h) } }).filter((d) => d.dw > 0.5 || d.dh > 0.5)
    expect(drift).toEqual([])
  })

  it('the re-placement is a layout: no two groups of a project overlap, and no two projects overlap', () => {
    const projects = [...boxes.projects]
    const pairs = <T,>(list: T[]) => list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b] as const))
    const clashes = [
      ...pairs(projects).filter(([a, b]) => hits(a[1], b[1])).map(([a, b]) => `project ${a[0]} ∩ ${b[0]}`),
      ...projects.flatMap(([key]) => { const mine = lod.groups.filter((g) => g.projectKey === key).map((g) => [g.key, boxes.groups.get(g.key)!] as const)
        return pairs(mine).filter(([a, b]) => hits(a[1], b[1])).map(([a, b]) => `${a[0]} ∩ ${b[0]}`) }),
    ]
    expect(clashes).toEqual([])
  })

  it('every group sits inside its own project’s box', () => {
    const escaped = lod.groups.filter((g) => { const p = boxes.projects.get(g.projectKey), b = boxes.groups.get(g.key)
      return p && b && (b.left < p.left - 0.5 || b.top < p.top - 0.5 || b.right > p.right + 0.5 || b.bottom > p.bottom + 0.5) }).map((g) => g.key)
    expect(escaped).toEqual([])
  })
})
