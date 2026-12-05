/** 477: Find on map reads every word a card and its group header say, and counts the matches the map holds back. */
import { describe, expect, it } from 'vitest'
import { findHidden, findMatches } from './inspector-model'
import { FIND_CAMERA_MS, FIND_LABELS_MAX, findClusters, findEdgeHints, findLabelKeys, findLiftKeep, findOrder, findPlateFit, findStep, findZoom } from './find-model'
import type { HomeAgent, HomeMapNode } from '../home-map-model'

const agent = (id: string, a: Partial<HomeAgent> = {}, over: Partial<HomeMapNode> = {}): HomeMapNode => ({
  id, title: a.title ?? id, project: a.projectName ?? 'Project 2', state: 'idle', x: 0, y: 0, kind: 'agent', projectKey: 'p2', projectId: 'p2',
  agent: { sessionId: `${id}-s`, paneId: `${id}-p`, title: id, state: 'idle', projectId: 'p2', projectName: 'Project 2', ...a } as HomeAgent, ...over,
})
const iso = (branch: string) => ({ mode: 'tree' as const, tree: '/t', branch, baseBranch: 'main', baseSha: 'a'.repeat(40), main: '/repo', at: 0 })

describe('477 findMatches', () => {
  const nodes = [
    agent('cleo', { title: 'Cleo B. (2) — Ops', agentIdentity: { name: 'Cleo B. (2)', role: 'Ops' }, group: 'Backend' }),
    agent('umar', { title: 'Umar A. — Frontend', agentIdentity: { name: 'Umar A.', role: 'Frontend' }, group: 'Backend', isolation: iso('hw/460-lane-20-5c5581d4') }),
    agent('tilda', { title: 'Tilda A. (2) — Codex reviewer', agentIdentity: { name: 'Tilda A. (2)', role: 'Codex reviewer' }, group: 'Testing' }),
    agent('lena', { title: 'Lena T.', agentIdentity: { name: 'Lena T.', role: 'Lead' }, group: 'Lead' }, { leadership: true }),
    agent('sven', { title: 'Sven A.', group: null }),
  ]
  const ids = (q: string, extra?: Parameters<typeof findMatches>[2]) => findMatches(nodes, q, extra).map(n => n.id)

  it('a group finds every member, not only agents whose title says it', () => {
    expect(ids('backend')).toEqual(['cleo', 'umar'])
    // The group as the map draws it: a leadership row is "Leads", the ungrouped are "Other agents".
    expect(ids('leads')).toEqual(['lena'])
    expect(ids('other agents')).toEqual(['sven'])
  })

  it('a role, a lane id from the card\'s lane chip, and words that live outside the node (lane records, the current task)', () => {
    expect(ids('reviewer')).toEqual(['tilda'])
    expect(ids('460')).toEqual(['umar'])
    const extra = (paneId: string) => paneId === 'tilda-p' ? ['auto/477-map-search-results-f89fa386', 'Review the agent card grid'] : []
    expect(ids('477', extra)).toEqual(['tilda'])
    expect(ids('card grid', extra)).toEqual(['tilda'])
  })

  it('still reads name, title, project and run, case-insensitive; an empty query matches nothing', () => {
    expect(ids('CLEO B.')).toEqual(['cleo'])
    expect(ids('project 2')).toHaveLength(5)
    expect(ids('  ')).toEqual([])
    // One letter names half the map: Find starts at two.
    expect(ids('c')).toEqual([])
  })

  it('agents held back in a slot\'s "+N more" are matches too', () => {
    const held = [{ sessionId: 'h', paneId: 'hugo-p', title: 'Hugo A. (2) — Ops', agentIdentity: { name: 'Hugo A. (2)', role: 'Ops' }, group: 'Ops', state: 'idle', projectName: 'Project 2' } as HomeAgent]
    expect(findHidden(held, 'hugo').map(a => a.paneId)).toEqual(['hugo-p'])
    expect(findHidden(held, 'ops').map(a => a.paneId)).toEqual(['hugo-p'])
    expect(findHidden(held, 'leads', undefined, new Set(['hugo-p'])).map(a => a.paneId)).toEqual(['hugo-p'])
    expect(findHidden(held, 'zzz')).toEqual([])
  })
})

describe('477 find-model: the walk, the edges, the labels', () => {
  const r = (left: number, top: number, w = 100, h = 50) => ({ left, top, right: left + w, bottom: top + h })
  const containers: Record<string, ReturnType<typeof r>> = { P1: r(0, 0, 500, 900), P2: r(600, 0, 500, 900), G1: r(10, 40, 480, 300), G2: r(10, 400, 480, 300), G3: r(610, 40, 480, 300) }

  it('↵ walks the map in reading order: project columns, groups top to bottom, cells; held after drawn; a group with no box last', () => {
    const order = findOrder([
      { key: 'p2-card', kind: 'card', project: 'P2', group: 'G3', box: r(620, 60) },
      { key: 'g2-card', kind: 'card', project: 'P1', group: 'G2', box: r(20, 420) },
      { key: 'g1-held', kind: 'held', project: 'P1', group: 'G1', rank: 0 },
      { key: 'g1-row2', kind: 'card', project: 'P1', group: 'G1', box: r(20, 120) },
      { key: 'g1-row1-right', kind: 'card', project: 'P1', group: 'G1', box: r(140, 60) },
      { key: 'g1-row1-left', kind: 'card', project: 'P1', group: 'G1', box: r(20, 60) },
      { key: 'nowhere', kind: 'held', project: 'P9', rank: 0 },
    ], k => containers[k])
    expect(order).toEqual(['g1-row1-left', 'g1-row1-right', 'g1-row2', 'g1-held', 'g2-card', 'p2-card', 'nowhere'])
  })

  it('↵ takes the first, ⇧↵ the last before any; both wrap; ↵ zooms to 100 % and never out', () => {
    const keys = ['a', 'b', 'c']
    expect(findStep(keys, undefined, 1)).toBe('a'); expect(findStep(keys, undefined, -1)).toBe('c')
    expect(findStep(keys, 'c', 1)).toBe('a'); expect(findStep(keys, 'a', -1)).toBe('c'); expect(findStep(keys, 'gone', 1)).toBe('a')
    expect(findStep([], undefined, 1)).toBeUndefined()
    expect(findZoom(0.3)).toBe(1); expect(findZoom(1.4)).toBe(1.4); expect(FIND_CAMERA_MS).toBe(420)
  })

  it('one hint per edge, each off-screen match counted once (a corner counts on the edge it is furthest past), the nearest named', () => {
    const view = { left: 0, top: 0, right: 1000, bottom: 600 }, camera = { x: 0, y: 0, zoom: 1 }
    const hints = findEdgeHints([
      { key: 'on', box: r(400, 200) },
      { key: 'below-near', box: r(300, 650) }, { key: 'below-far', box: r(700, 1200) },
      { key: 'corner', box: r(1100, 2000) }, // 150 px past the right edge, 1425 px past the bottom: bottom
      { key: 'left', box: r(-400, 100) },
    ], camera, view)
    expect(hints.map(h => [h.edge, h.n, h.nearest])).toEqual([['bottom', 3, 'below-near'], ['left', 1, 'left']])
    expect(hints.reduce((s, h) => s + h.n, 0)).toBe(4)
    expect(hints[0].at).toBeGreaterThanOrEqual(10); expect(hints[0].at).toBeLessThanOrEqual(90)
  })

  it('chips below 50 % (Focus lifts ×1.2, so a name is readable down to there): at most 40, nearest the centre, the current one always', () => {
    const view = { left: 0, top: 0, right: 1000, bottom: 600 }
    const boxes = Array.from({ length: 50 }, (_, i) => ({ key: `k${i}`, box: r(i * 120, 100) }))
    expect(findLabelKeys(boxes, { x: 0, y: 0, zoom: 1 }, view).size).toBe(0)
    expect(findLabelKeys(boxes, { x: 0, y: 0, zoom: 0.5 }, view).size).toBe(0)
    const far = findLabelKeys(boxes, { x: 0, y: 0, zoom: 0.3 }, view, 'k49')
    expect(far.size).toBe(FIND_LABELS_MAX + 1); expect(far.has('k49')).toBe(true); expect(far.has('k0')).toBe(true)
  })
})


describe('477 r2: the selection ring wins over a lift', () => {
  const r = (left: number, top: number, w = 258, h = 88) => ({ left, top, right: left + w, bottom: top + h })
  it('a selected match never lifts; a neighbour grows only up to the ring; others take the cap', () => {
    const ring = { key: 'sel', box: { left: 266 - 6, top: -6, right: 266 + 258 + 6, bottom: 94 } }
    const keep = findLiftKeep([{ key: 'sel', box: r(266, 0) }, { key: 'left', box: r(0, 0) }, { key: 'far', box: r(0, 400) }], [ring], 1.2)
    expect(keep.get('sel')).toBe(1)
    expect(keep.get('left')).toBeCloseTo(1 + (2 * 2) / 258, 6) // 8 px gap minus the 6 px ring outset
    expect(keep.get('far')).toBe(1.2)
  })
})

describe('477 r3: matches that would touch lift as one plate', () => {
  const r = (left: number, top: number, w = 258, h = 88) => ({ left, top, right: left + w, bottom: top + h })
  it('a 2 × 2 grid is one plate about its centre; a match far away is its own; scaled plates never overlap', () => {
    const c = findClusters([{ key: 'a', box: r(0, 0) }, { key: 'b', box: r(266, 0) }, { key: 'c', box: r(0, 112) }, { key: 'd', box: r(266, 112) }, { key: 'far', box: r(2000, 0) }], 1.28)
    expect(new Set(['a', 'b', 'c', 'd'].map(k => `${c.get(k)!.cx},${c.get(k)!.cy}`)).size).toBe(1)
    expect(c.get('a')!.cx).toBe((0 + 266 + 258) / 2); expect(c.get('a')!.cy).toBe((0 + 112 + 88) / 2)
    // A plate grows down from its top: a match just below another plate's grown bottom joins it, one beside it does not.
    const below = findClusters([{ key: 'top', box: r(0, 0, 258, 300) }, { key: 'under', box: r(0, 340) }], 1.28)
    expect(below.get('top')!.cy).toBe(below.get('under')!.cy)
    expect(c.get('far')!.cx).toBe(2000 + 129)
    // Scaled about the plate centre, a and b keep a scaled gap: never touching.
    const s = 1.2, x = (v: number) => c.get('a')!.cx + (v - c.get('a')!.cx) * s
    expect(x(266) - x(258)).toBeCloseTo(8 * s, 6)
  })
  it('the found cards of one group are one plate even where its rows would not touch (the columns stay aligned)', () => {
    const rows = [0, 112, 224].map((top, i) => ({ key: `r${i}`, box: r(0, top, 258, 84), group: 'g' }))
    const apart = findClusters(rows.map(({ group: _g, ...b }) => b), 1.28)
    expect(new Set([...apart.values()].map(p => p.cy)).size, 'rows 28 apart do not touch at ×1.28').toBe(3)
    const together = findClusters(rows, 1.28)
    expect(new Set([...together.values()].map(p => `${p.cx},${p.cy}`)).size).toBe(1)
  })
})

describe('477 Focus polish: a plate stays on screen', () => {
  const vis = { left: 0, top: 0, right: 1000, bottom: 600 }
  it('it grows down from its top (its header stays clear), sideways about its centre or from the screen edge it would cross; never past the visible area', () => {
    expect(findPlateFit({ left: 400, top: 200, right: 600, bottom: 300 }, vis, 1.28)).toEqual({ ox: 500, oy: 200, smax: 4 })
    const atLeft = findPlateFit({ left: 10, top: 200, right: 510, bottom: 300 }, vis, 1.28)
    expect(atLeft.ox).toBe(10); expect(atLeft.oy).toBe(200)
    // At the bottom of the screen it grows up from its bottom instead.
    expect(findPlateFit({ left: 400, top: 480, right: 600, bottom: 580 }, vis, 1.28).oy).toBe(580)
    expect(10 + (510 - 10) * atLeft.smax).toBeLessThanOrEqual(1000 + 1e-9) // grown from the left edge, it stops at the right
    const wide = findPlateFit({ left: 10, top: 200, right: 990, bottom: 300 }, vis, 1.28)
    expect(wide.smax).toBeCloseTo((1000 - 10) / 980, 6)
    // A side already off screen does not hold the plate back.
    expect(findPlateFit({ left: -50, top: 200, right: 300, bottom: 300 }, vis, 1.28).smax).toBeGreaterThan(1.28)
  })
})
