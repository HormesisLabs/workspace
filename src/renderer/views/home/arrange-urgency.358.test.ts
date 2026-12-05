/** A2 (358, A1 finding 5; brief fix 5): inside a group an explicit Arrange seats the cards Needs you, working, waiting, idle,
 *  asleep. Only an explicit Arrange: the membership pass (status churn, §30.14) keeps every card in the cell it has. */
import { expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { cardUrgency, type HomeLayout } from '../home-layout'
import { withSlotOccupancy } from '../home-layout-engine'

const base: HomeAgent = { paneId: 'x', sessionId: 's-x', tabId: 't-x', projectId: 'p', projectName: 'Project', title: 'X', state: 'idle', group: 'Frontend', agentIdentity: { name: 'X', role: 'Frontend', source: 'user' } } as HomeAgent
const agent = (id: string, state: HomeAgent['state']): HomeAgent => ({ ...base, paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, title: id, state })
// Listed calmest first, as a spawn order can leave them.
const agents = [agent('idle', 'idle'), agent('waits', 'awaiting'), agent('works', 'working'), agent('asks', 'awaiting')]
const slot = { cols: 2, rows: 2, cellW: 258 }
const key = 'header:["group","p::Frontend"]'
const model = () => homeMapModel([], agents, [], { slotOf: k => k === 'p::Frontend' ? slot : undefined, hasRow: id => id === 'asks' })
const cell = (id: string) => `node:${JSON.stringify(['pane', id])}`
const seated = (): HomeLayout => ({ version: 1, positions: {}, slots: { [key]: { ...slot, cells: ['idle', 'waits', 'works', 'asks'].map(cell) } } })

it('ranks a card: Needs you 0, working 1, waiting 2, idle 3', () => {
  const m = model(), rank = cardUrgency(m)
  const of = (id: string) => rank(m.nodes.find(n => n.agent?.paneId === id)!)
  expect(['asks', 'works', 'waits', 'idle'].map(of)).toEqual([0, 1, 2, 3])
})

it('an explicit Arrange seats the group most urgent first, over the cells it had', () => {
  const next = withSlotOccupancy(model(), seated(), true)
  expect(next.slots![key].cells).toEqual(['asks', 'works', 'waits', 'idle'].map(cell))
})

it('the membership pass (no Arrange) keeps every card in its cell: a status change moves nothing', () => {
  const next = withSlotOccupancy(model(), seated())
  expect(next.slots![key].cells).toEqual(['idle', 'waits', 'works', 'asks'].map(cell))
})
