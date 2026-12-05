import { describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
const hold = vi.hoisted(() => ({ released: [] as string[] }))
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: (id: string) => { hold.released.push(id); return true } } }))

import { HeavySlotsBroker, heavySlots, heavySpawn, resetHeavySlots, type HeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import { checkDiskFloor } from '../../../scripts/disk-floor.mjs'

/** 528 (FINDINGS P1, heavy-slots / host-governor / disk-floor): a heavy run's disk was only ever the app's own
 *  (userData), so a run in a worker tree on a full or unplugged SSD was admitted, and a build whose disk could not be
 *  read went ahead. The run's own drive is read, and storage that cannot be read refuses. */
const GB = 1024 ** 3
const destinationModule = './work-volume/destination'
const load = async () => (await import(destinationModule)) as {
  heavyDestinationProblem: (cwd: string | null, o: { internal: string; floorBytes: number; issue?: (p: string) => string | null; dev?: (p: string) => number; freeBytes?: (p: string) => number }) => string | null
}
const devs: Record<string, number> = { '/Users/x/Library/hw': 1, '/Users/x/tree': 1, '/Volumes/HormesisSSD0/hormesis-worktrees/p1/ada': 7 }
const base = { internal: '/Users/x/Library/hw', floorBytes: 2 * GB, issue: () => null, dev: (p: string) => { if (!(p in devs)) throw new Error('ENOENT'); return devs[p] } }

describe('528: a heavy run is admitted on the free space of its own drive', () => {
  it('a run on the app\'s own disk is the host reading\'s concern: nothing extra', async () => {
    const { heavyDestinationProblem } = await load()
    expect(heavyDestinationProblem('/Users/x/tree', { ...base, freeBytes: () => 0 })).toBeNull()
    expect(heavyDestinationProblem(null, { ...base, freeBytes: () => 0 })).toBeNull()
  })

  it('a run on the SSD: its free space decides; unreadable or offline refuses', async () => {
    const { heavyDestinationProblem } = await load()
    const ssd = '/Volumes/HormesisSSD0/hormesis-worktrees/p1/ada'
    expect(heavyDestinationProblem(ssd, { ...base, freeBytes: () => 50 * GB })).toBeNull()
    expect(heavyDestinationProblem(ssd, { ...base, freeBytes: () => 1 * GB })).toBe(`1.0 GB free on the drive of ${ssd} (no heavy runs there below 2.0 GB): nothing was admitted`)
    expect(heavyDestinationProblem(ssd, { ...base, freeBytes: () => { throw new Error('EIO') } })).toBe(`free space on the drive of ${ssd} could not be read (EIO): nothing was admitted`)
    expect(heavyDestinationProblem(ssd, { ...base, issue: () => 'Drive not connected: /Volumes/HormesisSSD0. Reconnect it and retry; your project and panes are kept.', freeBytes: () => 50 * GB }))
      .toBe('Drive not connected: /Volumes/HormesisSSD0. Reconnect it and retry; your project and panes are kept. Nothing was admitted.')
  })

  it('528 r1 (Reviewer R1): a drive that cannot be identified refuses; only a folder missing below the app\'s own disk is left to fail itself', async () => {
    const { heavyDestinationProblem } = await load()
    const known: Record<string, number> = { ...devs, '/Users/x': 1, '/Volumes/HormesisSSD0': 7 }
    const dev = (p: string) => { if (p in known) return known[p]; throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }) }
    expect(heavyDestinationProblem('/Users/x/gone/tree', { ...base, dev, freeBytes: () => 0 })).toBeNull()
    const ssdGone = '/Volumes/HormesisSSD0/hormesis-worktrees/p1/gone'
    expect(heavyDestinationProblem(ssdGone, { ...base, dev, freeBytes: () => 50 * GB })).toBe(`the drive of ${ssdGone} could not be identified (ENOENT): nothing was admitted`)
    const eio = () => { throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }) }
    expect(heavyDestinationProblem('/Users/x/tree', { ...base, dev: eio, freeBytes: () => 50 * GB })).toBe('the drive of /Users/x/tree could not be identified (EIO): nothing was admitted')
  })
})

type Handler = (req: unknown, res: unknown) => unknown
function mount(problem: { now: string | null }) {
  const routes = new Map<string, Handler>()
  const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
  const broker = new HeavySlotsBroker({ now: () => 0, cores: () => 12, log: () => {} })
  const resolveCaller: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: 'Ada F.' }, founder: false, paneId: `pane-${s}` })
  installHeavyApi(app as never, (() => {}) as never, { broker: () => broker, caller: () => 'pty-a', resolve: resolveCaller, destinationProblem: () => problem.now } as never)
  const call = async (key: string, body: Record<string, unknown> = {}) => {
    const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
    return res
  }
  return { call, broker }
}
const OK = { availableMem: 12 * GB, freeDisk: 200 * GB, swapUsed: 2 * GB, swapTotal: 10 * GB }

describe('528: /api/heavy reads the caller\'s drive', () => {
  it('acquire on a full or unplugged drive is refused with its reason and takes no ticket', async () => {
    const problem: { now: string | null } = { now: '1.0 GB free on the drive of /Volumes/HormesisSSD0/x (no heavy runs there below 2.0 GB): nothing was admitted' }
    const m = mount(problem)
    m.broker.feedSample([], OK)
    const res = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ ok: false, granted: false, code: 'heavy-destination', error: problem.now })
    expect(m.broker.current().granted).toEqual([])
    problem.now = null
    expect((await m.call('POST /api/heavy/acquire', { kind: 'vitest' })).statusCode).toBe(200)
  })

  it('a granted ticket whose drive went away meanwhile is given back when the caller waits on it', async () => {
    const problem: { now: string | null } = { now: null }
    const m = mount(problem)
    m.broker.feedSample([], OK)
    const t = (await m.call('POST /api/heavy/acquire', { kind: 'vitest' })).body.ticket as string
    problem.now = 'Drive not connected: /Volumes/HormesisSSD0. Reconnect it and retry; your project and panes are kept. Nothing was admitted.'
    const res = await m.call('POST /api/heavy/wait', { ticket: t, timeoutMs: 0 })
    expect(res.statusCode).toBe(409)
    expect(res.body).toMatchObject({ ok: false, code: 'heavy-destination', error: problem.now })
    expect(m.broker.status(t)).toBeNull()
  })
})

describe('528: a build whose disk cannot be read does not start', () => {
  it('refuses, naming the path; the explicit override still builds', () => {
    const unreadable = () => { throw new Error('EIO') }
    const r = checkDiskFloor({ path: '/Volumes/HormesisSSD0/HormesisWorkspace', statfs: unreadable, env: {} })
    expect(r).toMatchObject({ ok: false, freeGB: null })
    expect(r.message).toMatch(/could not read free space at \/Volumes\/HormesisSSD0\/HormesisWorkspace \(EIO\)/)
    expect(checkDiskFloor({ path: '/x', statfs: unreadable, env: { HW_BUILD_ALLOW_LOW_DISK: '1' } })).toMatchObject({ ok: true, freeGB: null })
  })
})

// 528 r1 (Reviewer R2): the check sat in /api/heavy/wait after the grant; the queue's own promotions (a sample, a release,
// a poke) and a spawn's held command never asked. Now a ticket is bound to its folder when it is asked for, and every
// grant asks that folder's drive first.
const SSD_TREE = '/Volumes/HormesisSSD0/hormesis-worktrees/p1/ada'
const offline = { now: false }
const problemAt = (d: string | null) => (offline.now && d?.startsWith('/Volumes/HormesisSSD0/') ? 'Drive not connected: /Volumes/HormesisSSD0. Reconnect it and retry; your project and panes are kept. Nothing was admitted.' : null)

describe('528 r1: every grant asks the ticket\'s own drive', () => {
  it('a queued ticket whose drive went away waits and says why, holds nobody behind it, and starts when the drive is back', async () => {
    offline.now = false
    const routes = new Map<string, Handler>()
    const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
    const broker = new HeavySlotsBroker({ now: () => 0, cores: () => 12, log: () => {} })
    const resolve: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: s }, founder: false, paneId: `pane-${s}` })
    installHeavyApi(app as never, (() => {}) as never, {
      broker: () => broker, caller: (req: { body: { session: string } }) => req.body.session, resolve,
      destinationOf: (s: string) => (s === 'pty-ssd' ? SSD_TREE : '/Users/x/tree'), destinationProblem: problemAt,
    } as never)
    const call = async (key: string, body: Record<string, unknown> = {}) => {
      const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
      await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
      return res
    }
    broker.feedSample([], { ...OK, availableMem: 0 })
    const a = (await call('POST /api/heavy/acquire', { kind: 'vitest', session: 'pty-ssd' })).body.ticket as string
    const b = (await call('POST /api/heavy/acquire', { kind: 'vitest', session: 'pty-int' })).body.ticket as string
    offline.now = true
    broker.feedSample([], OK)
    const status = (await call('GET /api/heavy')).body
    expect(status.granted.map((t: any) => t.ticket)).toEqual([b])
    expect(status.queue).toEqual([expect.objectContaining({ ticket: a, waitingOnDrive: expect.stringMatching(/^Drive not connected/) })])
    // Whoever waits on it, the answer is about ITS drive: the internal caller asking does not clear it.
    const waited = await call('POST /api/heavy/wait', { ticket: a, timeoutMs: 0, session: 'pty-int' })
    expect(waited.statusCode).toBe(202)
    expect(waited.body).toMatchObject({ state: 'queued', reason: expect.stringMatching(/^Drive not connected/) })
    offline.now = false
    broker.feedSample([], OK)
    expect(broker.status(a)).toMatchObject({ state: 'granted' })
  })

  it('a spawn\'s held command is typed only while its drive can take the run, checked again at release', async () => {
    resetHeavySlots()
    hold.released.length = 0
    offline.now = false
    const live = heavySlots()
    live.useDestinationCheck(problemAt)
    live.feedSample([], { ...OK, availableMem: 0 })
    const spawn = heavySpawn.take('vitest', 'npx vitest run', null, SSD_TREE)
    expect(spawn.held).toBe(true)
    heavySpawn.attach(spawn, { paneId: 'pane-ssd', sessionId: 'pty-ssd' })
    offline.now = true
    live.feedSample([], OK) // a promotion: its drive is gone, so it is passed over
    expect(live.status(spawn.ticketId)).toMatchObject({ state: 'queued', reason: expect.stringMatching(/^Drive not connected/) })
    offline.now = false
    live.feedSample([], OK) // granted: the drive is back ...
    offline.now = true // ... and gone again before the held command is typed
    await vi.waitFor(() => expect(live.status(spawn.ticketId)).toMatchObject({ state: 'queued', reason: expect.stringMatching(/^Drive not connected/) }))
    expect(hold.released).toEqual([])
    offline.now = false
    live.feedSample([], OK)
    await vi.waitFor(() => expect(hold.released).toEqual(['pty-ssd']))
    resetHeavySlots()
  })
})

it('X1 unreadable destination device is not evidence of the internal disk',async()=>{
 const {heavyDestinationProblem}=await load();
 const result=heavyDestinationProblem('/Volumes/SSD/project',{...base,dev:()=>{throw new Error('EIO')},freeBytes:()=>0});
 expect(result).not.toBeNull();
});
it('X2 queued ticket is not granted while its destination is offline',async()=>{
 const problem:{now:string|null}={now:null};const m=mount(problem);
 m.broker.feedSample([],{...OK,availableMem:0});
 const q=await m.call('POST /api/heavy/acquire',{kind:'vitest'});
 expect(q.statusCode).toBe(202);
 problem.now='Drive not connected';m.broker.feedSample([],OK);
 const status=await m.call('GET /api/heavy');
 expect(status.body.granted.map((t:any)=>t.ticket)).not.toContain(q.body.ticket);
});
