import {expect,it,vi} from 'vitest'
import type {IpcMainInvokeEvent} from 'electron'
const mock=vi.hoisted(()=>({handlers:new Map<string,(e:IpcMainInvokeEvent,p?:unknown)=>Promise<unknown>>(),svc:{mergeInCheckout:vi.fn(async(_id:string)=>({ok:true})),list:()=>[],tick:()=>{},get:()=>undefined}}))
vi.mock('electron',()=>({app:{getPath:()=>'/synthetic'},BrowserWindow:{fromWebContents:(s:{owned:boolean})=>s.owned?{}:null},ipcMain:{handle:(k:string,f:(e:IpcMainInvokeEvent,p?:unknown)=>Promise<unknown>)=>mock.handlers.set(k,f)}}))
vi.mock('../database',()=>({domains:{},getDb:vi.fn()}))
vi.mock('../logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('../pty-manager',()=>({ptyManager:{setSessionStartObserver:vi.fn()}}))
vi.mock('../tab-store',()=>({tabStore:{}}))
vi.mock('../toast',()=>({pushToast:vi.fn()}))
vi.mock('../surface-service',()=>({}))
vi.mock('../scratch-gc/host',()=>({diskPressure:()=> 'ok',setLaneDeliveryResolver:vi.fn(),setLaneOpenResolver:vi.fn()}))
vi.mock('../awake-clock',()=>({asleepMs:()=>0}))
vi.mock('./store',()=>({FileLaneStore:class {},fileLeadDigest:()=>({})}))
vi.mock('./lead-events',()=>({LEAD_SOURCE:'test',LeadBus:class {}}))
vi.mock('./service',()=>({LaneService:class {constructor(){return mock.svc}}}))
import {startLanes,stopLanes} from './host'
import {IPC} from '../../../shared/ipc-channels'
startLanes();stopLanes()
const event=(kind:'child'|'guest'|'absent'|'top')=>{const main={};return {sender:{mainFrame:main,owned:kind!=='guest'},senderFrame:kind==='absent'?null:kind==='child'?{}:main} as unknown as IpcMainInvokeEvent}
it.each(['child','guest','absent'] as const)('human merge IPC rejects %s frames',async(kind)=>{
 mock.svc.mergeInCheckout.mockClear()
 expect(await mock.handlers.get(IPC.LANES_MERGE_IN_CHECKOUT)!(event(kind),{id:'lane'})).toMatchObject({ok:false})
 expect(mock.svc.mergeInCheckout).not.toHaveBeenCalled()
})
it('top frame dispatches only a valid lane id',async()=>{
 mock.svc.mergeInCheckout.mockClear()
 expect(await mock.handlers.get(IPC.LANES_MERGE_IN_CHECKOUT)!(event('top'),{id:5})).toMatchObject({ok:false})
 expect(await mock.handlers.get(IPC.LANES_MERGE_IN_CHECKOUT)!(event('top'),{id:'lane'})).toMatchObject({ok:true})
 expect(mock.svc.mergeInCheckout).toHaveBeenCalledExactlyOnceWith('lane')
})
