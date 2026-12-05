import { describe, expect, it } from 'vitest'
import { connectionOrder, flowGeometry, greedyPlace, layerOrder, liftEdges, linkWeight, routeOrthogonal, segmentHitsRect, wireMetrics, type GBox, type GRect, type LayoutEdge } from './home-layout-graph'

const rect = (left: number, top: number, width: number, height: number): GRect => ({ left, top, right: left + width, bottom: top + height })
const card = (key: string, extra: Partial<GBox> = {}): GBox => ({ key, width: 224, height: 88, ...extra })
const edge = (from: string, to: string, weight = 1): LayoutEdge => ({ from, to, weight })
function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const overlap = (a: GRect, b: GRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('liftEdges', () => {
  // p1 › g1 › {a, b}, p1 › g2 › {c}, p2 › g3 › {d}
  const parents = new Map<string, string | undefined>([['p1', undefined], ['p2', undefined], ['g1', 'p1'], ['g2', 'p1'], ['g3', 'p2'], ['a', 'g1'], ['b', 'g1'], ['c', 'g2'], ['d', 'g3']])

  it('lifts each edge to the level where its endpoints are siblings and merges parallel edges', () => {
    const lifted = liftEdges([edge('a', 'b', 2), edge('a', 'c', 1), edge('b', 'c', 3), edge('c', 'd', 4), edge('a', 'g1', 9), edge('a', 'missing', 9)], parents)
    expect(lifted.get('g1')).toEqual([{ from: 'a', to: 'b', weight: 2 }])
    expect(lifted.get('p1')).toEqual([{ from: 'g1', to: 'g2', weight: 4 }])
    expect(lifted.get('')).toEqual([{ from: 'p1', to: 'p2', weight: 4 }])
    // An item's edge to its own ancestor and edges to unknown keys carry no placement signal.
    expect([...lifted.keys()].sort()).toEqual(['', 'g1', 'p1'])
  })

  it('weights ownership and structure over fading, low-volume traffic', () => {
    expect(linkWeight({ kind: 'manages' })).toBeGreaterThan(linkWeight({ kind: 'message', count: 1, opacity: .2 }))
    expect(linkWeight({ kind: 'message', count: 20, opacity: 1 })).toBeGreaterThan(linkWeight({ kind: 'message', count: 1, opacity: 1 }))
    expect(linkWeight({ kind: 'message', count: 2, opacity: .1 })).toBeLessThan(linkWeight({ kind: 'message', count: 2, opacity: 1 }))
    expect(linkWeight({ kind: 'message', count: 2, connection: { items: [{ kind: 'delegation' }] } })).toBeGreaterThan(linkWeight({ kind: 'message', count: 2 }))
  })
})

describe('layerOrder', () => {
  it('ranks lead → workers → reviewer and removes the crossings of a twisted input', () => {
    const nodes = ['r2', 'w2', 'r1', 'lead', 'w1'].map(k => card(k, k === 'lead' ? { lead: true } : {}))
    const { layers, crossings } = layerOrder(nodes, [edge('lead', 'w2'), edge('lead', 'w1'), edge('w1', 'r1'), edge('w2', 'r2'), edge('r2', 'lead', .5)])
    expect(layers[0]).toEqual(['lead'])
    expect(layers.map(l => [...l].sort())).toEqual([['lead'], ['w1', 'w2'], ['r1', 'r2']])
    expect(crossings).toBe(0)
    // Workers and their reviewers keep the same relative order.
    expect(layers[1].indexOf('w1') < layers[1].indexOf('w2')).toBe(layers[2].indexOf('r1') < layers[2].indexOf('r2'))
  })

  it('breaks cycles, places every node exactly once and is deterministic', () => {
    const random = rng(4)
    for (let round = 0; round < 25; round++) {
      const nodes = Array.from({ length: 3 + Math.floor(random() * 14) }, (_, i) => card(`n${i}`))
      const edges = Array.from({ length: nodes.length * 2 }, () => edge(nodes[Math.floor(random() * nodes.length)].key, nodes[Math.floor(random() * nodes.length)].key, 1 + Math.floor(random() * 3)))
      const result = layerOrder(nodes, edges)
      expect(result.layers.flat().sort()).toEqual(nodes.map(n => n.key).sort())
      expect(layerOrder(structuredClone(nodes), structuredClone(edges))).toEqual(result)
    }
  })

  it('minimises crossings against the input order on random bipartite flows', () => {
    const random = rng(8)
    let before = 0, after = 0
    for (let round = 0; round < 20; round++) {
      const top = Array.from({ length: 5 }, (_, i) => card(`t${i}`)), bottom = Array.from({ length: 6 }, (_, i) => card(`b${i}`))
      const edges = top.flatMap(t => [edge(t.key, bottom[Math.floor(random() * 6)].key), edge(t.key, bottom[Math.floor(random() * 6)].key)])
      // Input order crossings: top and bottom in index order.
      const pos = (k: string) => Number(k.slice(1))
      for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) if ((pos(edges[i].from) - pos(edges[j].from)) * (pos(edges[i].to) - pos(edges[j].to)) < 0) before++
      after += layerOrder([...top, ...bottom], edges).crossings
    }
    expect(after).toBeLessThan(before / 2)
  })
})

describe('flowGeometry', () => {
  it('lays layers left→right (or top→bottom), wraps long layers and never overlaps', () => {
    const nodes = [card('lead', { width: 258, height: 104 }), ...Array.from({ length: 7 }, (_, i) => card(`w${i}`)), card('rev')]
    const edges = [...nodes.slice(1, 8).map(n => edge('lead', n.key)), ...nodes.slice(1, 8).map(n => edge(n.key, 'rev'))]
    const { layers } = layerOrder(nodes, edges)
    for (const [direction, wrap] of [['right', 7], ['right', 3], ['down', 4]] as const) {
      const g = flowGeometry(nodes, layers, edges, direction, wrap, 16, 48)
      const rects = nodes.map(n => ({ key: n.key, r: rect(g.at.get(n.key)!.x, g.at.get(n.key)!.y, n.width, n.height) }))
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i].r, rects[j].r), `${rects[i].key}/${rects[j].key}`).toBe(false)
      const main = (k: string) => direction === 'right' ? g.at.get(k)!.x : g.at.get(k)!.y
      expect(main('lead')).toBeLessThan(main('w0'))
      expect(Math.max(...nodes.slice(1, 8).map(n => main(n.key)))).toBeLessThan(main('rev'))
      expect(Math.max(...rects.map(r => r.r.right))).toBe(g.width)
      expect(Math.max(...rects.map(r => r.r.bottom))).toBe(g.height)
      const lines = new Set(nodes.slice(1, 8).map(n => main(n.key))).size
      expect(lines).toBe(Math.ceil(7 / wrap))
    }
  })
})

describe('placement', () => {
  it('puts leads first and strongly connected items next to each other without overlaps', () => {
    const boxes = [card('docs', { width: 640, height: 300 }), card('build', { width: 640, height: 500 }), card('lead', { width: 640, height: 160, lead: true }), card('review', { width: 640, height: 300 }), card('idle', { width: 400, height: 200 })]
    const edges = [edge('lead', 'build', 8), edge('build', 'review', 6), edge('review', 'docs', 1)]
    const order = connectionOrder(boxes, edges)
    expect(order.map(b => b.key)).toEqual(['lead', 'build', 'review', 'docs', 'idle'])
    const at = greedyPlace(order, edges, { gap: 16, startY: 60, obstacles: [], target: 1.6, wire: .6 })
    expect(at.get('lead')).toEqual({ x: 0, y: 60 })
    const rects = new Map(order.map(b => [b.key, rect(at.get(b.key)!.x, at.get(b.key)!.y, b.width, b.height)]))
    const all = [...rects.values()]
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i], all[j])).toBe(false)
    // build touches lead and review across one gutter.
    const gutter = (a: GRect, b: GRect) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom)
    expect(gutter(rects.get('lead')!, rects.get('build')!)).toBe(16)
    expect(gutter(rects.get('build')!, rects.get('review')!)).toBe(16)
  })
})

describe('routeOrthogonal', () => {
  it('routes along gutters with orthogonal segments that never enter a card', () => {
    const random = rng(21)
    let routed = 0, requested = 0
    for (let round = 0; round < 12; round++) {
      const cards: GRect[] = []
      const cols = 3 + Math.floor(random() * 4), rows = 2 + Math.floor(random() * 4)
      for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) if (random() < .85) cards.push(rect(c * 240 + (random() < .3 ? 8 : 0), r * 104, 224, 88))
      const requests = Array.from({ length: 10 }, (_, i) => {
        const a = Math.floor(random() * cards.length), b = (a + 1 + Math.floor(random() * (cards.length - 1))) % cards.length
        return { from: `c${a}`, to: `c${b}`, weight: 1, a: cards[a], b: cards[b], key: i }
      })
      requested += requests.length
      const { routes, unrouted } = routeOrthogonal(requests, cards, 8)
      expect(routes.length + unrouted.length).toBe(requests.length)
      routed += routes.length
      for (const route of routes) {
        const req = requests.find(r => r.from === route.from && r.to === route.to)!
        const onBorder = (p: { x: number; y: number }, r: GRect) => (p.x === r.left || p.x === r.right) && p.y >= r.top && p.y <= r.bottom || (p.y === r.top || p.y === r.bottom) && p.x >= r.left && p.x <= r.right
        expect(onBorder(route.points[0], req.a)).toBe(true)
        expect(onBorder(route.points[route.points.length - 1], req.b)).toBe(true)
        for (let i = 0; i + 1 < route.points.length; i++) {
          const p = route.points[i], q = route.points[i + 1]
          expect(p.x === q.x || p.y === q.y, 'orthogonal').toBe(true)
          for (const c of cards) expect(segmentHitsRect(p, q, c), `${JSON.stringify([p, q])} cuts ${JSON.stringify(c)}`).toBe(false)
        }
      }
    }
    expect(routed / requested).toBeGreaterThan(.95)
  })

  it('reports an edge unrouted rather than cutting through cards that enclose its endpoint', () => {
    const inner = rect(300, 300, 100, 60), outside = rect(0, 0, 100, 60)
    const walls = [rect(200, 200, 300, 90), rect(200, 370, 300, 90), rect(200, 290, 90, 80), rect(410, 290, 90, 80)]
    const { routes, unrouted } = routeOrthogonal([{ from: 'in', to: 'out', weight: 1, a: inner, b: outside }], [inner, outside, ...walls], 8)
    expect(routes).toEqual([])
    expect(unrouted).toEqual([{ from: 'in', to: 'out' }])
  })
})

describe('wireMetrics', () => {
  it('counts proper crossings between edges that share no endpoint and weighted length', () => {
    const rects = new Map([['a', rect(0, 0, 10, 10)], ['b', rect(100, 100, 10, 10)], ['c', rect(100, 0, 10, 10)], ['d', rect(0, 100, 10, 10)]])
    const m = wireMetrics(rects, [edge('a', 'b', 2), edge('c', 'd'), edge('a', 'c')])
    expect(m.crossings).toBe(1)
    expect(m.edges).toBe(3)
    expect(m.weightedLength).toBe(Math.round(2 * Math.hypot(100, 100) + Math.hypot(100, 100) + 100))
  })
})
