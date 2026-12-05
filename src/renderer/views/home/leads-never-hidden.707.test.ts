/** 707 (founder, 25 Nov, card d78ab94d: "newly opened agents that are leads or secretaries I can't see"; picked "Leads and
 *  Secretaries never hidden"). A lead or a Secretary is exempt from the slot cap of a Leads box: the cells hold the first of them,
 *  the rest draw as compact rows under the cells (the box grows by those rows), pairs and helpers take what is left. Worker groups
 *  keep the cap. Lane D, the guard: across every roster below, no lead or Secretary is ever in `model.capped`. */
import { describe, expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'

const NOW = 1_800_000_000_000
const base = (paneId: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, state: 'idle', projectId: 'p', projectName: 'Project', group: 'Lead', ...extra })
const lead = (paneId: string, extra: Partial<HomeAgent> = {}) => base(paneId, { agentIdentity: { name: paneId, role: 'Lead', source: 'user' }, ...extra })
const secretary = (extra: Partial<HomeAgent> = {}) => base('sec', { title: 'Secretary', perma: true, lastOutputAt: NOW, agentIdentity: { name: 'Secretary', role: 'Secretary', source: 'automatic' }, ...extra })
const pair = (paneId: string, spawnedBy: string) => base(paneId, { agentIdentity: { name: paneId, role: 'Codex pair', source: 'user' }, spawnedBy })
const worker = (paneId: string, group = 'Backend') => base(paneId, { title: paneId, group, state: 'working' })
const key = (id: string) => `node:${JSON.stringify(['pane', id])}`

const model = (agents: HomeAgent[], cols: number, rows: number, opts: { compact?: boolean; page?: number; find?: (a: HomeAgent) => boolean; workerSlot?: boolean } = {}) =>
  homeMapModel([], agents, [], {
    slotOf: k => k === 'p::@leadership' ? { cols, rows, cellW: 300 } : opts.workerSlot && k === 'p::Backend' ? { cols: 1, rows: 1, cellW: 300 } : undefined,
    compactOf: () => !!opts.compact, slotPage: () => opts.page ?? 0, ...(opts.find ? { findMatch: opts.find } : {}),
  })
const drawn = (m: ReturnType<typeof model>) => m.nodes.filter(n => n.kind === 'agent')
const ids = (m: ReturnType<typeof model>) => drawn(m).map(n => n.agent?.paneId)
const leadsGroup = (m: ReturnType<typeof model>) => m.groups.find(g => g.kind === 'group' && g.leadership)!

describe('707 a Leads box draws every lead and Secretary', () => {
  const roster = () => [lead('main', { mainLead: true, state: 'working' }), secretary(), lead('l2', { state: 'working' }), lead('l3')]
  it.each([['loose project', false], ['strict (arranged under 368) project', true]])('2 × 1 box, main + Secretary + 2 leads, %s: all four are drawn', (_n, compact) => {
    const m = model(roster(), 2, 1, { compact })
    expect(ids(m).sort()).toEqual(['l2', 'l3', 'main', 'sec'])
    expect(m.capped ?? []).toEqual([])
    expect(leadsGroup(m).overflow).toBeUndefined()
  })
  it('the first two hold the cells (the main lead, then its Secretary); the others are compact rows under them, the box one row taller', () => {
    const m = model(roster(), 2, 1)
    const by = (id: string) => drawn(m).find(n => n.agent?.paneId === id)!
    expect([by('main').extraRow, by('sec').extraRow]).toEqual([undefined, undefined])
    expect([by('l2').extraRow, by('l3').extraRow]).toEqual([0, 1])
    expect(leadsGroup(m).slot).toMatchObject({ cols: 2, rows: 1, compact: 1 })
  })
  it('a new lead is not pushed out by a Codex pair that keeps its partner\'s cell (HormesisWorkspace Leads 2 × 1)', () => {
    const m = model([lead('main', { mainLead: true }), pair('cpair', 'main'), lead('fresh', { state: 'working' })], 2, 1)
    expect(ids(m)).toContain('fresh')
    expect(ids(m)).toContain('main')
    // the pair needs a free cell: with none it rides behind the chip, never a lead
    expect(m.capped).toEqual([key('cpair')])
  })
  it('a lone Secretary beside a full box of leads is drawn', () => {
    const m = model([lead('a', { mainLead: true }), lead('b'), lead('c'), secretary()], 1, 1)
    expect(ids(m)).toContain('sec')
    expect(m.capped ?? []).toEqual([])
  })
  it('1 × 1 with the main lead, its Secretary and a third lead: the pair share the cell (683), the third is a compact row', () => {
    const m = model([lead('main', { mainLead: true }), secretary(), lead('l3')], 1, 1)
    const by = (id: string) => drawn(m).find(n => n.agent?.paneId === id)!
    expect([by('main').sharedCell, by('sec').sharedCell, by('l3').extraRow]).toEqual([0, 1, 0])
    expect(leadsGroup(m).slot).toMatchObject({ cols: 1, rows: 1, compact: 1 })
  })
  it('paging and Find leave the leads alone: every lead and Secretary stays drawn on any page and under Find', () => {
    for (const page of [0, 1, 2]) expect(ids(model(roster(), 2, 1, { compact: true, page })).sort()).toEqual(['l2', 'l3', 'main', 'sec'])
    const found = model(roster(), 2, 1, { compact: true, find: a => a.paneId === 'sec' || a.paneId === 'l3' })
    expect(ids(found).sort()).toEqual(['l2', 'l3', 'main', 'sec'])
  })
  it('a roomy box changes nothing: no extra rows, no growth', () => {
    const m = model(roster(), 2, 3)
    expect(drawn(m).every(n => n.extraRow === undefined)).toBe(true)
    expect(leadsGroup(m).slot?.compact).toBeUndefined()
  })
})

describe('707 worker groups keep the cap', () => {
  it('a 1 × 1 Backend box with two workers still draws one and caps the other', () => {
    const m = model([lead('main', { mainLead: true }), worker('w1'), worker('w2')], 1, 1, { workerSlot: true, compact: true })
    expect(ids(m).filter(i => i?.startsWith('w'))).toHaveLength(1)
    expect(m.capped).toHaveLength(1)
  })
})

describe('707 D: no lead or Secretary is ever in model.capped', () => {
  const leadIds = new Set(['main', 'l2', 'l3', 'l4', 'sec'])
  const rosters: Array<[string, () => HomeAgent[]]> = [
    ['main + Secretary + 3 leads', () => [lead('main', { mainLead: true }), secretary(), lead('l2'), lead('l3'), lead('l4')]],
    ['no main flag, Secretary listed first', () => [secretary(), lead('l2'), lead('l3', { lastWorkAt: NOW }), lead('main')]],
    ['pairs of every lead', () => [lead('main', { mainLead: true }), pair('p1', 'main'), lead('l2'), pair('p2', 'l2'), secretary()]],
    ['asleep Secretary, working lead', () => [lead('main', { mainLead: true }), secretary({ asleep: true }), lead('l2', { state: 'working' })]],
  ]
  for (const [name, mk] of rosters) for (const [cols, rows] of [[1, 1], [2, 1], [1, 2], [2, 2]]) for (const compact of [false, true]) for (const page of [0, 1])
    it(`${name}, ${cols} × ${rows}, ${compact ? 'strict' : 'loose'}, page ${page}`, () => {
      const m = model(mk(), cols, rows, { compact, page, workerSlot: true })
      for (const k of m.capped ?? []) expect(leadIds.has(JSON.parse(k.slice(5))[1])).toBe(false)
      for (const a of mk()) if (leadIds.has(a.paneId!)) expect(ids(m)).toContain(a.paneId)
    })
})

describe('707 the Leads box grows by its compact rows, and saves them', () => {
  it('slotBox is one compact row (36 + gap) taller per row, compactCell sits under the cells', async () => {
    const { slotBox, compactCell, SHARED_ROW_H, SLOT_GAP, SLOT_ROW, SLOT_HEAD } = await import('./group-slots')
    const slot = { cols: 2, rows: 1, cellW: 300 }
    expect(slotBox(0, 0, { ...slot, compact: 2 }).bottom - slotBox(0, 0, slot).bottom).toBe(2 * (SHARED_ROW_H + SLOT_GAP))
    const c = compactCell(0, 0, { ...slot, compact: 1 }, 0), b = slotBox(0, 0, { ...slot, compact: 1 })
    expect(c.y).toBe(b.top + SLOT_HEAD + SLOT_ROW + SHARED_ROW_H / 2)
    expect(c.y + SHARED_ROW_H / 2).toBeLessThanOrEqual(b.bottom)
  })
  it('the membership pass saves the compact rows, keeps the cells, and drops them when the leads go', async () => {
    const { withSlotOccupancy } = await import('../home-layout-engine')
    const { headerLayoutKey, readLayout } = await import('../home-layout')
    const key = headerLayoutKey('group', 'p::@leadership')
    const layout = { version: 1, positions: {}, slots: { [key]: { cols: 2, rows: 1, cellW: 300 } } } as never
    const full = model([lead('main', { mainLead: true }), secretary(), lead('l2'), lead('l3')], 2, 1)
    const saved = withSlotOccupancy(full, layout)
    expect(saved.slots?.[key]).toMatchObject({ cols: 2, rows: 1, compact: 1 })
    expect(readLayout(JSON.stringify(saved)).slots?.[key]?.compact).toBe(1)
    const small = model([lead('main', { mainLead: true }), secretary()], 2, 1)
    expect(withSlotOccupancy(small, saved).slots?.[key]?.compact).toBeUndefined()
  })
})
