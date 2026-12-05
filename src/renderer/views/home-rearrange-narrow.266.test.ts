/** 266 B r2 (Leo266.packing-B, VERDICT-B narrow limitation), verbatim below: Re-arrange all at 390 / 700 / 1272 px on the five
 *  fixtures: no overlaps, a fixed point, and on a phone the map is no wider than the screen at the readable floor. */
import {it,expect} from 'vitest'
import {FIXTURES,mount,rawModel,frame,overlaps,diff} from './home-layout-invariants.fixtures'
import {rearrangeAllHomeLayout} from './home-layout-engine'
for(const fx of FIXTURES) for(const width of [390,700,1272]) it(`Leo B: ${fx.id} at ${width}: no overlaps and fixed point`,()=>{
 const s=fx.build();s.options.layoutWidth=width;mount(s);const area={width,height:845}
 const go=()=>{s.layout=rearrangeAllHomeLayout(rawModel(s),s.layout,area,{mode:'tree',pinned:()=>false}).layout;frame(s);return frame(s)}
 const first=go();const rects=[...first.rects]
 expect(overlaps(rects.filter(([k])=>k.startsWith('project:'))),'projects').toEqual([])
 const groups=rects.filter(([k])=>k.startsWith('group:'))
 const byProject=new Map<string,typeof groups>()
 for(const g of groups){const project=JSON.parse(g[0].slice('group:header:'.length))[1].split('::')[0];byProject.set(project,[...(byProject.get(project)??[]),g])}
 for(const gs of byProject.values())expect(overlaps(gs),'groups').toEqual([])
 expect(overlaps(rects.filter(([k])=>k.startsWith('agent:'))),'agent cards').toEqual([])
 const second=go();expect(diff(first,second)).toEqual({changed:[],added:[]})
 if(width===390){const boxes=rects.map(([,r])=>r);const w=Math.max(...boxes.map(r=>r.right))-Math.min(...boxes.map(r=>r.left));expect((w+48)*.4,'phone width at readable floor').toBeLessThanOrEqual(width)}
})
