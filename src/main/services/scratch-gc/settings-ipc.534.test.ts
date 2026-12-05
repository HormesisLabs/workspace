import { beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ handler: null as null | ((event: any, request: any) => Promise<any>), enabled: false, scoped: false, writes: [] as unknown[] }))
vi.mock('electron', () => ({ ipcMain: { handle: (_: string, fn: any) => { state.handler = fn } }, BrowserWindow: { fromWebContents: (sender: any) => sender.window ? {} : null } }))
vi.mock('../history-scope', () => ({ historyIsScoped: () => state.scoped }))
vi.mock('../settings', () => ({ getScratchGcPrefsSync: () => ({ auto: state.enabled }), setScratchGcPrefs: async (patch: any) => { state.writes.push(patch); state.enabled = patch.auto } }))
vi.mock('./host', () => ({ scratchGc: () => ({ report: () => ({ errors: [], deletableBytes: 4e9, scannedAt: 123, lastRun: null }) }) }))
import { registerStorageSettingsIpc } from './settings-ipc'
const frame = {}, event = { senderFrame: frame, sender: { mainFrame: frame, window: true } }
beforeEach(() => { state.enabled = false; state.scoped = false; state.writes = []; registerStorageSettingsIpc() })
it('sets and clears automatic cleanup only through the primary app window', async () => {
  expect(await state.handler!(event, { action: 'status' })).toMatchObject({ enabled: false, candidateBytes: 4e9 })
  expect(await state.handler!(event, { action: 'setEnabled', enabled: true })).toMatchObject({ enabled: true })
  expect(state.writes[0]).toMatchObject({ auto: true, firstRunConfirmedAt: expect.any(Number) })
  await state.handler!(event, { action: 'setEnabled', enabled: false })
  expect(state.writes[1]).toEqual({ auto: false, firstRunConfirmedAt: null })
})
it('rejects subframes, secondary instances and invalid values without a write', async () => {
  await expect(state.handler!({ ...event, senderFrame: {} }, { action: 'setEnabled', enabled: true })).rejects.toThrow('window')
  await expect(state.handler!(event, { action: 'setEnabled', enabled: 'true' })).rejects.toThrow('boolean')
  state.scoped = true
  await expect(state.handler!(event, { action: 'setEnabled', enabled: true })).rejects.toThrow('primary')
  expect(state.writes).toEqual([])
})
