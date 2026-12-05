/** Test support for the Home layout stability harness (not imported by production code).
 *  A `Scene` is everything HomeActivityMap feeds into the layout pipeline; `frame` runs
 *  that pipeline exactly as the component does and returns one world rect per project,
 *  group, run container, run card, agent card and graph-node card. */
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { GraphRunView } from './graph-model'
import { homeContainers } from './home-containers'
import { arrangeHome, emptyLayout, headerLayoutKey, HOME_LAYOUT_KEY, nodeLayoutKey, type HomeLayout, type Point } from './home-layout'
import { homeLayoutTree, resetHomeLayout, translateHomeLayout } from './home-layout-engine'
import { homeMapModel, type HomeAgent, type HomeMapModel, type RelevanceOptions } from './home-map-model'
import { contentBox, inlineSelectionModel, type Rect } from './home-traffic'

export const NOW = 1_800_000_000_000
const MIN = 60_000

export interface Scene {
  runs: GraphRunView[]; agents: HomeAgent[]; receipts: AgentInteraction[]
  /** Everything the component passes to homeMapModel. `layoutWidth` is the measured surface width. */
  options: RelevanceOptions
  /** HomeActivityMap's local `selected` (a node id), which drives inlineSelectionModel. */
  selected?: string
  /** useHomeLayout's in-memory layout ref. arrangeHome mutates its positions, like the ref. */
  layout: HomeLayout
}
export interface Frame { model: HomeMapModel; rects: Map<string, Rect> }

/** homeMapModel exactly as HomeActivityMap calls it (first-seen order included). */
export function rawModel(scene: Scene): HomeMapModel {
  const order: Record<string, number> = { ...(scene.options.order ?? {}) }
  for (const a of scene.agents) { const k = a.paneId ?? a.sessionId; if (order[k] === undefined) order[k] = Object.keys(order).length }
  scene.options.order = order
  return homeMapModel(scene.runs, scene.agents, scene.receipts, scene.options)
}

/** One render of HomeActivityMap's layout pipeline (lines 218-225 and 358). */
export function frame(scene: Scene): Frame {
  const raw = rawModel(scene)
  const model = inlineSelectionModel(arrangeHome(raw, scene.layout), scene.selected)
  const rects = new Map<string, Rect>()
  for (const c of homeContainers(model, scene.layout.sizes)) rects.set(`${c.kind}:${c.key}`, { left: c.left, top: c.top, right: c.right, bottom: c.bottom })
  for (const n of model.nodes) rects.set(`${n.kind === 'run' ? 'card' : n.kind === 'group' ? 'collapsed' : n.kind}:${nodeLayoutKey(n)}`, contentBox(n))
  return { model, rects }
}

/** Mount: first measured render, then one settled render (a second frame must never move anything). */
export function mount(scene: Scene): Frame { frame(scene); return frame(scene) }

export type Change = { key: string; before?: Rect; after?: Rect }
const same = (a: Rect, b: Rect) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom
/** Every rect present before that moved, resized or vanished. New keys are listed separately. */
export function diff(before: Frame, after: Frame) {
  const changed: Change[] = [], added: string[] = []
  for (const [key, rect] of before.rects) { const next = after.rects.get(key); if (!next || !same(rect, next)) changed.push({ key, before: rect, after: next }) }
  for (const key of after.rects.keys()) if (!before.rects.has(key)) added.push(key)
  return { changed, added }
}
const fmt = (r?: Rect) => r ? `[${r.left},${r.top} ${r.right - r.left}×${r.bottom - r.top}]` : 'gone'
export const describe_ = (changes: Change[], limit = 8) => changes.slice(0, limit).map(c => `${c.key} ${fmt(c.before)} → ${fmt(c.after)}`).join('\n') + (changes.length > limit ? `\n… +${changes.length - limit} more` : '')

export const clone = <T>(v: T): T => structuredClone(v)
export const scene = (s: Omit<Scene, 'layout' | 'options'> & { options?: RelevanceOptions; layout?: HomeLayout }): Scene =>
  ({ ...s, options: { now: NOW, layoutWidth: 1440, ...s.options }, layout: s.layout ?? emptyLayout() })
/** A2 (358): a map saved before slots (331), stored as the app stores it: the tree a fresh open drew until A2 (tree mode at
 *  `area`), no slots. A fresh map now opens as an Arrange (with slots); the one-time "Keep the map still" card (`SlotsIntro`)
 *  is for a saved map like this one, where nothing may move until the founder clicks. */
export function saveLooseMap(s: Pick<Scene, 'runs' | 'agents' | 'receipts'> & { options?: RelevanceOptions }, area = { width: 1440, height: 900 }): void {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(resetHomeLayout(rawModel(scene(s)), undefined, area, { mode: 'tree' })))
}
/** Same layout ref, new props: what a rerender of the mounted component sees. */
export const next = (s: Scene, patch: Partial<Scene> & { options?: RelevanceOptions }): Scene =>
  ({ ...s, ...patch, options: { ...s.options, ...patch.options }, layout: s.layout })

/** Ancestry as recorded by arrangeHome (positions[key].parents). */
export function parentsOf(layout: HomeLayout, rectKey: string): string[] {
  return layout.positions[rectKey.slice(rectKey.indexOf(':') + 1)]?.parents ?? []
}
export const layoutKeyOf = (rectKey: string) => rectKey.slice(rectKey.indexOf(':') + 1)

/** The useHomeLayout drag path: one engine tree from the displayed arrangement, then a rigid translate. */
export function drag(s: Scene, _displayed: HomeMapModel, key: string, delta: Point): Scene {
  return { ...s, layout: translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [key], delta) }
}

export function overlaps(rects: Array<[string, Rect]>, gap = 0): Array<[string, string]> {
  const hits: Array<[string, string]> = []
  rects.forEach(([ka, a], i) => rects.slice(i + 1).forEach(([kb, b]) => {
    if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + gap && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + gap) hits.push([ka, kb])
  }))
  return hits
}

// ---------------------------------------------------------------- builders
export const agent = (paneId: string, projectId: string, group: string | null, state = 'working', extra: Partial<HomeAgent> = {}): HomeAgent =>
  ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId.replace(/-/g, ' '), projectId, projectName: projectId[0].toUpperCase() + projectId.slice(1), group, state, ...extra })
export const run = (runId: string, domainId: string, nodes: Record<string, { state?: string; paneId?: string; live?: string }> = { work: { paneId: `${runId}-w` } }, extra: Partial<GraphRunView> = {}): GraphRunView => ({
  runId, graph: runId, domainId, root: `/${domainId}`, startedAt: NOW - 30 * MIN, activityCheckedAt: NOW,
  nodes: Object.fromEntries(Object.entries(nodes).map(([id, n]) => [id, { state: n.state ?? 'running', paneId: n.paneId, liveAgentState: (n.live ?? 'working') as never, attempts: 1 }])) as GraphRunView['nodes'],
  edges: {}, verifies: {}, ...extra,
})
export const message = (id: string, from: HomeAgent, to: HomeAgent, at = NOW - 10 * MIN, status: AgentInteraction['status'] = 'delivered'): AgentInteraction =>
  ({ id, at, updatedAt: at, source: { sessionId: from.sessionId, paneId: from.paneId, tabId: from.tabId, projectId: from.projectId, title: from.title }, target: { sessionId: to.sessionId, paneId: to.paneId, tabId: to.tabId, projectId: to.projectId, title: to.title }, kind: 'message', status, text: 'Recorded exchange', truncated: false })

// ---------------------------------------------------------------- fixtures
/** Home131.test.tsx fleet: six working agents in three groups of one project. */
export function home131Fleet(): Scene {
  const agents = ['Backend', 'Backend', 'Docs', 'Docs', 'Frontend', 'Frontend'].map((g, i) => agent(`pane${i}`, 'a', g))
  return scene({ runs: [], agents, receipts: [] })
}
/** HomeProjectTranslation.test.tsx fleet: Alpha (12) and Beta (3), both "Testing". */
export function translationFleet(): Scene {
  const agents = [...Array.from({ length: 12 }, (_, i) => agent(`a${i}`, 'alpha', 'Testing')), ...Array.from({ length: 3 }, (_, i) => agent(`b${i}`, 'beta', 'Testing'))]
  return scene({ runs: [], agents, receipts: [] })
}

/** One project, 40 agents across 4 groups, mixed live states, a Lead and a direct conversation. */
export function fortyAgents(): Scene {
  const sizes = { Backend: 12, Frontend: 10, Testing: 10, Docs: 8 } as const
  const states = ['working', 'idle', 'awaiting', 'working', 'idle']
  const agents = Object.entries(sizes).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => agent(`${g.toLowerCase()}-${i}`, 'forge', g, states[i % states.length])))
  const lead = agent('lead-0', 'forge', 'Lead')
  const all = [lead, ...agents]
  // Idle agents are on the map because you used them today; two stay quiet (off-map until selected).
  const recent = Object.fromEntries(all.filter(a => a.state === 'idle' && !['docs-1', 'testing-6'].includes(a.paneId!)).map(a => [a.tabId!, NOW - 3 * 3_600_000]))
  // docs-1 (quiet, off-map) talked to testing-6 (quiet, off-map): selecting docs-1 brings its peer.
  const receipts = [message('m1', lead, agents.find(a => a.paneId === 'backend-0')!), message('m2', agents.find(a => a.paneId === 'docs-1')!, agents.find(a => a.paneId === 'testing-6')!)]
  return scene({ runs: [], agents: all, receipts, options: { recent } })
}

/** Six projects: top-level, nested and expanded runs; collapsed groups; manual anchors applied by `anchorSixProjects`. */
export function sixProjects(): Scene {
  const projects = ['atlas', 'billing', 'cortex', 'delta', 'echo', 'forum']
  const agents: HomeAgent[] = [], runs: GraphRunView[] = []
  projects.forEach((p, i) => {
    agents.push(agent(`${p}-lead`, p, 'Lead'))
    for (const [g, n] of [['Backend', 2 + i % 3], ['Frontend', 1 + (i + 1) % 3], ['Testing', 2]] as const)
      for (let k = 0; k < n; k++) agents.push(agent(`${p}-${g.toLowerCase()}-${k}`, p, g, k % 2 ? 'idle' : 'working'))
    if (p === 'delta') agents.push(agent('delta-backend-quiet', p, 'Backend', 'idle'))
    const top = run(`${p}-ship`, p, { build: { paneId: `${p}-ship-build` }, verify: { state: 'pending' } }, { launchedBy: { sessionId: `s-${p}-lead`, paneId: `${p}-lead` }, edges: { verify: ['build'] } })
    runs.push(top)
    if (i % 2 === 0) runs.push(run(`${p}-sub`, p, { work: { paneId: `${p}-sub-w` } }, { parentRunId: top.runId, parentNodeId: 'build' }))
    if (i % 3 === 1) runs.push(run(`${p}-docs`, p, { draft: { paneId: `${p}-docs-d`, live: 'awaiting' } }))
  })
  const recent = Object.fromEntries(agents.filter(a => a.state === 'idle' && a.paneId !== 'delta-backend-quiet').map(a => [a.tabId!, NOW - 3_600_000]))
  const receipts = [message('x1', agents[0], agents.find(a => a.projectId === 'cortex')!), message('x2', agents.find(a => a.paneId === 'echo-backend-0')!, agents.find(a => a.paneId === 'echo-testing-1')!)]
  return scene({ runs, agents, receipts, options: { recent, expandedRuns: ['billing-ship', 'echo-docs'], collapsedGroups: ['atlas::Frontend', 'delta::Testing', 'forum::Backend'] } })
}
/** Manual anchors: a dragged project, a dragged group and a dragged agent, as a user leaves them. */
export function anchorSixProjects(s: Scene): Scene {
  let displayed = mount(s).model
  s = drag(s, displayed, headerLayoutKey('project', 'cortex'), { x: 0, y: 240 }); displayed = frame(s).model
  s = drag(s, displayed, headerLayoutKey('group', 'echo::Backend'), { x: 40, y: 120 }); displayed = frame(s).model
  s = drag(s, displayed, nodeLayoutKey(displayed.nodes.find(n => n.id === 'billing-testing-1')!), { x: 320, y: 0 })
  return s
}

/** BirdBite-like: a Lead, a busy Content group, and 32 idle Marketing agents in one group (4 quiet ones off-map). */
export function birdBite(): Scene {
  const lead = agent('bb-lead', 'birdbite', 'Lead', 'idle')
  const content = Array.from({ length: 3 }, (_, i) => agent(`bb-content-${i}`, 'birdbite', 'Content', i ? 'idle' : 'working'))
  const marketing = Array.from({ length: 32 }, (_, i) => agent(`bb-mkt-${i}`, 'birdbite', 'Marketing', 'idle'))
  const other = [agent('hw-core-0', 'workspace', 'Backend'), agent('hw-core-1', 'workspace', 'Backend', 'idle')]
  const quiet = new Set(['bb-mkt-28', 'bb-mkt-29', 'bb-mkt-30', 'bb-mkt-31'])
  const agents = [lead, ...content, ...marketing, ...other]
  const recent = Object.fromEntries(agents.filter(a => !quiet.has(a.paneId!)).map((a, i) => [a.tabId!, NOW - (2 + i % 20) * 3_600_000]))
  const receipts = [message('b1', lead, content[0]), message('b2', marketing[28], marketing[29], NOW - 2 * 3_600_000), message('b3', lead, other[0])]
  const runs = [run('bb-reel', 'birdbite', { script: { paneId: 'bb-reel-script' }, render: { state: 'pending' } }, { launchedBy: { sessionId: 's-bb-lead', paneId: 'bb-lead' }, edges: { render: ['script'] } })]
  return scene({ runs, agents, receipts, options: { recent } })
}

export interface Fixture {
  id: string; name: string; build: () => Scene
  /** Search text that also matches at least one quiet (off-map) agent, when the fleet has one. */
  search: string
  /** A quiet, off-map agent whose selection is a relevance change (it, and any peer, join the map). */
  quiet?: string
}
export const FIXTURES: Fixture[] = [
  { id: 'home131', name: 'Home131 fleet (existing)', build: home131Fleet, search: 'pane' },
  { id: 'alpha-beta', name: 'Alpha/Beta translation fleet (existing)', build: translationFleet, search: 'a1' },
  { id: 'forty', name: '40 agents / 4 groups', build: fortyAgents, search: 'docs', quiet: 'docs-1' },
  { id: 'six', name: '6 projects, runs, collapsed groups, manual anchors', build: () => anchorSixProjects(sixProjects()), search: 'quiet', quiet: 'delta-backend-quiet' },
  { id: 'birdbite', name: 'BirdBite-like, 32 idle agents in one group', build: birdBite, search: 'mkt 3', quiet: 'bb-mkt-28' },
]
