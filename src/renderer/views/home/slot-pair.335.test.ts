/** 335 r6 (the agent, R5-F2): a pair seated by 331's slot (`assignCells` → `slotCell`) is top-aligned with its partner. The
 *  slot used the lead height for every card in Leads while the pair is painted (and boxed) at an agent's: 8 px low. Her
 *  composed-model probe, plus Arrange and a reload of the stored document. */
import { expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { arrangeHome, arrangeSaved, type HomeLayout } from '../home-layout'
import { withSlotOccupancy } from '../home-layout-engine'
import { contentBox } from '../home-traffic'
import { cardHeightOf } from './group-slots'
import { CARD_BASE_H } from './card-width'

const lead: HomeAgent = { paneId: 'lead', sessionId: 's-lead', tabId: 't-lead', projectId: 'p', projectName: 'Project', title: 'Main', state: 'idle', group: 'Lead', agentIdentity: { name: 'Main', role: 'Lead', source: 'user' } }
const pair: HomeAgent = { ...lead, paneId: 'pair', sessionId: 's-pair', tabId: 't-pair', title: 'Pair', spawnedBy: 'lead', agentIdentity: { name: 'Pair', role: 'Codex pair', source: 'automatic' } }
const slot = { cols: 2, rows: 1, cellW: 300 }
const model = () => homeMapModel([], [lead, pair], [], { slotOf: key => key === 'p::@leadership' ? slot : undefined })
const fresh = (): HomeLayout => ({ version: 1, positions: {}, slots: { 'header:["group","p::@leadership"]': { ...slot } } })
const aligned = (nodes: ReturnType<typeof model>['nodes']) => {
  const p = nodes.find(n => n.agent?.paneId === 'lead')!, q = nodes.find(n => n.agent?.paneId === 'pair')!
  const pb = contentBox(p), qb = contentBox(q)
  expect(qb.left).toBeGreaterThan(pb.right)
  expect(qb.top).toBeCloseTo(pb.top, 4)
  return { p, q }
}

it('a slotted pair in Leads is top-aligned with its partner (the slot sizes it as the agent card it is)', () => {
  const m = model()
  const { p, q } = aligned(arrangeSaved(m, fresh()).nodes)
  expect(p.slotted && q.slotted).toBe(true)
  expect(q.pairedWith?.paneId).toBe('lead')
  expect(q.lead).toBeUndefined()
  expect(cardHeightOf(q)).toBe(CARD_BASE_H.worker)
  expect(cardHeightOf(p)).toBe(CARD_BASE_H.lead)
})

it('stays aligned through Arrange, the saved occupancy and a reload of the stored document', () => {
  const m = model(), layout = fresh()
  aligned(arrangeHome(m, layout).nodes)
  // The membership pass saves the occupancy (the pair in the cell after its partner); a reload draws from it.
  const saved = withSlotOccupancy(m, layout)
  expect(saved.slots!['header:["group","p::@leadership"]'].cells).toEqual(['node:["pane","lead"]', 'node:["pane","pair"]'])
  const reloaded = JSON.parse(JSON.stringify(saved)) as HomeLayout
  aligned(arrangeHome(m, reloaded).nodes)
  aligned(arrangeSaved(m, reloaded).nodes)
})
