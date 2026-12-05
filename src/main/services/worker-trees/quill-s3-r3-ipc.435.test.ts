import {expect,it,vi} from 'vitest'
import type {IpcMainInvokeEvent} from 'electron'
const mock=vi.hoisted(()=>({handlers:new Map<string,(e:IpcMainInvokeEvent,p?:unknown)=>Promise<unknown>>(),remove:vi.fn(async()=>({ok:true})),preview:vi.fn(async()=>({token:'test'})),sweep:vi.fn(async()=>({rows:[],unrecorded:[]}))}))
vi.mock('electron',()=>({app:{getPath:()=>'/synthetic'},BrowserWindow:{fromWebContents:(s:{owned:boolean})=>s.owned?{}:null},ipcMain:{handle:(k:string,f:(e:IpcMainInvokeEvent,p?:unknown)=>Promise<unknown>)=>mock.handlers.set(k,f)}}))
vi.mock('../logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('../tab-store',()=>({tabStore:{listActiveAgentPanes:()=>[],listArchivedAgentPanes:()=>[],snapshot:()=>({tabs:{}})}}))
vi.mock('./host',()=>({gitRun:vi.fn()}))
vi.mock('./sweep',()=>({cleanUpTree:mock.remove,previewCleanUp:mock.preview,sweepWorkerTrees:mock.sweep}))
import {installWorkerTreesIpc} from './live'
import {IPC} from '../../../shared/ipc-channels'
installWorkerTreesIpc()
const event=(kind:'child'|'guest'|'absent'|'top')=>{const main={};return {sender:{mainFrame:main,owned:kind!=='guest'},senderFrame:kind==='absent'?null:kind==='child'?{}:main} as unknown as IpcMainInvokeEvent}
it.each(['child','guest','absent'] as const)('IPC rejects %s frames before preview or deletion',async(kind)=>{
 mock.remove.mockClear();mock.preview.mockClear()
 expect(await mock.handlers.get(IPC.WORKER_TREES_PREVIEW)!(event(kind),{tree:'/tree'})).toBeNull()
 expect(await mock.handlers.get(IPC.WORKER_TREES_CLEAN_UP)!(event(kind),{trees:[{tree:'/tree',token:'token'}]})).toEqual([])
 expect(mock.preview).not.toHaveBeenCalled();expect(mock.remove).not.toHaveBeenCalled()
})
it('trusted top-frame dispatch works, so rejection controls are not vacuous',async()=>{
 mock.remove.mockClear();mock.preview.mockClear()
 await mock.handlers.get(IPC.WORKER_TREES_PREVIEW)!(event('top'),{tree:'/tree'})
 await mock.handlers.get(IPC.WORKER_TREES_CLEAN_UP)!(event('top'),{trees:[{tree:'/tree',token:'token'},{tree:'/bad'}]})
 expect(mock.preview).toHaveBeenCalledTimes(1);expect(mock.remove).toHaveBeenCalledTimes(1)
 expect(mock.remove.mock.calls[0]?.length).toBeGreaterThan(0)
})
