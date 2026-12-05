import { afterEach, expect, it, vi } from 'vitest'
/** G1 A10: README says the public build has no Railway integration. A dummy token and a recording transport: the
 *  public build makes no request and never reads the token; the founder build's request proves the recorder works. */
const f = vi.hoisted(() => ({ founder: false, token: vi.fn(async () => 'dummy-railway-token-0000') }))
vi.mock('./settings', () => ({ getRailwayToken: f.token }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
import { getStatus, listDeployments, listProjects, resetRailwayCache, RAILWAY_NOT_IN_BUILD } from './railway'

const requests: string[] = []
const transport = vi.fn(async (url: string | URL | Request) => {
  requests.push(String(url))
  return new Response(JSON.stringify({ data: { me: { workspaces: [] }, projects: { edges: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
})
vi.stubGlobal('fetch', transport)
afterEach(() => { f.founder = false; requests.length = 0; transport.mockClear(); f.token.mockClear(); resetRailwayCache() })

it('the public build refuses every Railway call before reading the token or making a request', async () => {
  await expect(listProjects()).rejects.toThrow(RAILWAY_NOT_IN_BUILD)
  await expect(listDeployments({ projectId: 'p', serviceId: 's', environmentId: null })).rejects.toThrow(RAILWAY_NOT_IN_BUILD)
  expect(await getStatus({ projectId: 'p', serviceId: 's', environmentId: null })).toBeNull()
  expect(requests).toEqual([])
  expect(f.token).not.toHaveBeenCalled()
})

it('the founder build still reaches Railway (the recorder sees the request)', async () => {
  f.founder = true
  await listProjects().catch(() => undefined)
  expect(requests).toEqual(['https://backboard.railway.com/graphql/v2'])
})
