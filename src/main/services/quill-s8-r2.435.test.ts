import {expect,it,vi} from 'vitest'
const d=vi.hoisted(()=>({data:'{}',calls:0,release:null as null|(()=>void)}))
vi.mock('./logger',()=>({getLogger:()=>({warn:vi.fn()})}))
vi.mock('electron',()=>({app:{getPath:()=>'/virtual'},safeStorage:{}}))
vi.mock('fs',()=>{const api={existsSync:()=>true};return {...api,default:api}})
vi.mock('fs/promises',()=>{const api={readFile:async()=>d.data,mkdir:vi.fn(),writeFile:async(_:string,data:string)=>{
 if(++d.calls===1){await new Promise<void>(r=>{d.release=r});throw Error('simulated ENOSPC')}
 d.data=data
}};return {...api,default:api}})
// S8 r3: Quill Z.'s probe on r2, unchanged (a coalesced save whose only writer fails must not be acknowledged).
it('a concurrent opt-out is not acknowledged if its only writer fails',async()=>{
 const s=await import('./settings');await s.warmSettingsCache()
 const first=s.setWorkerTreesMode('a','shared').catch(e=>e)
 for(let i=0;i<20&&!d.release;i++)await Promise.resolve()
 expect(d.release).not.toBeNull()
 const second=s.setWorkerTreesMode('b','shared').then(()=> 'acknowledged',()=> 'refused')
 // A correct serialized writer may keep the second caller waiting: release the first independently.
 for(let i=0;i<20;i++)await Promise.resolve()
 d.release!();await first;const result=await second
 vi.resetModules();const reloaded=await import('./settings');await reloaded.warmSettingsCache()
 expect(result==='refused'||reloaded.getWorkerTreesModeSync('b')==='shared','save succeeded but no writer persisted the opt-out').toBe(true)
})
