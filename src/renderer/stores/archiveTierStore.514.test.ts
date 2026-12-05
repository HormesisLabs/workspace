/**
 * 514: the tier stamps converge whatever order main's two channels land in.
 *
 * Main sends row changes (tabs:changed → the renderer fetches the row, later) and tier projections (tabs:tiers-changed,
 * applied at once). Each channel is ordered; across them anything goes, and a fetched row can be older than a projection
 * that already landed. The rule: the tiers channel and the snapshot are the only writers of archiveTierStore; rows enter
 * the tabs map stripped. Every interleaving below must end with the stamps of main's final state.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { LeafNode } from '../../shared/splitTree'
import { tabTiersOf, withoutTiers, type TabTiers } from '../../shared/tab-tiers'
import { useArchiveTierStore } from './archiveTierStore'
import { useTerminalStore, type TerminalTab } from './terminalStore'
import { inArchivedSection, tabArchiveState } from '../lib/pane-archive'
import { asleepAgents } from '../views/home/readiness'
import { useDomainStore } from './domainStore'

const leaf = (id: string, extra: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude', ...extra }) as LeafNode
const tab = (id: string, tree: LeafNode, title = id): TerminalTab => ({ id, domainId: 'd', cwd: '/w', title, tree, activePaneId: tree.id })
const asleep = (id: string, extra: Partial<LeafNode> = {}) => leaf(`${id}-p`, { archived: { at: 1, reason: 'idle' }, ...extra })

/** Main, simulated: its rows (stamps included, as tab-store holds them) and the two ordered outboxes. */
function mainModel() {
  const rows: Record<string, TerminalTab> = {
    A: tab('A', asleep('A')), B: tab('B', asleep('B')), L: tab('L', leaf('L-p')),
  }
  const snapshot = () => ({ tabs: structuredClone(rows), tabsByDomain: { d: Object.keys(rows) }, activeTabByDomain: { d: 'L' } })
  const project = (...ids: string[]): TabTiers[] => ids.map((id) => tabTiersOf(rows[id]))
  return { rows, snapshot, project }
}

type Delivery = { kind: 'row'; id: string; row: TerminalTab } | { kind: 'tiers'; tiers: TabTiers[] }

/** Every merge of two ordered streams (each keeps its own order). */
function interleavings<T>(a: T[], b: T[]): T[][] {
  if (!a.length) return [b]
  if (!b.length) return [a]
  return [...interleavings(a.slice(1), b).map((r) => [a[0], ...r]), ...interleavings(a, b.slice(1)).map((r) => [b[0], ...r])]
}

async function deliver(d: Delivery) {
  if (d.kind === 'tiers') { useArchiveTierStore.getState().apply(d.tiers); return }
  ;(window.workspace as unknown as { tabs: unknown }).tabs = { getMany: async () => ({ [d.id]: structuredClone(d.row) }) }
  await useTerminalStore.getState().reconcileTabs([{ id: d.id, kind: 'updated' }])
}

/** The scenario: B's title changes (row R0 fetched then, unstamped); the tier pass stamps A and B and picks L (T1); A wakes
 *  mid-burst, which drops its archive and the stamp with it (row R1 + T2). R0 can land after T1 and T2: a store that took
 *  stamps from rows would lose B's for good. */
function scenario() {
  const m = mainModel()
  const initial = m.snapshot()
  m.rows.B = { ...m.rows.B, title: 'B renamed' }
  const R0: Delivery = { kind: 'row', id: 'B', row: structuredClone(m.rows.B) }
  for (const id of ['A', 'B']) m.rows[id] = { ...m.rows[id], tree: { ...(m.rows[id].tree as LeafNode), archived: { at: 1, reason: 'idle', archivedTierAt: 50 } } }
  m.rows.L = { ...m.rows.L, tree: { ...(m.rows.L.tree as LeafNode), mainLead: true } }
  const T1: Delivery = { kind: 'tiers', tiers: m.project('A', 'B', 'L') }
  const afterBurst = m.snapshot()
  const { archived: _gone, ...awake } = m.rows.A.tree as LeafNode
  m.rows.A = { ...m.rows.A, tree: awake }
  const R1: Delivery = { kind: 'row', id: 'A', row: structuredClone(m.rows.A) }
  const T2: Delivery = { kind: 'tiers', tiers: m.project('A') }
  return { m, initial, afterBurst, rows: [R0, R1], tiers: [T1, T2] }
}

function expectFinal(m: ReturnType<typeof mainModel>) {
  const { tierAt, mainLead } = useArchiveTierStore.getState()
  expect(tierAt).toEqual({ 'B-p': 50 })
  expect(mainLead).toEqual({ 'L-p': true })
  const tabs = useTerminalStore.getState().tabs
  for (const id of Object.keys(m.rows)) expect(tabs[id]).toEqual(withoutTiers(m.rows[id]))
  // What the readers make of it: B moved to Archived, A is awake, L leads; no row carries a stamp.
  expect(inArchivedSection(tabArchiveState(tabs.B.tree), tierAt)).toBe(true)
  expect(inArchivedSection(tabArchiveState(tabs.A.tree), tierAt)).toBe(false)
  expect(asleepAgents(Object.values(tabs), () => null, { tierAt, mainLead }).map((a) => [a.paneId, !!a.archivedTier])).toEqual([['B-p', true]])
  expect(JSON.stringify(tabs)).not.toMatch(/archivedTierAt|mainLead/)
}

beforeEach(() => {
  useDomainStore.setState({ domains: [{ id: 'd', name: 'D', isActive: true } as never] })
  useArchiveTierStore.setState({ tierAt: {}, mainLead: {} })
})

describe('514: tiers-changed and tab rows converge in any order', () => {
  const { rows, tiers } = scenario()
  const orders = interleavings<Delivery>(rows, tiers)
  it('there are six orders of two ordered streams of two', () => expect(orders).toHaveLength(6))
  orders.forEach((order, i) => {
    it(`order ${i + 1}: ${order.map((d) => (d.kind === 'row' ? (d === rows[0] ? 'R0' : 'R1') : d === tiers[0] ? 'T1' : 'T2')).join(' ')}`, async () => {
      const s = scenario()
      useTerminalStore.getState().hydrate(s.initial)
      const byKey = { R0: s.rows[0], R1: s.rows[1], T1: s.tiers[0], T2: s.tiers[1] }
      for (const d of order) await deliver(byKey[(d.kind === 'row' ? (d === rows[0] ? 'R0' : 'R1') : d === tiers[0] ? 'T1' : 'T2') as keyof typeof byKey])
      expectFinal(s.m)
    })
  })

  it('a restart mid-burst (hydrate from the snapshot after the tier pass) converges with what follows', async () => {
    const s = scenario()
    useTerminalStore.getState().hydrate(s.afterBurst)
    expect(useArchiveTierStore.getState().tierAt, 'the snapshot carries the stamps').toEqual({ 'A-p': 50, 'B-p': 50 })
    for (const d of [s.tiers[1], s.rows[1]]) await deliver(d)
    expectFinal(s.m)
  })

  it('a restart after everything hydrates to the same state', () => {
    const s = scenario()
    useTerminalStore.getState().hydrate(s.m.snapshot())
    expectFinal(s.m)
  })
})

describe('514: archiveTierStore', () => {
  it('a projection that changes nothing keeps the state object (its readers do not re-render)', () => {
    useArchiveTierStore.getState().apply([{ tabId: 'B', panes: ['B-p'], tierAt: { 'B-p': 50 }, mainLeads: [] }])
    const before = useArchiveTierStore.getState()
    useArchiveTierStore.getState().apply([{ tabId: 'B', panes: ['B-p'], tierAt: { 'B-p': 50 }, mainLeads: [] }, { tabId: 'X', panes: ['X-p'], tierAt: {}, mainLeads: [] }])
    expect(useArchiveTierStore.getState()).toBe(before)
  })
  it('rows enter the tabs map without stamps, every path (hydrate, reconcileTabs, reconcileTab)', async () => {
    const stamped = tab('S', asleep('S', { archived: { at: 1, reason: 'idle', archivedTierAt: 9 }, mainLead: true }))
    useTerminalStore.getState().hydrate({ tabs: { S: stamped }, tabsByDomain: { d: ['S'] }, activeTabByDomain: { d: 'S' } })
    expect(JSON.stringify(useTerminalStore.getState().tabs.S)).not.toMatch(/archivedTierAt|mainLead/)
    await deliver({ kind: 'row', id: 'S', row: stamped })
    expect(JSON.stringify(useTerminalStore.getState().tabs.S)).not.toMatch(/archivedTierAt|mainLead/)
    ;(window.workspace as unknown as { tabs: unknown }).tabs = { get: async () => structuredClone(stamped) }
    await useTerminalStore.getState().reconcileTab('S', 'updated')
    expect(JSON.stringify(useTerminalStore.getState().tabs.S)).not.toMatch(/archivedTierAt|mainLead/)
    expect(useArchiveTierStore.getState().tierAt, 'rows never write the store').toEqual({ 'S-p': 9 })
  })
  it('withoutTiers returns the same object when there is nothing to strip', () => {
    const plain = tab('P', asleep('P'))
    expect(withoutTiers(plain)).toBe(plain)
  })
})
