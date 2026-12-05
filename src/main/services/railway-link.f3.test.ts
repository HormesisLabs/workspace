import { readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** RC F3 (Codex #6): a project's stored Railway ids and the Railway token are written outside the gated GraphQL client.
 *  A public build refuses both before anything is written; the API route and both IPC handlers go through this module. */
const f = vi.hoisted(() => ({ founder: false, writes: [] as unknown[], sent: [] as string[], tokens: [] as Array<string | null> }))
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch: string) => f.sent.push(ch) } }] }, app: { getPath: () => '/synthetic' } }))
vi.mock('drizzle-orm', () => ({ eq: (a: unknown, b: unknown) => ({ a, b }) }))
vi.mock('./database', () => ({
  domains: { id: 'id' },
  getDb: () => ({ update: () => ({ set: (v: unknown) => ({ where: () => ({ run: () => { f.writes.push(v) } }) }) }) }),
}))
vi.mock('./settings', () => ({ setRailwayToken: async (t: string | null) => { f.tokens.push(t) }, getRailwayToken: async () => null }))
import { linkRailwayProject, setRailwayTokenFounderOnly } from './railway-link'
import { RAILWAY_NOT_IN_BUILD } from './railway'

afterEach(() => { f.founder = false; f.writes = []; f.sent = []; f.tokens = [] })
const ids = { railwayProjectId: 'rp', railwayServiceId: 'rs', railwayEnvironmentId: null }

describe('RC F3: Railway link and token', () => {
  it('public build: both are refused and nothing is stored', async () => {
    expect(linkRailwayProject('d1', ids)).toEqual({ ok: false, error: RAILWAY_NOT_IN_BUILD })
    expect(await setRailwayTokenFounderOnly('tok')).toEqual({ ok: false, error: RAILWAY_NOT_IN_BUILD })
    expect(f.writes).toEqual([])
    expect(f.tokens).toEqual([])
    expect(f.sent).toEqual([])
  })

  it('founder build: the ids and the token are stored as before (the probe sees the writes)', async () => {
    f.founder = true
    expect(linkRailwayProject('d1', ids)).toEqual({ ok: true })
    expect(await setRailwayTokenFounderOnly('tok')).toEqual({ ok: true })
    expect(f.writes).toEqual([ids])
    expect(f.tokens).toEqual(['tok'])
    expect(f.sent).toHaveLength(1)
  })

  // handlers.ts and api-server.ts cannot be loaded in a unit test; their Railway writes are read from the source.
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('the API route and both IPC handlers go through it; neither writes the ids or the token itself', () => {
    const api = src('src/main/services/api-server.ts')
    const route = api.slice(api.indexOf("'/api/projects/:projectId/railway/link'"), api.indexOf("'/api/railway/projects'"))
    expect(route).toMatch(/\(await import\('\.\/railway-link'\)\)\.linkRailwayProject\(/)
    expect(route).toMatch(/if \(!linked\.ok\) return void res\.status\(403\)/)
    expect(route).not.toMatch(/\.update\(domains\)/)
    const ipc = src('src/main/ipc/handlers.ts')
    const token = ipc.slice(ipc.indexOf('IPC.RAILWAY_SETTINGS_SET_TOKEN'), ipc.indexOf('IPC.RAILWAY_LIST_PROJECTS'))
    expect(token).toMatch(/await setRailwayTokenFounderOnly\(params\.token\)/)
    expect(token).not.toMatch(/setRailwayToken\(/)
    const link = ipc.slice(ipc.indexOf('IPC.RAILWAY_LINK_DOMAIN'), ipc.indexOf('IPC.RAILWAY_GET_STATUS'))
    expect(link).toMatch(/=> linkRailwayProject\(params\.domainId, params\)/)
    expect(link).not.toMatch(/\.update\(domains\)/)
  })
})
