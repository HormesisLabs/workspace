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

it('the switch reads on by default, saves a choice, and is the app window\'s only', async () => {
  expect(await call(IPC.WORKER_TREES_GET_MODE, event('top'), { projectId: 'p' })).toEqual({ mode: 'worktree', byDefault: true })
  expect(await call(IPC.WORKER_TREES_SET_MODE, event('top'), { projectId: 'p', mode: 'shared' })).toEqual({ mode: 'shared', byDefault: false })
  expect(m.modes).toEqual({ p: 'shared' })
  expect(await call(IPC.WORKER_TREES_GET_MODE, event('top'), { projectId: 'p' })).toEqual({ mode: 'shared', byDefault: false })
  // Not the top frame, or a bad value: nothing changes.
  expect(await call(IPC.WORKER_TREES_SET_MODE, event('child'), { projectId: 'p', mode: 'worktree' })).toBeNull()
  expect(await call(IPC.WORKER_TREES_SET_MODE, event('top'), { projectId: 'p', mode: 'on' })).toBeNull()
  expect(await call(IPC.WORKER_TREES_GET_MODE, event('child'), { projectId: 'p' })).toBeNull()
  expect(m.modes).toEqual({ p: 'shared' })
})

it('the one-time notice: shown once, sticky, saying what changed and where to turn it off; never again', async () => {
  expect(await workerTreesNoticeOnce(5)).toBe(true)
  expect(m.toasts).toHaveLength(1)
  expect(m.toasts[0]).toMatchObject({ title: 'Workers now get their own git worktree', ttlMs: 0 })
  expect(m.toasts[0].detail).toContain('Turn off in Project settings.')
  // r2 (Quill Z.): who actually qualifies, the fallback, and short enough for the toast's three lines.
  expect(m.toasts[0].detail).toContain('Agent-spawned workers in git projects get their own worktree or are told why not.')
  expect(m.toasts[0].detail).toContain('Leads, your panes and non-git folders stay shared.')
  expect(m.toasts[0].detail!.length).toBeLessThanOrEqual(170)
  expect(m.shown).toBe(true)
  expect(await workerTreesNoticeOnce(6)).toBe(false)
  expect(m.toasts).toHaveLength(1)
})
