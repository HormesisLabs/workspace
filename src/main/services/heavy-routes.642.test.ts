import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: () => true } }))

import { HeavySlotsBroker, type HeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import { setAgentAdmissionHold } from './memory-budget'
import { INITIAL_ADMISSION, agentAdmissionHolds, nextAdmission } from '../../shared/memory-admission'
import type { HostReading } from '../../shared/heavy-slots'

/** 642: heavy.status (GET /api/heavy) says which signal holds admissions, for heavy grants and for agent starts. */
const GB = 1024 ** 3
type Handler = (req: unknown, res: unknown) => unknown
function mount() {
  const routes = new Map<string, Handler>()
  const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
  let clock = Date.parse('2026-11-14T10:50:20Z')
  const broker = new HeavySlotsBroker({ now: () => clock, cores: () => 12, log: () => {} })
  const resolveCaller: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: 'Ada F.' }, founder: false, paneId: `pane-${s}` })
  installHeavyApi(app as never, (() => {}) as never, { broker: () => broker, caller: () => 'pty-a', resolve: resolveCaller })
  const call = async (key: string, body: Record<string, unknown> = {}) => {
    const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
    return res
  }
  return { call, broker, now: () => clock, tick: (ms: number) => { clock += ms } }
}
const OK: HostReading = { availableMem: 20 * GB, totalMem: 64 * GB, freeDisk: 200 * GB, swapUsed: 2 * GB, swapTotal: 10 * GB, memPressure: 'normal' }

describe('642 · heavy.status names the signal holding admissions', () => {
  afterEach(() => setAgentAdmissionHold([]))

  it('open: both lists empty', async () => {
    const m = mount()
    m.broker.feedSample([], OK)
    const res = await m.call('GET /api/heavy')
    expect(res.body.admission).toEqual({ heavy: { open: true, holding: [] }, agents: { open: true, holding: [] } })
  })

  it('critical then a stalled governor: heavy names stale-governor, pressure-critical and the recovery window; agents name theirs', async () => {
    const m = mount()
    const gate = nextAdmission(INITIAL_ADMISSION, { now: m.now(), pressure: 'critical', lastJetsamAt: null })
    m.broker.feedSample([], { ...OK, memPressure: 'critical', admission: gate })
    setAgentAdmissionHold(agentAdmissionHolds(gate))
    const queued = await m.call('POST /api/heavy/acquire', { kind: 'test' })
    expect(queued.statusCode).toBe(202)
    expect(queued.body.reason).toMatch(/critical/)
    m.tick(90_000)
    const res = await m.call('GET /api/heavy')
    expect(res.body.admission.heavy.open).toBe(false)
    expect(res.body.admission.heavy.holding.map((h: { signal: string }) => h.signal)).toEqual(['stale-governor', 'pressure-critical', 'recovery-window'])
    expect(res.body.admission.agents).toMatchObject({ open: false, holding: [{ signal: 'pressure-critical' }, { signal: 'recovery-window' }] })
    expect(res.body.summary).toMatch(/holding: .*no memory sample for 90 s/)
  })

  it('a granted ticket says how many processes of its run hold it', async () => {
    const m = mount()
    m.broker.feedSample([], OK)
    const got = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
    expect(got.body.state).toBe('granted')
    const res = await m.call('GET /api/heavy')
    expect(res.body.granted[0]).toMatchObject({ kind: 'vitest', processes: 0 })
  })
})
