/** 683 (founder, 22 Nov, on a clipped "Ask the Secretary" in a project header: "there's no point to have it … secretary
 *  should always be non hidden"; PM: it may auto-sleep, but it is never folded or hidden by the asleep/age fold or any other
 *  fold). The Secretary is a permanent pane, so asleep it already stayed a card (674); measured on the base (3c093924), these
 *  still took it off the map: the idle fold (a live Secretary nobody touched for the window), the Archived tier, an archive
 *  by hand, and a full Leads slot (a non-lead in Leads was the first one capped). */
import { describe, expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { FOLD_WINDOW_DEFAULT_MS, foldAsleep, type FoldFacts } from './fold-rule'

const NOW = 1_800_000_000_000
const OLD = NOW - 3 * 24 * 3_600_000
const base = (paneId: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, state: 'idle', projectId: 'p', projectName: 'Project', group: 'Lead', ...extra })
const secretary = (extra: Partial<HomeAgent> = {}) => base('sec', { title: 'Secretary', perma: true, lastOutputAt: OLD, agentIdentity: { name: 'Secretary', role: 'Secretary', source: 'automatic' }, ...extra })
const worker = (extra: Partial<HomeAgent> = {}) => base('w1', { title: 'Nils Y.', group: 'Backend', lastOutputAt: OLD, ...extra })
const facts = (extra: Partial<FoldFacts> = {}): FoldFacts => ({ now: NOW, windowMs: FOLD_WINDOW_DEFAULT_MS, recent: {}, open: new Set(), liveProjects: new Set(), showGroup: () => false, ...extra })
const where = (a: HomeAgent, f = facts()) => {
  const r = foldAsleep([a], f)
  return r.shown.includes(a) ? 'card' : r.archivedTier.includes(a) ? 'archived tier' : r.foldedAgents.includes(a) ? 'folded' : 'gone'
}

describe('683 the fold never takes the Secretary off the map', () => {
  it('positive control: an untouched quiet worker folds, live or asleep (the rule the Secretary is exempt from)', () => {
    expect(where(worker())).toBe('folded')
    expect(where(worker({ asleep: true, archivedAt: OLD }))).toBe('folded')
    expect(where(worker({ asleep: true, archivedAt: OLD, archivedTier: true }))).toBe('archived tier')
  })
  it.each([
    ['live and idle, untouched for days', {}],
    ['asleep (auto-sleep), untouched for days', { asleep: true, archivedAt: OLD }],
    ['asleep in the Archived tier', { asleep: true, archivedAt: OLD, archivedTier: true }],
    ['asleep, archived by hand', { asleep: true, archivedAt: OLD, archivedByHand: true }],
    ['asleep and not bound to its definition (role only)', { asleep: true, archivedAt: OLD, perma: false }],
  ])('a Secretary %s stays a card', (_case, extra) => {
    expect(where(secretary(extra as Partial<HomeAgent>))).toBe('card')
  })
  it('the human\'s "hide asleep" for its group does not fold it either (it is never hidden)', () => {
    expect(where(secretary({ asleep: true, archivedAt: OLD }), facts({ showGroup: () => false }))).toBe('card')
  })
})

describe('683 a full Leads slot keeps the Secretary, beside the main lead', () => {
  const lead = (paneId: string, extra: Partial<HomeAgent> = {}) => base(paneId, { title: paneId, agentIdentity: { name: paneId, role: 'Lead', source: 'user' }, ...extra })
  const main = lead('main', { mainLead: true }), lead2 = lead('lead2', { state: 'working' }), lead3 = lead('lead3')
  const model = (agents: HomeAgent[], cols: number) => homeMapModel([], agents, [], { slotOf: key => key === 'p::@leadership' ? { cols, rows: 1, cellW: 300 } : undefined })
  const drawn = (m: ReturnType<typeof model>) => m.nodes.filter(n => n.kind === 'agent').map(n => n.agent?.paneId)
  // Measured on the base: listed after other leads, the Secretary paired with the FIRST lead (lead2), which a 2-cell slot
  // capped, and the Secretary with it.
  const orders = { 'main lead listed first': [main, lead2, lead3, secretary()], 'main lead listed after other leads': [lead2, lead3, main, secretary()] }

  it('707: the slot is full, yet nobody rides in "+N more" (leads and the Secretary are never hidden)', () => {
    expect(model(orders['main lead listed first'], 2).capped ?? []).toEqual([])
  })
  it.each(Object.entries(orders).flatMap(([name, agents]) => [2, 3].map(cols => [name, cols, agents] as const)))('%s, %i cells: the main lead and the Secretary beside it are drawn', (_name, cols, agents) => {
    const m = model([...agents], cols)
    expect(drawn(m)).toContain('main')
    expect(drawn(m)).toContain('sec')
    expect(m.capped ?? []).not.toContain('node:["pane","sec"]')
    expect(m.nodes.find(n => n.agent?.paneId === 'sec')?.pairedWith?.paneId).toBe('main')
  })
})

describe('683 r2 a one-cell Leads area still draws the Secretary beside the main lead', () => {
  const lead = (paneId: string, extra: Partial<HomeAgent> = {}) => base(paneId, { title: paneId, agentIdentity: { name: paneId, role: 'Lead', source: 'user' }, ...extra })
  const model = (agents: HomeAgent[]) => homeMapModel([], agents, [], { slotOf: key => key === 'p::@leadership' ? { cols: 1, rows: 1, cellW: 300 } : undefined })
  const drawn = (m: ReturnType<typeof model>) => m.nodes.filter(n => n.kind === 'agent').map(n => n.agent?.paneId)
  it.each([['live and idle', {}], ['asleep', { asleep: true, archivedAt: OLD }]])('a %s Secretary is drawn with the main lead, not in "+N"', (_n, extra) => {
    const m = model([lead('main', { mainLead: true }), secretary(extra as Partial<HomeAgent>)])
    expect(drawn(m)).toEqual(expect.arrayContaining(['main', 'sec']))
    expect(m.capped ?? []).not.toContain('node:["pane","sec"]')
  })
  it.each([['live and idle', {}], ['asleep', { asleep: true, archivedAt: OLD }]])('an earlier helper paired with the same lead does not push a %s Secretary out', (_n, extra) => {
    const helper = base('helper', { title: 'Helper', spawnedBy: 'main', agentIdentity: { name: 'Helper', role: 'Consultant', source: 'user' } })
    const m = model([lead('main', { mainLead: true }), helper, secretary(extra as Partial<HomeAgent>)])
    expect(drawn(m)).toEqual(expect.arrayContaining(['main', 'sec']))
    expect(m.capped ?? []).not.toContain('node:["pane","sec"]')
    expect(m.capped).toContain('node:["pane","helper"]')
  })
  it('707: another lead in the one-cell area is a compact row under the cell, not capped', () => {
    const m = model([lead('main', { mainLead: true }), lead('lead2'), secretary()])
    expect(drawn(m)).toEqual(expect.arrayContaining(['main', 'sec', 'lead2']))
    expect(m.capped ?? []).toEqual([])
  })
})

describe('683 r3 the one-cell Leads box keeps its saved size and holds both cards', () => {
  it('the slot stays 1 x 1, the Secretary is stacked under the main lead inside the cell, the group box is unchanged', async () => {
    const { slotBox, SHARED_ROW_H, SLOT_ROW } = await import('./group-slots')
    const lead = base('main', { title: 'main', mainLead: true, agentIdentity: { name: 'main', role: 'Lead', source: 'user' } })
    const saved = { cols: 1, rows: 1, cellW: 300 }
    const m = homeMapModel([], [lead, secretary()], [], { slotOf: k => k === 'p::@leadership' ? saved : undefined })
    const g = m.groups.find(x => x.kind === 'group' && x.leadership)
    expect(g?.slot).toEqual(saved)
    expect(m.nodes.find(n => n.agent?.paneId === 'main')?.sharedCell).toBe(0)
    expect(m.nodes.find(n => n.agent?.paneId === 'sec')?.sharedCell).toBe(1)
    expect(slotBox(0, 0, saved)).toEqual(slotBox(0, 0, g!.slot!))
    // two compact rows and the gap fit the cell's height
    expect(2 * SHARED_ROW_H + 8).toBeLessThanOrEqual(SLOT_ROW - 8)
  })
})

// 707 supersedes the paging and Find behaviour 683 r3 gave a one-cell Leads box (every other lead paged out): a lead is never
// hidden now, so no page or Find view exists for them (leads-never-hidden.707.test.ts). What stays: the pair share the cell.
describe('683 r3 / 707 the Secretary shares the one cell with the lead the map picks', () => {
  const lead = (paneId: string, extra: Partial<HomeAgent> = {}) => base(paneId, { title: paneId, agentIdentity: { name: paneId, role: 'Lead', source: 'user' }, state: 'working', ...extra })
  const model = (roster: HomeAgent[], page = 0) => homeMapModel([], roster, [], { slotOf: k => k === 'p::@leadership' ? { cols: 1, rows: 1, cellW: 300 } : undefined, compactOf: () => true, slotPage: () => page })
  const cellOf = (m: ReturnType<typeof model>) => m.nodes.filter(n => n.kind === 'agent' && n.sharedCell !== undefined).map(n => [n.agent?.paneId, n.sharedCell])
  it('page after page, the lead and the Secretary are the two compact rows of the cell', () => {
    for (const page of [0, 1, 2]) expect(cellOf(model([lead('main', { mainLead: true }), lead('l2'), lead('l3'), secretary()], page))).toEqual([['main', 0], ['sec', 1]])
  })
  it('with no mainLead flag, the lead the map picks (recent work) shares the cell with the Secretary', () => {
    expect(cellOf(model([lead('l1'), lead('l2', { lastWorkAt: NOW }), lead('l3'), secretary()]))).toEqual([['l2', 0], ['sec', 1]])
  })
})
