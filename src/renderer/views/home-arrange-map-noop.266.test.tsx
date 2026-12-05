/** 266 B r2 (Leo266.idempotent-B, VERDICT-B P2), verbatim below: a whole-map Arrange or Re-arrange all that changes nothing is
 *  no commit and no undo entry (235), on the real hook, across the five layout fixtures seeded with hand placement. */
import {act,cleanup,renderHook} from '@testing-library/react'
import {afterEach,it,expect} from 'vitest'
import {HOME_LAYOUT_KEY} from './home-layout'
import {FIXTURES,mount,rawModel} from './home-layout-invariants.fixtures'
import {useHomeLayout} from './useHomeLayout'
afterEach(()=>{cleanup();localStorage.clear()})
const AREA={width:1272,height:845}
for(const fx of FIXTURES) it(`Leo B: repeated Re-arrange all / Arrange commits once: ${fx.id}`,()=>{
 const s=fx.build();mount(s)
 for(const e of Object.values(s.layout.positions)) e.manual=true
 localStorage.setItem(HOME_LAYOUT_KEY,JSON.stringify(s.layout))
 const raw=rawModel(s);const {result}=renderHook(()=>useHomeLayout(raw,true))
 const commits:boolean[]=[]
 for(const action of ['rearrangeAll','rearrangeAll','autoArrange','autoArrange'] as const){
  const before=result.current.lastAction?.id
  act(()=>result.current[action](AREA))
  commits.push(before!==result.current.lastAction?.id)
 }
 let undos=0;while(result.current.canUndo && undos<10){act(()=>result.current.undo());undos++}
 expect({commits,undos}).toEqual({commits:[true,false,false,false],undos:1})
})
