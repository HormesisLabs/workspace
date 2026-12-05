/** 335 r5 (the agent's ruling B, 6 Oct): when a pair's saved row is HIGHER than its partner's, the two share the higher row — the
 *  partner's saved anchor moves up to the pair's row (its x kept), and the pair is drawn beside it (`besidePartners`) — but
 *  only when both cells on that row are free of the group's other cards. One move, written once by the map's writer with a
 *  cause and journaled (`[layout] auto-move … cause: pair-up`). It cannot repeat: afterwards the pair is no longer above its
 *  partner. No other card moves. The founder's HormesisLabs: the agent (pair) on the top row, the agent a row below, the cell
 *  beside Isaac empty: Amira moves up beside him and the empty top row closes. */
import { arrangeSaved, nodeLayoutKey, type HomeLayout } from '../home-layout'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'

export interface PairUpMove { partner: string; pair: string; partnerTitle: string; pairTitle: string; from: { x: number; y: number }; to: { x: number; y: number } }
type Box = { left: number; top: number; right: number; bottom: number }
const groupOf = (n: HomeMapNode) => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`
const hits = (a: Box, b: Box, g: number) => a.left < b.right + g - 1 && b.left < a.right + g - 1 && a.top < b.bottom + g - 1 && b.top < a.bottom + g - 1

export function pairUp(raw: HomeMapModel, layout: HomeLayout): { layout: HomeLayout; moves: PairUpMove[] } {
  if (layout.frozen) return { layout, moves: [] }
  const probe = structuredClone(layout), saved = arrangeSaved(raw, probe).nodes
  const byPane = new Map(saved.filter(n => n.kind === 'agent' && n.agent?.paneId).map(n => [n.agent!.paneId!, n]))
  const moves: PairUpMove[] = []
  let next: HomeLayout | undefined
  const g = TREE_GAPS.cardGap
  for (const pair of saved) {
    const partner = pair.pairedWith ? byPane.get(pair.pairedWith.paneId) : undefined
    if (!partner || partner === pair || pair.slotted || partner.slotted || groupOf(partner) !== groupOf(pair) || partner.pairs?.[0]?.paneId !== pair.agent?.paneId) continue
    const pk = nodeLayoutKey(partner), qk = nodeLayoutKey(pair), pe = layout.positions[pk], qe = layout.positions[qk]
    if (!pe || !qe) continue
    const p = contentBox(partner), q = contentBox(pair), qh = q.bottom - q.top
    // The pair's OWN saved top (besidePartners draws it beside the partner, so its drawn box is not where it was saved).
    const qTop = qe.y - qh / 2
    if (qTop >= p.top - qh / 2) continue
    const dy = qTop - p.top
    const up = { left: p.left, top: p.top + dy, right: p.right, bottom: p.bottom + dy }
    const cell = { left: up.right + g, top: up.top, right: up.right + g + (q.right - q.left), bottom: up.top + qh }
    const others = saved.filter(n => n.kind === 'agent' && n !== pair && n !== partner && groupOf(n) === groupOf(partner)).map(contentBox)
    if (others.some(o => hits(o, up, g) || hits(o, cell, g))) continue
    next ??= { ...layout, positions: { ...layout.positions } }
    next.positions[pk] = { ...pe, y: pe.y + dy }
    moves.push({ partner: pk, pair: qk, partnerTitle: partner.agent?.displayName || partner.title, pairTitle: pair.agent?.displayName || pair.title, from: { x: pe.x, y: pe.y }, to: { x: pe.x, y: pe.y + dy } })
  }
  return { layout: next ?? layout, moves }
}

/** The journal line for one pair-up move (the layout journal's format: `[layout] auto-move {…}`). */
export const pairUpLine = (m: PairUpMove) =>
  `[layout] auto-move ${JSON.stringify({ card: m.partner, title: m.partnerTitle, layer: 'saved', from: m.from, to: m.to, cause: 'pair-up', event: `335: ${m.partnerTitle} joins its pair ${m.pairTitle}'s row` })}`
