/** Pure graph algorithms behind the circuit-style Auto-arrange: edge lifting through the layout
 * tree, Sugiyama-style layered ordering, flow geometry, connection-aware placement, an orthogonal
 * router and the wiring metrics. No DOM, clock or randomness: identical input gives identical output. */

export interface GPoint { x: number; y: number }
export interface GRect { left: number; top: number; right: number; bottom: number }
/** A weighted, directed relationship between two layout keys (any depth of the tree). */
export interface LayoutEdge { from: string; to: string; weight: number; kind?: string }
export interface GBox { key: string; width: number; height: number; lead?: boolean }
export interface LayoutRoute { from: string; to: string; kind?: string; weight: number; points: GPoint[]; bends: number }

const EPS = 1e-9
const rw = (r: GRect) => r.right - r.left
const rh = (r: GRect) => r.bottom - r.top
const center = (r: GRect): GPoint => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
const box = (x: number, y: number, w: number, h: number): GRect => ({ left: x, top: y, right: x + w, bottom: y + h })
const hits = (a: GRect, b: GRect, margin = 0) => a.left < b.right + margin && b.left < a.right + margin && a.top < b.bottom + margin && b.top < a.bottom + margin
const byNumber = (a: number, b: number) => a - b

// ---------------------------------------------------------------------------
// Edge weights and lifting

/** Relationship weight: ownership and graph structure are stable; message traffic grows with
 * volume and fades with recency (`opacity`); delegations, reviews and open requests count more. */
export function linkWeight(link: { kind: string; count?: number; opacity?: number; unresolved?: number; connection?: { items?: Array<{ kind?: string }> } }): number {
  switch (link.kind) {
    case 'manages': return 4
    case 'dependency': case 'verification': return 3
    case 'message': {
      const volume = 1 + Math.log2(1 + Math.max(0, link.count ?? 1))
      const recency = .35 + .65 * Math.max(0, Math.min(1, link.opacity ?? 1))
      const directed = link.connection?.items?.some(i => i.kind === 'delegation' || i.kind === 'review') ? 1.5 : 1
      return volume * recency * directed + (link.unresolved ? .5 : 0)
    }
    default: return 1
  }
}

/** Lifts every edge to the level where its endpoints are siblings: an edge between two agents in
 * different groups becomes a group↔group edge inside their project, and between projects a root
 * edge (container key `''`). Edges between an item and its own ancestor carry no placement signal.
 * Parallel edges merge (weights add); output order is deterministic. */
export function liftEdges(edges: LayoutEdge[], parentOf: Map<string, string | undefined>): Map<string, LayoutEdge[]> {
  const chain = (key: string) => { const out: string[] = []; for (let k: string | undefined = key; k !== undefined && out.length < 64; k = parentOf.get(k)) out.push(k); return out }
  const merged = new Map<string, Map<string, LayoutEdge>>()
  for (const edge of edges) {
    if (!parentOf.has(edge.from) || !parentOf.has(edge.to) || edge.from === edge.to || !(edge.weight > 0)) continue
    const a = chain(edge.from), b = chain(edge.to), at = new Map(a.map((k, i) => [k, i]))
    const j = b.findIndex(k => at.has(k))
    let container: string, x: string, y: string
    if (j < 0) { container = ''; x = a[a.length - 1]; y = b[b.length - 1] }
    else { const i = at.get(b[j])!; if (i === 0 || j === 0) continue; container = b[j]; x = a[i - 1]; y = b[j - 1] }
    const bucket = merged.get(container) ?? new Map<string, LayoutEdge>()
    merged.set(container, bucket)
    const id = JSON.stringify([x, y]), prev = bucket.get(id)
    if (prev) prev.weight += edge.weight; else bucket.set(id, { from: x, to: y, weight: edge.weight, kind: edge.kind })
  }
  return new Map([...merged].map(([k, bucket]) => [k, [...bucket.values()]]))
}

// ---------------------------------------------------------------------------
// Layered ordering (Sugiyama): cycle removal, layering, dummies, crossing minimisation

interface DagEdge { u: number; v: number; w: number }

/** Ranks connected nodes along the flow (leads and sources first) and orders each layer to minimise
 * weighted crossings with barycenter sweeps plus adjacent transposition. Returns real keys only;
 * long edges are routed through dummy slots while ordering. */
export function layerOrder(nodes: GBox[], edges: LayoutEdge[]): { layers: string[][]; crossings: number } {
  const n = nodes.length, index = new Map(nodes.map((node, i) => [node.key, i]))
  if (!n) return { layers: [], crossings: 0 }
  const pair = new Map<string, number>()
  for (const e of edges) {
    const u = index.get(e.from), v = index.get(e.to)
    if (u === undefined || v === undefined || u === v) continue
    pair.set(`${u},${v}`, (pair.get(`${u},${v}`) ?? 0) + e.weight)
  }
  const inW = new Array<number>(n).fill(0), outW = new Array<number>(n).fill(0)
  for (const [id, w] of pair) { const [u, v] = id.split(',').map(Number); outW[u] += w; inW[v] += w }
  const rank = [...nodes.keys()].sort((a, b) => (nodes[a].lead ? 0 : 1) - (nodes[b].lead ? 0 : 1) || (inW[a] - outW[a]) - (inW[b] - outW[b]) || a - b)
  const position = new Array<number>(n); rank.forEach((node, i) => { position[node] = i })
  // Cycle removal: DFS in priority order; an edge back onto the stack is reversed.
  const out: Array<Array<{ v: number; w: number }>> = Array.from({ length: n }, () => [])
  for (const [id, w] of pair) { const [u, v] = id.split(',').map(Number); out[u].push({ v, w }) }
  for (const list of out) list.sort((a, b) => b.w - a.w || position[a.v] - position[b.v])
  const state = new Array<number>(n).fill(0), dag = new Map<string, DagEdge>()
  const add = (u: number, v: number, w: number) => { const id = `${u},${v}`, prev = dag.get(id); if (prev) prev.w += w; else dag.set(id, { u, v, w }) }
  for (const root of rank) {
    if (state[root]) continue
    const stack: Array<{ node: number; next: number }> = [{ node: root, next: 0 }]
    state[root] = 1
    while (stack.length) {
      const top = stack[stack.length - 1]
      if (top.next >= out[top.node].length) { state[top.node] = 2; stack.pop(); continue }
      const { v, w } = out[top.node][top.next++]
      if (state[v] === 1) add(v, top.node, w)
      else { add(top.node, v, w); if (!state[v]) { state[v] = 1; stack.push({ node: v, next: 0 }) } }
    }
  }
  // Layering: longest path, then sources pulled next to their earliest successor.
  const preds: number[][] = Array.from({ length: n }, () => []), succs: number[][] = Array.from({ length: n }, () => [])
  for (const e of dag.values()) { preds[e.v].push(e.u); succs[e.u].push(e.v) }
  const indeg = preds.map(p => p.length), layer = new Array<number>(n).fill(0), topo: number[] = []
  const ready = rank.filter(i => !indeg[i])
  while (ready.length) {
    const u = ready.shift()!
    topo.push(u)
    for (const v of succs[u]) { layer[v] = Math.max(layer[v], layer[u] + 1); if (!--indeg[v]) ready.push(v) }
  }
  for (const u of [...topo].reverse()) if (!preds[u].length && succs[u].length) layer[u] = Math.min(...succs[u].map(v => layer[v])) - 1
  const depth = Math.max(...layer) + 1
  // Dummy chains for edges that span more than one layer.
  const layerOf = [...layer], weighted: DagEdge[] = []
  let next = n
  for (const e of [...dag.values()].sort((a, b) => a.u - b.u || a.v - b.v)) {
    let u = e.u
    for (let l = layer[e.u] + 1; l < layer[e.v]; l++) { const d = next++; layerOf[d] = l; weighted.push({ u, v: d, w: e.w }); u = d }
    weighted.push({ u, v: e.v, w: e.w })
  }
  const up: Array<Array<{ v: number; w: number }>> = Array.from({ length: next }, () => []), down: Array<Array<{ v: number; w: number }>> = Array.from({ length: next }, () => [])
  for (const e of weighted) { down[e.u].push({ v: e.v, w: e.w }); up[e.v].push({ v: e.u, w: e.w }) }
  let layers: number[][] = Array.from({ length: depth }, () => [])
  const seen = new Set<number>()
  // Initial order: breadth-first from the priority order, so related nodes start together.
  const queue = [...rank]
  for (let q = 0; q < queue.length; q++) {
    const u = queue[q]
    if (seen.has(u)) continue
    seen.add(u); layers[layerOf[u]].push(u)
    for (const { v } of down[u]) if (!seen.has(v)) queue.splice(q + 1, 0, v)
  }
  const pos = new Array<number>(next).fill(0)
  const index_ = (ls: number[][]) => { for (const l of ls) l.forEach((u, i) => { pos[u] = i }) }
  const between = (upper: number[]) => {
    let total = 0
    const segments: Array<{ a: number; b: number; w: number }> = []
    for (const u of upper) for (const { v, w } of down[u]) segments.push({ a: pos[u], b: pos[v], w })
    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
      const s = segments[i], t = segments[j]
      if ((s.a - t.a) * (s.b - t.b) < 0) total += s.w * t.w
    }
    return total
  }
  const crossings = (ls: number[][]) => { index_(ls); let total = 0; for (let l = 0; l + 1 < ls.length; l++) total += between(ls[l]); return total }
  let best = layers.map(l => [...l]), bestCrossings = crossings(layers)
  for (let iter = 0; iter < 24 && bestCrossings > EPS; iter++) {
    const downward = iter % 2 === 0
    index_(layers)
    const order = downward ? [...layers.keys()].slice(1) : [...layers.keys()].slice(0, -1).reverse()
    for (const l of order) {
      const key = new Map(layers[l].map(u => {
        const nb = downward ? up[u] : down[u], total = nb.reduce((s, e) => s + e.w, 0)
        return [u, total ? nb.reduce((s, e) => s + e.w * pos[e.v], 0) / total : pos[u]] as const
      }))
      layers[l] = [...layers[l]].sort((a, b) => key.get(a)! - key.get(b)! || pos[a] - pos[b])
      layers[l].forEach((u, i) => { pos[u] = i })
    }
    transpose(layers)
    const c = crossings(layers)
    if (c < bestCrossings - EPS) { bestCrossings = c; best = layers.map(l => [...l]) }
  }
  function transpose(ls: number[][]) {
    index_(ls)
    const local = (u: number, v: number) => {
      let c = 0
      for (const nb of [up, down]) for (const e of nb[u]) for (const f of nb[v]) if (pos[e.v] > pos[f.v]) c += e.w * f.w
      return c
    }
    for (let pass = 0, improved = true; improved && pass < 4; pass++) {
      improved = false
      for (const l of ls) for (let i = 0; i + 1 < l.length; i++) {
        const u = l[i], v = l[i + 1]
        if (local(v, u) < local(u, v) - EPS) { l[i] = v; l[i + 1] = u; pos[v] = i; pos[u] = i + 1; improved = true }
      }
    }
  }
  layers = best
  return { layers: layers.map(l => l.filter(u => u < n).map(u => nodes[u].key)).filter(l => l.length), crossings: bestCrossings }
}

/** Weighted isotonic regression (pool adjacent violators): the non-decreasing sequence closest to `target`. */
function isotonic(target: number[], weight: number[]): number[] {
  const blocks: Array<{ value: number; weight: number; count: number }> = []
  target.forEach((t, i) => {
    blocks.push({ value: t, weight: weight[i], count: 1 })
    while (blocks.length > 1 && blocks[blocks.length - 2].value > blocks[blocks.length - 1].value) {
      const b = blocks.pop()!, a = blocks[blocks.length - 1], w = a.weight + b.weight
      a.value = (a.value * a.weight + b.value * b.weight) / w; a.weight = w; a.count += b.count
    }
  })
  return blocks.flatMap(b => new Array<number>(b.count).fill(b.value))
}

export type FlowDirection = 'right' | 'down'
/** Places ordered layers as lines along `direction` (a layer longer than `wrap` splits into adjacent
 * lines), then aligns each card across the flow with the weighted mean of its neighbours, keeping
 * order and spacing (isotonic sweeps), so connected cards sit level and wires stay short. */
export function flowGeometry(nodes: GBox[], layers: string[][], edges: LayoutEdge[], direction: FlowDirection, wrap: number, gap: number, layerGap: number): { at: Map<string, GPoint>; width: number; height: number } {
  const size = new Map(nodes.map(n => [n.key, n]))
  const main = (k: string) => direction === 'right' ? size.get(k)!.width : size.get(k)!.height
  const cross = (k: string) => direction === 'right' ? size.get(k)!.height : size.get(k)!.width
  const lines: string[][] = []
  const lineStart: number[] = []
  let cursor = 0
  layers.forEach((layer, l) => {
    const step = Math.max(1, wrap)
    for (let i = 0; i < layer.length; i += step) {
      const line = layer.slice(i, i + step)
      lines.push(line); lineStart.push(cursor)
      cursor += Math.max(...line.map(main)) + (i + step < layer.length ? gap : l + 1 < layers.length ? layerGap : 0)
    }
  })
  const neighbours = new Map<string, Array<{ key: string; w: number }>>()
  for (const e of edges) {
    if (!size.has(e.from) || !size.has(e.to) || e.from === e.to) continue
    for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) { const list = neighbours.get(a) ?? []; list.push({ key: b, w: e.weight }); neighbours.set(a, list) }
  }
  const offsets = lines.map(line => { let o = 0; return line.map(k => { const at = o; o += cross(k) + gap; return at }) })
  const totals = lines.map((line, i) => line.length ? offsets[i][line.length - 1] + cross(line[line.length - 1]) : 0)
  const extent = Math.max(0, ...totals)
  const lineOf = new Map<string, number>()
  lines.forEach((line, i) => line.forEach(k => lineOf.set(k, i)))
  // Start centred, then sweep forward/backward toward neighbours.
  const perNode = lines.map((line, i) => line.map(() => (extent - totals[i]) / 2))
  const place = (i: number) => {
    const line = lines[i]
    const target = line.map((k, j) => {
      const nb = (neighbours.get(k) ?? []).filter(e => lineOf.get(e.key) !== i), total = nb.reduce((s, e) => s + e.w, 0)
      const want = total ? nb.reduce((s, e) => s + e.w * centreOf(e.key), 0) / total : perNode[i][j] + offsets[i][j] + cross(k) / 2
      return want - cross(k) / 2 - offsets[i][j]
    })
    const weight = line.map(k => .05 + (neighbours.get(k) ?? []).reduce((s, e) => s + e.w, 0))
    const fitted = isotonic(target, weight).map(t => Math.max(0, Math.min(extent - totals[i], t)))
    perNode[i] = fitted
  }
  function centreOf(k: string) { const i = lineOf.get(k)!, j = lines[i].indexOf(k); return perNode[i][j] + offsets[i][j] + cross(k) / 2 }
  for (let sweep = 0; sweep < 4; sweep++) {
    const order = sweep % 2 ? [...lines.keys()].reverse() : [...lines.keys()]
    for (const i of order) place(i)
  }
  const at = new Map<string, GPoint>()
  // Snap to whole units so a re-arrange reproduces identical anchors.
  lines.forEach((line, i) => line.forEach((k, j) => {
    const m = Math.round(lineStart[i]), c = Math.round(perNode[i][j]) + offsets[i][j]
    at.set(k, direction === 'right' ? { x: m, y: c } : { x: c, y: m })
  }))
  return { at, width: Math.max(0, ...[...at].map(([k, p]) => p.x + size.get(k)!.width)), height: Math.max(0, ...[...at].map(([k, p]) => p.y + size.get(k)!.height)) }
}

// ---------------------------------------------------------------------------
// Connection-aware placement for mixed-size siblings (groups/runs in a project, projects at the root)

/** Leads first, then repeatedly the item most strongly connected to those already ordered;
 * unconnected items keep their tree order at the end. */
export function connectionOrder(boxes: GBox[], edges: LayoutEdge[]): GBox[] {
  const index = new Map(boxes.map((b, i) => [b.key, i]))
  const w = boxes.map(() => new Map<number, number>())
  for (const e of edges) {
    const u = index.get(e.from), v = index.get(e.to)
    if (u === undefined || v === undefined || u === v) continue
    w[u].set(v, (w[u].get(v) ?? 0) + e.weight); w[v].set(u, (w[v].get(u) ?? 0) + e.weight)
  }
  const degree = w.map(m => [...m.values()].reduce((s, x) => s + x, 0))
  const done = new Set<number>(), order: number[] = [], pull = boxes.map(() => 0)
  const take = (i: number) => { done.add(i); order.push(i); for (const [v, x] of w[i]) pull[v] += x }
  for (const i of boxes.keys()) if (boxes[i].lead) take(i)
  while (order.length < boxes.length) {
    let pick = -1
    for (const i of boxes.keys()) {
      if (done.has(i)) continue
      if (pick < 0 || pull[i] > pull[pick] + EPS || Math.abs(pull[i] - pull[pick]) <= EPS && (degree[i] > degree[pick] + EPS && pull[i] > EPS || (degree[pick] <= EPS && degree[i] > EPS))) pick = i
    }
    if (pull[pick] <= EPS && degree[pick] <= EPS) { for (const i of boxes.keys()) if (!done.has(i)) take(i); break }
    take(pick)
  }
  return order.map(i => boxes[i])
}

export interface PlaceOptions {
  gap: number; startY: number; obstacles: GRect[]; target: number
  /** Cost per unit of weighted wire length, relative to the shape term. */
  wire: number
  /** Stability: current top-left per key and the cost per unit of displacement. */
  previous?: Map<string, GPoint>; stay?: number
  /** Already placed siblings (incremental mode): obstacles that also attract their neighbours. */
  fixed?: Map<string, GRect>
  /** Always part of the scored bounds (e.g. the container's header strip). */
  frame?: GRect
  /** Soft keep-out areas (neighbours of the container and of its ancestors): a slot whose growth
   * reaches one costs extra, in proportion to `weight` (the cards that would have to move). A slot
   * beyond its level's `span` widens that whole level, so the growth is swept across the span. */
  avoid?: Array<GRect & { weight?: number; span?: GRect }>; avoidMargin?: number
}
/** Greedy constructive placement: each box, in order, takes the free corner slot next to already
 * placed boxes that minimises weighted Manhattan wire length plus bounding-box growth against the
 * target aspect (and, when given, displacement from its previous position). */
export function greedyPlace(boxes: GBox[], edges: LayoutEdge[], o: PlaceOptions): Map<string, GPoint> {
  const placed = new Map<string, GRect>(o.fixed ?? [])
  const at = new Map<string, GPoint>()
  const unit = Math.max(1, boxes.reduce((s, b) => s + Math.hypot(b.width, b.height), 0) / Math.max(1, boxes.length))
  const nb = new Map<string, Array<{ key: string; w: number }>>()
  for (const e of edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) { const list = nb.get(a) ?? []; list.push({ key: b, w: e.weight }); nb.set(a, list) }
  const totalArea = boxes.reduce((s, b) => s + b.width * b.height, 0) || 1
  let area = [...placed.values()].reduce((s, r) => s + rw(r) * rh(r), 0)
  let bounds: GRect | undefined = [...placed.values(), ...o.obstacles, ...(o.frame ? [o.frame] : [])].reduce<GRect | undefined>((u, r) => u ? { left: Math.min(u.left, r.left), top: Math.min(u.top, r.top), right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom) } : { ...r }, undefined)
  boxes.forEach((b, count) => {
    const spots: GPoint[] = [{ x: 0, y: o.startY }]
    for (const r of [...placed.values(), ...o.obstacles]) {
      spots.push({ x: r.right + o.gap, y: r.top }, { x: r.left, y: r.bottom + o.gap }, { x: r.right + o.gap, y: o.startY }, { x: 0, y: r.bottom + o.gap }, { x: r.right - b.width, y: r.bottom + o.gap }, { x: r.right + o.gap, y: r.bottom - b.height })
    }
    const prev = o.previous?.get(b.key)
    if (prev) spots.push(prev)
    let best: { p: GPoint; cost: number } | undefined
    const seen = new Set<string>()
    area += b.width * b.height
    for (const p of spots) {
      if (p.x < -EPS || p.y < o.startY - EPS) continue
      const id = `${p.x},${p.y}`
      if (seen.has(id)) continue
      seen.add(id)
      const r = box(p.x, p.y, b.width, b.height)
      if ([...placed.values()].some(q => hits(r, q, o.gap - EPS)) || o.obstacles.some(q => hits(r, q, o.gap - EPS))) continue
      const u = bounds ? { left: Math.min(bounds.left, r.left), top: Math.min(bounds.top, r.top), right: Math.max(bounds.right, r.right), bottom: Math.max(bounds.bottom, r.bottom) } : r
      const progress = (count + 1) / boxes.length
      const shape = progress * Math.abs(Math.log(Math.max(1, rw(u)) / Math.max(1, rh(u)) / o.target)) + .35 * Math.log(Math.max(1, rw(u) * rh(u)) / Math.max(1, Math.min(totalArea, area)))
      const c = center(r)
      let wire = 0
      for (const e of nb.get(b.key) ?? []) { const q = placed.get(e.key); if (q) { const d = center(q); wire += e.w * (Math.abs(c.x - d.x) + Math.abs(c.y - d.y)) / unit } }
      const stay = prev && o.stay ? o.stay * (Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y)) / unit : 0
      const intrude = o.avoid ? o.avoid.reduce((sum, q) => sum + (hits(sweep(r, o.avoidMargin ?? 0, q.span), q) ? 4 * (q.weight ?? 1) : 0), 0) : 0
      const cost = shape + o.wire * wire + stay + intrude
      if (!best || cost < best.cost - EPS || Math.abs(cost - best.cost) <= EPS && (p.y < best.p.y || p.y === best.p.y && p.x < best.p.x)) best = { p, cost }
    }
    if (!best) {
      const bottom = Math.max(o.startY, ...[...placed.values(), ...o.obstacles].map(r => r.bottom + o.gap))
      best = { p: { x: 0, y: bottom }, cost: 0 }
    }
    const r = box(best.p.x, best.p.y, b.width, b.height)
    placed.set(b.key, r); at.set(b.key, best.p)
    bounds = bounds ? { left: Math.min(bounds.left, r.left), top: Math.min(bounds.top, r.top), right: Math.max(bounds.right, r.right), bottom: Math.max(bounds.bottom, r.bottom) } : r
  })
  return at
}

/** The area a card at `r` claims at a level spanning `span`: past a side, the level grows along its whole extent. */
export function sweep(r: GRect, margin: number, span?: GRect): GRect {
  const g = { left: r.left - margin, top: r.top - margin, right: r.right + margin, bottom: r.bottom + margin }
  if (!span) return g
  const wide = g.left < span.left || g.right > span.right, tall = g.top < span.top || g.bottom > span.bottom
  return { left: tall ? Math.min(g.left, span.left) : g.left, right: tall ? Math.max(g.right, span.right) : g.right, top: wide ? Math.min(g.top, span.top) : g.top, bottom: wide ? Math.max(g.bottom, span.bottom) : g.bottom }
}

/** Σ weight × Manhattan distance between centres, per unit weight. */
export function wireCost(rects: Map<string, GRect>, edges: LayoutEdge[]): number {
  let total = 0, weight = 0
  for (const e of edges) {
    const a = rects.get(e.from), b = rects.get(e.to)
    if (!a || !b) continue
    const p = center(a), q = center(b)
    total += e.weight * (Math.abs(p.x - q.x) + Math.abs(p.y - q.y)); weight += e.weight
  }
  return weight ? total / weight : 0
}

// ---------------------------------------------------------------------------
// Metrics

const orient = (a: GPoint, b: GPoint, c: GPoint) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
/** Proper intersection of two segments (touching or collinear overlap does not count). */
export function segmentsCross(a: GPoint, b: GPoint, c: GPoint, d: GPoint): boolean {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b)
  return o1 * o2 < 0 && o3 * o4 < 0
}
export interface WireMetrics {
  edges: number
  /** Straight centre-to-centre segments that cross, between edges without a shared endpoint. */
  crossings: number
  /** Σ weight × Euclidean centre distance. */
  weightedLength: number
  length: number
}
export function wireMetrics(rects: Map<string, GRect>, edges: LayoutEdge[]): WireMetrics {
  const segments = edges.flatMap(e => { const a = rects.get(e.from), b = rects.get(e.to); return a && b && e.from !== e.to ? [{ e, p: center(a), q: center(b) }] : [] })
  let crossings = 0, weightedLength = 0, length = 0
  for (const s of segments) { const d = Math.hypot(s.p.x - s.q.x, s.p.y - s.q.y); length += d; weightedLength += s.e.weight * d }
  for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
    const s = segments[i], t = segments[j]
    if (new Set([s.e.from, s.e.to, t.e.from, t.e.to]).size < 4) continue
    if (segmentsCross(s.p, s.q, t.p, t.q)) crossings++
  }
  return { edges: segments.length, crossings, weightedLength: Math.round(weightedLength), length: Math.round(length) }
}
/** Crossings between orthogonal routes (interior points only; shared endpoints do not count). */
export function routeCrossings(routes: LayoutRoute[]): number {
  let total = 0
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) {
    const a = routes[i], b = routes[j]
    if (new Set([a.from, a.to, b.from, b.to]).size < 4) continue
    let crossed = false
    for (let s = 0; s + 1 < a.points.length && !crossed; s++) for (let t = 0; t + 1 < b.points.length && !crossed; t++) if (segmentsCross(a.points[s], a.points[s + 1], b.points[t], b.points[t + 1])) crossed = true
    if (crossed) total++
  }
  return total
}

// ---------------------------------------------------------------------------
// Orthogonal routing

/** Strict interior test for an axis-aligned segment against a rect (riding along a border is allowed). */
export function segmentHitsRect(a: GPoint, b: GPoint, r: GRect): boolean {
  if (Math.abs(a.x - b.x) < EPS) return a.x > r.left + EPS && a.x < r.right - EPS && Math.max(a.y, b.y) > r.top + EPS && Math.min(a.y, b.y) < r.bottom - EPS
  return a.y > r.top + EPS && a.y < r.bottom - EPS && Math.max(a.x, b.x) > r.left + EPS && Math.min(a.x, b.x) < r.right - EPS
}

/** 355: the most cells one rect is indexed under. A wider rect (or a non-finite one) is kept on `wide`, which every query
 *  returns, so the cell map holds at most GRID_CELLS_PER_RECT × rects entries whatever the geometry. release268 indexed a
 *  project region that a layout drift had pushed to y ≈ 1e9 cell by cell: each render's routing ran longer (long tasks up
 *  to 300 s), until the Map passed 2^24 entries and Home crashed ("Map maximum size exceeded"). */
export const GRID_CELLS_PER_RECT = 256
/** 355 r2 (the agent): cell indices must step: past 2^53 `x++` no longer advances (x = 1e20 looped forever with a span of 1).
 *  A rect or query whose indices are not safe integers (or are non-finite) is not indexed. */
const steppable = (...v: number[]) => v.every(Number.isSafeInteger)
class Grid {
  private cells = new Map<string, number[]>()
  private wide: number[] = []
  constructor(private rects: GRect[], private size = 320) {
    rects.forEach((r, i) => {
      const x0 = Math.floor(r.left / size), x1 = Math.floor(r.right / size), y0 = Math.floor(r.top / size), y1 = Math.floor(r.bottom / size)
      if (!steppable(x0, x1, y0, y1) || !((x1 - x0 + 1) * (y1 - y0 + 1) <= GRID_CELLS_PER_RECT)) { this.wide.push(i); return }
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = `${x},${y}`; const list = this.cells.get(k) ?? []; list.push(i); this.cells.set(k, list) }
    })
  }
  near(a: GPoint, b: GPoint): number[] {
    const out = new Set<number>(this.wide), s = this.size
    const x0 = Math.floor(Math.min(a.x, b.x) / s), x1 = Math.floor(Math.max(a.x, b.x) / s), y0 = Math.floor(Math.min(a.y, b.y) / s), y1 = Math.floor(Math.max(a.y, b.y) / s)
    if (!steppable(x0, x1, y0, y1) || !((x1 - x0 + 1) * (y1 - y0 + 1) <= 4096)) return this.rects.map((_, i) => i)
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const i of this.cells.get(`${x},${y}`) ?? []) out.add(i)
    return [...out]
  }
  inWindow(w: GRect): number[] { return this.near({ x: w.left, y: w.top }, { x: w.right, y: w.bottom }).filter(i => hits(this.rects[i], w)) }
}

export interface RouteRequest { from: string; to: string; kind?: string; weight: number; a: GRect; b: GRect }
/** 367: a route candidate is packed as `cost · KEY_SLOTS + index` in one float, so the cheapest sorts first natively. The
 *  index decodes exactly only while the key stays a safe integer: release280 packed NaN costs (a non-finite card) and
 *  costs past 2^31 px (runaway geometry), whose rounded-away low bits decoded to a port pair that does not exist and
 *  took Home down ("Cannot destructure property 's' of 'pairs[pi]'"). So only a cost up to KEY_COST_MAX (the largest whose
 *  key is still ≤ 2^53 − 1) is packed; a longer candidate keeps its true cost and index apart, on an overflow list sorted
 *  by (cost, index) and tried after every packed one (all of which are cheaper), so the order is exactly by cost. A
 *  non-finite cost is never a candidate. At most 16 port pairs × (2 + 48 + 48) = 1 568 indices are used of KEY_SLOTS. */
const KEY_SLOTS = 65536 * 64
export const KEY_COST_MAX = (Number.MAX_SAFE_INTEGER + 1) / KEY_SLOTS - 1
const finiteRect = (r: GRect) => Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.right) && Number.isFinite(r.bottom)
/** Orthogonal wires along the gutters between cards: each leaves its card perpendicular to a side
 * (a short stub), then takes the cheapest L/Z route on gutter centre lines, else a bend-penalised
 * A* over the local Hanan grid. A route never enters a card's interior (its own cards included,
 * beyond the stubs); an edge with no such route is reported unrouted instead of cutting through. */
export function routeOrthogonal(requests: RouteRequest[], obstacles: GRect[], clearance = 8): { routes: LayoutRoute[]; unrouted: Array<{ from: string; to: string }> } {
  const margin = Math.max(0, clearance / 2 - 1)
  const inflated = obstacles.map(r => ({ left: r.left - margin, top: r.top - margin, right: r.right + margin, bottom: r.bottom + margin }))
  const grid = new Grid(inflated)
  const routes: LayoutRoute[] = [], unrouted: Array<{ from: string; to: string }> = []
  const stub = clearance
  const same = (r: GRect, q: GRect) => Math.abs(r.left - q.left) < EPS && Math.abs(r.top - q.top) < EPS && Math.abs(r.right - q.right) < EPS && Math.abs(r.bottom - q.bottom) < EPS
  for (const req of requests) {
    // 367: a card with a non-finite edge has no ports to route between.
    if (!finiteRect(req.a) || !finiteRect(req.b)) { unrouted.push({ from: req.from, to: req.to }); continue }
    const own = [req.a, req.b].map(r => ({ left: r.left - margin, top: r.top - margin, right: r.right + margin, bottom: r.bottom + margin }))
    const clear = (p: GPoint, q: GPoint, ignoreOwn: boolean) => {
      // 345: only an endpoint's clearance halo is exempt at its port, never its body.
      // simplify() can merge a short stub into a long first/last leg; ignoring the whole
      // endpoint rectangle let that leg enter through its text and leave at the far port.
      if (segmentHitsRect(p, q, req.a) || segmentHitsRect(p, q, req.b)) return false
      for (const i of grid.near(p, q)) { const r = inflated[i]; if (ignoreOwn && (same(r, own[0]) || same(r, own[1]))) continue; if (segmentHitsRect(p, q, r)) return false }
      if (!ignoreOwn) for (const r of own) if (segmentHitsRect(p, q, r)) return false
      return true
    }
    const ports = (r: GRect) => [
      { port: { x: r.right, y: (r.top + r.bottom) / 2 }, out: { x: r.right + stub, y: (r.top + r.bottom) / 2 } },
      { port: { x: r.left, y: (r.top + r.bottom) / 2 }, out: { x: r.left - stub, y: (r.top + r.bottom) / 2 } },
      { port: { x: (r.left + r.right) / 2, y: r.bottom }, out: { x: (r.left + r.right) / 2, y: r.bottom + stub } },
      { port: { x: (r.left + r.right) / 2, y: r.top }, out: { x: (r.left + r.right) / 2, y: r.top - stub } },
    ]
    const pa = ports(req.a).filter(p => clear(p.port, p.out, true)), pb = ports(req.b).filter(p => clear(p.port, p.out, true))
    const window = { left: Math.min(req.a.left, req.b.left) - 480, top: Math.min(req.a.top, req.b.top) - 480, right: Math.max(req.a.right, req.b.right) + 480, bottom: Math.max(req.a.bottom, req.b.bottom) + 480 }
    const local = grid.inWindow(window).map(i => obstacles[i])
    const mx = (req.a.left + req.a.right + req.b.left + req.b.right) / 4, my = (req.a.top + req.a.bottom + req.b.top + req.b.bottom) / 4
    // 367: a gutter line off a non-finite obstacle edge is no line at all.
    const nearest = (values: number[], m: number) => [...new Set(values.filter(Number.isFinite).map(v => Math.round(v * 2) / 2))].sort((u, v) => Math.abs(u - m) - Math.abs(v - m) || u - v).slice(0, 48)
    const xs = nearest([...local.flatMap(r => [r.left - clearance, r.right + clearance]), ...pa.map(p => p.out.x), ...pb.map(p => p.out.x)], mx)
    const ys = nearest([...local.flatMap(r => [r.top - clearance, r.bottom + clearance]), ...pa.map(p => p.out.y), ...pb.map(p => p.out.y)], my)
    // Candidates are packed as (cost, shape) keys and only turned into paths when tried: the cheapest
    // valid one wins. Shapes: 0/1 = L via a corner, 2 = Z via gutter x, 3 = Z via gutter y.
    const pairs = pa.flatMap(s => pb.map(t => ({ s, t })))
    const perPair = 2 + xs.length + ys.length
    const keys = new Float64Array(pairs.length * perPair)
    let n = 0
    const overflow: Array<{ cost: number; code: number }> = []
    pairs.forEach(({ s, t }, pi) => {
      const a = s.out, b = t.out, base = pi * perPair
      const put = (i: number, length: number, bends: number) => {
        const cost = Math.round(length + 40 * bends)
        if (cost <= KEY_COST_MAX) keys[n++] = cost * KEY_SLOTS + base + i
        else if (Number.isFinite(cost)) overflow.push({ cost, code: base + i })
      }
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y)
      put(0, dx + dy, (dx && dy ? 1 : 0) + 2); put(1, dx + dy, (dx && dy ? 1 : 0) + 2)
      xs.forEach((x, i) => put(2 + i, Math.abs(x - a.x) + dy + Math.abs(b.x - x), 4))
      ys.forEach((y, i) => put(2 + xs.length + i, Math.abs(y - a.y) + dx + Math.abs(b.y - y), 4))
    })
    const sorted = keys.subarray(0, n).sort()
    const build = (code: number): GPoint[] | undefined => {
      const pi = Math.floor(code / perPair), i = code % perPair, pair = pairs[pi]
      if (!pair || !(i >= 0)) return undefined // 367: never a candidate that was not packed
      const { s, t } = pair, a = s.out, b = t.out
      const middle = i === 0 ? [{ x: b.x, y: a.y }] : i === 1 ? [{ x: a.x, y: b.y }] : i < 2 + xs.length ? [{ x: xs[i - 2], y: a.y }, { x: xs[i - 2], y: b.y }] : [{ x: a.x, y: ys[i - 2 - xs.length] }, { x: b.x, y: ys[i - 2 - xs.length] }]
      return simplify([s.port, a, ...middle, b, t.port])
    }
    const valid = (route: GPoint[]) => route.slice(1).every((q, i) => clear(route[i], q, i === 0 || i === route.length - 2))
    let path: GPoint[] | undefined
    for (let k = 0; k < sorted.length && !path; k++) { const candidate = build(sorted[k] % KEY_SLOTS); if (candidate && valid(candidate)) path = candidate }
    if (!path && overflow.length) {
      overflow.sort((u, v) => u.cost - v.cost || u.code - v.code)
      for (let k = 0; k < overflow.length && !path; k++) { const candidate = build(overflow[k].code); if (candidate && valid(candidate)) path = candidate }
    }
    if (!path && pa.length && pb.length) path = astar(req, pa, pb, xs, ys, clear)
    if (!path) { unrouted.push({ from: req.from, to: req.to }); continue }
    // Ports belong to exact painted edges. Rounding a fractional edge inward can turn
    // a validated route into a body crossing (or leave a port detached from its card).
    routes.push({ from: req.from, to: req.to, kind: req.kind, weight: req.weight, points: path, bends: Math.max(0, path.length - 2) })
  }
  return { routes, unrouted }
}

/** Drops zero-length and collinear interior points, keeping the port stubs. */
function simplify(path: GPoint[]): GPoint[] {
  const out: GPoint[] = []
  for (const p of path) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.x - p.x) < EPS && Math.abs(last.y - p.y) < EPS) continue
    if (out.length >= 2) {
      const a = out[out.length - 2], b = last
      if ((Math.abs(a.x - b.x) < EPS && Math.abs(b.x - p.x) < EPS) || (Math.abs(a.y - b.y) < EPS && Math.abs(b.y - p.y) < EPS)) { out[out.length - 1] = p; continue }
    }
    out.push(p)
  }
  return out
}

type Port = { port: GPoint; out: GPoint }
/** Bend-penalised A* on the Hanan grid spanned by gutter lines and the port stubs. */
function astar(req: RouteRequest, pa: Port[], pb: Port[], xs0: number[], ys0: number[], clear: (p: GPoint, q: GPoint, ignoreOwn: boolean) => boolean, expansionLimit = 40_000): GPoint[] | undefined {
  const search = astarSteps(req, pa, pb, xs0, ys0, clear, expansionLimit)
  let next = search.next()
  while (!next.done) next = search.next()
  return next.value
}

function* astarSteps(req: RouteRequest, pa: Port[], pb: Port[], xs0: number[], ys0: number[], clear: (p: GPoint, q: GPoint, ignoreOwn: boolean) => boolean, expansionLimit = 40_000): Generator<void, GPoint[] | undefined, void> {
  const xs = [...new Set([...xs0, ...pa.map(p => p.out.x), ...pb.map(p => p.out.x)])].sort(byNumber)
  const ys = [...new Set([...ys0, ...pa.map(p => p.out.y), ...pb.map(p => p.out.y)])].sort(byNumber)
  const W = xs.length, H = ys.length, BEND = 40
  const id = (i: number, j: number, d: number) => (j * W + i) * 5 + d
  const dist = new Map<number, number>(), from = new Map<number, number>()
  const goals = new Map<number, Port>()
  for (const t of pb) { const i = xs.indexOf(t.out.x), j = ys.indexOf(t.out.y); if (i >= 0 && j >= 0) goals.set(j * W + i, t) }
  const heap: Array<[number, number]> = []
  const hpush = (f: number, s: number) => { heap.push([f, s]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] < heap[i][0] || heap[p][0] === heap[i][0] && heap[p][1] <= heap[i][1]) break;[heap[p], heap[i]] = [heap[i], heap[p]]; i = p } }
  const hpop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; for (const c of [l, r]) if (c < heap.length && (heap[c][0] < heap[m][0] || heap[c][0] === heap[m][0] && heap[c][1] < heap[m][1])) m = c; if (m === i) break;[heap[m], heap[i]] = [heap[i], heap[m]]; i = m } } return top }
  const target = center(req.b)
  const h = (i: number, j: number) => Math.abs(xs[i] - target.x) + Math.abs(ys[j] - target.y)
  for (const s of pa) {
    const i = xs.indexOf(s.out.x), j = ys.indexOf(s.out.y)
    if (i < 0 || j < 0) continue
    const k = id(i, j, 4), g = 0
    if ((dist.get(k) ?? Infinity) > g) { dist.set(k, g); hpush(g + h(i, j), k) }
  }
  const moves = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  let expanded = 0
  const closed = new Set<number>()
  while (heap.length && expanded++ < expansionLimit) {
    if ((expanded & 63) === 0) yield // a deferred caller can stop between bounded slices
    const [, k] = hpop()
    if (closed.has(k)) continue
    closed.add(k)
    const d = k % 5, cell = (k - d) / 5, i = cell % W, j = (cell - i) / W, g = dist.get(k)!
    const goal = goals.get(cell)
    if (goal && clear(goal.out, goal.port, true)) {
      const cells: GPoint[] = []
      for (let c: number | undefined = k; c !== undefined; c = from.get(c)) { const cc = (c - c % 5) / 5; cells.push({ x: xs[cc % W], y: ys[(cc - cc % W) / W] }) }
      cells.reverse()
      const start = pa.find(s => s.out.x === cells[0].x && s.out.y === cells[0].y)!
      return simplify([start.port, ...cells, goal.port])
    }
    moves.forEach(([dx, dy], nd) => {
      const ni = i + dx, nj = j + dy
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) return
      const p = { x: xs[i], y: ys[j] }, q = { x: xs[ni], y: ys[nj] }
      if (!clear(p, q, false)) return
      const ng = g + Math.abs(q.x - p.x) + Math.abs(q.y - p.y) + (d !== 4 && d !== nd ? BEND : 0), nk = id(ni, nj, nd)
      if (ng < (dist.get(nk) ?? Infinity) - EPS) { dist.set(nk, ng); from.set(nk, k); hpush(ng + h(ni, nj), nk) }
    })
  }
  return undefined
}


/** Exhaustive fallback for the rare route the local fast path cannot finish.
 * All inflated obstacle boundaries form a rectilinear visibility grid. There is
 * no distance or coordinate pruning: its outer lines provide detours around the
 * entire board. The generator yields every 64 expansions so its deferred caller
 * can cap work per slice while retaining progress. Ports may slide along any unobstructed side.
 * Exhausting this finite grid proves disconnection at the requested clearance.
 * 355: the search keeps its state (distances, back-links, closed set) across slices, and on a large board that state was
 * unbounded (up to ~200 000 entries per search on the anonymised 785-pane fixture; it grows with the board's Hanan grid,
 * which nothing capped, towards the 2^24-entry Map limit). Past CARD_ROUTE_SEARCH_MAX_EXPANSIONS it stops with no route,
 * like an exhausted grid: each expansion adds at most 4 entries, so every Map stays under ~4 M. */
export const CARD_ROUTE_SEARCH_MAX_EXPANSIONS = 1_000_000
export function* createCardRouteSearch(a: GRect, b: GRect, obstacles: GRect[], keep: number): Generator<void, GPoint[] | undefined, void> {
  const equal = (r: GRect, q: GRect) => r.left === q.left && r.right === q.right && r.top === q.top && r.bottom === q.bottom
  const bodies = [...obstacles]
  for (const r of [a, b]) if (!bodies.some(o => equal(o, r))) bodies.push(r)
  const grown = bodies.map(r => ({ left: r.left - keep, top: r.top - keep, right: r.right + keep, bottom: r.bottom + keep }))
  const xs = [...new Set([...grown.flatMap(r => [r.left, r.right]), ...[a, b].flatMap(r => [r.left, (r.left + r.right) / 2, r.right])])].sort(byNumber)
  const ys = [...new Set([...grown.flatMap(r => [r.top, r.bottom]), ...[a, b].flatMap(r => [r.top, (r.top + r.bottom) / 2, r.bottom])])].sort(byNumber)
  const grid = new Grid(grown)
  const clear = (p: GPoint, q: GPoint) => !grid.near(p, q).some(i => segmentHitsRect(p, q, grown[i]))
  const ports = (r: GRect): Port[] => {
    const candidates: Port[] = []
    for (const y of ys) if (y > r.top && y < r.bottom) {
      candidates.push({ port: { x: r.left, y }, out: { x: r.left - keep, y } }, { port: { x: r.right, y }, out: { x: r.right + keep, y } })
    }
    for (const x of xs) if (x > r.left && x < r.right) {
      candidates.push({ port: { x, y: r.top }, out: { x, y: r.top - keep } }, { port: { x, y: r.bottom }, out: { x, y: r.bottom + keep } })
    }
    return candidates.filter(p => !bodies.some((o, i) => segmentHitsRect(p.port, p.out, equal(o, r) ? o : grown[i])))
  }
  const pa = ports(a), pb = ports(b)
  if (!pa.length || !pb.length) return undefined
  // Terminal legs were checked above against their own bodies and every other
  // keep-out. Only the graph edges need the fully inflated obstacle check.
  // Start at the target: an enclosed target exhausts its small component instead
  // of exploring the open board first. Wire points never enlarge this grid.
  const path = yield* astarSteps({ from: 'b', to: 'a', a: b, b: a, weight: 1 }, pb, pa, xs, ys, (p, q, terminal) => terminal || clear(p, q), CARD_ROUTE_SEARCH_MAX_EXPANSIONS)
  return path?.reverse()
}

// ---------------------------------------------------------------------------
// Lane offsets (§7): parallel wires sit side by side, never on top of each other

export interface LaneRoute { key: string; points: GPoint[]; /** HW#110: with the two cards, a port slides along its card edge only (never past a corner). */ fromRect?: GRect; toRect?: GRect }

/** Drops zero-length legs and merges collinear ones, so every leg is a lane segment. */
function tidyPoints(points: GPoint[]): GPoint[] {
  const out: GPoint[] = []
  for (const q of points) {
    const p = { ...q }, b = out[out.length - 1], a = out[out.length - 2]
    if (b && Math.abs(b.x - p.x) < EPS && Math.abs(b.y - p.y) < EPS) continue
    if (a && b && ((Math.abs(a.x - b.x) < EPS && Math.abs(b.x - p.x) < EPS) || (Math.abs(a.y - b.y) < EPS && Math.abs(b.y - p.y) < EPS))) { out[out.length - 1] = p; continue }
    out.push(p)
  }
  return out
}
/** A port keeps this far from its card's corners (world px) when lanes slide it along the edge. */
export const PORT_INSET = 6
/** Default lane pitch in world px: one stroke plus a clear gap. */
export const LANE_GAP = 7

/**
 * Circuit-trace lanes (§7, HW#110). Every straight segment that shares a corridor with others (same orientation,
 * overlapping spans, coordinates closer than `laneGap` — or whose spread lanes would come that close) joins one
 * bundle. A bundle is laid out at `laneGap` pitch, centred on its segments' mean line, inside the band the cards
 * allow: each segment's own line, the two legs it bends into (a leg never reverses; a port stub never shrinks into
 * its card) and its port (which slides along the card edge, PORT_INSET from the corners) each bound the band. A bundle
 * wider than its band spreads evenly across the band — lanes stay distinct, only closer. Lanes keep the order of their
 * source lines, then turn toward the side they leave on (fewer crossings at the bends). Pure and deterministic; the
 * input order breaks ties.
 */
export function spreadLanes<R extends LaneRoute>(routes: R[], laneGap = LANE_GAP, obstacles: GRect[] = [], inset?: number): R[] {
  /** `neg`/`pos`: how far the line may move each way keeping the caller's keep-out from cards — NEGATIVE when it is already
   *  closer than that, i.e. it must move the other way; `neg0`/`pos0`: the base inset's band (never negative). */
  type Seg = { r: number; k: number; horizontal: boolean; c: number; lo: number; hi: number; neg: number; pos: number; neg0: number; pos0: number; dn: number; dp: number }
  const pts = routes.map(r => tidyPoints(r.points))
  /** Lanes keep this far from a card edge (half a pitch, at most 3 px)… */
  const BASE = Math.min(laneGap / 2, 3)
  /** …or the caller's keep-out (207: screen-constant, RULING-r2) wherever the gutter has room for it. */
  const KEEP = Math.max(BASE, inset ?? BASE), dual = KEEP > BASE + EPS
  /** Nearest obstacle edge beyond `c` on each side, across the cross-range (lo, hi): how far a line at `c` may move —
   *  [neg, pos] keeping `KEEP` from the cards (signed), then [neg0, pos0] keeping `BASE` (the same when there is no keep-out). */
  const roomAcross = (horizontal: boolean, c: number, lo: number, hi: number): [number, number, number, number, number, number] => {
    let neg = Infinity, pos = Infinity
    for (const o of obstacles) {
      const [oLo, oHi, oMin, oMax] = horizontal ? [o.left, o.right, o.top, o.bottom] : [o.top, o.bottom, o.left, o.right]
      if (oHi <= lo + EPS || oLo >= hi - EPS) continue
      if (oMin < c - EPS && oMax > c + EPS) continue // already inside: not this pass's problem
      if (oMin >= c - EPS) pos = Math.min(pos, oMin - c); else neg = Math.min(neg, c - oMax)
    }
    return dual ? [neg - KEEP, pos - KEEP, Math.max(0, neg - BASE), Math.max(0, pos - BASE), neg, pos] : [Math.max(0, neg - BASE), Math.max(0, pos - BASE), Math.max(0, neg - BASE), Math.max(0, pos - BASE), neg, pos]
  }
  const segs: Seg[] = []
  pts.forEach((p, r) => {
    for (let k = 0; k + 1 < p.length; k++) {
      const a = p[k], b = p[k + 1]
      const horizontal = Math.abs(a.y - b.y) < EPS, vertical = Math.abs(a.x - b.x) < EPS
      if (horizontal === vertical) continue // zero-length or diagonal: not a trace segment
      const perp = (q: GPoint) => horizontal ? q.y : q.x, along = (q: GPoint) => horizontal ? q.x : q.y
      const c = perp(a), lo = Math.min(along(a), along(b)), hi = Math.max(along(a), along(b))
      let [neg, pos, neg0, pos0, dn, dp] = roomAcross(horizontal, c, lo, hi)
      // The legs at both ends: one grows into new ground on the side it points away from (bounded by the cards on its
      // line), and never reverses on the other side.
      for (const [j, end] of [[k - 1, a], [k + 2, b]] as const) {
        const q = p[j]; if (!q) continue
        const t = along(end), far = perp(q)
        const [legNeg, legPos, legNeg0, legPos0] = roomAcross(horizontal, c, t, t) // the leg's line, beyond the corner
        if (far < c - EPS) { neg = Math.min(neg, c - far - BASE); pos = Math.min(pos, Math.max(0, legPos)); neg0 = Math.min(neg0, c - far - BASE); pos0 = Math.min(pos0, legPos0) }
        else { pos = Math.min(pos, far - c - BASE); neg = Math.min(neg, Math.max(0, legNeg)); pos0 = Math.min(pos0, far - c - BASE); neg0 = Math.min(neg0, legNeg0) }
      }
      // A port slides along its card edge only.
      const route = routes[r]
      for (const [port, rect] of [[k === 0 ? a : undefined, route.fromRect], [k + 2 === p.length ? b : undefined, route.toRect]] as const) {
        if (!port || !rect) continue
        const [eLo, eHi] = horizontal ? [rect.top, rect.bottom] : [rect.left, rect.right]
        neg = Math.min(neg, c - (eLo + PORT_INSET)); pos = Math.min(pos, eHi - PORT_INSET - c)
        neg0 = Math.min(neg0, c - (eLo + PORT_INSET)); pos0 = Math.min(pos0, eHi - PORT_INSET - c)
      }
      segs.push({ r, k, horizontal, c, lo, hi, neg: dual ? neg : Math.max(0, neg), pos: dual ? pos : Math.max(0, pos), neg0: Math.max(0, neg0), pos0: Math.max(0, pos0), dn, dp })
    }
  })
  // Which side of its line a wire turns toward decides its lane within a bundle: the mean perpendicular offset of the
  // points just beyond the segment (its neighbours), else 0.
  const side = (s: Seg) => {
    const p = pts[s.r], before = p[s.k - 1], after = p[s.k + 2]
    const perp = (q: GPoint) => (s.horizontal ? q.y : q.x) - s.c
    const vals = [before, after].filter(Boolean).map(perp)
    return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : 0
  }
  const overlap = (a: Seg, b: Seg) => a.horizontal === b.horizontal && Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > EPS
  // Union-find over segments: same orientation, overlapping spans, lines closer than a lane.
  const parent = segs.map((_, i) => i)
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]))
  const union = (i: number, j: number) => { parent[find(i)] = find(j) }
  /** Pairs of same-orientation segments whose `at` values lie within a lane of each other, by a sorted sweep. */
  const closePairs = (at: (s: Seg) => number, visit: (i: number, j: number) => void) => {
    const order = segs.map((_, i) => i).sort((i, j) => Number(segs[i].horizontal) - Number(segs[j].horizontal) || at(segs[i]) - at(segs[j]))
    for (let a = 0; a < order.length; a++) for (let b = a + 1; b < order.length; b++) {
      const i = order[a], j = order[b]
      if (segs[i].horizontal !== segs[j].horizontal || at(segs[j]) - at(segs[i]) >= laneGap - EPS) break
      visit(i, j)
    }
  }
  closePairs(s => s.c, (i, j) => { if (overlap(segs[i], segs[j])) union(i, j) })
  const positions = new Map<Seg, number>()
  const segAt = new Map<string, Seg>(segs.map(s => [`${s.r}:${s.k}`, s]))
  /** A segment's span once its neighbours moved: the shared corner follows the perpendicular leg's lane. */
  const spanNow = (s: Seg): [number, number] => {
    const p = pts[s.r], along = (q: GPoint) => s.horizontal ? q.x : q.y
    const prev = segAt.get(`${s.r}:${s.k - 1}`), next = segAt.get(`${s.r}:${s.k + 1}`)
    const a = prev ? positions.get(prev) ?? along(p[s.k]) : along(p[s.k]), b = next ? positions.get(next) ?? along(p[s.k + 1]) : along(p[s.k + 1])
    return [Math.min(a, b), Math.max(a, b)]
  }
  const layout = () => {
    const clusters = new Map<number, Seg[]>()
    segs.forEach((s, i) => { const root = find(i); clusters.set(root, [...(clusters.get(root) ?? []), s]) })
    for (const list of clusters.values()) {
      if (list.length === 1) {
        // 207: a lone line closer than the keep-out to a card moves off it when its band has room; with no room it takes the
        // middle of its corridor (as far as its legs and ports allow), which keeps the most from both sides.
        const s = list[0], lo = s.c - s.neg, hi = s.c + s.pos
        if (!dual) positions.set(s, s.c)
        else if (lo <= hi + EPS) positions.set(s, Math.min(Math.max(s.c, lo), hi))
        else positions.set(s, Math.min(Math.max(s.c + (s.dp - s.dn) / 2, s.c - s.neg0), s.c + s.pos0))
        continue
      }
      // 207: lanes are ordered by where each would sit off the cards — its line, clamped into its keep-out band when it
      // has one — so a lane pushed off a card can pass one pinned in a narrow corridor (the crossing gets a bridge).
      const at = (s: Seg) => dual && s.c - s.neg <= s.c + s.pos + EPS ? Math.min(Math.max(s.c, s.c - s.neg), s.c + s.pos) : s.c
      const ordered = [...list].sort((a, b) => at(a) - at(b) || a.c - b.c || side(a) - side(b) || a.r - b.r || a.k - b.k)
      const n = ordered.length, want = laneGap * (n - 1) // no lane ever needs to move further than the whole bundle's width
      // The largest pitch ≤ laneGap at which the ordered chain fits every lane's own band; the chain then sits
      // between its leftmost and rightmost feasible placements, as near its lines' mean as it can. 207 (RULING-r2): each
      // lane takes its keep-out band — pushing it off a card it came too close to — where its corridor has one; a lane whose
      // corridor is narrower (no room) takes the base band. If the lanes would then sit under a twelfth of a pitch (half a
      // screen px) apart, the whole bundle — too many lanes for the gutter, no room — takes the base band.
      // `margin`: with no room for the keep-out, the bundle first tries the widest margin every lane can keep at the floor
      // pitch (the corridor shared out evenly), and only then the base band.
      const floor = laneGap / 12
      const fit = (keep: boolean, margin?: number) => {
        const own = ordered.map(s => keep && s.c - s.neg <= s.c + s.pos + EPS)
        const band = (s: Seg, i: number): [number, number] => margin !== undefined ? [Math.min(s.neg0, s.dn - margin), Math.min(s.pos0, s.dp - margin)] : own[i] ? [s.neg, s.pos] : [s.neg0, s.pos0]
        const lo = ordered.map((s, i) => s.c - Math.min(band(s, i)[0], want)), hi = ordered.map((s, i) => s.c + Math.min(band(s, i)[1], want))
        let pitch = laneGap
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pitch = Math.min(pitch, (hi[j] - lo[i]) / (j - i))
        return { lo, hi, pitch }
      }
      const kept = fit(dual), room = kept.pitch >= floor - EPS
      const shared = dual && !room ? fit(false, Math.min(KEEP, Math.max(BASE, (Math.min(...ordered.map(s => s.dn + s.dp)) - (n - 1) * floor) / 2))) : undefined
      const { lo, hi, pitch } = !dual || room ? kept : shared && shared.pitch >= floor - EPS && shared.lo.every((l, i) => l <= shared.hi[i] + EPS) ? shared : fit(false)
      if (pitch < 0) { for (const s of list) positions.set(s, s.c); continue }
      const first: number[] = [], last: number[] = []
      for (let i = 0; i < n; i++) first[i] = Math.max(lo[i], i ? first[i - 1] + pitch : -Infinity)
      for (let i = n - 1; i >= 0; i--) last[i] = Math.min(hi[i], i < n - 1 ? last[i + 1] - pitch : Infinity)
      const mean = list.reduce((sum, s) => sum + s.c, 0) / n, meanFirst = first.reduce((a, b) => a + b, 0) / n, meanLast = last.reduce((a, b) => a + b, 0) / n
      const t = meanLast - meanFirst > EPS ? Math.max(0, Math.min(1, (mean - meanFirst) / (meanLast - meanFirst))) : 0
      ordered.forEach((s, i) => positions.set(s, first[i] + t * (last[i] - first[i])))
    }
  }
  // Segments whose lanes land within a lane of each other (spans as they are once the corners moved — a shifted leg
  // lengthens its neighbour) merge into one bundle and lay out again: a gutter carrying two lines becomes one bundle.
  for (let pass = 0; pass < 8; pass++) {
    layout()
    let merged = false
    const spans = segs.map(spanNow)
    closePairs(s => positions.get(s)!, (i, j) => {
      const s = segs[i], t = segs[j]
      if (find(i) === find(j)) return
      if (Math.min(spans[i][1], spans[j][1]) - Math.max(spans[i][0], spans[j][0]) <= EPS) return
      if (Math.min(s.c + s.pos0, t.c + t.pos0) < Math.max(s.c - s.neg0, t.c - t.neg0) - EPS) return // bands apart (the wider, base bands): they cannot meet
      union(i, j); merged = true
    })
    if (!merged) break
  }
  for (const s of segs) {
    const d = (positions.get(s) ?? s.c) - s.c
    if (Math.abs(d) < EPS) continue
    const p = pts[s.r]
    if (s.horizontal) { p[s.k].y += d; p[s.k + 1].y += d } else { p[s.k].x += d; p[s.k + 1].x += d }
  }
  return routes.map((r, i) => ({ ...r, points: pts[i] }))
}

/** Collinear overlapping segments left after spreading (0 = every parallel wire has its own lane). */
export function overlappingSegments(routes: LaneRoute[], tolerance = 0.5): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const segsOf = (r: LaneRoute) => r.points.slice(1).map((b, i) => ({ a: r.points[i], b }))
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) {
    for (const s of segsOf(routes[i])) for (const t of segsOf(routes[j])) {
      const sh = Math.abs(s.a.y - s.b.y) < EPS, th = Math.abs(t.a.y - t.b.y) < EPS
      const sv = Math.abs(s.a.x - s.b.x) < EPS, tv = Math.abs(t.a.x - t.b.x) < EPS
      if (sh && th && Math.abs(s.a.y - t.a.y) <= tolerance && Math.min(Math.max(s.a.x, s.b.x), Math.max(t.a.x, t.b.x)) - Math.max(Math.min(s.a.x, s.b.x), Math.min(t.a.x, t.b.x)) > tolerance) { out.push([routes[i].key, routes[j].key]); break }
      if (sv && tv && Math.abs(s.a.x - t.a.x) <= tolerance && Math.min(Math.max(s.a.y, s.b.y), Math.max(t.a.y, t.b.y)) - Math.max(Math.min(s.a.y, s.b.y), Math.min(t.a.y, t.b.y)) > tolerance) { out.push([routes[i].key, routes[j].key]); break }
    }
  }
  return out
}

/** Route segments that cross a rect's interior (ports on its border don't count). */
export function segmentsThrough(routes: LaneRoute[], rects: GRect[], inset = 0.5): Array<{ key: string; rect: GRect }> {
  const out: Array<{ key: string; rect: GRect }> = []
  for (const r of routes) for (const rect of rects) {
    const inner = { left: rect.left + inset, top: rect.top + inset, right: rect.right - inset, bottom: rect.bottom - inset }
    if (inner.right <= inner.left || inner.bottom <= inner.top) continue
    if (r.points.slice(1).some((b, i) => segmentHitsRect(r.points[i], b, inner))) out.push({ key: r.key, rect })
  }
  return out
}
