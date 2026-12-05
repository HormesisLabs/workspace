import { beforeEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ scoped: false, list: vi.fn(), preview: vi.fn(), execute: vi.fn(), handlers: new Map<string, Function>() }))
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic' }, BrowserWindow: { fromWebContents: () => ({}) }, ipcMain: { handle: (key: string, fn: Function) => mock.handlers.set(key, fn) } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listArchivedAgentPanes: () => [], snapshot: () => ({ tabs: {} }), reclaimPaneCwds: () => [] } }))
vi.mock('../history-scope', () => ({ historyIsScoped: () => mock.scoped }))
vi.mock('./reclaim-live', () => ({ openLaneParties: () => new Set(), workerTreeReclaimer: () => ({ list: mock.list, preview: mock.preview, execute: mock.execute }) }))
vi.mock('./sweep', async (original) => ({ ...await original<typeof import('./sweep')>(), listTreeRecords: () => ({ records: [{ tree: '/one' }] }) }))
vi.mock('../logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
import { installWorkerTreesApi, installWorkerTreesIpc, reclaimRequest } from './live'
import { IPC } from '../../../shared/ipc-channels'
beforeEach(() => { mock.scoped = false; vi.clearAllMocks() })

it('list uses the cheap candidate reader, never a full preview of each tree', async () => {
  mock.list.mockResolvedValueOnce([{ tree: '/one', token: null }])
  expect(await reclaimRequest({ action: 'list' })).toEqual([{ tree: '/one', token: null }])
  expect(mock.list).toHaveBeenCalledExactlyOnceWith()
  expect(mock.preview).not.toHaveBeenCalled()
  expect(mock.execute).not.toHaveBeenCalled()
})

it('HTTP registers auth; execute requires exact tree and token; preview never executes', async () => {
  const routes: unknown[][] = [], auth = vi.fn()
  installWorkerTreesApi({ post: (...args: unknown[]) => routes.push(args), get: vi.fn() } as never, auth)
  expect(routes[0].slice(0, 2)).toEqual(['/api/worker-trees/reclaim', auth])
  await reclaimRequest({ action: 'preview', tree: '/one' })
  expect(mock.preview).toHaveBeenCalledExactlyOnceWith('/one'); expect(mock.execute).not.toHaveBeenCalled()
  await expect(reclaimRequest({ action: 'execute', tree: '/one' })).rejects.toThrow('Preview first')
  await reclaimRequest({ action: 'execute', tree: '/one', token: 'single-use' })
  expect(mock.execute).toHaveBeenCalledExactlyOnceWith('/one', 'single-use')
})
it('secondary instance and child frame cannot reclaim', async () => {
  mock.scoped = true
  await expect(reclaimRequest({ action: 'execute', tree: '/one', token: 'token' })).rejects.toThrow('primary')
  expect(mock.execute).not.toHaveBeenCalled()
  installWorkerTreesIpc()
  const handler = mock.handlers.get(IPC.WORKER_TREES_RECLAIM)!
  await expect(handler({ senderFrame: {}, sender: { mainFrame: {} } }, { action: 'execute', tree: '/one', token: 'token' })).rejects.toThrow('app window')
  expect(mock.execute).not.toHaveBeenCalled()
})
