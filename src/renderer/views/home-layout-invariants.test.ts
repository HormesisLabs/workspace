/** Home layout stability invariants (founder.137 harness). Geometry level: homeMapModel →
 *  arrangeHome → inlineSelectionModel → homeContainers, exactly as HomeActivityMap renders.
 *
 *  Presentation must never relayout: every project, group, run container, run card and
 *  agent card keeps an identical world rect through selection, hover, search, polling,
 *  relevance changes, legend, Work rail, dock and camera. Deliberate edits (drag, resize,
 *  collapse, new agent, reset) are allowed only local, bounded changes.
 *
 *  KNOWN_FAILING records what a build still violates (see tmp/next137/layout-invariants/REPORT.md);
 *  such cases run as `it.fails`. F1–F3 were fixed in A1 and F4 in A5, so it is empty. */
import { describe, expect, it } from 'vitest'
import { emptyLayout, headerLayoutKey, nodeLayoutKey, readLayout } from './home-layout'
import type { HomeMapModel } from './home-map-model'
import { contentBox, type Rect } from './home-traffic'
import { homeContainers } from './home-containers'
import { homeCompress } from './home-compress'
import { FIXTURES, agent, clone, scene, describe_, diff, drag, frame, layoutKeyOf, mount, next, overlaps, parentsOf, type Change, type Fixture, type Frame, type Scene } from './home-layout-invariants.fixtures'

/** Surface widths. The Home dock takes 48% of the main area (useHomeDockResize); the Work rail is 288px open, 40px collapsed. */
const FULL = 1440, DOCKED = Math.round(FULL * .52), RAIL_TOGGLED = FULL - 248

/** `${fixture.id}/${invariant.id}` → finding in REPORT.md. Empty since founder.137 A5 fixed F4. */
const KNOWN_FAILING: Record<string, string> = {}
const test = (fixture: Fixture, id: string) => KNOWN_FAILING[`${fixture.id}/${id}`] ? it.fails : it

const agentCards = (model: HomeMapModel) => model.nodes.filter(n => n.kind === 'agent' && !n.leadership)
function picks(model: HomeMapModel) {
  const cards = agentCards(model)
  const a = cards[Math.floor(cards.length / 2)], b = cards.find(n => n.projectKey !== a.projectKey) ?? cards.at(-1)!
  const group = model.groups.find(g => g.kind === 'group' && !g.collapsed && !g.leadership && g.projectKey === a.projectKey)!
  return { a, b, run: model.nodes.find(n => n.kind === 'run'), group, project: model.groups.find(g => g.kind === 'project' && g.key === a.projectKey)! }
}
const hostSelect = (s: Scene, id: string, paneId?: string, layoutWidth = s.options.layoutWidth) => next(s, { selected: id, options: { selectedPaneId: paneId, layoutWidth } })

function expectIdentical(before: Frame, after: Frame) { expectNone(diff(before, after).changed) }
function expectNone(changed: Change[]) {
  expect(changed.length, `rects changed:\n${describe_(changed)}`).toBe(0)
}

/** Presentation actions. Each returns the frames immediately before and after the action on a mounted Home. */
type Stable = { id: string; name: string; skip?: (f: Fixture) => boolean } & (
  { run: (s: Scene, base: Frame, f: Fixture) => [Frame, Frame] } | { changes: (s: Scene, base: Frame, f: Fixture) => Change[] })
const STABLE: Stable[] = [
  { id: 'select-agent', name: 'select an agent card (inline selection only)', run: (s, base) => { const { a } = picks(base.model); return [base, frame(next(s, { selected: a.id }))] } },
  { id: 'select-others', name: 'select each agent and run card in turn: no rect other than the selected card', changes: (s, base) =>
    base.model.nodes.filter(n => n.kind === 'agent' || n.kind === 'run').flatMap(n => {
      const own = `${n.kind === 'run' ? 'card' : 'agent'}:${nodeLayoutKey(n)}`
      return diff(base, frame(next(s, { selected: n.id }))).changed.filter(c => c.key !== own).map(c => ({ ...c, key: `(${n.id} selected) ${c.key}` }))
    }) },
  { id: 'select-agent-shipped', name: 'select an agent as shipped (inline + host selectedPaneId + dock opens)', run: (s, base) => { const { a } = picks(base.model); return [base, frame(hostSelect(s, a.id, a.agent!.paneId, DOCKED))] } },
  { id: 'change-selection', name: 'change the selection to another agent (dock already open)', run: (s, base) => {
    const { a, b } = picks(base.model), first = hostSelect(s, a.id, a.agent!.paneId, DOCKED)
    frame(first)
    return [frame(first), frame(hostSelect(s, b.id, b.agent!.paneId, DOCKED))]
  } },
  // 'select-run' removed: runs are not map cards since Addendum 12 (home-run-badges.test.ts); selecting a run badge's host is 'select-agent'.
  { id: 'select-container', name: 'select a container (boundary selection is useHomeLayout state only)', run: (s, base) => [base, frame(next(s, {}))] },
  { id: 'hover', name: 'hover (CSS only; no layout input)', run: (s, base) => [base, frame(next(s, {}))] },
  { id: 'search', name: 'search highlight', run: (s, base, f) => [base, frame(next(s, { selected: undefined, options: { query: f.search } }))] },
  { id: 'poll', name: 'poll refresh with unchanged data', run: (s, base) => [base, frame(next(s, { runs: clone(s.runs), agents: clone(s.agents), receipts: clone(s.receipts), options: { now: s.options.now! + 5_000, recent: { ...s.options.recent } } }))] },
  { id: 'relevance', name: 'relevance change from selection (a quiet agent and its peers join)', skip: f => !f.quiet, run: (s, base, f) => [base, frame(next(s, { options: { selectedPaneId: f.quiet } }))] },
  { id: 'legend', name: 'legend toggle (toolbar height only)', run: (s, base) => [base, frame(next(s, {}))] },
  { id: 'work-rail', name: 'Work sidebar toggle (surface width changes)', run: (s, base) => [base, frame(next(s, { options: { layoutWidth: RAIL_TOGGLED } }))] },
  { id: 'dock-open', name: 'dock opens (surface width 1440 → 749)', run: (s, base) => [base, frame(next(s, { options: { layoutWidth: DOCKED } }))] },
  { id: 'dock-close', name: 'dock closes (surface width 749 → 1440)', run: s => { const docked = next(s, { options: { layoutWidth: DOCKED } }); frame(docked); const before = frame(docked); return [before, frame(next(s, { options: { layoutWidth: FULL } }))] } },
  { id: 'camera', name: 'camera pan and zoom', run: (s, base) => { s.layout.viewport = { x: -420, y: 310, zoom: .4 }; return [base, frame(next(s, {}))] } },
]

/** Rects of the subtree rooted at layout key `root`, and root's ancestors. */
function lineage(layout: Scene['layout'], rects: Map<string, Rect>, root: string, ...more: Frame[]) {
  rects = new Map([...rects, ...more.flatMap(f => [...f.rects])])
  const subtree = [...rects.keys()].filter(k => layoutKeyOf(k) === root || parentsOf(layout, k).includes(root))
  return { subtree: new Set(subtree), ancestors: new Set([...rects.keys()].filter(k => (layout.positions[root]?.parents ?? []).includes(layoutKeyOf(k)))) }
}
const contains = (outer: Rect, inner: Rect) => outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
/** Changes outside `allowed` rect keys. */
const outside = (before: Frame, after: Frame, allowed: Set<string>) => diff(before, after).changed.filter(c => !allowed.has(c.key))

/** founder.140, amended by ruling Q2=B (21 Sep): containers never overlap. When an edit grows (or shrinks) a
 *  container, its neighbours make way (or close up): outside the edited lineage a rect may only TRANSLATE, keeping its
 *  size — a neighbour BESIDE the edit horizontally, one BENEATH it vertically, never both at once, and in neither case
 *  further than the edit's own delta.
 *
 *  The original wording was "translate vertically, keeping its x": it was written for siblings stacked in a column and
 *  did not contemplate a neighbour standing beside the grown project. Measured on this harness, forbidding the
 *  sideways slide cost 3583 px of downward displacement to avoid 105 px of sideways — which is the map re-flowing,
 *  the exact thing this rule exists to prevent. The direction is not the invariant; not re-flowing is. */
function expectMadeWay(before: Frame, after: Frame, allowed: Set<string>, direction: 'down' | 'up' | 'any') {
  // The edit's own delta: how far the edited lineage itself moved or grew. Nothing outside it may travel further.
  const edit = Math.max(0, ...[...allowed].map(k => { const b = before.rects.get(k), a = after.rects.get(k); return b && a ? Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.right - b.right), Math.abs(a.bottom - b.bottom)) : 0 }))
  const wrong = outside(before, after, allowed).filter(c => {
    const b = c.before!, a = c.after
    if (!a || a.right - a.left !== b.right - b.left || a.bottom - a.top !== b.bottom - b.top) return true
    const dx = a.left - b.left, dy = a.top - b.top
    if (dx && dy) return true
    if (dx) return dx < 0 || dx > edit
    return direction === 'down' ? dy < 0 : direction === 'up' ? dy > 0 : false
  })
  expect(wrong.length, `rects outside the edit changed other than by making way ${direction}:\n${describe_(wrong)}`).toBe(0)
  expectNoOverlaps(after)
}
/** No two projects, no two groups or top-level runs of one project, and no two cards overlap. */
function expectNoOverlaps(f: Frame) {
  const all = [...f.rects]
  const hits = [...overlaps(all.filter(([k]) => k.startsWith('project:'))), ...overlaps(all.filter(([k]) => /^(agent|card|node|collapsed):/.test(k)))]
  for (const p of f.model.groups.filter(g => g.kind === 'project')) {
    const topRuns = f.model.nodes.filter(n => n.kind === 'run' && n.projectKey === p.key && !f.model.nodes.some(v => v.id === n.parentCard)).map(n => `run:${nodeLayoutKey(n)}`)
    const groups = f.model.groups.filter(g => g.kind === 'group' && g.projectKey === p.key).map(g => `group:${headerLayoutKey('group', g.key)}`)
    hits.push(...overlaps(all.filter(([k]) => topRuns.includes(k) || groups.includes(k))))
  }
  expect(hits, hits.map(h => h.join(' ∩ ')).join('\n')).toEqual([])
}

function expectTranslatedSubtree(s: Scene, before: Frame, after: Frame, root: string, delta: { x: number; y: number }) {
  const { subtree, ancestors } = lineage(s.layout, before.rects, root)
  expect(subtree.size).toBeGreaterThan(0)
  const wrong = [...subtree].filter(k => { const b = before.rects.get(k)!, a = after.rects.get(k); return !a || a.left - b.left !== delta.x || a.top - b.top !== delta.y || a.right - a.left !== b.right - b.left || a.bottom - a.top !== b.bottom - b.top })
  expect(wrong, `subtree rects not translated by exactly (${delta.x},${delta.y}) with the same size: ${wrong.join(', ')}`).toEqual([])
  expectMadeWay(before, after, new Set([...subtree, ...ancestors]), 'down')
  for (const k of ancestors) for (const d of subtree) expect(contains(after.rects.get(k)!, after.rects.get(d)!), `${k} must still contain ${d}`).toBe(true)
}

const ALLOWED: Array<{ id: string; name: string; run: (s: Scene, base: Frame) => void }> = [
  { id: 'drag-group', name: 'drag a group header: only its subtree translates, sizes unchanged', run: (s, base) => {
    const root = headerLayoutKey('group', picks(base.model).group.key), delta = { x: 37, y: 23 }, moved = drag(s, base.model, root, delta)
    expectTranslatedSubtree(moved, base, frame(moved), root, delta)
  } },
  { id: 'drag-agent', name: 'drag an agent card: only that card translates; what it would overlap makes way', run: (s, base) => {
    const root = nodeLayoutKey(picks(base.model).a), delta = { x: 280, y: 12 }, moved = drag(s, base.model, root, delta) // 141: a card can't be dropped above its own header
    expectTranslatedSubtree(moved, base, frame(moved), root, delta)
  } },
  { id: 'drag-project', name: 'drag a project header: only that project translates; projects it would overlap make way', run: (s, base) => {
    const root = headerLayoutKey('project', picks(base.model).project.key), delta = { x: 16, y: 400 }, moved = drag(s, base.model, root, delta)
    expectTranslatedSubtree(moved, base, frame(moved), root, delta)
  } },
  { id: 'resize-group', name: 'resize a group: only that container and its ancestors grow; siblings below make way', run: (s, base) => {
    const key = headerLayoutKey('group', picks(base.model).group.key), rect = base.rects.get(`group:${key}`)!
    const size = { width: rect.right - rect.left + 120, height: rect.bottom - rect.top + 90 }
    // GAPS 23: a size the human set is a pin (the app's resize writes `pinned`); an arrangement's size is only a hint.
    const resized: Scene = { ...s, layout: { ...s.layout, sizes: { ...s.layout.sizes, [`${key}:expanded`]: { ...size, pinned: true } } } }
    const after = frame(resized), grown = after.rects.get(`group:${key}`)!
    expect([grown.left, grown.top, grown.right - grown.left, grown.bottom - grown.top]).toEqual([rect.left, rect.top, size.width, size.height])
    const { ancestors } = lineage(s.layout, base.rects, key)
    for (const k of ancestors) expect(contains(after.rects.get(k)!, grown), `${k} must contain the resized group`).toBe(true)
    expectMadeWay(base, after, new Set([`group:${key}`, ...ancestors]), 'down')
  } },
  { id: 'collapse', name: 'collapse a group: its subtree and ancestors change; siblings below close up', run: (s, base) => {
    const { group } = picks(base.model), key = headerLayoutKey('group', group.key)
    const after = frame(next(s, { options: { collapsedGroups: [...(s.options.collapsedGroups ?? []), group.key] } }))
    const { subtree, ancestors } = lineage(s.layout, base.rects, key, after)
    // A collapsed group is its header: siblings below close up when the freed space would be blank.
    expectMadeWay(base, after, new Set([...subtree, ...ancestors]), 'up')
  } },
  { id: 'expand', name: 'expand a collapsed group in place: siblings below make way, and the round trip restores every rect', run: (s, base) => {
    const { group } = picks(base.model), key = headerLayoutKey('group', group.key)
    const collapsed = next(s, { options: { collapsedGroups: [...(s.options.collapsedGroups ?? []), group.key] } })
    frame(collapsed); const folded = frame(collapsed)
    const reopened = frame(next(s, { options: { collapsedGroups: s.options.collapsedGroups } }))
    const { subtree, ancestors } = lineage(s.layout, reopened.rects, key, folded)
    expectMadeWay(folded, reopened, new Set([...subtree, ...ancestors]), 'down')
    expectIdentical(base, reopened)
  } },
  { id: 'new-agent', name: 'a new agent: only its group and ancestors grow; siblings below make way', run: (s, base) => {
    const { group } = picks(base.model), key = headerLayoutKey('group', group.key)
    const after = frame(next(s, { agents: [...s.agents, agent('arrival', group.projectKey!, group.title)] }))
    // 216b (PM rulings 26 Sep, 216-saved-groups-at-rest/RULING.md): with no free space an arrival joins its group, which is
    // HELD at its box and draws compressed. Nothing saved moves; the arrival is drawn inside the group (compressed geometry).
    const held = after.model.groups.find(g => g.kind === 'group' && g.key === group.key)?.holdSize
    if (held) {
      expect(outside(base, after, new Set()).filter(c => !c.key.includes('"arrival"')).map(c => c.key)).toEqual([])
      const drawn = homeContainers(homeCompress(after.model, s.layout).model, s.layout.sizes), box = drawn.find(c => c.key === key)!
      const a = homeCompress(after.model, s.layout).model.nodes.find(n => n.id === 'arrival')!, r = contentBox(a)
      expect(contains(box, r), 'the arrival is drawn inside its held group').toBe(true)
      expect([box.left, box.top], 'the group keeps its top-left').toEqual([base.rects.get(`group:${key}`)!.left, base.rects.get(`group:${key}`)!.top])
      return
    }
    const { ancestors } = lineage(s.layout, base.rects, key)
    expectMadeWay(base, after, new Set([`group:${key}`, ...ancestors]), 'down')
    const arrival = [...after.rects].find(([k]) => k === `agent:${nodeLayoutKey(after.model.nodes.find(n => n.id === 'arrival')!)}`)![1]
    expect(contains(after.rects.get(`group:${key}`)!, arrival), 'the arrival lands inside its group').toBe(true)
  } },
  { id: 'reset', name: 'Reset layout: everything may move, nothing overlaps', run: s => {
    const reset: Scene = { ...s, layout: { ...emptyLayout(), viewport: s.layout.viewport } }
    frame(reset); const after = frame(reset), all = [...after.rects]
    const hits = [
      ...overlaps(all.filter(([k]) => k.startsWith('project:'))),
      ...after.model.groups.filter(g => g.kind === 'project').flatMap(p => {
        const mine = all.filter(([k]) => k.includes(JSON.stringify(p.key).slice(0, -1)) || after.model.nodes.some(n => n.projectKey === p.key && k.endsWith(nodeLayoutKey(n))))
        const topLevelRuns = mine.filter(([k]) => k.startsWith('run:') && !after.model.nodes.find(n => `run:${nodeLayoutKey(n)}` === k)?.parentCard)
        return [...overlaps([...mine.filter(([k]) => k.startsWith('group:')), ...topLevelRuns]), ...overlaps(mine.filter(([k]) => /^(agent|card|node|collapsed):/.test(k)))]
      }),
    ]
    expect(hits, `overlapping rects after Reset: ${hits.map(h => h.join(' ∩ ')).join('; ')}`).toEqual([])
  } },
]

describe('Home layout invariants', () => {
  for (const fixture of FIXTURES) describe(fixture.name, () => {
    for (const action of STABLE) {
      if (action.skip?.(fixture)) continue
      const name = `${action.name} keeps every rect identical`
      test(fixture, action.id)(`[${action.id}] ${name}`, () => {
        const s = fixture.build(), base = mount(s)
        if ('changes' in action) expectNone(action.changes(s, base, fixture))
        else expectIdentical(...action.run(s, base, fixture))
      })
    }
    for (const change of ALLOWED) test(fixture, change.id)(`[${change.id}] ${change.name}`, () => { const s = fixture.build(); change.run(s, mount(s)) })
  })
})

/** The smallest scenes that reproduced each founder.136 finding (REPORT.md); the comments keep
 *  the 136 displacement. All are fixed and now run as regression tests. */
describe('Minimal repros (founder.136 findings, now regression tests)', () => {
  const team = (...states: string[]) => states.map((state, i) => agent(`w${i}`, 'p', 'Team', state))
  const rect = (f: Frame, key: string) => { const r = f.rects.get(key)!; return [r.left, r.top, r.right - r.left, r.bottom - r.top] }
  const group = (key: string) => `group:${headerLayoutKey('group', key)}`, project = (key: string) => `project:${headerLayoutKey('project', key)}`

  it('F1 selecting the bottom agent of a group grows the card, its group and its project by the inline detail height', () => {
    const s = scene({ runs: [], agents: team('working', 'working'), receipts: [] }), base = mount(s)
    const after = frame(next(s, { selected: 'w1' }))
    // 136: agent 224×88 → 224×120, group p::Team 616×138 → 616×170, project 632×250 → 632×282.
    expect(rect(after, group('p::Team'))).toEqual(rect(base, group('p::Team')))
    expect(rect(after, project('p'))).toEqual(rect(base, project('p')))
  })

  it('F2 opening the dock (selection) moves and resizes other projects whenever any group is collapsed', () => {
    const agents = [agent('a0', 'alpha', 'Backend'), agent('a1', 'alpha', 'Docs'), agent('b0', 'beta', 'Backend')]
    const s = scene({ runs: [], agents, receipts: [], options: { collapsedGroups: ['alpha::Docs'] } }), base = mount(s)
    const after = frame(hostSelect(s, 'b0', 'b0', DOCKED))
    // 136: project beta [728,24] → [728,-94]; its group and b0 move up 118px. Without the collapsed group nothing moves.
    expect(rect(after, project('beta')).slice(0, 2)).toEqual(rect(base, project('beta')).slice(0, 2))
  })

  it('F2 control: the same dock width change without a collapsed group keeps every rect', () => {
    const agents = [agent('a0', 'alpha', 'Backend'), agent('a1', 'alpha', 'Docs'), agent('b0', 'beta', 'Backend')]
    const s = scene({ runs: [], agents, receipts: [] }), base = mount(s)
    expectIdentical(base, frame(next(s, { options: { layoutWidth: DOCKED } })))
  })

  it('F3 selecting (or searching for) a quiet agent grows its group by a 440px free-slot jump', () => {
    const s = scene({ runs: [], agents: team('working', 'idle'), receipts: [] }), base = mount(s)
    const selected = frame(next(s, { options: { selectedPaneId: 'w1' } }))
    // 136: group p::Team 616×138 → 616×578 and project 632×250 → 632×690; the quiet card lands 440px below w0.
    expect(rect(selected, group('p::Team'))).toEqual(rect(base, group('p::Team')))
  })

  it('F3 search variant: typing a quiet agent\'s name grows its group the same way', () => {
    const s = scene({ runs: [], agents: team('working', 'idle'), receipts: [] }), base = mount(s)
    expect(rect(frame(next(s, { options: { query: 'w1' } })), group('p::Team'))).toEqual(rect(base, group('p::Team')))
  })

  // Geometry ruling: disclosure retains document slots. The former compaction
  // assertions passing meant unrelated groups/projects moved when content hid.
  it('collapsing a group preserves all four edges of the sibling below', () => {
    const agents = [agent('a0', 'p', 'Backend'), agent('a1', 'p', 'Docs')]
    const s = scene({ runs: [], agents, receipts: [] }), base = mount(s)
    const after = frame(next(s, { options: { collapsedGroups: ['p::Backend'] } }))
    const b = rect(base, group('p::Docs')), a = rect(after, group('p::Docs'))
    expect([a[0], a[2], a[3]]).toEqual([b[0], b[2], b[3]])
    expect(a).toEqual(b)
    expectNoOverlaps(after)
  })

  it('collapsing a group preserves all four edges of the next project', () => {
    const agents = [agent('a0', 'alpha', 'Backend'), agent('a1', 'alpha', 'Backend'), agent('a2', 'alpha', 'Backend'), agent('a3', 'alpha', 'Docs'), agent('b0', 'beta', 'Backend'), agent('c0', 'gamma', 'Backend')]
    const s = scene({ runs: [], agents, receipts: [] }), base = mount(s)
    const after = frame(next(s, { options: { collapsedGroups: ['alpha::Backend'] } }))
    const b = rect(base, project('gamma')), a = rect(after, project('gamma'))
    expect([a[0], a[2], a[3]]).toEqual([b[0], b[2], b[3]])
    expect(a).toEqual(b)
    expectNoOverlaps(after)
  })
})

describe('review regression: arrival after dock selection',()=>{
 it.each(['agent','run'])('%s arrival preserves existing rectangles and survives save/reload at either width',kind=>{
  const s=FIXTURES.find(f=>f.id==='six')!.build(),before=mount(s)
  const docked=next(s,{selected:before.model.nodes.find(n=>n.agent?.paneId==='billing-backend-0')?.id,options:{selectedPaneId:'billing-backend-0',layoutWidth:749}})
  const base=frame(docked),project=kind==='agent'?'echo':'cortex'
  const agents=kind==='agent'?[...s.agents,agent('echo-new','echo','Testing')]:s.agents
  const runs=kind==='run'?[...s.runs,{...clone(s.runs.find(r=>r.runId==='cortex-ship')!),runId:'cortex-new',nodes:{work:{state:'running',attempts:0,paneId:'cortex-new-w',liveAgentState:'working'}},edges:{},launchedBy:undefined} as never]:s.runs
  const arrived=next(docked,{agents,runs}),after=frame(arrived)
  const allowed=new Set([`project:header:["project","${project}"]`,...(kind==='agent'?['group:header:["group","echo::Testing"]']:[])])
  // founder.140: what the grown project would overlap makes way downward; nothing else changes.
  expectMadeWay(base,after,allowed,'down')
  for(const key of allowed){const b=base.rects.get(key)!,a=after.rects.get(key)!;expect([a.left,a.top]).toEqual([b.left,b.top])}
  for(const width of [749,1440]){const restored=frame({...arrived,layout:readLayout(JSON.stringify(arrived.layout)),options:{...arrived.options,layoutWidth:width}});expect([...restored.rects]).toEqual([...after.rects])}
 })
})

/**
 * founder.137 §6, RECONCILED against `tmp/next177/DESIGN-card-sizing.md` (21 Sep).
 *
 * The 14 Sep spec gave this harness two new entries, `task-disclosure` and `task-bucket`, which ALLOWED a card to
 * change height when its task count crossed a bucket or the founder expanded it. Both are deleted. Under the decided
 * sizing model a card's size is `cardClass(role, work, stop)` times the founder's factor and nothing else, so the
 * number of task rows may not move a rect at all — the budget decides how many of them are DRAWN inside a box whose
 * size was already fixed.
 *
 * That makes layout stability strictly stronger than the spec asked for, and this is the entry that holds it there.
 * It fails the moment anyone puts a task-derived height back on a node, which is exactly what it is here to prevent.
 */
describe('task rows never move a rect (founder.137 §6, reconciled)', () => {
  for (const fixture of FIXTURES) {
    describe(fixture.name, () => {
      it('no map node carries a task-derived height', () => {
        const model = mount(fixture.build()).model
        for (const n of model.nodes) {
          const node = n as unknown as Record<string, unknown>
          for (const forbidden of ['tasksHeight', 'taskRows', 'tasksMode'])
            expect(forbidden in node, `${n.id} carries ${forbidden}: a task count is deciding a card's size again`).toBe(false)
        }
      })

      it('the layout is computed from inputs that carry no task at all', () => {
        // Obligations, lanes, judge cards and the inbox are what task rows are made of, and NONE of them is an input
        // to `homeMapModel` / `arrangeHome` / `homeContainers`. The layout cannot see a task, so it cannot react to one.
        const s = fixture.build()
        const inputs = new Set(Object.keys({ ...s, ...s.options }))
        for (const taskInput of ['obligations', 'lanes', 'prompts', 'judgeCards', 'inbox', 'workRows', 'taskRows'])
          expect(inputs.has(taskInput), `${taskInput} reaches the layout: a task could move a rect`).toBe(false)
      })

      it('a poll in which work arrives, changes and finishes leaves every rect identical', () => {
        // Receipts are the one task source the layout DOES see (message traffic), so this is the honest worst case:
        // delegations arriving and being replied to change the task rows on every lead card in the fleet.
        const s = fixture.build()
        const base = mount(s)
        const cards = agentCards(base.model).slice(0, 6)
        const at = (s.options.now ?? Date.now()) - 60_000
        const handoffs = cards.map((n, i) => ({
          id: `task-invariant-${i}`, kind: 'delegation' as const, status: 'delivered' as const,
          at: at - i, updatedAt: at - i, truncated: false,
          text: `Build the ${i}th thing`,
          source: { paneId: cards[0].agent!.paneId!, sessionId: '', title: 'Lead' },
          target: { paneId: n.agent!.paneId!, sessionId: '', title: n.title },
        })) as unknown as typeof s.receipts
        for (const receipts of [[...s.receipts, ...handoffs], [...s.receipts, ...handoffs.slice(0, 2)], s.receipts]) {
          const polled = frame(next(s, { receipts: clone(receipts), options: { now: (s.options.now ?? Date.now()) + 5_000 } }))
          expectNone(diff(base, polled).changed.filter(c => !c.key.startsWith('link:')))
        }
      })
    })
  }
})
