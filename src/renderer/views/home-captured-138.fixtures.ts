/** founder.138 user's saved Home storage (captured read-only, anonymised) as a layout Scene. Test support only. */
import { captured } from './home-captured-138.data'
import { homeContainers, type HomeContainer } from './home-containers'
import { readLayout } from './home-layout'
import type { HomeAgent } from './home-map-model'
import { contentBox, type Rect } from './home-traffic'
import { NOW, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'

/** Every pane was recently active (as the harness's recentAgentTabs reports), so idle cards stay on the map.
 *  `saved`: only agents the saved layout knows (the user's fleet at capture). `arrivals`: every agent in the
 *  metadata snapshot, so 50 panes arrive into the saved layout. */
export function capturedScene(variant: 'saved' | 'arrivals' = 'saved'): Scene {
  const agents = captured.agents.filter(a => variant === 'arrivals' || a.inLayout).map(({ inLayout: _, ...a }) => a as HomeAgent)
  return scene({ runs: [], agents, receipts: [], layout: readLayout(JSON.stringify(captured.layout)), options: { collapsedGroups: [...captured.collapsedGroups], expandedGroups: [...captured.expandedGroups], recent: Object.fromEntries(agents.map(a => [a.tabId!, NOW - 3_600_000])) } })
}

const overlap = (a: Rect, b: Rect) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
const inside = (outer: Rect, inner: Rect) => inner.left >= outer.left - .5 && inner.top >= outer.top - .5 && inner.right <= outer.right + .5 && inner.bottom <= outer.bottom + .5

/** Geometry the user reported: sibling containers overlapping, cards painting inside a container they do not belong to,
 *  and containers taller than their visible content (collapsed group = its header). */
export function layoutViolations(frame: Frame, sizes?: Parameters<typeof homeContainers>[1]) {
  const containers = homeContainers(frame.model, sizes)
  const parentOf = (c: HomeContainer) => c.kind === 'project' ? undefined : containers.find(p => p.kind === 'project' && p.projectKey === c.projectKey)?.key
  const siblingOverlaps: string[] = []
  containers.forEach((a, i) => containers.slice(i + 1).forEach(b => {
    if (a.kind === 'run' || b.kind === 'run' || parentOf(a) !== parentOf(b) || a.kind === 'project' && b.kind !== 'project' || !overlap(a, b)) return
    siblingOverlaps.push(`${a.key} × ${b.key}`)
  }))
  const foreignCards: string[] = []
  for (const n of frame.model.nodes) {
    if (n.kind !== 'agent') continue
    const box = contentBox(n)
    for (const c of containers) if (c.kind === 'project' ? c.projectKey !== n.projectKey : c.kind === 'group' && (c.projectKey !== n.projectKey || !c.key.includes(JSON.stringify(`${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`).slice(1, -1)))) {
      if (overlap(c, box)) { foreignCards.push(`${n.id} in ${c.key}`); break }
    }
  }
  // Blank area: the tallest vertical run inside a project or group that holds no visible child.
  const blank = containers.filter(c => c.kind !== 'run').map(c => {
    const kids: Rect[] = c.kind === 'project'
      ? containers.filter(k => k.kind !== 'project' && k.projectKey === c.projectKey)
      : frame.model.nodes.filter(n => (n.kind === 'agent' || n.kind === 'group') && n.projectKey === c.projectKey).map(contentBox).filter(b => inside(c, b))
    const spans = kids.map(k => [k.top, k.bottom] as const).sort((x, y) => x[0] - y[0])
    let reach = c.top + (c.kind === 'project' ? 86 : 44), worst = 0
    for (const [top, bottom] of spans) { worst = Math.max(worst, top - reach); reach = Math.max(reach, bottom) }
    return { key: c.key, gap: Math.max(worst, c.bottom - reach), height: c.bottom - c.top }
  })
  return { siblingOverlaps, foreignCards, blank, containers }
}
