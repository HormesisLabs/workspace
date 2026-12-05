/** 335 r5 (founder 6 Oct on r4: "we need consistency, the change is bad"; his HormesisLabs Leads: the pair the agent half a row
 *  above its partner the agent, a hole beside her). On a layout of saved anchors a pair is drawn in its partner's next cell:
 *  one card gap right of it, top-aligned, whatever its own saved anchor says. */
import { describe, expect, it } from 'vitest'
import { arrangeHome, arrangeSaved, moveLayout, nodeLayoutKey, type HomeLayout } from '../home-layout'
import { homeMapModel, type HomeAgent, type HomeMapModel } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'
import { CARD_BASE_H } from './card-width'
import { besidePartners, pairsOutOfPlace } from './pair-cells'
import { pairUp, pairUpLine } from './pair-up'

const hl = { projectId: 'hl', projectName: 'HormesisLabs' }
const ident = (name: string, role: string) => ({ name: `${name} — ${role}`, role, source: 'automatic' as const })
const agent = (paneId: string, name: string, role: string, o: Partial<HomeAgent> = {}): HomeAgent =>
  ({ ...hl, paneId, sessionId: `pty-${paneId}`, tabId: `t-${paneId}`, title: `${name} — ${role}`, displayName: `${name} — ${role}`, state: 'idle', group: 'Lead', agentIdentity: ident(name, role), ...o })
const amira = agent('amira', 'Amira N.', 'Lead'), isaac = agent('isaac', 'Isaac I.', 'Codex pair', { spawnedBy: 'amira' })
const noor = agent('noor', 'Noor B.', 'Lead'), ivo = agent('ivo', 'Ivo A.', 'Codex reviewer', { spawnedBy: 'amira' })

const card = (m: HomeMapModel, paneId: string) => m.nodes.find(n => n.agent?.paneId === paneId)!
const box = (m: HomeMapModel, paneId: string) => contentBox(card(m, paneId))
const fresh = (agents: HomeAgent[]) => { const raw = homeMapModel([], agents, []); const layout = { version: 1, positions: {} } as HomeLayout; return { raw, layout, model: arrangeHome(raw, layout) } }
const beside = (m: HomeMapModel, pair: string, partner: string) => {
  const p = box(m, partner), q = box(m, pair)
  expect(q.top).toBeCloseTo(p.top, 0)
  expect(q.left).toBeCloseTo(p.right + TREE_GAPS.cardGap, 0)
}

describe('335 r5 · a pair is drawn in its partner\'s next cell', () => {
  it("the founder's HormesisLabs: the pair saved half a row above and right of its lead is drawn beside it, top-aligned", () => {
    const { raw, layout } = fresh([amira, isaac])
    // His saved anchors: Isaac hand-placed (manual) a row up and a column over, Amira where Arrange left her.
    const staggered = moveLayout(layout, nodeLayoutKey(card(arrangeHome(raw, layout), 'isaac')), { x: 260, y: -112 })
    beside(arrangeHome(raw, { ...staggered, geometry: undefined }), 'isaac', 'amira')
  })

  it('a pair follows its partner when the partner is dragged', () => {
    const { raw, layout } = fresh([amira, isaac])
    const dragged = moveLayout(layout, nodeLayoutKey(card(arrangeHome(raw, layout), 'amira')), { x: 0, y: 300 })
    beside(arrangeHome(raw, { ...dragged, geometry: undefined }), 'isaac', 'amira')
  })

  // the agent's ruling (6 Oct): "stability first, adjacency where it's free". No other card moves for a pair.
  const shifted = (m: HomeMapModel, paneId: string, left: number, top: number) => ({ ...m, nodes: m.nodes.map(n => { if (n.agent?.paneId !== paneId) return n; const b = contentBox(n); return { ...n, x: n.x + left - b.left, y: n.y + top - b.top } }) })
  it("the partner's right cell is taken: the pair takes its left cell, and the card on the right stays", () => {
    const raw = homeMapModel([], [noor, amira, isaac], [])
    const a0 = box(raw, 'amira'), w = a0.right - a0.left, g = TREE_GAPS.cardGap
    // Noor at the group's first column, Amira beside her, then Jules (a lead) right of Amira; the pair a row below.
    let m = shifted(raw, 'noor', 0, 0)
    m = shifted(m, 'amira', w + g, 0)
    const jules = agent('jules', 'Jules E.', 'Lead')
    const withJules = homeMapModel([], [noor, amira, jules, isaac], [])
    m = { ...withJules, nodes: withJules.nodes.map(n => m.nodes.find(o => o.agent?.paneId === n.agent?.paneId && n.agent?.paneId !== 'jules') ?? n) }
    m = shifted(m, 'jules', 2 * (w + g), 0)
    m = shifted(m, 'isaac', 0, 400)
    // The left cell (Noor's) is taken too: the pair keeps its own place.
    const kept = { ...m, nodes: besidePartners(m.nodes) }
    expect(box(kept, 'isaac')).toEqual(box(m, 'isaac'))
    expect(box(kept, 'jules')).toEqual(box(m, 'jules'))
    expect(box(kept, 'noor')).toEqual(box(m, 'noor'))
    // Noor gone from that cell: the pair takes the left cell, top-aligned with Amira.
    const noNoor = shifted(m, 'noor', 0, 800)
    const left = { ...noNoor, nodes: besidePartners(noNoor.nodes) }
    expect(box(left, 'isaac').right).toBeCloseTo(box(left, 'amira').left - g, 0)
    expect(box(left, 'isaac').top).toBeCloseTo(box(left, 'amira').top, 0)
    expect(box(left, 'jules')).toEqual(box(m, 'jules'))
  })

  it("a partner's second pair sits beside the first", () => {
    const { model } = fresh([amira, isaac, ivo])
    beside(model, 'isaac', 'amira')
    beside(model, 'ivo', 'isaac')
  })

  it('a pair with no known partner keeps its own saved place', () => {
    const orphan = { ...isaac, spawnedBy: undefined }
    const { raw, layout } = fresh([amira, orphan])
    const before = box(arrangeHome(raw, layout), 'isaac')
    const moved = moveLayout(layout, nodeLayoutKey(card(arrangeHome(raw, layout), 'isaac')), { x: 0, y: 200 })
    expect(box(arrangeHome(raw, { ...moved, geometry: undefined }), 'isaac').top).toBeCloseTo(before.top + 200, 0)
  })

  it('a geometry document stored with the old stagger is settled again; once beside, the render is a fixed point', () => {
    const { raw, layout } = fresh([amira, isaac])
    expect(pairsOutOfPlace(arrangeHome(raw, layout).nodes)).toBe(false)
    const once = arrangeHome(raw, layout), twice = arrangeHome(raw, layout)
    expect(box(twice, 'isaac')).toEqual(box(once, 'isaac'))
    const stale = { ...once, nodes: once.nodes.map(n => n.agent?.paneId === 'isaac' ? { ...n, y: n.y - 112 } : n) }
    expect(pairsOutOfPlace(stale.nodes)).toBe(true)
  })
})

describe("335 r5 · Lena's ruling B: a pair and its partner share the higher row, once", () => {
  // The founder's HormesisLabs: the pair saved on the top row, its partner a row below, the cell beside the pair empty.
  const staggered = () => {
    const { raw, layout } = fresh([amira, isaac])
    const m = arrangeHome(raw, layout)
    const a = box(m, 'amira'), ik = nodeLayoutKey(card(m, 'isaac')), h = box(m, 'isaac').bottom - box(m, 'isaac').top
    // the agent's own saved anchor one row (112) above the agent's top.
    return { raw, layout: moveLayout(layout, ik, { x: 0, y: a.top - 112 - (layout.positions[ik].y - h / 2) }) }
  }

  it('the partner moves up to the pair\'s row (x kept), once; the pair is drawn beside it; nothing else moves', () => {
    const { raw, layout } = staggered()
    const ak = nodeLayoutKey(card(arrangeHome(raw, { ...layout, geometry: undefined }), 'amira'))
    const up = pairUp(raw, layout)
    expect(up.moves).toHaveLength(1)
    expect(up.layout.positions[ak].x).toBe(layout.positions[ak].x)
    expect(up.layout.positions[ak].y).toBeCloseTo(layout.positions[ak].y - 112, 0)
    for (const k of Object.keys(layout.positions)) if (k !== ak) expect(up.layout.positions[k]).toEqual(layout.positions[k])
    expect(pairUp(raw, up.layout).moves).toHaveLength(0)
    beside(arrangeHome(raw, { ...up.layout, geometry: undefined }), 'isaac', 'amira')
    expect(pairUpLine(up.moves[0])).toMatch(/^\[layout\] auto-move .*"cause":"pair-up"/)
  })

  it('another card on the higher row (where the partner would go): no move', () => {
    const { layout } = staggered()
    const withNoor = homeMapModel([], [amira, isaac, noor], [])
    const withAnchors = structuredClone(layout), m = arrangeSaved(withNoor, withAnchors)
    const a = box(m, 'amira'), n = box(m, 'noor'), nk = nodeLayoutKey(card(m, 'noor'))
    // Noor's saved anchor on the higher row, exactly where Amira would go.
    const blocked = moveLayout(withAnchors, nk, { x: a.left - n.left, y: a.top - 112 - n.top })
    expect(pairUp(withNoor, blocked).moves).toHaveLength(0)
  })
})

describe('335 r5 · a pair in Leads is sized as the agent it is painted as', () => {
  it("its slot is an agent card's (r4 paints it without lead chrome); its partner's stays a lead's", () => {
    const { model } = fresh([amira, isaac])
    const h = (id: string) => box(model, id).bottom - box(model, id).top
    expect(card(model, 'isaac').leadership).toBe(true)
    expect(h('isaac')).toBe(CARD_BASE_H.worker)
    expect(h('amira')).toBe(CARD_BASE_H.lead)
  })
})

describe('335 r5 · a geometry document stored before r5 is not reused', () => {
  it("a stored document that draws the pair off its partner's row is settled again: the pair is drawn beside its partner", () => {
    const { raw, layout } = fresh([amira, isaac])
    const ik = nodeLayoutKey(card(arrangeHome(raw, layout), 'isaac'))
    // Off its partner's row by 10 px, inside its stored box (a document that still fits, so only the pair check rejects it).
    layout.geometry!.nodes[ik] = { ...layout.geometry!.nodes[ik], y: layout.geometry!.nodes[ik].y + 10 }
    beside(arrangeHome(raw, layout), 'isaac', 'amira')
  })
})

describe('335 r5 · a group with a 331 slot seats its own pairs', () => {
  it('a slotted pair is never moved by besidePartners (assignCells owns it)', () => {
    const { model } = fresh([amira, isaac])
    const off = { ...model, nodes: model.nodes.map(n => n.kind === 'agent' ? { ...n, slotted: true, ...(n.agent?.paneId === 'isaac' ? { y: n.y + 300 } : {}) } : n) }
    expect(box({ ...off, nodes: besidePartners(off.nodes) }, 'isaac')).toEqual(box(off, 'isaac'))
    expect(pairsOutOfPlace(off.nodes)).toBe(false)
  })
})
