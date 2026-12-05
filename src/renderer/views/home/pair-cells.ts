/** 335 r5 (founder 6 Oct on r4: "we need consistency, the change is bad"; Lena: a pair sits in a regular grid directly beside
 *  its partner, on the same row, top-aligned, no stagger and no hole): where a pair's card is drawn on a layout of saved
 *  anchors (a group with no 331 slot). A pair whose partner is drawn in the same group takes the partner's NEXT cell: its
 *  left one card gap right of the partner's card, its top on the partner's top. A partner's second pair goes beside the
 *  first. The pair follows its partner (also after the partner is dragged); its own saved anchor is used only when neither
 *  cell beside the partner is free.
 *  the agent's ruling (6 Oct, "stability first, adjacency where it's free", the same as 331's slots): the right cell when it is
 *  free, else the left cell, else the pair keeps its own place. No other card ever moves for a pair. Pure: the anchors in
 *  the layout are not written. */
import type { HomeMapNode } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'

type Box = { left: number; top: number; right: number; bottom: number }
const groupOf = (n: HomeMapNode) => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`
const hits = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
/** A card moved so its box's top-left is (left, top). */
const placedAt = (n: HomeMapNode, left: number, top: number): HomeMapNode => { const b = contentBox(n); return { ...n, x: n.x + left - b.left, y: n.y + top - b.top } }

export function besidePartners(nodes: readonly HomeMapNode[]): HomeMapNode[] {
  const out = [...nodes]
  const index = new Map(out.map((n, i) => [n, i]))
  const byPane = new Map(out.filter(n => n.kind === 'agent' && n.agent?.paneId).map(n => [n.agent!.paneId!, n]))
  const now = (n: HomeMapNode) => out[index.get(n)!]
  const set = (n: HomeMapNode, next: HomeMapNode) => { out[index.get(n)!] = next }
  for (const partner of out.filter(n => n.kind === 'agent' && n.pairs?.length)) {
    let anchor = partner
    for (const { paneId } of partner.pairs!) {
      const pair = byPane.get(paneId)
      // A group with a 331 slot seats its pairs itself (`assignCells`): its cards are never moved here.
      if (!pair || pair === partner || pair.slotted || partner.slotted || pair.pairedWith?.paneId !== partner.agent?.paneId || groupOf(pair) !== groupOf(partner)) continue
      const a = contentBox(now(anchor)), was = contentBox(now(pair)), w = was.right - was.left, h = was.bottom - was.top, g = TREE_GAPS.cardGap
      const free = (c: Box) => !out.some(n => n.kind === 'agent' && n !== now(pair) && groupOf(n) === groupOf(partner) && hits(contentBox(n), { left: c.left - g + 1, top: c.top - g + 1, right: c.right + g - 1, bottom: c.bottom + g - 1 }))
      const right = { left: a.right + g, top: a.top, right: a.right + g + w, bottom: a.top + h }, left = { left: a.left - g - w, top: a.top, right: a.left - g, bottom: a.top + h }
      // The left cell only inside the group's columns (settle draws no card left of its header).
      const firstLeft = Math.min(...out.filter(n => n.kind === 'agent' && groupOf(n) === groupOf(partner)).map(n => contentBox(n).left))
      const cell = free(right) ? right : left.left >= firstLeft - 0.5 && free(left) ? left : undefined
      if (!cell) continue
      set(pair, placedAt(now(pair), cell.left, cell.top))
      anchor = pair
    }
  }
  return out
}

/** True when some pair is not drawn in its partner's next cell (the stored geometry then no longer holds: settle again). */
export const pairsOutOfPlace = (nodes: readonly HomeMapNode[]): boolean => besidePartners(nodes).some((n, i) => Math.abs(n.x - nodes[i].x) > 0.5 || Math.abs(n.y - nodes[i].y) > 0.5)
