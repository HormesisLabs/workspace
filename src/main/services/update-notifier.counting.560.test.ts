import http, { type IncomingHttpHeaders } from 'node:http'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'
import { EngineUpdater, FEED_YML } from './update-engine.testutil'

const state = vi.hoisted(() => ({ dir: '', version: '1.0.4', updater: null as unknown, quit: [] as Array<() => void> }))
vi.mock('electron', () => ({ app: {
  isPackaged: true, getVersion: () => state.version, getPath: () => state.dir,
  on: (_: string, cb: () => void) => state.quit.push(cb),
}, ipcMain: { handle: vi.fn() } }))
vi.mock('fs', async (orig) => {
  const fs = await orig<typeof import('fs')>()
  const api = { ...fs, existsSync: (p: string) => p.endsWith('app-update.yml') || fs.existsSync(p) }
  return { ...api, default: api }
})
vi.mock('electron-updater', () => ({ get autoUpdater() { return state.updater }, default: { get autoUpdater() { return state.updater } } }))
vi.mock('./toast-listener', () => ({ whenToastListener: vi.fn() }))
vi.mock('./toast', () => ({ pushToast: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('./tab-store', () => ({ tabStore: {} }))
vi.mock('./update-signature', () => ({ verifyMacUpdate: vi.fn() }))

let server: http.Server
let requests: IncomingHttpHeaders[]
let engines: EngineUpdater[]
const resources = (process as { resourcesPath?: string }).resourcesPath
let status: number
usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(async () => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true)
  vi.resetModules()
  vi.stubEnv('HORMESIS_E2E', '0')
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  state.dir = mkdtempSync(join(tmpdir(), 'hw-560-count-'))
  state.version = '1.0.4'; state.quit = []; requests = []; engines = []; status = 200
  ;(process as { resourcesPath?: string }).resourcesPath = '/560/Resources'
  server = http.createServer((req, res) => {
    requests.push(req.headers)
    res.writeHead(status, { 'Content-Type': 'text/yaml' })
    res.end(FEED_YML('1.0.0'))
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
})
afterEach(async () => {
  state.quit.forEach(stop => stop())
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals()
  await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  engines.forEach(engine => engine.dispose())
  rmSync(state.dir, { recursive: true, force: true })
  ;(process as { resourcesPath?: string }).resourcesPath = resources
})
async function launch() {
  vi.resetModules()
  const engine = new EngineUpdater(`http://127.0.0.1:${(server.address() as AddressInfo).port}/updates`, { version: state.version })
  state.updater = engine; engines.push(engine)
  await (await import('./update-notifier')).startUpdateNotifier()
  return engine
}
async function nextCheck() {
  const done = new Promise<void>(resolve => (state.updater as EngineUpdater).once('update-not-available', () => resolve()))
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
  await done
}
it('sends the version and one first-run marker across interval checks, restarts and upgrades, without an ID', async () => {
  await launch()
  await nextCheck()
  state.quit.forEach(stop => stop()); state.quit = []
  state.version = '1.0.5-beta.1'
  await launch()
  expect(requests.map(h => h['user-agent'])).toEqual(['Hormesis Workspace/1.0.4', 'Hormesis Workspace/1.0.4', 'Hormesis Workspace/1.0.5-beta.1'])
  expect(requests.map(h => h['x-hormesis-first-run'])).toEqual(['1', undefined, undefined])
  for (const h of requests) expect(h['x-user-staging-id'] ?? '').toBe('')
})
it('does not count an older installation as a first run when adopting the marker', async () => {
  writeFileSync(join(state.dir, '.updaterId'), 'old-local-staging-id')
  await launch()
  expect(requests[0]['x-hormesis-first-run']).toBeUndefined()
  expect(requests[0]['user-agent']).toBe('Hormesis Workspace/1.0.4')
})
it('consumes the marker even when the first check fails; retry is not a second first run', async () => {
  status = 500
  await launch()
  status = 200
  await nextCheck()
  expect(requests.map(h => h['x-hormesis-first-run'])).toEqual(['1', undefined])
})

it('a source build ignores even a supplied feed and does not claim or send a first-run marker', async () => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', false)
  await launch()
  await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000)
  expect(requests).toEqual([])
  expect(existsSync(join(state.dir, 'update-first-check'))).toBe(false)
})
