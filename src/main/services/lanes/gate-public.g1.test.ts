import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { LaneRecord } from './schema'

/** G1 A3 r2: a lane's gate is a shell line an agent supplies (lanes.create), run in the project's checkout. A public
 *  build runs none: the create route drops it, and the host refuses one an older lane record holds; a branch lane's
 *  gate is its merge check only. The founder build runs it as before (that case proves the probe can see a run). */
const f = vi.hoisted(() => ({ founder: false, created: [] as Array<Record<string, unknown>>, branchInput: null as null | { r: LaneRecord } }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic' }, BrowserWindow: {}, ipcMain: {} }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => null, listActiveAgentPanes: () => [], listArchivedAgentPanes: () => [] } }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../surface-service', () => ({}))
vi.mock('../scratch-gc/host', () => ({ diskPressure: () => 'ok', setLaneDeliveryResolver: vi.fn(), setLaneOpenResolver: vi.fn() }))
vi.mock('../awake-clock', () => ({ asleepMs: () => 0 }))
vi.mock('../host-governor', () => ({ hostGovernor: () => ({ level: () => 'green', current: () => ({ sample: null }) }) }))
vi.mock('./store', () => ({ FileLaneStore: class {}, fileLeadDigest: () => ({}) }))
vi.mock('./service', () => ({ LaneService: class {} }))
vi.mock('./branch', () => ({ runBranchGate: async (i: { r: LaneRecord }) => { f.branchInput = i; return { ok: true, summary: 'merges clean', durationMs: 1 } } }))
vi.mock('../worker-trees/host', () => ({ gitRun: vi.fn() }))
vi.mock('../worker-trees/deps', () => ({ prepareTree: vi.fn() }))
vi.mock('../worker-trees/disk', () => ({ diskPressureAt: () => 'ok' }))
import { __laneGateForTest } from './host'
import { installLanesApi, LANE_GATE_IGNORED, type LaneApiHost } from './routes'

const dir = mkdtempSync(join(tmpdir(), 'hw-g1-gate-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => { f.founder = false; f.created = []; f.branchInput = null })
const lane = (gate: string) => ({ id: 'L1', gate, base: dir, round: 1 }) as unknown as LaneRecord
const MARK = join(dir, 'GATE-RAN')

async function create(body: Record<string, unknown>) {
  const routes: Record<string, (req: unknown, res: unknown) => Promise<void> | void> = {}
  const app = new Proxy({}, { get: (_t, method) => (p: string, _a: unknown, h: never) => { routes[`${String(method).toUpperCase()} ${p}`] = h } })
  const host = { service: () => ({ create: async (input: Record<string, unknown>) => { f.created.push(input); return { ok: true, lane: { id: input.id, gate: input.gate ?? '' } } } }), callerPaneId: () => 'lead' } as unknown as LaneApiHost
  installLanesApi(app as never, (_q: unknown, _s: unknown, n: () => void) => n(), host)
  let out: { status: number; body: Record<string, unknown> } = { status: 0, body: {} }
  const res = { status: (status: number) => ({ json: (b: Record<string, unknown>) => { out = { status, body: b } } }) }
  await routes['POST /api/lanes']({ body }, res)
  return out
}

it('public build: lanes.create with a gate stores no gate and says so', async () => {
  const r = await create({ id: 'L1', title: 't', owner: 'w', base: dir, brief: 'b', gate: `touch ${MARK}` })
  expect(f.created[0].gate).toBeUndefined()
  expect(r.status).toBe(200)
  expect(r.body.note).toBe(LANE_GATE_IGNORED)
})

it('public build: an older lane holding a gate never runs it, and a branch lane gets its merge check only', async () => {
  const g = await __laneGateForTest.gateCommand(lane(`touch ${MARK}`), dir)
  expect(g).toMatchObject({ ok: false, notRun: true })
  expect(existsSync(MARK)).toBe(false)
  await __laneGateForTest.runBranchGateLive(lane(`touch ${MARK}`))
  expect(f.branchInput?.r.gate).toBe('')
})

it('founder build: the gate is kept and runs (the probe sees a run)', async () => {
  f.founder = true
  await create({ id: 'L1', title: 't', owner: 'w', base: dir, brief: 'b', gate: `touch ${MARK}` })
  expect(f.created[0].gate).toBe(`touch ${MARK}`)
  const g = await __laneGateForTest.gateCommand(lane(`touch ${MARK}`), dir)
  expect(g.ok).toBe(true)
  expect(existsSync(MARK)).toBe(true)
  await __laneGateForTest.runBranchGateLive(lane('npm test'))
  expect(f.branchInput?.r.gate).toBe('npm test')
})
