import { beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

/** 435 S8: the per-project switch (top frame only) and the one-time notice at the upgrade, on live.ts's real
 *  registration with Electron, settings and the toast mocked. */
const m = vi.hoisted(() => ({
  handlers: new Map<string, (e: IpcMainInvokeEvent, p?: unknown) => Promise<unknown>>(),
  modes: {} as Record<string, 'worktree' | 'shared'>,
  shown: false,
  toasts: [] as Array<{ title: string; detail?: string; ttlMs?: number }>,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic' }, BrowserWindow: { fromWebContents: (s: { owned: boolean }) => (s.owned ? {} : null) }, ipcMain: { handle: (k: string, f: (e: IpcMainInvokeEvent, p?: unknown) => Promise<unknown>) => m.handlers.set(k, f) } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listArchivedAgentPanes: () => [], snapshot: () => ({ tabs: {} }) } }))
vi.mock('./host', () => ({ gitRun: vi.fn() }))
vi.mock('./sweep', () => ({ cleanUpTree: vi.fn(), previewCleanUp: vi.fn(), sweepWorkerTrees: vi.fn() }))
vi.mock('../settings', () => ({
  getWorkerTreesModeSync: (id: string) => m.modes[id],
  setWorkerTreesMode: async (id: string, mode: 'worktree' | 'shared') => { m.modes[id] = mode },
  getWorkerTreesNoticeShownSync: () => m.shown,
  markWorkerTreesNoticeShown: async () => { m.shown = true },
}))
vi.mock('../toast', () => ({ pushToast: (t: { title: string; detail?: string; ttlMs?: number }) => { m.toasts.push(t) } }))
import { installWorkerTreesIpc, workerTreesNoticeOnce } from './live'
import { IPC } from '../../../shared/ipc-channels'

installWorkerTreesIpc()
const event = (kind: 'top' | 'child') => { const main = {}; return { sender: { mainFrame: main, owned: true }, senderFrame: kind === 'child' ? {} : main } as unknown as IpcMainInvokeEvent }
const call = (ch: string, e: IpcMainInvokeEvent, p: unknown) => m.handlers.get(ch)!(e, p)
beforeEach(() => { m.modes = {}; m.shown = false; m.toasts = [] })

it('rejects child, guest, missing and throwing sender frames for both settings channels', async()=>{
 const main = {}
 const bad = [event('child'), {sender:{mainFrame:main,owned:false},senderFrame:main}, {sender:{mainFrame:main,owned:true},senderFrame:null}, {get senderFrame(){throw new Error('destroyed')}}]
 for(const e of bad) for(const ch of [IPC.WORKER_TREES_GET_MODE,IPC.WORKER_TREES_SET_MODE]) expect(await call(ch,e as IpcMainInvokeEvent,{projectId:'p',mode:'shared'})).toBeNull()
 expect(m.modes).toEqual({})
 expect(await call(IPC.WORKER_TREES_SET_MODE,event('top'),{projectId:'p',mode:'shared'})).toEqual({mode:'shared',byDefault:false})
})
it('sequential startup notice calls show only once',async()=>{
 await workerTreesNoticeOnce();await workerTreesNoticeOnce(); expect(m.toasts).toHaveLength(1)
})
it('notice does not promise human spawns are isolated or guarantee no fallback',async()=>{
 await workerTreesNoticeOnce(); const text = m.toasts[0].detail!
 expect(text).not.toContain('you or a lead spawn')
 expect(text).not.toContain('never your checkout')
})
