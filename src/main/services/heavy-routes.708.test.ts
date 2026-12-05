import { describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: () => true } }))

import { HeavySlotsBroker, type HeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import type { HostReading } from '../../shared/heavy-slots'

/**
 * 708 r4 through the live broker and the GET status handler, with the production caller shape (role `pane:<id>`, the
 * readable name in `title`): the warn hold's detail AND `admission.heavy.cause` say what is booked and for whom.
 */
const GB = 1024 ** 3
type Handler = (req: unknown, res: unknown) => unknown
const WARN: HostReading = { availableMem: 13.8 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, swapUsed: 8.4 * GB, swapTotal: 9 * GB, memPressure: 'warn' }
const TITLE = 'Alex Z. (3) — Agent'

function mount() {
  const routes = new Map<string, Handler>()
  const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
  let clock = Date.parse('2026-11-25T11:20:00Z')
  const broker = new HeavySlotsBroker({ now: () => clock, cores: () => 12, budget: () => 3, log: () => {}, onRequeued: () => {}, onReclaimed: () => {} })
  const resolve: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: TITLE }, founder: false, paneId: `pane-${s}` })
  installHeavyApi(app as never, (() => {}) as never, { broker: () => broker, caller: () => 'a', resolve })
  const call = async (key: string, body: Record<string, unknown> = {}) => {
    const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
    return res
  }
  return { call, broker, sample: () => { clock += 30_000; broker.feedSample([], WARN) } }
}

describe('708 r4: heavy.status names the booking with the owner’s display name', () => {
  it('founder shape: 13.8 GB available, a 4 GB container ticket → detail and cause both say "container for <title>"', async () => {
    const m = mount()
    m.sample()
    const a = await m.call('POST /api/heavy/acquire', { kind: 'container', memoryMb: 4096 })
    expect(a.statusCode).toBe(200)
    m.sample()
    const s = await m.call('GET /api/heavy')
    const heavy = s.body.admission.heavy
    expect(heavy.open).toBe(false)
    expect(heavy.holding[0].signal).toBe('pressure-warn')
    expect(heavy.holding[0].detail).toContain(`container for ${TITLE})`)
    expect(heavy.holding[0].detail).not.toContain('pane:')
    expect(heavy.cause).toContain(`4 GB is booked for a run that has not used it yet: container for ${TITLE}.`)
    expect(heavy.causeEvidence.some((e: string) => e.includes(TITLE))).toBe(true)
    expect(s.body.granted[0].owner).toBe(TITLE)
  })
})
