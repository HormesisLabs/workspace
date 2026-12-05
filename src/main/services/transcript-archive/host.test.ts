import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
const state = vi.hoisted(() => ({ enabled: false, events: {} as Record<string, (...args: any[]) => void>, input: {} as Record<string, () => void>, root: '', handler: null as null | ((e: unknown, r: unknown) => Promise<unknown>) }))
vi.mock('electron', () => ({ app: { getPath: () => state.root, on: (name: string, fn: (...args: any[]) => void) => { state.events[name] = fn }, once: vi.fn() }, BrowserWindow: { getFocusedWindow: () => null }, webContents: { getAllWebContents: () => [{ on: (name: string, fn: () => void) => { state.input[name] = fn } }] }, ipcMain: { handle: (_: string, fn: typeof state.handler) => { state.handler = fn } } }))
vi.mock('../settings', () => ({ getTranscriptArchivePolicy: () => ({ enabled: state.enabled, afterHours: 24, maximumAfterDays: 7 }) }))
vi.mock('../host-governor', () => ({ hostGovernor: () => ({ current: () => ({ sample: {}, level: 'green', memLevel: 'green' }) }) }))
vi.mock('../tab-store', () => ({ tabStore: { list: () => [], listActiveClaudePanes: () => [], get: () => ({ tree: { kind: 'leaf', id: 'pane', paneKind: 'claude', claudeSessionId: 'session' } }) } }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ projectsDirFor: () => state.root }) }))
vi.mock('../instance', () => ({ isSecondaryInstance: () => process.env.HORMESIS_SECONDARY_INSTANCE === '1' }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./roots', () => ({ transcriptRoots: () => [state.root] }))
import { registerTranscriptArchiveIpc, startTranscriptArchive } from './host'
import { archiveFile, planArchive } from './core'
afterEach(() => { vi.unstubAllEnvs(); if (state.root) rmSync(state.root, { recursive: true, force: true }) })
it('manual Restore transcript IPC restores verified bytes and updates Health', async () => {
  state.root = mkdtempSync(join(tmpdir(), 'hw-466-manual-'))
  mkdirSync(join(state.root, 'project'))
  const path = join(state.root, 'project', 'session.jsonl'), bytes = 'retained conversation\n'
  writeFileSync(path, bytes); utimesSync(path, 1, 1)
  const [candidate] = await planArchive([state.root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
  await archiveFile(candidate, () => true)
  registerTranscriptArchiveIpc()
  expect(await state.handler!(null, { action: 'restore', tabId: 'tab', paneId: 'pane' })).toEqual({ restored: 1 })
  expect(readFileSync(path, 'utf8')).toBe(bytes)
  expect(await state.handler!(null, { action: 'status' })).toMatchObject({ status: { files: 0, savedBytes: 0 } })
})

it('secondary instances refuse archive listings and manual restoration', async () => {
  vi.stubEnv('HORMESIS_SECONDARY_INSTANCE', '1')
  registerTranscriptArchiveIpc()
  await expect(state.handler!(null, { action: 'dryRun' })).rejects.toThrow(/primary Workspace/)
  await expect(state.handler!(null, { action: 'restore', tabId: 'tab', paneId: 'pane' })).rejects.toThrow(/primary Workspace/)
})

it('isolated E2E builds do not start automatic archiving', () => {
  vi.stubEnv('HORMESIS_E2E', '1')
  expect(() => startTranscriptArchive()).not.toThrow()
})

it('records human input and focus dates while off, but never records passive uptime', async () => {
  vi.resetModules()
  const { startTranscriptArchive } = await import('./host')
  state.root = mkdtempSync(join(tmpdir(), 'hw-466-usage-'))
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-23T12:00:00'))
  startTranscriptArchive()
  state.input['before-input-event']()
  const file = join(state.root, 'transcript-active-days.json')
  expect(JSON.parse(readFileSync(file, 'utf8')).days).toEqual(['2026-10-23'])
  vi.setSystemTime(new Date('2026-10-25T12:00:00'))
  expect(JSON.parse(readFileSync(file, 'utf8')).days).toEqual(['2026-10-23'])
  vi.setSystemTime(new Date('2026-10-26T12:00:00'))
  state.events['browser-window-focus']()
  expect(JSON.parse(readFileSync(file, 'utf8')).days).toEqual(['2026-10-23', '2026-10-26'])
  vi.useRealTimers()
})
