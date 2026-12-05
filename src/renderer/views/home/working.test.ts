/** hr-live-2 §6: working members surface through a collapsed group (header accent, 30 s linger; L2c: never re-laid-out), working is the
 *  next LOD up, header counts pick their agents, `⏱ since` is numbers only. */
import { CARD_CLASSES } from '../../lib/card-class'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HOME_LOD, packGroup, STOP_MID, type LodGroup } from '../../lib/home-lod'
import { homeContainers } from '../home-containers'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { groupKeyOf, sinceLabel, SURFACE_LINGER_MS, surfacedGroups, useSurfacedGroups, workingGroupKeys } from './working'

const agent = (i: number, group: string, state = 'idle'): HomeAgent => ({ paneId: `p${i}`, sessionId: `p${i}`, tabId: `t${i}`, title: `Agent ${i}`, state, projectId: 'proj', projectName: 'Proj', group })
const KEY = 'proj::Backend'

describe('surfacedGroups', () => {
  it('a collapsed group with a working member surfaces; one without does not', () => {
    const last = new Map<string, number>()
    const r = surfacedGroups([KEY, 'proj::Docs'], workingGroupKeys([agent(1, 'Backend', 'working'), agent(2, 'Docs')]), last, 1000)
    expect(r.keys).toEqual([KEY]); expect(r.nextCheckAt).toBeNull(); expect(last.get(KEY)).toBe(1000)
  })
  it('lingers 30 s after the last member goes idle, then rolls back up', () => {
    const last = new Map<string, number>([[KEY, 1000]])
    const none = new Set<string>()
    expect(surfacedGroups([KEY], none, last, 1000 + SURFACE_LINGER_MS - 1)).toEqual({ keys: [KEY], nextCheckAt: 1000 + SURFACE_LINGER_MS })
    expect(surfacedGroups([KEY], none, last, 1000 + SURFACE_LINGER_MS)).toEqual({ keys: [], nextCheckAt: null })
    expect(last.has(KEY)).toBe(false)
    expect(SURFACE_LINGER_MS).toBe(30_000)
  })
  it('an expanded group never surfaces (nothing to surface through)', () => {
    expect(surfacedGroups([], workingGroupKeys([agent(1, 'Backend', 'working')]), new Map(), 0).keys).toEqual([])
  })
  it('group keys match the map model (project id, then name, "Ungrouped" for none)', () => {
    expect(groupKeyOf({ projectId: 'proj', group: ' Backend ' })).toBe('proj::Backend')
    expect(groupKeyOf({ projectId: null, projectName: 'Loose', group: null })).toBe('Loose::Ungrouped')
  })
})

describe('useSurfacedGroups', () => {
  it('keeps array identity while unchanged and re-checks when the linger ends', async () => {
    let now = 10_000
    const working = [agent(1, 'Backend', 'working')]
    const { result, rerender } = renderHook(({ agents, now }: { agents: HomeAgent[]; now: number }) => useSurfacedGroups(agents, [KEY], now), { initialProps: { agents: working, now } })
    const first = result.current
    expect(first).toEqual([KEY])
    rerender({ agents: working, now: now + 5 })
    expect(result.current).toBe(first)
    // Goes idle: still surfaced (linger), with a re-check scheduled at the linger's end.
    now += 10
    rerender({ agents: [agent(1, 'Backend')], now })
    expect(result.current).toEqual([KEY])
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(result.current).toEqual([KEY])
  })
})

describe('the map model with surfacedGroups', () => {
  const agents = [agent(1, 'Backend', 'working'), agent(2, 'Backend'), agent(3, 'Backend'), agent(4, 'Docs')]
  it('a surfaced collapsed group stays collapsed (L2c): marked surfaced, counts intact, no member laid out, same box as unsurfaced', () => {
    const m = homeMapModel([], agents, [], { collapsedGroups: [KEY], surfacedGroups: [KEY] })
    const g = m.groups.find(g => g.kind === 'group' && g.key === KEY)!
    expect(g.collapsed).toBe(true); expect(g.surfaced).toBe(true)
    expect(g.activity).toMatchObject({ total: 3, active: 1, idle: 2 })
    expect(m.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Backend')).toHaveLength(0)
    expect(m.nodes.find(n => n.kind === 'group' && n.group?.key === KEY)).toBeDefined()
    const key = 'header:["group","proj::Backend"]', plain = homeMapModel([], agents, [], { collapsedGroups: [KEY] })
    expect(homeContainers(m, { [`${key}:expanded`]: { width: 900, height: 700 } }).find(c => c.key === key)).toEqual(homeContainers(plain, { [`${key}:expanded`]: { width: 900, height: 700 } }).find(c => c.key === key))
  })
  it('without a working member the same collapsed group is not marked, whatever surfacedGroups says', () => {
    const m = homeMapModel([], agents.map(a => ({ ...a, state: 'idle' })), [], { collapsedGroups: [KEY], surfacedGroups: [KEY] })
    const g = m.groups.find(g => g.kind === 'group' && g.key === KEY)!
    expect(g.collapsed).toBe(true); expect(g.surfaced).toBeUndefined()
  })
})

describe('LOD: working is the next level up', () => {
  // §11.3c (founder, 21 Sep): `working` is a size class of its OWN, above the idle lead card — "a busy thing is never
  // smaller than an idle one". Until 179 a working member shared the worker card, which is how the founder's screenshot
  // ended up with a working agent drawn smaller than the idle chip beside it.
  it('at Mid a working member takes the working class — bigger than an idle member of the same relevance band, and above it', () => {
    const g: LodGroup = { key: 'k', projectKey: 'p', x: 0, y: 0, w: 1200, h: 800, members: [
      { id: 'w', x: 100, y: 100, r: HOME_LOD.relevance.working, working: true },
      { id: 'i', x: 400, y: 100, r: HOME_LOD.relevance.working },
    ] }
    const places = packGroup(g, STOP_MID)
    expect(places.get('w')!.rep).toBe('card'); expect(places.get('i')!.rep).toBe('card')
    expect(places.get('w')!.wPx).toBe(CARD_CLASSES.working.w); expect(places.get('i')!.wPx).toBe(CARD_CLASSES.worker.w)
    expect(places.get('w')!.wPx!).toBeGreaterThan(CARD_CLASSES.lead.w)
    expect(places.get('w')!.wPx!).toBeGreaterThan(places.get('i')!.wPx!)
    expect(places.get('w')!.y).toBeLessThanOrEqual(places.get('i')!.y)
  })
})

describe('sinceLabel', () => {
  it('numbers only', () => {
    expect(sinceLabel(0, 42_000)).toBe('42s'); expect(sinceLabel(0, 5 * 60_000)).toBe('5m'); expect(sinceLabel(0, 65 * 60_000)).toBe('1h 05m'); expect(sinceLabel(0, 30 * 3_600_000)).toBe('1d')
  })
})
