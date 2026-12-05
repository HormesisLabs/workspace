import { expect, it, vi } from 'vitest'
/** Q2 (358): the host gives the slot queue each waiter's lane level (one store read per ordering), and the brief's
 *  defaults for permanent and monitor agents; a lane store that throws gives none and admission goes on. */
const source = vi.hoisted(() => ({ get: null as any, refresh: null as any, refreshSync: null as any, lane: null as any, shownByAgent: null as any }))
vi.mock('./pty-manager', () => ({ ptyManager: { setBudgetPrioritySource: (get: any, refresh: any, refreshSync: any, lane: any) => Object.assign(source, { get, refresh, refreshSync, lane }), setShownByAgent: (fn: any) => Object.assign(source, { shownByAgent: fn }) } }))
const leaves = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('./tab-store', () => ({ tabStore: {
  resolvePanesByAnyId: () => new Map(),
  findPaneBySessionId: (id: string) => (leaves.has(id) ? { leaf: leaves.get(id) } : null),
  shownByAgent: (id: string) => id === 's-agent-shown',
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ openReviewTargets: async () => [], openReviewTargetsSync: () => [] }) }))
vi.mock('./toast', () => ({ founderAsks: () => [] }))
import { installBudgetPriorities, setLaneSlotLevels } from './budget-priority-host'
import { resetPaneSlotLevels, setPaneSlotLevel } from './pane-slot-levels'

it('Q2: lane level by pane (the higher of two lanes), perma and monitor default to background, a failing store gives none', () => {
  installBudgetPriorities()
  leaves.set('s-owner', { id: 'p-owner' })
  leaves.set('s-rev', { id: 'p-rev' })
  leaves.set('s-perma', { id: 'p-perma', permaAgentId: 'secretary' })
  leaves.set('s-mon', { id: 'monitor-responder-abc' })
  leaves.set('s-plain', { id: 'p-plain' })
  const urgent = { level: 'urgent', by: 'Lena T., lane 358/privacy', why: 'deadline 14:00Z' } as const
  setLaneSlotLevels(() => [
    { paneIds: ['p-owner', 'p-rev'], priority: { level: 'background' } },
    { paneIds: ['p-owner'], priority: urgent },
  ])
  source.refreshSync()
  expect(source.lane('s-owner')).toEqual(urgent)
  expect(source.lane('s-rev')).toEqual({ level: 'background' })
  expect(source.lane('s-perma')).toEqual({ level: 'background', why: 'permanent agent' })
  expect(source.lane('s-mon')).toEqual({ level: 'background', why: 'monitor responder' })
  expect(source.lane('s-plain')).toBeNull()
  expect(source.lane('s-gone')).toBeNull()
  // A perma agent in an urgent lane waits at the lane's level.
  setLaneSlotLevels(() => [{ paneIds: ['p-perma'], priority: urgent }])
  source.refreshSync()
  expect(source.lane('s-perma')).toEqual(urgent)
  expect(source.lane('s-owner')).toBeNull()
  setLaneSlotLevels(() => { throw new Error('store unreadable') })
  expect(() => source.refreshSync()).not.toThrow()
  expect(source.lane('s-perma')).toEqual({ level: 'background', why: 'permanent agent' })
  setLaneSlotLevels(null)
})

it('Q2 r2: a level a lead set on the pane (agents.priority) replaces its lane and default, raising or lowering; the agent-shown signal is wired', () => {
  installBudgetPriorities()
  leaves.set('s-owner', { id: 'p-owner' })
  leaves.set('s-perma', { id: 'p-perma', permaAgentId: 'secretary' })
  const urgent = { level: 'urgent', by: 'Lena T., lane 358/privacy', why: 'deadline 14:00Z' } as const
  setLaneSlotLevels(() => [{ paneIds: ['p-owner'], priority: urgent }])
  source.refreshSync()
  setPaneSlotLevel('p-owner', { level: 'background', by: 'Lena T.' })
  setPaneSlotLevel('p-perma', { level: 'urgent', by: 'Lena T.', why: 'site down' })
  expect(source.lane('s-owner')).toEqual({ level: 'background', by: 'Lena T.' })
  expect(source.lane('s-perma')).toEqual({ level: 'urgent', by: 'Lena T.', why: 'site down' })
  setPaneSlotLevel('p-owner', null)
  expect(source.lane('s-owner')).toEqual(urgent)
  expect(source.shownByAgent('s-agent-shown')).toBe(true)
  expect(source.shownByAgent('s-owner')).toBe(false)
  resetPaneSlotLevels(); setLaneSlotLevels(null)
})
