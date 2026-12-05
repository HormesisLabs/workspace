/** 266 B1 (HEIGHT.md, founder: "why do we have such stupid height?"): the founder's HormesisWorkspace project is one
 *  2-card-wide column with every group stacked under the last, and every container in it is placed by hand. Arrange keeps a
 *  hand-placed container as a rigid block, so it never re-flows that column. "Re-arrange all" does: groups go side by side
 *  to the viewport's shape, hand placement is released (Inspector pins and locks still hold), and it is a fixed point —
 *  Arrange or Re-arrange all again moves nothing (235). Real pipeline: the hook's write, then the map's render. */
import { describe, expect, it } from 'vitest'
import { arrangeHomeLayout, PROJECT_ASPECT_BAND, projectAspectBand, rearrangeAllHomeLayout, resetHomeLayout } from './home-layout-engine'
import { ARRANGE_READABLE_ZOOM } from './home-camera'
import { headerLayoutKey } from './home-layout'
import { agent, describe_, diff, drag, frame, mount, overlaps, rawModel, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'

const AREA = { width: 1272, height: 845 }
const GROUPS = ['Lead', 'Backend', 'Frontend', 'Marketing', 'Ops', 'Research', 'Testing', 'Design', 'Infra', 'Docs']
/** The founder's shape at small scale: one project, ten groups, laid out for a narrow map (one column), then every
 *  container hand-placed (FINDINGS: 37 of 69 headers `manual`, every HW group). */
function founderColumn(pin?: string): Scene {
  const agents = GROUPS.flatMap((g, gi) => Array.from({ length: g === 'Lead' ? 2 : 2 + gi % 4 }, (_, i) => agent(`${g.toLowerCase()}-${i}`, 'hw', g, i % 3 ? 'idle' : 'working')))
  agents.push(agent('bb-0', 'birdbite', 'Ops'), agent('bb-1', 'birdbite', 'Ops', 'idle'))
  let s = scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 } })
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  let f = mount(s)
  // Hand-stack HW's groups in one column under the first, as the founder's saved layout has them (HEIGHT.md).
  const hwGroups = () => [...f.rects].filter(([k]) => k.startsWith('group:') && k.includes('"hw::')).sort((a, b) => a[1].top - b[1].top || a[1].left - b[1].left)
  const left = Math.min(...hwGroups().map(([, r]) => r.left))
  let y = Math.min(...hwGroups().map(([, r]) => r.top))
  for (const [key] of hwGroups()) {
    const r = f.rects.get(key)!
    s = drag(s, f.model, key.slice('group:'.length), { x: left - r.left, y: y - r.top })
    f = mount(s)
    y += f.rects.get(key)!.bottom - f.rects.get(key)!.top + 24
  }
  for (const [key, e] of Object.entries(s.layout.positions)) if (key.startsWith('header:')) s.layout.positions[key] = { ...e, manual: true }
  if (pin) s.layout.positions[pin] = { ...s.layout.positions[pin], manual: true }
  mount(s)
  return s
}
const hw = headerLayoutKey('project', 'hw')
const box = (f: Frame, key: string) => f.rects.get(`project:${key}`)!
const size = (r: { left: number; right: number; top: number; bottom: number }) => ({ w: r.right - r.left, h: r.bottom - r.top })
const arrange = (s: Scene): Frame => { s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree', pinned: k => s.layout.positions[k]?.manual === true }).layout; frame(s); return frame(s) }
const rearrange = (s: Scene, pinned: (k: string) => boolean = () => false): Frame => { s.layout = rearrangeAllHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree', pinned }).layout; frame(s); return frame(s) }
const siblings = (f: Frame, kind: string) => [...f.rects].filter(([k]) => k.startsWith(`${kind}:`))

describe('266 B1 · Re-arrange all re-flows hand-placed containers', () => {
  it('Arrange keeps the hand-placed column (the cause); Re-arrange all lays its groups side by side to the viewport', () => {
    const s = founderColumn()
    const column = size(box(mount(s), hw))
    expect(column.h / column.w, 'fixture: a tall column').toBeGreaterThan(2)
    const kept = size(box(arrange(s), hw))
    expect(kept, 'Arrange leaves a hand-placed project as it is').toEqual(column)
    const after = size(box(rearrange(s), hw))
    expect(after.h, `height ${column.h} → ${after.h}`).toBeLessThan(column.h / 2)
    // The reference is Reset's wide tree (HEIGHT.md: 3056 × 826 on the founder's fleet): the same shape, without dropping pins.
    const ref = founderColumn(); ref.layout = resetHomeLayout(rawModel(ref), ref.layout.viewport, AREA, { mode: 'tree' }); mount(ref)
    expect(after, 'the shape Reset gives').toEqual(size(box(mount(ref), hw)))
  })
  it('no overlaps after it: projects, groups (per project) and cards (per group)', () => {
    const s = founderColumn(), f = rearrange(s)
    expect(overlaps(siblings(f, 'project'))).toEqual([])
    const groups = siblings(f, 'group'), byProject = new Map<string, typeof groups>()
    for (const g of groups) { const p = (JSON.parse(g[0].slice('group:header:'.length)) as string[])[1].split('::')[0]; byProject.set(p, [...(byProject.get(p) ?? []), g]) }
    for (const list of byProject.values()) expect(overlaps(list)).toEqual([])
    const cards = siblings(f, 'agent')
    expect(overlaps(cards)).toEqual([])
  })
  it('hand placement is released (no manual flag left), so a later Arrange keeps flowing it', () => {
    const s = founderColumn()
    expect(Object.values(s.layout.positions).some(e => e.manual)).toBe(true)
    rearrange(s)
    expect(Object.entries(s.layout.positions).filter(([, e]) => e.manual).map(([k]) => k)).toEqual([])
  })
  it('an Inspector pin (a constraint) still holds: the pinned group keeps its place in its project', () => {
    const pinKey = headerLayoutKey('group', 'hw::Testing')
    // A pin holds the anchor relative to its parent's (the engine's contract, `LayoutItem.pinned`); the project itself re-flows.
    const offset = (sc: Scene) => { const g = sc.layout.positions[pinKey], p = sc.layout.positions[hw]; return { x: g.x - p.x, y: g.y - p.y } }
    const s = founderColumn(); mount(s); const before = offset(s)
    rearrange(s, k => k === pinKey)
    expect(offset(s)).toEqual(before)
    expect(s.layout.positions[pinKey]?.manual, 'a pinned key keeps its flag').toBe(true)
  })
  it('a fixed point: Re-arrange all again, or Arrange after it, moves nothing (235)', () => {
    const s = founderColumn(), first = rearrange(s), saved = JSON.stringify(s.layout.positions)
    for (let n = 2; n <= 4; n++) {
      const again = n % 2 ? arrange(s) : rearrange(s), { changed, added } = diff(first, again)
      expect(changed, `click ${n} moved:\n${describe_(changed)}`).toEqual([])
      expect(added).toEqual([])
      expect(JSON.stringify(s.layout.positions), `click ${n}: saved positions changed`).toBe(saved)
    }
  })
})

describe('266 B2 · groups are packed most active first', () => {
  it('a small working group comes before bigger quiet ones (reading order: top, then left)', () => {
    const agents = [
      ...Array.from({ length: 6 }, (_, i) => agent(`big-${i}`, 'hw', 'Big', 'idle')),
      ...Array.from({ length: 4 }, (_, i) => agent(`mid-${i}`, 'hw', 'Mid', 'idle')),
      agent('live-0', 'hw', 'Live', 'working'),
    ]
    const s = scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 } })
    mount(s)
    const f = arrange(s)
    const order = siblings(f, 'group').sort((a, b) => a[1].top - b[1].top || a[1].left - b[1].left).map(([k]) => (JSON.parse(k.slice('group:header:'.length)) as string[])[1])
    expect(order[0]).toBe('hw::Live')
  })
})

describe('266 B5 · a narrow (phone) map stays readable', () => {
  const build = (width: number) => {
    const agents = GROUPS.flatMap((g, gi) => Array.from({ length: g === 'Lead' ? 2 : 2 + gi % 4 }, (_, i) => agent(`${g.toLowerCase()}-${i}`, 'hw', g, i % 3 ? 'idle' : 'working')))
    agents.push(agent('bb-0', 'birdbite', 'Ops'), agent('bb-1', 'birdbite', 'Ops', 'idle'))
    const s = scene({ runs: [], agents, receipts: [], options: { layoutWidth: width } }); mount(s); return s
  }
  const mapBox = (f: Frame) => { const all = [...f.rects.values()]; return { w: Math.max(...all.map(v => v.right)) - Math.min(...all.map(v => v.left)), h: Math.max(...all.map(v => v.bottom)) - Math.min(...all.map(v => v.top)) } }
  it('on a 390 × 844 phone the arranged map is no wider than the screen at the readable floor (it scrolls down, not sideways)', () => {
    const phone = { width: 390, height: 844 }, s = build(phone.width)
    s.layout = arrangeHomeLayout(rawModel(s), s.layout, phone, { mode: 'tree' }).layout; mount(s)
    const m = mapBox(frame(s))
    expect(phone.width / (m.w + 48), JSON.stringify(m)).toBeGreaterThanOrEqual(ARRANGE_READABLE_ZOOM)
  })
  it('desktop areas keep the landscape band (the dock-open 700 px map included)', () => {
    expect(projectAspectBand({ width: 700, height: 900 })).toBe(PROJECT_ASPECT_BAND)
    expect(projectAspectBand({ width: 1272, height: 845 })).toBe(PROJECT_ASPECT_BAND)
    expect(projectAspectBand({ width: 390, height: 844 })[1]).toBeLessThanOrEqual(1)
  })
})
