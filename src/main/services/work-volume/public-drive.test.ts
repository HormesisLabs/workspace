import { beforeEach, describe, expect, it, vi } from 'vitest'

// B-8: the real disk.ts, worker-tree listing and folder trust, with every fs call on the founder's drive recorded.
const f = vi.hoisted(() => ({
  founder: false,
  probed: [] as string[],
  roots: [] as string[][],
  madeFolder: null as null | ((cwd: string) => unknown),
  spy<T extends Record<string, unknown>>(real: T, names: string[]): T {
    const api: Record<string, unknown> = { ...real }
    for (const name of names) api[name] = (path: unknown, ...rest: unknown[]) => {
      if (String(path).includes('HormesisSSD')) f.probed.push(`${name} ${String(path)}`)
      return (real[name] as (...a: unknown[]) => unknown)(path, ...rest)
    }
    return { ...api, default: api } as unknown as T
  },
}))
vi.mock('fs', async (orig) => f.spy(await orig<Record<string, unknown>>(), ['lstatSync', 'statSync', 'realpathSync', 'existsSync', 'accessSync', 'readdirSync']))
vi.mock('fs/promises', async (orig) => f.spy(await orig<Record<string, unknown>>(), ['lstat', 'stat', 'statfs', 'realpath', 'readdir', 'access']))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => (k === 'founderTools' ? f.founder : t[k as keyof typeof t]) }) }
})
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-user-data' }, BrowserWindow: {}, dialog: {}, ipcMain: {} }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], snapshot: () => ({}) } }))
vi.mock('../settings', () => ({}))
vi.mock('../database', () => ({ getDb: () => null, domains: {} }))
vi.mock('../scratch-gc/host', () => ({ scratchRegistry: () => ({ list: () => [] }) }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => null }))
vi.mock('../accounts/folder-trust', () => ({ under: () => false, installFolderTrustSources: (s: { madeFolder: (cwd: string) => unknown }) => { f.madeFolder = s.madeFolder } }))
vi.mock('../worker-trees/host', () => ({ gitRun: vi.fn() }))
vi.mock('../worker-trees/restore-tree', () => ({ restoreReclaimedTree: vi.fn() }))
vi.mock('../lanes/branch', () => ({ listKeptIntegrationTrees: () => [] }))
vi.mock('../worker-trees/sweep', async (orig) => ({
  ...(await orig<typeof import('../worker-trees/sweep')>()),
  sweepWorkerTrees: async (i: { roots: string[] }) => { f.roots.push(i.roots); return { rows: [], unrecorded: [] } },
}))

import { safeWorkPath, ssdFacts, ssdMounted } from './disk'
import { SSD_ROOT } from './core'
import { installWorkerTreesApi } from '../worker-trees/live'
import { installFolderTrustLive } from '../accounts/folder-trust-host'

async function useTheDrive() {
  ssdMounted()
  safeWorkPath(SSD_ROOT) // scratch-gc's disk-usage roots ask exactly this
  await ssdFacts()
  const routes: Record<string, (req: unknown, res: unknown) => Promise<void>> = {}
  installWorkerTreesApi({ get: (p: string, _a: unknown, h: (typeof routes)[string]) => { routes[p] = h }, post: vi.fn() } as never, vi.fn())
  await routes['/api/worker-trees']({}, { json: vi.fn(), status: () => ({ json: vi.fn() }) })
  installFolderTrustLive()
  f.madeFolder!('/nonexistent-cwd/project/tree')
}

describe('B-8: the founder drive at runtime', () => {
  beforeEach(() => { f.probed.length = 0; f.roots.length = 0 })

  it('a public build never touches it', async () => {
    f.founder = false
    await useTheDrive()
    expect(f.probed).toEqual([])
    expect(f.roots.flat().filter((r) => r.includes('HormesisSSD'))).toEqual([])
  })

  it('a founder build still probes it', async () => {
    f.founder = true
    await useTheDrive()
    expect(f.probed.some((p) => p === 'lstatSync /Volumes/HormesisSSD0')).toBe(true)
    expect(f.probed.some((p) => p === `realpathSync ${SSD_ROOT}`)).toBe(true)
  })
})
