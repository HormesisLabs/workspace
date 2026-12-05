/** 707 A r2: the Codex reviewers' probes (REVIEW-A.md), kept as tests: RED on b8a8912e, each one a failure a membership count alone missed. */
import { it, expect } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { reconcileHomeMembership, withSlotOccupancy } from '../home-layout-engine'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { compactProjects, slotLookup, slotBox } from './group-slots'
const group=(g:string)=> headerLayoutKey('group','p::'+g)
const L=group('@leadership'), B=group('Backend'), S=group('@arranged')
const agent=(id:string, role='Lead'):HomeAgent=>({paneId:id,sessionId:'s-'+id,title:id,projectId:'p',projectName:'Project',group:role==='Worker'?'Backend':'Lead',state:'working',mainLead:id==='main',agentIdentity:{name:id,role,source:'user'}})
const main=agent('main'), sec=agent('sec','Secretary'), old=agent('old'), worker=agent('worker','Worker')
const slot={cols:2,rows:1,cellW:300}
const layout=():HomeLayout=>({version:1,positions:{},slots:{[L]:{...slot},[B]:{...slot},[S]:{cols:1,rows:1}}})
function raw(agents:HomeAgent[], l:HomeLayout){
 const m=homeMapModel([],agents,[],{slotOf:slotLookup(l),compactOf:compactProjects(l)})
 for(const n of m.nodes) if(n.extraRow!==undefined || n.sharedCell!==undefined) n.cardSlotHeight=36
 return m
}
it('releases compact rows from reloaded slot',()=>{
 let l=layout()
 l=withSlotOccupancy(raw([main,old,sec,worker],l),l)
 l=readLayout(JSON.stringify(l))
 expect(l.slots![L].compact).toBe(1)
 l=withSlotOccupancy(raw([main,sec,worker],l),l)
 expect(l.slots![L].compact).toBeUndefined()
})
it('ordinary cards remain distinct after Secretary joins occupied cells',()=>{
 let l=layout()
 l=withSlotOccupancy(raw([main,old,worker],l),l)
 const m=raw([main,old,sec,worker],l)
 l=reconcileHomeMembership(m,l)
 const out=homeCompress(arrangeHome(m,l),l).model
 const a=out.nodes.find(n=>n.agent?.paneId==='main')!, b=out.nodes.find(n=>n.agent?.paneId==='sec')!
 expect(Math.abs(a.x-b.x)>=299 || Math.abs(a.y-b.y)>=40).toBe(true)
})
it('retains the thirteenth compact row after serialization',()=>{
 const l=layout(); l.slots![L]={cols:1,rows:1}
 const many=Array.from({length:13},(_,i)=>agent('other-'+i))
 const saved=withSlotOccupancy(raw([main,...many],l),l)
 expect(saved.slots![L].compact).toBe(13)
 expect(readLayout(JSON.stringify(saved)).slots![L].compact).toBe(13)
})
it.each([false,true])('keeps downstream box clear when growth exceeds the gap, strict flag %s',strict=>{
 let l=layout(); if(!strict) delete l.slots![S]
 const h=slotBox(0,0,slot).bottom
 l.positions[L]={x:0,y:50,parents:[],manual:false}; l.positions[B]={x:0,y:50+h+26,parents:[],manual:false}
 const render=(agents:HomeAgent[])=>{
  const m=raw(agents,l); l=reconcileHomeMembership(m,l)
  const out=homeCompress(arrangeHome(m,l),l).model
  const boxes=homeContainers(out,l.sizes)
  return [L,B].map(k=>boxes.find(b=>b.key===k)!)
 }
 const gap=([a,b]:ReturnType<typeof render>)=>Math.max(b.top-a.bottom,a.top-b.bottom,b.left-a.right,a.left-b.right)
 const start=gap(render([main,sec,worker]))
 const end=gap(render([main,sec,worker,...Array.from({length:10},(_,i)=>agent('extra'+i))]))
 expect(start).toBeGreaterThanOrEqual(0); expect(end).toBeGreaterThanOrEqual(0)
})
it('first lead and Secretary in a project arranged with only a Backend box',()=>{
 const l=layout();delete l.slots![L]
 const m=raw([main,sec,worker],l)
 expect(m.capped??[]).toEqual([])
})
it('all saved dimensions retain every protected identity on all requested pages',()=>{
 const others=Array.from({length:25},(_,i)=>agent('L'+i))
 const pair={...agent('pair','Codex pair'),spawnedBy:'main'}
 const protectedIds=[main,sec,...others].map(a=>a.paneId)
 for(const cols of [1,2]) for(let rows=1;rows<=12;rows++) for(const strict of [false,true]) for(const page of [0,1,9]){
  const m=homeMapModel([], [main,pair,...others,sec], [], {slotOf:g=>g==='p::@leadership'?{cols,rows}:undefined,compactOf:()=>strict,slotPage:()=>page,findMatch:a=>a.paneId==='sec'})
  const visible=new Set(m.nodes.map(n=>n.agent?.paneId))
  expect(protectedIds.every(id=>visible.has(id))).toBe(true)
  expect(m.capped).toEqual(['node:["pane","pair"]'])
 }
})
it('legacy reserved strip cannot consume either protected identity',()=>{
 let l=layout(); delete l.slots![S]; delete l.slots![L]; l.slots![group('@reserve')]={cols:1,rows:1}
 const other={...worker,paneId:'design',sessionId:'s-design',group:'Design'}
 const m=raw([main,sec,other,worker],l)
 expect(m.capped??[]).not.toContain('node:["pane","main"]')
})
it('a Codex pair that has delegated a review cannot displace an actual lead',()=>{
 const pair={...agent('pair','Codex pair'),spawnedBy:'main'}
 const receipt={id:'r',at:1,updatedAt:1,kind:'review' as const,status:'delivered' as const,text:'check',truncated:false,source:{sessionId:'s-pair',paneId:'pair',title:'pair'},target:{sessionId:'s-worker',paneId:'worker',title:'worker'}}
 const m=homeMapModel([], [main,pair,{...old,state:'idle'},worker],[receipt],{slotOf:slotLookup(layout()),compactOf:()=>true})
 expect(m.capped).toContain('node:["pane","pair"]')
})

// Timo Z.'s extras (T-5ZSRRA): card rectangles, after an arrival into previously occupied cells AND after a save/reload; a
// Secretary with no lead partner beside a worker in a saved 1 x 1 Ungrouped box.
import { contentBox } from '../home-traffic'
const rects = (out: ReturnType<typeof homeCompress>['model']) => out.nodes.filter(n => n.kind === 'agent').map(n => ({ id: n.agent?.paneId, b: contentBox(n) }))
const overlaps = (r: ReturnType<typeof rects>) => r.flatMap((x, i) => r.slice(0, i).filter(y => x.b.left < y.b.right && y.b.left < x.b.right && x.b.top < y.b.bottom && y.b.top < x.b.bottom).map(y => [x.id, y.id]))
it.each([['arrival', 0], ['after reload', 1]])('no two Leads cards overlap: %s', (_n, reload) => {
  let l = layout()
  const roster = [main, old, sec, agent('l3'), agent('l4'), worker]
  l = withSlotOccupancy(raw([main, old, worker], l), l)
  for (let round = 0; round <= reload; round++) {
    if (round) l = readLayout(JSON.stringify(l))
    const m = raw(roster, l)
    l = reconcileHomeMembership(m, l)
    l = withSlotOccupancy(m, l)
    const out = homeCompress(arrangeHome(m, l), l).model
    expect(rects(out).length).toBe(roster.length)
    expect(overlaps(rects(out))).toEqual([])
  }
})
it('a Secretary with no lead partner joins a worker in a saved 1 x 1 Ungrouped box and stays drawn', () => {
  const lone = { ...sec, group: null as unknown as string }
  const w = { ...worker, group: null as unknown as string }
  const m = homeMapModel([], [w, lone], [], { slotOf: g => g === 'p::Ungrouped' ? { cols: 1, rows: 1, cellW: 300 } : undefined, compactOf: () => true })
  expect(m.capped ?? []).not.toContain('node:["pane","sec"]')
  expect(m.nodes.some(n => n.agent?.paneId === 'sec')).toBe(true)
})

// 707 A r3 (Timo Z., round 2).
it('a loose 1 x 1 slot keeps its chip in the header, so it never covers the only card (707c: a loose 1 x 1 worker slot drew none)', async () => {
  const { slotCells } = await import('../home-layout')
  const w2 = { ...worker, paneId: 'w2', sessionId: 's-w2' }
  const loose = (agents: HomeAgent[], g: string) => homeMapModel([], agents, [], { slotOf: k => k === 'p::' + g ? { cols: 1, rows: 1, cellW: 300 } : undefined, compactOf: () => false })
  const wm = loose([worker, w2], 'Backend')
  expect(wm.nodes.filter(n => n.kind === 'agent')).toHaveLength(1)
  const wh = wm.groups.find(g => g.kind === 'group' && g.key === 'p::Backend')!
  expect(wh.overflow?.n).toBe(1)
  expect(wh.overflow?.pages).toBeDefined() // the header chip: the renderer draws a cell chip only when `pages` is absent
  expect(slotCells(wm, { slots: { [headerLayoutKey('group', 'p::Backend')]: { cols: 1, rows: 1, cellW: 300 } } }).get('p::Backend')?.filter(Boolean)).toHaveLength(1)
  const lone = { ...sec, group: null as unknown as string }, w = { ...worker, group: null as unknown as string }
  const um = loose([w, lone], 'Ungrouped')
  expect(um.nodes.some(n => n.agent?.paneId === 'sec')).toBe(true)
  expect(um.groups.find(g => g.kind === 'group' && g.key === 'p::Ungrouped')?.overflow?.pages).toBeDefined()
})
it('a legacy reserve strip draws the lead and the Secretary and keeps the group\'s helpers in the strip', () => {
  const helpers = Array.from({ length: 4 }, (_, i) => ({ ...agent('cx' + i, 'Codex pair'), spawnedBy: 'main' }))
  const design = { ...worker, paneId: 'design', sessionId: 's-design', group: 'Design' }
  const l = layout(); delete l.slots![S]; delete l.slots![L]; l.slots![group('@reserve')] = { cols: 1, rows: 1 }
  const m = raw([main, sec, ...helpers, design, worker], l)
  const drawn = m.nodes.filter(n => n.kind === 'agent').map(n => n.agent?.paneId)
  expect(drawn).toEqual(expect.arrayContaining(['main', 'sec']))
  for (const h of helpers) expect(drawn).not.toContain(h.paneId)
  expect(m.capped).toEqual(expect.arrayContaining(helpers.map(h => `node:["pane","${h.paneId}"]`)))
})
