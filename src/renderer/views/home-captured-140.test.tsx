/** founder.141 containers hotfix: the founder's installed-140 Home storage (captured read-only, anonymised) and
 *  Kip B.'s two reproductions on 140 code. A header is always its container's top-left; nothing overlaps; a collapsed
 *  group is a compact container at header height. */
import { describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { layoutViolations } from './home-captured-138.fixtures'
import { homeContainers, type HomeContainer } from './home-containers'
import { headerLayoutKey, nodeLayoutKey, readLayout } from './home-layout'
import { drag, frame, mount, NOW, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'
import { COLLAPSED_GROUP_WIDTH, contentBox, type Rect } from './home-traffic'

const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], recent: Object.fromEntries(captured140.agents.map(a => [a.tabId!, NOW - 3_600_000])) } })
const inside = (outer: Rect, inner: Rect, t = 1) => inner.left >= outer.left - t && inner.top >= outer.top - t && inner.right <= outer.right + t && inner.bottom <= outer.bottom + t

/** Kip B.'s checks 1–3 on the model: the header strip (as HomeActivityMap draws it) is its container's top-left,
 *  groups lie inside their project, cards inside their group, no sibling overlaps. */
function headerViolations(f: Frame, sizes: Scene['layout']['sizes']) {
  const containers = homeContainers(f.model, sizes), byKey = new Map(containers.map(c => [c.key, c])), issues: string[] = []
  for (const g of f.model.groups) {
    const c = byKey.get(headerLayoutKey(g.kind, g.key)); if (!c) continue
    const header = g.kind === 'project' ? { x: (g.x ?? 0) + 24, y: g.y - 22 } : { x: (g.x ?? 0) + 24, y: g.y - 4 }
    if (header.y < c.top - 12 || header.y > c.top + 20) issues.push(`header-not-at-top ${c.key} dy=${header.y - c.top}`)
    if (header.x < c.left - 8 || header.x > c.left + 60) issues.push(`header-not-at-left ${c.key} dx=${header.x - c.left}`)
    if (g.kind === 'group') { const p = byKey.get(headerLayoutKey('project', g.projectKey!)); if (p && !inside(p, c)) issues.push(`group-outside-project ${c.key}`) }
  }
  for (const n of f.model.nodes) if (n.kind === 'agent') {
    const c = byKey.get(headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`))
    if (c && !inside(c, contentBox(n), 2)) issues.push(`card-outside-group ${n.id}`)
  }
  return [...issues, ...layoutViolations(f, sizes).siblingOverlaps.map(o => `overlap ${o}`)]
}

describe("founder's installed-140 layout", () => {
  it('loads with every header at its container top-left, no overlaps, and no saved entry rewritten', () => {
    const s = founder(), saved = JSON.stringify(s.layout), f = mount(s)
    expect(headerViolations(f, s.layout.sizes)).toEqual([])
    // Migration records the displayed world geometry once. Requiring no new field
    // preserved the old defect: the document had no durable container rectangles.
    // Existing anchors/sizes/fit/camera must remain unchanged, not be re-arranged.
    const { geometry, ...legacy } = s.layout
    expect(geometry).toBeDefined()
    expect(JSON.stringify(legacy)).toBe(saved)
    expect(frame(s).rects).toEqual(f.rects)
  })

  it('the first group sits directly under the project header (no floating header)', () => {
    const s = founder(), f = mount(s), containers = homeContainers(f.model, s.layout.sizes)
    for (const p of f.model.groups.filter(g => g.kind === 'project')) {
      const kids = containers.filter((c: HomeContainer) => c.kind !== 'project' && c.projectKey === p.key)
      if (kids.length) expect(Math.min(...kids.map(k => k.top)) - p.y, p.key).toBeLessThanOrEqual(8 + 32)
    }
  })

  it('a collapsed group is a compact container at header height, not a full-width line', () => {
    const s = founder(), f = mount(s)
    const collapsed = homeContainers(f.model, s.layout.sizes).filter(c => c.sizeKey.endsWith(':collapsed'))
    expect(collapsed.length).toBeGreaterThan(3)
    for (const c of collapsed) { expect(c.bottom - c.top, c.key).toBe(44); expect(c.right - c.left, c.key).toBeLessThanOrEqual(COLLAPSED_GROUP_WIDTH) }
  })
})

describe("Kip B.'s reproductions on 140 code", () => {
  it('(a) dragging a group up and left out of its project keeps the project header at the top-left, across reload', () => {
    const s = founder(), base = mount(s)
    const group = base.model.groups.find(g => g.kind === 'group' && g.projectKey === 'workspace' && g.key.endsWith('@leadership'))!
    const moved = drag(s, base.model, headerLayoutKey('group', group.key), { x: -240, y: -300 }), after = frame(moved)
    expect(headerViolations(after, moved.layout.sizes)).toEqual([])
    const reloaded = mount({ ...moved, layout: readLayout(JSON.stringify(moved.layout)) })
    expect(headerViolations(reloaded, moved.layout.sizes)).toEqual([])
  })

  it('(b) dragging a card above its own group header keeps the header at the top; the card lands under it', () => {
    const s = founder(), base = mount(s)
    const card = base.model.nodes.find(n => n.kind === 'agent' && n.projectKey === 'workspace' && n.leadership)!
    const group = base.model.groups.find(g => g.kind === 'group' && g.key === 'workspace::@leadership')!
    const moved = drag(s, base.model, nodeLayoutKey(card), { x: 0, y: -320 }), after = frame(moved)
    expect(headerViolations(after, moved.layout.sizes)).toEqual([])
    const g = after.model.groups.find(v => v.key === group.key)!, drawn = after.model.nodes.find(n => n.id === card.id)!
    expect(contentBox(drawn).top).toBeGreaterThanOrEqual(g.y + 36 - 4)
  })

  it('an already-drifted layout (first group 330 below its header, groups above it, off-edge x) self-heals on load without writes', () => {
    const s = founder(), key = (k: string) => headerLayoutKey('group', `workspace::${k}`)
    // What installed 140 wrote for the founder: project anchor far above its groups, collapsed groups saved above the leads.
    const lead = s.layout.positions[key('@leadership')]
    lead.y += 330
    for (const [i, k] of ['Testing', 'Design'].entries()) { s.layout.positions[key(k)].y = s.layout.positions[headerLayoutKey('project', 'workspace')].y + 250 + i * 60; s.layout.positions[key(k)].x -= 18 }
    for (const v of Object.values(s.layout.positions)) if (v.parents[1] === key('@leadership')) v.y += 330
    const saved = JSON.stringify(s.layout), f = mount(s)
    expect(headerViolations(f, s.layout.sizes)).toEqual([])
    // Migration records the displayed world geometry once. Requiring no new field
    // preserved the old defect: the document had no durable container rectangles.
    // Existing anchors/sizes/fit/camera must remain unchanged, not be re-arranged.
    const { geometry, ...legacy } = s.layout
    expect(geometry).toBeDefined()
    expect(JSON.stringify(legacy)).toBe(saved)
  })
})
