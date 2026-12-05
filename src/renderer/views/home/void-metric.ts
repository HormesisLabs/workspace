/** Density of a drawn layout (GAPS 14 / 23, TREE.projectVoidMax / groupVoidMax): the void of a container is the share of
 *  its INNER area — below its first child's top, inside its padding (12 px project, 8 px group) — that no child covers.
 *  A project's children are its group / run containers and loose cards; a group's are its cards' boxes (a lead owns an
 *  equal cell of a leads row). One definition for the tests, the tools and the compaction itself. */
import type { HomeContainer } from '../home-containers'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { headerLayoutKey } from '../home-layout'
import { contentBox, type Rect } from '../home-traffic'
import { TREE_GAPS as TREE } from '../home-tree-metrics'

const area = (r: Rect) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top)
const inter = (a: Rect, b: Rect): Rect => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) })
/** Area of the union of rects (sweep over the x-edges, y-intervals merged per strip). */
export function unionArea(rects: Rect[]): number {
  const boxes = rects.filter(r => r.right > r.left && r.bottom > r.top)
  const xs = [...new Set(boxes.flatMap(r => [r.left, r.right]))].sort((a, b) => a - b)
  let total = 0
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i], x1 = xs[i + 1]
    const spans = boxes.filter(r => r.left <= x0 && r.right >= x1).map(r => [r.top, r.bottom] as const).sort((a, b) => a[0] - b[0])
    let covered = 0, cur: [number, number] | undefined
    for (const [t, b] of spans) { if (!cur || t > cur[1]) { if (cur) covered += cur[1] - cur[0]; cur = [t, b] } else cur[1] = Math.max(cur[1], b) }
    if (cur) covered += cur[1] - cur[0]
    total += covered * (x1 - x0)
  }
  return total
}
const inside = (r: Rect, box: Rect) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1
const groupKeyOf = (n: HomeMapNode) => headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)

export interface GroupVoid { key: string; title: string; void: number; cards: number }
export interface ProjectVoid { key: string; title: string; void: number; groups: GroupVoid[]; width: number; height: number }

/**
 * A card's layout slot: its card box, lead or not.
 *
 * §11.3d (founder, 21 Sep): a lead's slot used to be `LEAD_SLOT` (356×140) — the room the NEAR layout reserved so the
 * MID lead card would fit in it. Measuring the void against that slot counted the reservation as CONTENT, so the one
 * number meant to catch "tight by default" going wrong was blind to the single largest source of emptiness on the
 * map. With the reservation gone the slot is the card, and the void metric measures what is actually drawn.
 */
export function cardSlot(n: HomeMapNode): Rect {
  return contentBox(n)
}

export function layoutVoids(model: HomeMapModel, containers: HomeContainer[]): ProjectVoid[] {
  const cards = model.nodes.filter(n => n.kind === 'agent' && !n.agent?.pending)
  return containers.filter(c => c.kind === 'project').map(p => {
    const groups = containers.filter(c => c.kind !== 'project' && c.projectKey === p.projectKey)
    const loose = cards.filter(n => n.projectKey === p.projectKey && !groups.some(g => inside(contentBox(n), g)))
    const content: Rect[] = [...groups, ...loose.map(cardSlot)]
    const innerTop = content.length ? Math.min(...content.map(k => k.top)) : p.top
    const inner: Rect = { left: p.left + TREE.padding, top: innerTop, right: p.right - TREE.padding, bottom: p.bottom - TREE.padding }
    // 266c r4 (PM: leads groups HUG their cards): the leads band's ROW is the leads' — nothing may sit beside it (GAPS 12, 141;
    // home-layout-settle `wide`) — so the row counts as used, not as void, now that the group no longer stores it as its width.
    const band = (c: Rect) => groups.some(g => g === c && g.kind === 'group' && g.key.includes('::@leadership')) ? { ...c, left: inner.left, right: inner.right } : c
    const A = area(inner), used = unionArea(content.map(c => inter(band(c), inner)))
    const groupVoids: GroupVoid[] = groups.filter(g => g.kind === 'group' && !g.sizeKey.endsWith(':collapsed')).map(g => {
      let mine = cards.filter(n => groupKeyOf(n) === g.key).map(n => ({ lead: !!n.leadership, rect: cardSlot(n) }))
      if (!mine.length) return { key: g.key, title: g.title, void: 0, cards: 0 }
      const gi: Rect = { left: g.left + TREE.cardPad, top: Math.min(...mine.map(c => c.rect.top)), right: g.right - TREE.cardPad, bottom: g.bottom - TREE.cardPad }
      // A leads row: each lead owns an equal cell of the inner width (the band spans its row — GAPS 12).
      if (mine.every(c => c.lead)) {
        const rows = new Map<number, typeof mine>(); for (const c of mine) { const k = Math.round(c.rect.top); rows.set(k, [...(rows.get(k) ?? []), c]) }
        mine = mine.map(c => { const row = rows.get(Math.round(c.rect.top))!.sort((a, b) => a.rect.left - b.rect.left), cell = (gi.right - gi.left) / row.length, col = row.indexOf(c); return { ...c, rect: { left: gi.left + col * cell, right: gi.left + (col + 1) * cell, top: c.rect.top, bottom: c.rect.bottom } } })
      }
      const a = area(gi)
      return { key: g.key, title: g.title, void: a ? 1 - unionArea(mine.map(c => inter(c.rect, gi))) / a : 0, cards: mine.length }
    })
    return { key: p.key, title: p.title, void: A ? 1 - used / A : 0, groups: groupVoids, width: p.right - p.left, height: p.bottom - p.top }
  })
}
/** One line per project for a card or a log: `Title 31 % (Backend 12 %, Leads 40 %)`. */
export const describeVoids = (voids: ProjectVoid[]) => voids.map(p => `${p.title} ${(p.void * 100).toFixed(0)} % (${p.groups.map(g => `${g.title} ${(g.void * 100).toFixed(0)} %`).join(', ')})`).join('\n')
