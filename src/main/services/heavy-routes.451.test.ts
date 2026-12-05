import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: () => true } }))

import { HeavySlotsBroker, type HeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import { classifyCommand, type HostProcess } from '../../shared/host-governor'
const detached = (pid: number, command: string, ppid = 1): HostProcess => ({ pid, ppid, command, cls: classifyCommand(command), owner: null, ageSec: 0, cpu: 1, rss: 1024 })

/**
 * 451 (PM ruling A): workspace.heavy.* over HTTP. A queued run is 202 with a ticket, a position, an ETA and the
 * words "queued for the heavy slot" — never a 503, never "failed". The owner is the calling pane; founder-asked is
 * the host's, never the body's.
 */
const GB = 1024 ** 3
type Handler = (req: unknown, res: unknown) => unknown

function mount(opts: { caller?: string | null; founder?: boolean } = {}) {
  const routes = new Map<string, Handler>()
  const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
  let clock = 0
  const logs: string[] = []
  const broker = new HeavySlotsBroker({ now: () => clock, cores: () => 12, log: (_level, line) => logs.push(line) })
  const resolveCaller: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: 'Ada F.' }, founder: !!opts.founder, paneId: `pane-${s}` })
  installHeavyApi(app as never, (() => {}) as never, { broker: () => broker, caller: () => (opts.caller === undefined ? 'pty-a' : opts.caller), resolve: resolveCaller })
  const call = async (key: string, body: Record<string, unknown> = {}) => {
    const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
    return res
  }
  return { call, broker, logs, tick: (ms = 30_000) => { clock += ms } }
}

// Ruling (c): the heavy gate closes on swap > 85 % AND RAM < 2 GB.
const RED = { availableMem: 1.5 * GB, freeDisk: 200 * GB, swapUsed: 21.9 * GB, swapTotal: 23 * GB }
const OK = { availableMem: 12 * GB, freeDisk: 200 * GB, swapUsed: 2 * GB, swapTotal: 10 * GB }

describe('451 · /api/heavy', () => {
  it('acquire at memory red: 202, queued for the heavy slot, with position and reason; never a refusal', async () => {
    const m = mount()
    m.broker.feedSample([], RED)
    const res = await m.call('POST /api/heavy/acquire', { kind: 'vitest', command: 'npx vitest run src/x' })
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ ok: true, granted: false, queued: true, code: 'heavy-queued', state: 'queued', position: 1, etaMs: null, kind: 'vitest' })
    expect(res.body.message).toMatch(/^queued for the heavy slot/)
    expect(res.body.message).toContain('This is not a failure')
    expect(m.broker.current().queue[0].owner).toMatchObject({ role: 'pane:pty-a', paneId: 'pane-pty-a' })
  })

  it('acquire with headroom: 200 granted, owned by the calling pane', async () => {
    const m = mount()
    m.broker.feedSample([], OK)
    const res = await m.call('POST /api/heavy/acquire', { kind: 'tsc' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, granted: true, state: 'granted', kind: 'tsc' })
    expect(res.body.message).toMatch(/^granted: run your tsc now/)
  })

  it('founder-asked comes from the host, not the body', async () => {
    const m = mount({ founder: false })
    m.broker.feedSample([], RED)
    await m.call('POST /api/heavy/acquire', { kind: 'vitest', founder: true })
    expect(m.broker.current().queue[0].founder).toBe(false)
    const f = mount({ founder: true })
    f.broker.feedSample([], RED)
    await f.call('POST /api/heavy/acquire', { kind: 'vitest' })
    expect(f.broker.current().queue[0].founder).toBe(true)
  })

  it('refused outside a pane, and for an unknown kind or a release (releases are never queued, so never asked for)', async () => {
    expect((await mount({ caller: null }).call('POST /api/heavy/acquire', { kind: 'vitest' })).statusCode).toBe(400)
    const m = mount()
    expect((await m.call('POST /api/heavy/acquire', { kind: 'nuke' })).statusCode).toBe(400)
    expect((await m.call('POST /api/heavy/acquire', { kind: 'release' })).statusCode).toBe(400)
  })

  it('wait: 202 with the fresh position while queued, 200 once granted, 404 heavy-ticket-gone once released', async () => {
    const m = mount()
    m.broker.feedSample([], RED)
    const t = (await m.call('POST /api/heavy/acquire', { kind: 'vitest' })).body.ticket as string
    const still = await m.call('POST /api/heavy/wait', { ticket: t, timeoutMs: 0 })
    expect(still.statusCode).toBe(202)
    expect(still.body).toMatchObject({ state: 'queued', position: 1 })
    m.tick(); m.broker.feedSample([], OK)
    const granted = await m.call('POST /api/heavy/wait', { ticket: t, timeoutMs: 0 })
    expect(granted.statusCode).toBe(200)
    expect(granted.body).toMatchObject({ state: 'granted' })
    expect((await m.call('POST /api/heavy/release', { ticket: t })).body).toMatchObject({ ok: true, released: true })
    const gone = await m.call('POST /api/heavy/wait', { ticket: t, timeoutMs: 0 })
    expect(gone.statusCode).toBe(404)
    expect(gone.body.code).toBe('heavy-ticket-gone')
  })

  it('status lists the queue, the grants and memory', async () => {
    const m = mount()
    m.broker.feedSample([], RED)
    await m.call('POST /api/heavy/acquire', { kind: 'simulator' })
    const res = await m.call('GET /api/heavy')
    expect(res.body).toMatchObject({ ok: true, cpuCeiling: 3, memory: { level: 'red' }, queue: [{ kind: 'simulator', position: 1, memory: '6 GB', owner: 'Ada F.' }] })
  })
})

describe('451 · the spawn routes and the MCP tools say it', () => {
  const api = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  it('no spawn route answers a heavy command with a 503 any more; both take a ticket and hold the command', () => {
    expect(api).not.toMatch(/status\(503\)\.json\(\{ error: admit\.error/)
    expect(api.match(/heavySpawn\.take\(admit\.kind, autoCommand, callerSession\(req\), cwd\)/g)).toHaveLength(2) // 528 r1: bound to the folder it runs in
    expect(api.match(/heavyHold: heavy\.ticketId/g)).toHaveLength(2)
    expect(api.match(/res\.status\(heavy\?\.held \? 202 : 200\)/g)).toHaveLength(2)
  })

  it('the MCP tools tell an agent that queued is not a failure', () => {
    const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
    const desc = (name: string) => { const s = server.indexOf(`name: '${name}'`); return server.slice(s, server.indexOf('inputSchema', s)) }
    expect(desc('workspace.heavy.acquire')).toMatch(/NOT a failure/)
    expect(desc('workspace.heavy.acquire')).toMatch(/workspace\.heavy\.wait/)
    expect(desc('workspace.heavy.wait')).toMatch(/nothing failed/)
    for (const tool of ['acquire', 'wait', 'release', 'status']) expect(server).toContain(`case 'workspace.heavy.${tool}':`)
  })
})

it('541 reports why an unseen grant ended in wait and status, distinct from release', async () => {
  const m = mount()
  m.broker.feedSample([], OK)
  const acquired = await m.call('POST /api/heavy/acquire', { kind: 'render' })
  const ticket = acquired.body.ticket
  m.tick(60_000); m.broker.feedSample([], OK)
  m.tick(60_000); m.broker.feedSample([], OK)
  // 678: the first unused grant is put back at the front; its owner's wait starts it again. The second one ends it.
  expect((await m.call('POST /api/heavy/wait', { ticket, timeoutMs: 0 })).statusCode).toBe(200)
  m.tick(60_000); m.broker.feedSample([], OK)
  m.tick(60_000); m.broker.feedSample([], OK)
  const wait = await m.call('POST /api/heavy/wait', { ticket, timeoutMs: 0 })
  expect(wait.statusCode).toBe(404)
  expect(wait.body.ended).toMatchObject({ ticket, state: 'reclaimed', elapsedMs: 120000 })
  expect(wait.body.error).toContain('no matching process observed within 120 s')
  const status = await m.call('GET /api/heavy')
  expect(status.body.ended).toContainEqual(expect.objectContaining({ ticket, state: 'reclaimed' }))
  const next = await m.call('POST /api/heavy/acquire', { kind: 'test' })
  await m.call('POST /api/heavy/release', { ticket: next.body.ticket })
  const released = await m.call('POST /api/heavy/wait', { ticket: next.body.ticket, timeoutMs: 0 })
  expect(released.body.ended.state).toBe('released')
})

it('541 the caller can bind its granted detached run, but cannot bind another owner or queued ticket', async () => {
  const m = mount()
  m.broker.feedSample([], OK)
  const grant = await m.call('POST /api/heavy/acquire', { kind: 'render' })
  m.broker.feedSample([detached(80, 'node render.mjs'), detached(81, '/cache/ms-playwright/chromium_headless_shell/chrome-headless-shell', 80)], OK)
  expect((await m.call('POST /api/heavy/bind', { ticket: grant.body.ticket, pid: 80 })).statusCode).toBe(200)
  expect(m.broker.status(grant.body.ticket)?.ticket.pid).toBe(80)
  expect(m.logs).toContain(`bound ${grant.body.ticket} by pane:pty-a (pane pane-pty-a) to root pid 80`)
  const foreign = m.broker.take({ kind: 'test', owner: { role: 'another', paneId: 'another' } })
  expect((await m.call('POST /api/heavy/bind', { ticket: foreign.ticket.id, pid: 81 })).statusCode).toBe(403)
  expect((await m.call('POST /api/heavy/bind', { ticket: grant.body.ticket, pid: 1 })).statusCode).toBe(400)
  m.broker.feedSample([], RED)
  const queued = await m.call('POST /api/heavy/acquire', { kind: 'test' })
  expect((await m.call('POST /api/heavy/bind', { ticket: queued.body.ticket, pid: 82 })).statusCode).toBe(409)
})

 it('541 bind refuses a wrong classifier and a root already covered by another ticket', async () => {
  const m = mount()
  m.broker.feedSample([], OK)
  const render = await m.call('POST /api/heavy/acquire', { kind: 'render' })
  const test = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
  m.broker.feedSample([detached(90, 'node vitest run')], OK)
  const mismatch = await m.call('POST /api/heavy/bind', { ticket: render.body.ticket, pid: 90 })
  expect(mismatch.statusCode).toBe(409)
  expect(mismatch.body.error).toContain('does not match')
  expect((await m.call('POST /api/heavy/bind', { ticket: test.body.ticket, pid: 90 })).statusCode).toBe(200)
  const second = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
  const duplicate = await m.call('POST /api/heavy/bind', { ticket: second.body.ticket, pid: 90 })
  expect(duplicate.statusCode).toBe(409)
  expect(duplicate.body.error).toContain('another ticket')
 })

it('541 bind refuses a second root, a stale sample and another pane tree', async () => {
  const m = mount()
  m.broker.feedSample([], OK)
  const grant = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
  m.broker.feedSample([detached(100, 'node vitest'), detached(101, 'node vitest')], OK)
  expect((await m.call('POST /api/heavy/bind', { ticket: grant.body.ticket, pid: 100 })).statusCode).toBe(200)
  expect((await m.call('POST /api/heavy/bind', { ticket: grant.body.ticket, pid: 101 })).body.error).toContain('one root')
  m.tick(60_001)
  expect((await m.call('POST /api/heavy/bind', { ticket: grant.body.ticket, pid: 100 })).body.error).toContain('stale')
  const next = await m.call('POST /api/heavy/acquire', { kind: 'vitest' })
  m.broker.feedSample([{ ...detached(102, 'node vitest'), owner: { paneId: 'elsewhere', tabId: 't', title: 'other' } }], OK)
  expect((await m.call('POST /api/heavy/bind', { ticket: next.body.ticket, pid: 102 })).body.error).toContain('another pane')
})
