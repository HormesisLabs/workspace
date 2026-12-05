import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { Express, Request } from 'express'

/** G1 A2 r2 (PM ruling after Codex's FAIL): a public build runs NO agent from project files. A cloned repository's
 *  always-on definition is never spawned, briefed, woken or messaged: not by the minute tick, not by runNow or
 *  template (agents can call both), not by an automatic hand-off (deliverTo). Since the supervisor never spawns or
 *  delivers, the brief is never read, so the edit-while-pending race (Codex item 2) cannot run either. The founder
 *  build is as before 680c4044a: no consent ledger, nothing new written. */
const f = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
import { PermaSupervisor, PERMA_NOT_IN_BUILD, type PermaHost, type PermaPaneView } from './supervisor'
import { installPermaAgentApi } from './routes'
import type { PermaAgent } from './schema'

const ROOT = mkdtempSync(join(tmpdir(), 'hw-g1-a2-'))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))
afterEach(() => { f.founder = false })

const ops: PermaAgent = { id: 'ops', displayName: 'Ops', role: 'custom', group: 'Lead', provider: 'claude', brief: { file: '.hormesis/agents/ops.BRIEF.md' }, lifecycle: 'always-on', catchUp: false, keepAlive: true, enabled: true }
function fake() {
  const calls = { spawns: 0, deliveries: 0, readText: 0, wakes: 0 }
  const panes = new Map<string, PermaPaneView>()
  let now = new Date(2026, 11, 3, 9, 0).getTime()
  const host: PermaHost = {
    roots: () => [{ root: ROOT, domainId: 'd1' }],
    load: () => [{ id: 'ops', path: join(ROOT, '.hormesis/agents/ops.json'), agent: ops, errors: [], warnings: [] }],
    findPane: (_d, id) => panes.get(id) ?? null,
    spawn: async () => { calls.spawns++; const p: PermaPaneView = { paneId: 'p', tabId: 't', sessionId: 's', archived: false, state: 'idle' }; panes.set('ops', p); return { paneId: 'p', sessionId: 's' } },
    wake: () => { calls.wakes++; return { ok: true, sessionId: 's' } },
    restart: () => {},
    deliver: async () => { calls.deliveries++; return { typed: true, detail: 'typed' } },
    escalate: () => {},
    artifactMtime: () => null,
    readText: () => { calls.readText++; return 'the brief' },
    loadState: () => ({ lastFired: {}, escalated: {} }),
    saveState: () => { throw new Error('userData is not writable') }, // founder parity: nothing here needs it
    now: () => now,
    log: { info: () => {}, warn: () => {} },
  }
  const sup = new PermaSupervisor(host)
  return { sup, calls, panes, advance: async (min: number) => { for (let i = 0; i < min; i++) { now += 60_000; await sup.tick(new Date(now)) } } }
}

describe('G1 A2: public build', () => {
  it('an always-on definition in the project, the supervisor advanced an hour: spawn count 0, brief never read', async () => {
    const s = fake()
    await s.advance(60)
    expect(s.calls).toEqual({ spawns: 0, deliveries: 0, readText: 0, wakes: 0 })
  })

  it("an agent's runNow and an automatic hand-off (lanes, pulse, monitors, Secretary wake) are refused in plain words", async () => {
    const s = fake()
    expect(await s.sup.runNow(ROOT, 'd1', 'ops')).toEqual({ ok: false, detail: PERMA_NOT_IN_BUILD })
    expect(await s.sup.deliverTo(ROOT, 'd1', 'ops', 'a lane line')).toEqual({ ok: false, detail: PERMA_NOT_IN_BUILD })
    expect(s.calls).toEqual({ spawns: 0, deliveries: 0, readText: 0, wakes: 0 })
    expect(PERMA_NOT_IN_BUILD).not.toMatch(/runNow/)
  })

  it('the run-now and template routes refuse before the supervisor runs or a file is written', async () => {
    const routes: Record<string, (req: unknown, res: unknown) => unknown> = {}
    const app = new Proxy({}, { get: (_t, m) => (p: string, _a: unknown, h: never) => { routes[`${String(m).toUpperCase()} ${p}`] = h } }) as unknown as Express
    const runNow = vi.fn()
    installPermaAgentApi(app, (_q, _s, n) => n(), { supervisor: () => ({ runNow, list: runNow }) as never, resolveProject: () => ({ ok: true, projectId: 'd1' }), rootOf: () => ROOT })
    const call = async (key: string, body: unknown) => {
      let out = { status: 0, body: {} as Record<string, unknown> }
      await routes[key]({ body } as Request, { status: (status: number) => ({ json: (b: Record<string, unknown>) => { out = { status, body: b } } }) })
      return out
    }
    expect(await call('POST /api/perma-agents/run-now', { id: 'ops' })).toEqual({ status: 403, body: { ok: false, error: PERMA_NOT_IN_BUILD } })
    expect(await call('POST /api/perma-agents/template', { template: 'secretary' })).toEqual({ status: 403, body: { ok: false, error: PERMA_NOT_IN_BUILD } })
    // RC F3 (Codex #6): list and validate read the project's definitions too; refused the same way.
    const list = vi.fn()
    let got = { status: 0, body: {} as Record<string, unknown> }
    await routes['GET /api/perma-agents']({ query: {} } as unknown as Request, { status: (status: number) => ({ json: (b: Record<string, unknown>) => { got = { status, body: b } } }), json: list })
    expect(got).toEqual({ status: 403, body: { ok: false, error: PERMA_NOT_IN_BUILD } })
    expect(await call('POST /api/perma-agents/validate', { id: 'ops' })).toEqual({ status: 403, body: { ok: false, error: PERMA_NOT_IN_BUILD } })
    expect(await call('POST /api/perma-agents/validate', { definition: { id: 'ops' } })).toEqual({ status: 403, body: { ok: false, error: PERMA_NOT_IN_BUILD } })
    expect(list).not.toHaveBeenCalled()
    expect(runNow).not.toHaveBeenCalled()
    expect(readdirSync(ROOT)).toEqual([])
  })
})

describe('G1 A2: founder build, as before 680c4044a', () => {
  it('runNow spawns and briefs with no ledger and an unwritable state store; the tick keeps an always-on agent', async () => {
    f.founder = true
    const s = fake()
    expect((await s.sup.runNow(ROOT, 'd1', 'ops')).ok).toBe(true)
    expect(s.calls.spawns).toBe(1)
    s.panes.delete('ops')
    await s.advance(1)
    expect(s.calls.spawns).toBe(2)
    expect(existsSync(join(__dirname, 'consent.ts'))).toBe(false)
  })
})
