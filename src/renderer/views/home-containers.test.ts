import {expect,it} from 'vitest'
import {homeMapModel} from './home-map-model'
import {homeContainers} from './home-containers'
import {arrangeHome,emptyLayout,readLayout,saveLayout,loadLayout,moveLayout} from './home-layout'
const agents=[{paneId:'w',sessionId:'s',title:'Worker',projectId:'p',projectName:'Project',group:'Ops',state:'working'}]
it('bounds resize independently of child anchors and remain enclosed by the project',()=>{
 const layout=emptyLayout(),model=arrangeHome(homeMapModel([],agents,[]),layout),group=homeContainers(model,undefined).find(c=>c.kind==='group')!
 layout.sizes={[group.sizeKey]:{width:1200,height:900,pinned:true}} // GAPS 23: a human-set size is a pin; an arrangement's size holds only while the content fits it
 const sized=homeContainers(model,layout.sizes),g=sized.find(c=>c.key===group.key)!,p=sized.find(c=>c.kind==='project')!
 expect(g.right-g.left).toBeGreaterThanOrEqual(1200);expect(p.right).toBeGreaterThan(g.right);expect(p.bottom).toBeGreaterThan(g.bottom)
 const before=structuredClone(layout.positions),moved=moveLayout(layout,p.key,{x:30,y:20});expect(moved.sizes).toEqual(layout.sizes)
 for(const[k,v]of Object.entries(before))expect(moved.positions[k]).toMatchObject({x:v.x+30,y:v.y+20})
})
it('keeps expanded bounds separate from collapsed bounds and enforces content minimums',()=>{
 const open=homeMapModel([],agents,[]),closed=homeMapModel([],agents,[],{collapsedGroups:['p::Ops']}),g=homeContainers(open,undefined).find(c=>c.kind==='group')!,c=homeContainers(closed,undefined).find(c=>c.kind==='group')!
 expect(g.sizeKey).not.toBe(c.sizeKey)
 const sizes={[g.sizeKey]:{width:1500,height:1500,pinned:true},[c.sizeKey]:{width:40,height:32,pinned:true}}
 const actual=homeContainers(closed,sizes).find(v=>v.key===c.key)!
 expect(actual.right-actual.left).toBe(actual.minWidth);expect(actual.bottom-actual.top).toBe(actual.minHeight)
 expect(homeContainers(open,sizes).find(v=>v.key===g.key)!.bottom-g.top).toBe(1500)
})
it('validates and persists bounded optional sizes without losing older layout anchors',()=>{
 const key='header:["project","p"]:expanded',raw=JSON.stringify({version:1,positions:{'node:["pane","w"]':{x:10,y:20,parents:[]}},sizes:{[key]:{width:600,height:400},bad:{width:20,height:20},'header:bad':{width:Infinity,height:-1}}})
 const saved=readLayout(raw);expect(saved.sizes).toEqual({[key]:{width:600,height:400}});expect(Object.keys(saved.positions)).toHaveLength(1)
 saveLayout(saved);expect(loadLayout()).toEqual(saved);localStorage.clear()
})
