import {expect,it} from 'vitest'
import {messageRate,messageRateWidth,relationshipFamilies,relationshipKind,relationshipDirections,relationshipMessageDirection} from './home-message-rate'
const now=100*3_600_000
const receipt=(id:string,at=now-120_000):any=>({id,at,status:'delivered'})
const link=(items:any[],kind='message'):any=>({kind,connection:{items}})
it('weights increase monotonically and saturate at a four pixel maximum',()=>{
 const widths=[0,.01,.1,1,4,20,60,10000,Infinity].map(messageRateWidth)
 expect(widths[0]).toBe(.8);expect(widths.at(-1)).toBe(4);expect(widths).toEqual([...widths].sort((a,b)=>a-b));expect(widths.every(w=>w>=.8&&w<=4)).toBe(true)
})
it('shows actual rate over the full window and keeps recency independent of volume',()=>{
 const records=Array.from({length:12},(_,i)=>receipt(String(i)))
 const a=messageRate([link(records)],3*3_600_000,now)
 expect(a.label).toBe('12 messages · 4/h over 3h · last 2 min ago');expect(a.perHour).toBe(4)
 const old=messageRate([link(records.map(m=>({...m,at:now-2*3_600_000})))],3*3_600_000,now)
 expect(old.width).toBe(a.width);expect(old.opacity).toBeLessThan(a.opacity)
 const single=messageRate([link([records[0]])],3*3_600_000,now);expect(single.opacity).toBe(a.opacity);expect(single.width).toBeLessThan(a.width)
})
it('deduplicates aggregate receipts and excludes structural, failed, future and outside-window records',()=>{
 const m=receipt('one'),reverse=receipt('return'),links=[link([m]),{kind:'message',connections:[{items:[m,reverse]}]},link([receipt('structural')],'dependency'),link([{...receipt('failed'),status:'failed'},receipt('future',now+1),receipt('old',now-4*3_600_000)])] as any
 expect(messageRate(links,3*3_600_000,now).count).toBe(2)
 expect(messageRate([link([m],'manages'),link([m],'verification')],3_600_000,now).count).toBe(0)
})
it('All uses the explicitly labelled observed history span with a one-hour floor',()=>{
 const m=receipt('one');const a=messageRate([link([m])],Number.MAX_SAFE_INTEGER,now,[m,receipt('old',now-3*3_600_000)])
 expect(a.hours).toBe(3);expect(a.label).toContain('recorded history (minimum 1h)');expect(messageRate([link([m])],Number.MAX_SAFE_INTEGER,now,[m]).hours).toBe(1)
})
it('keeps planned-only structure without a traffic layer and merges planned traffic into one family',()=>{
 const base:any={from:'a',to:'b',kind:'dependency'},out:any={...link([receipt('out')]),from:'a',to:'b'},back:any={...link([receipt('back')]),from:'b',to:'a'}
 const only=relationshipFamilies([base]);expect(only).toHaveLength(1);expect(only[0].traffic).toEqual([])
 const combined=relationshipFamilies([base,out,back]);expect(combined).toHaveLength(1);expect(relationshipKind(combined[0])).toBe('depends on');expect(relationshipDirections(combined[0])).toEqual({forward:1,reverse:1});expect(messageRate(combined,3_600_000,now).count).toBe(2)
 expect(combined[0].planned).toEqual([base]);expect(relationshipMessageDirection(combined[0],receipt('out'))).toBe('out');expect(relationshipMessageDirection(combined[0],receipt('back'))).toBe('in')
})
it('identifies emerging structure only at three receipts or an explicit request/reply chain',()=>{
 const make=(items:any[])=>relationshipFamilies([{...link(items),from:'a',to:'b'}])[0]
 expect(make([receipt('1'),receipt('2')]).emerging).toBe(false)
 expect(make([receipt('1'),receipt('2'),receipt('3')]).emerging).toBe(true)
 expect(make([{...receipt('request'),kind:'review'},{...receipt('reply'),kind:'reply',replyTo:'request'}]).emerging).toBe(true)
 const m=make([receipt('1'),receipt('2'),receipt('3')]);expect(messageRate([m],3_600_000,now+120000).opacity).toBeLessThan(messageRate([m],3_600_000,now).opacity)
 expect(relationshipFamilies([])).toEqual([])
})
