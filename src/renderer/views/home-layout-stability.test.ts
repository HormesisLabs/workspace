/** L2c layout-stability (founder 17 Sep: "project containers just move on their own"; GUIDELINES §30.14): nothing on the
 *  map moves unless the human moves it. 30 s of live churn on the founder's real layout — statuses flipping (members of
 *  collapsed groups included, with the real 30 s linger), awaiting, interactions, an agent added, one archived, a new
 *  project — leaves every container and card that was there exactly where it was. */
import { describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { readLayout } from './home-layout'
import { diff, frame, mount, next, NOW, overlaps, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { homeContainers } from './home-containers'
import { surfacedGroups, workingGroupKeys } from './home/working'

const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], recent: Object.fromEntries(captured140.agents.map(a => [a.tabId!, NOW - 3_600_000])) } })
const groupOf = (a: HomeAgent) => `${a.projectId}::${a.group?.trim() || 'Ungrouped'}`
/** A member of an expanded, non-lead group: where a new agent of the same group lands. */
const expandedMember = (s: Scene) => { const collapsed = new Set(s.options.collapsedGroups); return s.agents.find(a => a.group && a.group !== 'Lead' && !collapsed.has(groupOf(a)))! }
/** Changes to what existed at t0, minus what was deliberately removed. */
const moved = (t0: Frame, f: Frame, gone: string[] = []) => diff(t0, f).changed.filter(c => !gone.some(g => c.key.includes(g)))
/** Same top: a hugging container drawn around whatever cards remain after an archive (GAPS 23). */
const rehugged = (c: ReturnType<typeof moved>[number]) => !!c.before && !!c.after && c.after.top === c.before.top
/** Same top-left, no smaller: a hugging container growing around an arrival (GAPS 23). */
const grewInPlace = (c: ReturnType<typeof moved>[number]) => !!c.before && !!c.after && c.after.top === c.before.top && c.after.left === c.before.left && c.after.right >= c.before.right && c.after.bottom >= c.before.bottom
/** The rect key is the archived card's group or its project. */
const holds = (_t0: Frame, key: string, group: string) => key === `group:header:["group","${group}"]` || key === `project:header:["project","${group.split('::')[0]}"]`
const describeMoves = (m: ReturnType<typeof moved>) => m.slice(0, 4).map(c => `${c.key} ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`).join('\n')

describe('30 s of live churn on the real layout', () => {
  it('status flips (incl. collapsed-group members), awaiting, interactions, an arrival, an archive and a new project: zero rect changes', () => {
    let s = founder()
    const t0 = mount(s), last = new Map<string, number>(), collapsedMembers = s.agents.filter(a => s.options.collapsedGroups!.includes(groupOf(a))).length
    expect(collapsedMembers, 'the fixture has members in collapsed groups').toBeGreaterThan(10)
    let surfacedSeen = 0, archived = '', archivedGroup = ''
    for (let t = 1; t <= 30; t++) {
      const now = NOW + t * 1000
      let agents = s.agents.map((a, i) => (i * 7 + t) % 11 === 0 ? { ...a, state: a.state === 'working' ? 'idle' : 'working' } : (i + t) % 13 === 0 ? { ...a, state: a.state === 'awaiting' ? 'idle' : 'awaiting' } : a)
      if (t === 10) { const src = expandedMember(s); agents = [...agents, { ...src, sessionId: 'churn-new', paneId: 'churn-new', tabId: 'churn-new', title: 'New agent', state: 'working' }] }
      if (t === 20) { const gone = expandedMember(s); archived = gone.paneId!; archivedGroup = groupOf(gone); agents = agents.filter(a => a.paneId !== gone.paneId) }
      if (t === 25) { const src = expandedMember(s); agents = [...agents, { ...src, projectId: 'aaa-new', projectName: 'AAA New', group: 'Backend', sessionId: 'churn-p', paneId: 'churn-p', tabId: 'churn-p', title: 'New project agent', state: 'working' }] }
      const surfaced = surfacedGroups(s.options.collapsedGroups!, workingGroupKeys(agents), last, now).keys
      surfacedSeen += surfaced.length
      const recent = { ...s.options.recent, [agents[(t * 5) % agents.length].tabId!]: now }
      s = next(s, { agents, options: { now, surfacedGroups: surfaced, recent } })
      // The archived card is gone and its own group and project may shrink around the gap (top-left fixed); nothing else changes.
      // GAPS 23: the arrival's group hugs it (and its project the group) — grown in place, top-left fixed; nothing else.
      const arrivalGroup = t >= 10 ? groupOf(expandedMember(s)) : ''
      // GAPS 23: the archived card's group (and its project) re-hugs the cards that remain — its top stays; the box is theirs.
      const f = frame(s), m = moved(t0, f, archived ? [archived] : []).filter(c => !(archived && rehugged(c) && holds(t0, c.key, archivedGroup))).filter(c => !(arrivalGroup && grewInPlace(c) && holds(t0, c.key, arrivalGroup)))
      expect(m, `t=${t}s: ${m.length} rects changed\n${describeMoves(m)}`).toEqual([])
      const projects = [...f.rects].filter(([k]) => k.startsWith('project:'))
      expect(overlaps(projects), `t=${t}s project overlaps`).toEqual([])
    }
    expect(surfacedSeen, 'collapsed groups were surfaced during the churn').toBeGreaterThan(0)
  })
})

describe('surfacing a collapsed group is a header accent, never a layout change', () => {
  it('a collapsed group with a working member stays collapsed (its compact box), marked surfaced; idle, it is not marked', () => {
    const agents: HomeAgent[] = [1, 2, 3].map(i => ({ sessionId: `s${i}`, paneId: `p${i}`, tabId: `t${i}`, projectId: 'proj', projectName: 'Proj', group: 'Backend', title: `Agent ${i}`, state: i === 1 ? 'working' : 'idle' }))
    const key = 'proj::Backend', header = 'header:["group","proj::Backend"]'
    const on = homeMapModel([], agents, [], { collapsedGroups: [key], surfacedGroups: [key] }), off = homeMapModel([], agents, [], { collapsedGroups: [key] })
    const g = on.groups.find(g => g.kind === 'group' && g.key === key)!
    expect(g.collapsed).toBe(true); expect(g.surfaced).toBe(true); expect(g.activity).toMatchObject({ total: 3, active: 1, idle: 2 })
    expect(on.nodes.filter(n => n.kind === 'agent')).toHaveLength(0)
    expect(homeContainers(on, {}).find(c => c.key === header)).toEqual(homeContainers(off, {}).find(c => c.key === header))
    const idle = homeMapModel([], agents.map(a => ({ ...a, state: 'idle' })), [], { collapsedGroups: [key], surfacedGroups: [key] })
    expect(idle.groups.find(g => g.kind === 'group' && g.key === key)!.surfaced).toBeUndefined()
  })
})

describe('arrivals take free room; they never displace what was there', () => {
  it('a new project lands clear of every existing project, which stay exactly put', () => {
    let s = founder(); const t0 = mount(s), src = expandedMember(s)
    s = next(s, { agents: [...s.agents, { ...src, projectId: 'aaa-new', projectName: 'AAA New', group: 'Backend', sessionId: 'n', paneId: 'n', tabId: 'n', title: 'New', state: 'working' }] })
    const f = mount(s)
    expect(moved(t0, f), describeMoves(moved(t0, f))).toEqual([])
    expect(overlaps([...f.rects].filter(([k]) => k.startsWith('project:')))).toEqual([])
    expect(f.rects.has('project:header:["project","aaa-new"]')).toBe(true)
  })
  it('a new group lands below its older siblings; the older groups of its project keep their rects', () => {
    let s = founder(); const t0 = mount(s), src = expandedMember(s)
    s = next(s, { agents: [...s.agents, { ...src, group: 'Brandnew', sessionId: 'g', paneId: 'g', tabId: 'g', title: 'New', state: 'working' }] })
    const f = mount(s), mine = (k: string) => k.startsWith(`group:header:["group","${src.projectId}::`)
    const changed = moved(t0, f).filter(c => mine(c.key))
    expect(changed, describeMoves(changed)).toEqual([])
    expect(overlaps([...f.rects].filter(([k]) => mine(k)))).toEqual([])
  })
  it('arrival order is saved with the anchor and survives a restart with a different first-seen order and width', () => {
    let s = founder(); mount(s); const src = expandedMember(s)
    s = next(s, { agents: [...s.agents, { ...src, projectId: 'aaa-new', projectName: 'AAA New', group: 'Backend', sessionId: 'n', paneId: 'n', tabId: 'n', title: 'New', state: 'working' }, { ...src, group: 'Brandnew', sessionId: 'g', paneId: 'g', tabId: 'g', title: 'New 2', state: 'idle' }] })
    const before = mount(s)
    expect(s.layout.positions['header:["project","aaa-new"]'].seq).toBeGreaterThan(0)
    const restarted: Scene = { ...s, agents: [...s.agents].reverse(), layout: readLayout(JSON.stringify(s.layout)), options: { ...s.options, order: undefined, layoutWidth: 1180 } }
    expect(restarted.layout.positions['header:["project","aaa-new"]'].seq).toBe(s.layout.positions['header:["project","aaa-new"]'].seq)
    const after = mount(restarted)
    expect(diff(before, after).changed, describeMoves(diff(before, after).changed)).toEqual([])
  })
})
