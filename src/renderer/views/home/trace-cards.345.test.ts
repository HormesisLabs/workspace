import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeOrthogonal, segmentHitsRect } from '../home-layout-graph'
import { __resetTraceMemo, routeTraces, polylineOf, __traceFallbackStats, TRACE_FALLBACK_STEPS, type TraceRequest } from './trace-routing'
import { BIRDBITE_345 } from './trace-birdbite.345.data'

beforeEach(__resetTraceMemo)
afterEach(() => { __resetTraceMemo(); vi.useRealTimers() })
// Settles by work, not by wall clock. The fallback search runs in setTimeout slices bounded by performance.now()
// (trace-routing.ts:295-322); a real-time 3 s wait ran out under load (release330 gate, 5 Nov 2026: z0.5 still pending,
// "expected true to be false" on the pending check). With those clocks faked, each slice stops at its step cap, every
// slice runs, and the result no longer depends on how busy the machine is. A search that never ends still fails here.
const SETTLE_PASSES = 2000
// The seven-leads cases route ~hundreds of wires and are CPU-bound once settling waits for no clock: measured 5 Nov at load
// ~55 (BirdBite heavy runs going), z1 1.0 s, z0.7 5.1 s, z0.5 8.6 s; one z0.5 run in a 3-file batch passed 15 s. A
// per-test budget of 60 s is ~7x the worst measured case; vitest's default 15 s stays for every other test here.
const SEVEN_LEADS_MS = 60_000
async function settled(requests: TraceRequest[], zoom = 1) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  try {
    let result = routeTraces(requests, zoom)
    for (let pass = 0; pass < SETTLE_PASSES && [...result.values()].some(t => t.pending); pass++) {
      await vi.runOnlyPendingTimersAsync()
      result = routeTraces(requests, zoom)
    }
    expect([...result.values()].some(t => t.pending), `traces still pending after ${SETTLE_PASSES} timer passes`).toBe(false)
    return result
  } finally { vi.useRealTimers() }
}
const cards = BIRDBITE_345.cards
const requests = BIRDBITE_345.leads.flatMap(a => cards.flatMap((to, b) => a === b ? [] : [{ key: `${a}-${b}`, from: cards[a], to, obstacles: cards }, { key: `${b}-${a}:reverse`, from: to, to: cards[a], obstacles: cards }]))
const interior = (r: typeof cards[number]) => ({ left: r.left + .5, top: r.top + .5, right: r.right - .5, bottom: r.bottom - .5 })

// Minimized from a deterministic geometry probe: the neighbour blocks the target's left port.
// The old router simplifies the last stub, then exempts BOTH endpoint bodies on the long terminal legs.
const blockedLeftPort = [
  { left: 88, top: 207, right: 196, bottom: 265 },
  { left: 538, top: 174, right: 744, bottom: 252 },
  { left: 381, top: 179, right: 537, bottom: 222 },
]
it('345: a blocked side port never permits the route to enter through the destination body', async () => {
  const [from, to] = blockedLeftPort
  const raw = routeOrthogonal([{ from: 'source', to: 'target', a: from, b: to, weight: 1 }], blockedLeftPort).routes[0]
  expect(raw, 'a clean detour exists').toBeDefined()
  const hits = raw.points.slice(1).filter((b, i) => blockedLeftPort.some(r => segmentHitsRect(raw.points[i], b, r)))
  expect(hits, `route: ${JSON.stringify(raw.points)}`).toEqual([])
})
for (const zoom of [1, .7, .5]) it(`345 z${zoom}: final lane-spread route keeps every body clear`, async () => {
  const [from, to] = blockedLeftPort
  const trace = (await settled([{ key: 'blocked-side', from, to, obstacles: blockedLeftPort }], zoom)).get('blocked-side')!
  expect(trace).toBeDefined()
  expect(trace.points.slice(1).filter((b, i) => blockedLeftPort.some(r => segmentHitsRect(trace.points[i], b, r)))).toEqual([])
})

it('345: a sealed corridor returns a short blocked stub, never a fake through-card connection', async () => {
  const from = { left: 0, top: 0, right: 100, bottom: 100 }, to = { left: 300, top: 0, right: 400, bottom: 100 }
  const obstacles = [from, to, {left:-40,top:-40,right:140,bottom:-20}, {left:-40,top:120,right:140,bottom:140}, {left:-40,top:-40,right:-20,bottom:140}, {left:120,top:-40,right:140,bottom:140}]
  const trace = (await settled([{key:'sealed',from,to,obstacles}],1)).get('sealed')
  expect(trace).toMatchObject({ blocked: true })
  expect(trace!.points).toHaveLength(2)
  expect(Math.hypot(trace!.points[1].x-trace!.points[0].x, trace!.points[1].y-trace!.points[0].y)).toBeGreaterThan(0)
  expect(Math.hypot(trace!.points[1].x-trace!.points[0].x, trace!.points[1].y-trace!.points[0].y)).toBeLessThanOrEqual(18)
  expect(trace!.points.slice(1).some((p,i)=>obstacles.some(o=>segmentHitsRect(trace!.points[i],p,o)))).toBe(false)
})

describe('345: the seven BirdBite leads on saved geometry 17192', () => {
  it('the orthogonal router never exempts an endpoint body with a simplified stub', async () => {
    const routes = routeOrthogonal(requests.map(r => ({ from: r.key, to: r.key, a: r.from, b: r.to, weight: 1 })), cards).routes
    expect(routes.length).toBeGreaterThan(10)
    const hits = routes.flatMap(r => r.points.slice(1).flatMap((p, i) => cards.flatMap((c, j) => segmentHitsRect(r.points[i], p, interior(c)) ? [{ wire: r.from, card: j, a: r.points[i], b: p }] : [])))
    expect(hits).toEqual([])
  })
  for (const zoom of [1, .7, .5]) it(`z${zoom}: final traces cross zero card bodies`, async () => {
    const traces = await settled(requests, zoom)
    expect(traces.size).toBe(requests.length)
    const hits = [...traces.values()].flatMap(r => r.points.slice(1).flatMap((p, i) => cards.flatMap((c, j) => segmentHitsRect(r.points[i], p, interior(c)) ? [{ wire: r.key, card: j, a: r.points[i], b: p }] : [])))
    expect(hits).toEqual([])
    // The requirement is in screen pixels. Check every unrelated card, including
    // those outside the old routing window, rather than just a chosen near neighbour.
    const keep = 2.99 / zoom
    const hugs = requests.flatMap(q => {
      const t = traces.get(q.key)!
      return q.obstacles.filter(o => o !== q.from && o !== q.to).flatMap((o, j) => t.points.slice(1).some((b, i) => segmentHitsRect(t.points[i], b, { left: o.left - keep, top: o.top - keep, right: o.right + keep, bottom: o.bottom + keep })) ? [`${q.key}:${j}`] : [])
    })
    expect(hugs).toEqual([])
  }, SEVEN_LEADS_MS)
})

it('345: fractional card edges remain exact ports after routing', async () => {
  const from = {left:.13,top:.17,right:100.13,bottom:80.17}, to = {left:200.19,top:.17,right:300.19,bottom:80.17}
  const path = routeOrthogonal([{from:'a',to:'b',a:from,b:to,weight:1}],[from,to]).routes[0].points
  expect(path[0].x).toBe(from.right)
  expect(path.at(-1)!.x).toBe(to.left)
})

it('345: painted fractional ports keep the exact checked coordinates', async () => {
  const from = {left:.133,top:.177,right:100.133,bottom:80.177}, to = {left:200.199,top:.177,right:300.199,bottom:80.177}
  const trace = (await settled([{key:'fractional-paint',from,to,obstacles:[from,to]}],1)).get('fractional-paint')!
  const painted = polylineOf(trace.d)
  expect(painted[0]).toEqual(trace.points[0])
  expect(painted.at(-1)).toEqual(trace.points.at(-1))
})

it('345: the blocked badge clears its source as well as its neighbours', async () => {
  const from={left:100,top:150,right:200,bottom:250}, to={left:500,top:150,right:600,bottom:250}
  const obstacles=[from,to,{left:60,top:110,right:240,bottom:130},{left:60,top:270,right:240,bottom:290},{left:60,top:110,right:80,bottom:290},{left:220,top:110,right:240,bottom:290}]
  const trace=(await settled([{key:'badge-clear',from,to,obstacles}],1)).get('badge-clear')!
  expect(trace.blocked).toBe(true)
  expect(trace.badge).toBeDefined()
  const b=trace.badge!, radius=6.5, gap=3
  const hits=obstacles.filter(o=>b.x+radius>o.left-gap && b.x-radius<o.right+gap && b.y+radius>o.top-gap && b.y-radius<o.bottom+gap)
  expect(hits).toEqual([])
})

for (const zoom of [1, .7, .5]) it(`345 ruling z${zoom}: takes a long detour through alternating wall openings`, async () => {
  const from={left:0,top:0,right:100,bottom:100},to={left:1800,top:0,right:1900,bottom:100}
  const obstacles=[from,to,{left:-20,top:-20,right:120,bottom:-5},{left:-20,top:105,right:120,bottom:120},{left:-20,top:-20,right:-5,bottom:120},{left:105,top:40,right:120,bottom:120},...Array.from({length:7},(_,i)=>({left:200+i*220,right:220+i*220,top:i%2 ? -1800 : -300,bottom:i%2 ? 300 : 1800})),...Array.from({length:60},(_,i)=>({left:-300,right:-298,top:-230+i*9,bottom:-228+i*9}))]
  const trace=(await settled([{key:'long-detour',from,to,obstacles}],zoom)).get('long-detour')!
  expect(trace.blocked).not.toBe(true)
  expect(trace.points.at(-1)).toBeDefined()
  expect(trace.points.slice(1).some((b,i)=>obstacles.some(o=>segmentHitsRect(trace.points[i],b,o)))).toBe(false)
})

for (const zoom of [1, .7, .5]) it(`345 ruling z${zoom}: slides a port to an opening instead of declaring the card enclosed`, async () => {
  const from={left:0,top:0,right:100,bottom:100},to={left:400,top:0,right:500,bottom:100}
  // Every midpoint is blocked; the right edge still has a clear opening near y=20.
  const obstacles=[from,to,{left:-20,top:-20,right:120,bottom:-5},{left:-20,top:105,right:120,bottom:120},{left:-20,top:-20,right:-5,bottom:120},{left:105,top:40,right:120,bottom:120}]
  const trace=(await settled([{key:'side-opening',from,to,obstacles}],zoom)).get('side-opening')!
  expect(trace.blocked).not.toBe(true)
  expect(trace.points[0].x).toBe(100)
  expect(trace.points[0].y).toBeLessThanOrEqual(40 - 5 / zoom)
})


it('345 ruling: logs a truly enclosed connection once for unchanged geometry', async () => {
  const from={left:0,top:0,right:100,bottom:100}, to={left:300,top:0,right:400,bottom:100}
  const obstacles=[from,to,{left:260,top:-40,right:440,bottom:-20},{left:260,top:120,right:440,bottom:140},{left:260,top:-40,right:280,bottom:140},{left:420,top:-40,right:440,bottom:140}]
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
    const request=[{key:'enclosed-target',from,to,obstacles}]
    expect((await settled(request,1)).get('enclosed-target')?.blocked).toBe(true)
    await settled(request,.7)
    routeTraces(request,.7)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Enclosed connection'),expect.objectContaining({key:'enclosed-target'}))
  } finally { warn.mockRestore() }
})

it('345 verifier: drag and zoom frames queue one cached search after settling, with bounded slices', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout','clearTimeout','performance','Date'] })
  let request: TraceRequest[] = [], zoom = 1
  for (let frame=0; frame<20; frame++) {
    const x=frame/10, from={left:x,top:0,right:100+x,bottom:100}, to={left:400+x,top:0,right:500+x,bottom:100}
    const obstacles=[from,to,{left:-20+x,top:-20,right:120+x,bottom:-5},{left:-20+x,top:105,right:120+x,bottom:120},{left:-20+x,top:-20,right:-5+x,bottom:120},{left:105+x,top:40,right:120+x,bottom:120}]
    request=[{key:'dragged-opening',from,to,obstacles}];zoom=1-frame/100
    const route=routeTraces(request,zoom).get('dragged-opening')!
    expect(route.pending).toBe(true)
    expect(route.blocked).not.toBe(true)
    await vi.advanceTimersByTimeAsync(16)
  }
  expect(__traceFallbackStats().searches).toBe(0)
  expect(__traceFallbackStats().cached).toBe(1)
  await vi.runAllTimersAsync()
  const route=routeTraces(request,zoom).get('dragged-opening')!
  expect(route.pending).not.toBe(true)
  expect(route.blocked).not.toBe(true)
  expect(__traceFallbackStats().searches).toBe(1)
  expect(__traceFallbackStats().maxSteps).toBeLessThanOrEqual(TRACE_FALLBACK_STEPS)
  for(let i=0;i<20;i++) routeTraces(request,zoom)
  expect(__traceFallbackStats().searches).toBe(1)
})

it('345 verifier: recovered detours spread into distinct lanes with five screen pixels of card clearance', async () => {
  const from={left:0,top:0,right:100,bottom:100},to={left:400,top:0,right:500,bottom:100}
  const obstacles=[from,to,{left:-20,top:-20,right:120,bottom:-5},{left:-20,top:105,right:120,bottom:120},{left:-20,top:-20,right:-5,bottom:120},{left:105,top:40,right:120,bottom:120}]
  const requests=['lane-a','lane-b','lane-c'].map(key=>({key,from,to,obstacles}))
  const routes=[...(await settled(requests,1)).values()]
  expect(routes).toHaveLength(3)
  expect(routes.every(r=>!r.blocked && r.points.length>=2)).toBe(true)
  for(const r of routes) for(let i=0;i+1<r.points.length;i++) for(const o of obstacles) {
    if ((i===0 && o===from)||(i+2===r.points.length && o===to)) continue
    expect(segmentHitsRect(r.points[i],r.points[i+1],{left:o.left-4.99,right:o.right+4.99,top:o.top-4.99,bottom:o.bottom+4.99})).toBe(false)
  }
  for(let i=0;i<routes.length;i++) for(let j=i+1;j<routes.length;j++) {
    const a=routes[i].points,b=routes[j].points
    for(let k=0;k+1<a.length;k++) for(let l=0;l+1<b.length;l++) {
      const p=a[k],q=a[k+1],s=b[l],t=b[l+1]
      const h=p.y===q.y && s.y===t.y && Math.abs(p.y-s.y)<1e-6
      const v=p.x===q.x && s.x===t.x && Math.abs(p.x-s.x)<1e-6
      if(h) expect(Math.min(Math.max(p.x,q.x),Math.max(s.x,t.x))-Math.max(Math.min(p.x,q.x),Math.min(s.x,t.x))).toBeLessThanOrEqual(1e-6)
      if(v) expect(Math.min(Math.max(p.y,q.y),Math.max(s.y,t.y))-Math.max(Math.min(p.y,q.y),Math.min(s.y,t.y))).toBeLessThanOrEqual(1e-6)
    }
  }
})
