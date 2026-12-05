// Regressions adapted from the agent's independent v345-r3b/r3c probes.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { __resetTraceMemo, __traceFallbackStats, routeTraces, traceFallbackRevision, type TraceRequest } from './trace-routing'
import { segmentHitsRect, type GRect } from '../home-layout-graph'
import { BIRDBITE_345 } from './trace-birdbite.345.data'
// J4 (an earlier contributor’s de961a9c9): a fake clock. The fallback router's 4 ms slice budget and its timers, and this file's waits, run
// on vitest's clock. With the real one, a busy host gave each slice fewer steps and wires were still pending at the 5 s
// wait (he measured 5.4 to 5.7 s at 100 % CPU, 3.8 s at rest). What is checked is unchanged: every wire finishes,
// crosses no card, and the scheduler goes idle.
const sleep=(ms:number)=>vi.advanceTimersByTimeAsync(ms)
beforeEach(()=>{vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']});__resetTraceMemo()})
afterEach(()=>{__resetTraceMemo();vi.useRealTimers()})
async function completed(requests:TraceRequest[],zoom:number) {
  const started=performance.now()
  let routes=routeTraces(requests,zoom)
  while([...routes.values()].some(t=>t.pending) && performance.now()-started<5000) {
    await sleep(25);routes=routeTraces(requests,zoom)
  }
  expect([...routes.values()].filter(t=>t.pending).map(t=>t.key),'all requested wires must finish and become visible').toEqual([])
  expect(routes.size).toBe(requests.length)
  const revision=traceFallbackRevision(),slices=__traceFallbackStats().slices
  await sleep(150)
  expect(traceFallbackRevision(),'settled routing must stop changing').toBe(revision)
  expect(__traceFallbackStats().slices,'settled scheduler must go idle').toBe(slices)
  return routes
}
for(const zoom of [1,.7,.5]) it(`r4: interior card of the 8px Leads gutter routes in both directions at ${zoom}`,async()=>{
  const grid: GRect[]=[]
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)grid.push({left:c*266,top:r*112,right:c*266+258,bottom:r*112+104})
  const far={left:1400,top:112,right:1658,bottom:216},obstacles=[...grid,far]
  const requests=[{key:'center-far',from:grid[4],to:far,obstacles},{key:'far-center',from:far,to:grid[4],obstacles},{key:'center-top',from:grid[4],to:grid[1],obstacles}]
  const routes=await completed(requests,zoom)
  for(const t of routes.values()) {
    expect(t.blocked,`${t.key}: an 8px gutter is an opening`).not.toBe(true)
    expect(t.points.length).toBeGreaterThanOrEqual(2)
    expect(t.d).not.toBe('')
    expect(t.points.slice(1).some((b,i)=>obstacles.some(o=>segmentHitsRect(t.points[i],b,o)))).toBe(false)
  }
},12000)
for(const zoom of [1,.7,.5]) it(`r4: saved17192 both-direction wires finish and the scheduler goes idle at ${zoom}`,async()=>{
  const cards=BIRDBITE_345.cards
  const requests=BIRDBITE_345.leads.flatMap(a=>cards.flatMap((to,b)=>a===b?[]:[{key:`${a}-${b}`,from:cards[a],to,obstacles:cards},{key:`${b}-${a}:reverse`,from:to,to:cards[a],obstacles:cards}]))
  const routes=await completed(requests,zoom)
  for(const t of routes.values()) {
    expect(t.blocked,t.key).not.toBe(true)
    expect(t.points.length,t.key).toBeGreaterThanOrEqual(2)
    expect(t.d,t.key).not.toBe('')
    expect(t.points.slice(1).some((b,i)=>cards.some(o=>segmentHitsRect(t.points[i],b,o)))).toBe(false)
  }
},12000)
