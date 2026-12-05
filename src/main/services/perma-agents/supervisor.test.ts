import { describe, it, expect, beforeEach, vi } from 'vitest'
// G1 A2: perma agents run in the founder build only; this suite pins that build's behaviour.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})
import { PermaSupervisor, PERMA_RESTART_COOLDOWN_MS, nextMatch, permaKey, type PermaHost, type PermaPaneView, type PermaState } from './supervisor'
import type { PermaLibraryEntry } from './loader'
import type { PermaAgent } from './schema'

/**
 * The supervisor decides when agents start WITHOUT anyone asking, and when the
 * human is told. Driven here with a fixed clock and a fake host that records
 * every spawn, wake, restart, delivery and escalation.
 */

const ROOT = '/proj/birdbite'
const DOMAIN = 'dom-1'

function agent(over: Partial<PermaAgent> = {}): PermaAgent {
  return {
    id: 'prod-lead', displayName: 'PROD Lead', role: 'lead', group: 'Lead', provider: 'claude',
    brief: { text: 'Lead the production line.' }, lifecycle: 'always-on', catchUp: false, keepAlive: true, enabled: true,
    ...over,
  }
}

interface Fake {
  host: PermaHost
  agents: PermaAgent[]
  panes: Map<string, PermaPaneView>
  spawns: PermaAgent[]
  wakes: string[]
  restarts: string[]
  deliveries: Array<{ sessionId: string; text: string }>
  escalations: Array<{ title: string; detail: string; incidentId: string }>
  saved: number
  clock: { now: number }
  mtimes: Map<string, number | null>
  failSpawn: string | null
  failDeliver: boolean
}

function fake(agents: PermaAgent[], state?: PermaState): Fake {
  const f: Fake = {
    agents, panes: new Map(), spawns: [], wakes: [], restarts: [], deliveries: [], escalations: [], saved: 0,
    clock: { now: new Date(2026, 8, 15, 9, 0).getTime() }, mtimes: new Map(), failSpawn: null, failDeliver: false,
    host: null as unknown as PermaHost,
  }
  let persisted: PermaState = state ?? { lastFired: {}, escalated: {} }
  let seq = 0
  f.host = {
    roots: () => [{ root: ROOT, domainId: DOMAIN }],
    load: (): PermaLibraryEntry[] => f.agents.map((a) => ({ id: a.id, path: `${ROOT}/.hormesis/agents/${a.id}.json`, agent: a, errors: [], warnings: [] })),
    findPane: (_d, id) => f.panes.get(id) ?? null,
    spawn: async (a) => {
      if (f.failSpawn) throw new Error(f.failSpawn)
      f.spawns.push(a)
      seq++
      const pane: PermaPaneView = { paneId: `pane-${seq}`, tabId: `tab-${seq}`, sessionId: `s-${seq}`, archived: false, state: 'starting' }
      f.panes.set(a.id, pane)
      return { paneId: pane.paneId, sessionId: pane.sessionId }
    },
    wake: (p) => {
      f.wakes.push(p.paneId)
      seq++
      const woken = { ...p, archived: false, sessionId: `s-${seq}`, state: 'starting' as const }
      for (const [id, pane] of f.panes) if (pane.paneId === p.paneId) f.panes.set(id, woken)
      return { ok: true, sessionId: woken.sessionId }
    },
    restart: (p) => {
      f.restarts.push(p.paneId)
      seq++
      for (const [id, pane] of f.panes) if (pane.paneId === p.paneId) f.panes.set(id, { ...pane, sessionId: `s-${seq}`, state: 'starting' })
    },
    deliver: async (sessionId, text) => {
      f.deliveries.push({ sessionId, text })
      return f.failDeliver ? { typed: false, detail: 'agent never became ready' } : { typed: true, detail: 'confirmed' }
    },
    escalate: (e) => { f.escalations.push({ title: e.title, detail: e.detail, incidentId: e.incidentId }) },
    artifactMtime: (_r, rel) => f.mtimes.get(rel) ?? null,
    readText: (_r, t) => ('text' in t ? t.text : `<file ${t.file}>`),
    loadState: () => persisted,
    saveState: (s) => { f.saved++; persisted = JSON.parse(JSON.stringify(s)) },
    now: () => f.clock.now,
    log: { info: () => {}, warn: () => {} },
  }
  return f
}

const at = (h: number, m: number, day = 15) => new Date(2026, 8, day, h, m)

describe('PermaSupervisor — always-on', () => {
  let f: Fake
  let sup: PermaSupervisor
  beforeEach(() => {
    f = fake([agent()])
    sup = new PermaSupervisor(f.host)
  })

  it('spawns and briefs a missing agent once, then leaves the live pane alone', async () => {
    await sup.tick(at(9, 0))
    expect(f.spawns.map((a) => a.id)).toEqual(['prod-lead'])
    expect(f.deliveries).toEqual([{ sessionId: 's-1', text: 'Lead the production line.' }])
    f.panes.set('prod-lead', { ...f.panes.get('prod-lead')!, state: 'idle' })
    await sup.tick(at(9, 1))
    await sup.tick(at(9, 2))
    expect(f.spawns).toHaveLength(1)
    expect(f.deliveries).toHaveLength(1)
    expect(f.escalations).toEqual([])
  })

  it('wakes an archived pane instead of spawning a second one', async () => {
    f.panes.set('prod-lead', { paneId: 'p0', tabId: 't0', sessionId: 'dead', archived: true, state: 'idle' })
    await sup.tick(at(9, 0))
    expect(f.spawns).toEqual([])
    expect(f.wakes).toEqual(['p0'])
    expect(f.deliveries).toEqual([]) // the resume carries the conversation; no re-brief
  })

  it('restarts a pane whose PTY is gone, at most once per cooldown', async () => {
    f.panes.set('prod-lead', { paneId: 'p0', tabId: 't0', sessionId: 'dead', archived: false, state: 'gone' })
    await sup.tick(at(9, 0))
    expect(f.restarts).toEqual(['p0'])
    f.panes.set('prod-lead', { ...f.panes.get('prod-lead')!, state: 'gone' })
    f.clock.now += 60_000
    await sup.tick(at(9, 1))
    expect(f.restarts).toHaveLength(1)
    f.clock.now += PERMA_RESTART_COOLDOWN_MS
    await sup.tick(at(9, 7))
    expect(f.restarts).toHaveLength(2)
  })

  it('escalates a failed spawn once per hour, and a brief the agent never took once per session', async () => {
    f.failSpawn = 'account "work" is not signed in'
    await sup.tick(at(9, 0))
    await sup.tick(at(9, 1))
    expect(f.escalations).toHaveLength(1)
    expect(f.escalations[0]).toMatchObject({ title: 'PROD Lead could not be started', detail: 'account "work" is not signed in', incidentId: `perma:${permaKey(ROOT, 'prod-lead')}:spawn` })
    f.clock.now += 61 * 60_000
    await sup.tick(at(10, 2))
    expect(f.escalations).toHaveLength(2)

    f.failSpawn = null
    f.failDeliver = true
    await sup.tick(at(10, 3))
    expect(f.spawns).toHaveLength(1)
    expect(f.escalations[2]).toMatchObject({ title: 'PROD Lead did not take its brief', detail: 'agent never became ready' })
  })

  it('a pane that failed to spawn is escalated with its reason, not respawned', async () => {
    f.panes.set('prod-lead', { paneId: 'p0', tabId: 't0', sessionId: 'x', archived: false, state: 'gone', spawnFailed: true, spawnError: 'account folder missing' })
    await sup.tick(at(9, 0))
    await sup.tick(at(9, 1))
    expect(f.spawns).toEqual([])
    expect(f.restarts).toEqual([])
    expect(f.escalations).toHaveLength(1)
    expect(f.escalations[0].detail).toBe('account folder missing')
  })

  it('disabled and on-demand definitions are left alone by the tick', async () => {
    f.agents = [agent({ enabled: false }), agent({ id: 'helper', lifecycle: 'on-demand' })]
    await sup.tick(at(9, 0))
    expect(f.spawns).toEqual([])
  })

  it('a slow spawn is shared by overlapping ticks', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const spawn = f.host.spawn
    f.host.spawn = async (a, r, d) => { await gate; return spawn(a, r, d) }
    const t1 = sup.tick(at(9, 0))
    const t2 = sup.tick(at(9, 1))
    expect(t2).toBe(t1)
    release()
    await Promise.all([t1, t2])
    expect(f.spawns).toHaveLength(1)
  })
})

describe('PermaSupervisor — scheduled', () => {
  it('fires on the matching minute, once, and persists the fire', async () => {
    const f = fake([agent({ id: 'report', role: 'monitor', lifecycle: 'scheduled', schedule: '30 8 * * *', prompt: { text: 'Write the daily report.' } })])
    const sup = new PermaSupervisor(f.host)
    await sup.tick(at(8, 29))
    expect(f.spawns).toEqual([])
    await sup.tick(at(8, 30))
    // Fresh spawn: the brief goes first, then the turn's own prompt.
    expect(f.spawns).toHaveLength(1)
    expect(f.deliveries.map((d) => d.text)).toEqual(['Lead the production line.', 'Write the daily report.'])
    await sup.tick(at(8, 30))
    expect(f.deliveries).toHaveLength(2)
    expect(f.host.loadState().lastFired[permaKey(ROOT, 'report')]).toBe(Math.floor(at(8, 30).getTime() / 60_000))
    // Next day: the pane exists and is idle, so only the prompt is delivered.
    f.panes.set('report', { ...f.panes.get('report')!, state: 'idle' })
    await sup.tick(at(8, 30, 16))
    expect(f.spawns).toHaveLength(1)
    expect(f.deliveries).toHaveLength(3)
    expect(f.deliveries[2].text).toBe('Write the daily report.')
  })

  it('without a prompt, a fresh spawn on a turn is the brief alone', async () => {
    const f = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *' })])
    const sup = new PermaSupervisor(f.host)
    await sup.tick(at(8, 30))
    expect(f.deliveries.map((d) => d.text)).toEqual(['Lead the production line.'])
    f.panes.set('report', { ...f.panes.get('report')!, state: 'idle' })
    await sup.tick(at(8, 30, 16))
    expect(f.deliveries).toHaveLength(2)
  })

  it('a missed turn is skipped unless catchUp, and then fires once', async () => {
    const key = permaKey(ROOT, 'report')
    const yesterday = Math.floor(at(8, 30, 14).getTime() / 60_000)
    const noCatch = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *' })], { lastFired: { [key]: yesterday }, escalated: {} })
    await new PermaSupervisor(noCatch.host).tick(at(12, 0))
    expect(noCatch.spawns).toEqual([])

    const f = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *', catchUp: true })], { lastFired: { [key]: yesterday }, escalated: {} })
    const sup = new PermaSupervisor(f.host)
    await sup.tick(at(12, 0))
    expect(f.spawns).toHaveLength(1)
    await sup.tick(at(12, 1))
    expect(f.deliveries).toHaveLength(1)
  })

  it('never fires on first sight (no last-fired) outside the matching minute', async () => {
    const f = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *', catchUp: true })])
    await new PermaSupervisor(f.host).tick(at(12, 0))
    expect(f.spawns).toEqual([])
  })

  it('a pane wake for a turn resumes then delivers the prompt', async () => {
    const f = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *', prompt: { file: 'briefs/turn.md' } })])
    f.panes.set('report', { paneId: 'p0', tabId: 't0', sessionId: 'dead', archived: true, state: 'idle' })
    await new PermaSupervisor(f.host).tick(at(8, 30))
    expect(f.wakes).toEqual(['p0'])
    expect(f.deliveries).toEqual([{ sessionId: 's-1', text: '<file briefs/turn.md>' }])
  })
})

describe('PermaSupervisor — runNow', () => {
  it('spawns an on-demand agent the first time, and only delivers the prompt after', async () => {
    const f = fake([agent({ id: 'helper', lifecycle: 'on-demand', prompt: { text: 'Check the queue.' } })])
    const sup = new PermaSupervisor(f.host)
    const first = await sup.runNow(ROOT, DOMAIN, 'helper')
    expect(first).toMatchObject({ ok: true, sessionId: 's-1', paneId: 'pane-1' })
    expect(f.deliveries.map((d) => d.text)).toEqual(['Lead the production line.', 'Check the queue.'])
    f.panes.set('helper', { ...f.panes.get('helper')!, state: 'idle' })
    const second = await sup.runNow(ROOT, DOMAIN, 'helper')
    expect(second.ok).toBe(true)
    expect(f.spawns).toHaveLength(1)
    expect(f.deliveries).toHaveLength(3)
  })

  it('refuses unknown, invalid and disabled ids with a reason', async () => {
    const f = fake([agent({ enabled: false })])
    const sup = new PermaSupervisor(f.host)
    expect((await sup.runNow(ROOT, DOMAIN, 'nope')).detail).toMatch(/no perma agent "nope"/)
    expect((await sup.runNow(ROOT, DOMAIN, 'prod-lead')).detail).toMatch(/disabled/)
    f.host.load = () => [{ id: 'bad', path: 'x', agent: null, errors: ['role: expected one of …'], warnings: [] }]
    expect((await sup.runNow(ROOT, DOMAIN, 'bad')).detail).toMatch(/invalid: role/)
    expect(f.spawns).toEqual([])
  })

  it('a manual turn on a scheduled agent claims the minute so the cron does not double-fire', async () => {
    const f = fake([agent({ id: 'report', lifecycle: 'scheduled', schedule: '0 9 * * *', prompt: { text: 'Report.' } })])
    const sup = new PermaSupervisor(f.host)
    f.clock.now = at(9, 0).getTime()
    await sup.runNow(ROOT, DOMAIN, 'report')
    f.panes.set('report', { ...f.panes.get('report')!, state: 'idle' })
    await sup.tick(at(9, 0))
    expect(f.deliveries.map((d) => d.text)).toEqual(['Lead the production line.', 'Report.'])
  })
})

describe('PermaSupervisor — liveness', () => {
  const late = () => agent({ id: 'monitor', role: 'monitor', lifecycle: 'on-demand', liveness: { output: 'tmp/daily-report/latest.md', deadline: '08:30', audience: 'founder' } })

  it('escalates a late artifact once per day, and clears when it is written', async () => {
    const f = fake([late()])
    const sup = new PermaSupervisor(f.host)
    f.mtimes.set('tmp/daily-report/latest.md', at(9, 0, 14).getTime())
    await sup.tick(at(8, 0))
    expect(f.escalations).toEqual([])
    await sup.tick(at(8, 31))
    await sup.tick(at(8, 32))
    await sup.tick(at(17, 0))
    expect(f.escalations).toHaveLength(1)
    expect(f.escalations[0]).toMatchObject({ title: 'PROD Lead is late', incidentId: `perma:${permaKey(ROOT, 'monitor')}:liveness` })
    expect(f.escalations[0].detail).toMatch(/due today by 08:30/)
    expect(sup.list()[0].liveness).toMatchObject({ late: true, escalated: true })

    f.mtimes.set('tmp/daily-report/latest.md', at(17, 5).getTime())
    await sup.tick(at(17, 6))
    expect(sup.list()[0].liveness).toMatchObject({ late: false, escalated: false })
    expect(sup.__state().escalated).toEqual({})
    // The next day is a new episode.
    await sup.tick(at(8, 31, 16))
    expect(f.escalations).toHaveLength(2)
  })

  it('the escalation ledger survives a restart (state reloaded)', async () => {
    const f = fake([late()])
    const sup = new PermaSupervisor(f.host)
    await sup.tick(at(8, 31))
    expect(f.escalations).toHaveLength(1)
    const again = new PermaSupervisor(f.host) // loads what the first saved
    await again.tick(at(8, 40))
    expect(f.escalations).toHaveLength(1)
  })
})

describe('PermaSupervisor.list', () => {
  it('shows every entry, broken ones included, with pane, schedule and liveness', async () => {
    const f = fake([agent(), agent({ id: 'report', lifecycle: 'scheduled', schedule: '30 8 * * *' })])
    const load = f.host.load
    f.host.load = (r) => [...load(r), { id: 'broken', path: `${ROOT}/.hormesis/agents/broken.json`, agent: null, errors: ['not valid JSON'], warnings: [] }]
    const sup = new PermaSupervisor(f.host)
    await sup.tick(at(9, 0))
    const rows = sup.list()
    expect(rows.map((r) => [r.id, r.valid])).toEqual([['prod-lead', true], ['report', true], ['broken', false]])
    expect(rows[0].pane).toMatchObject({ paneId: 'pane-1', sessionId: 's-1' })
    expect(rows[1].nextTurnAt).toBe(at(8, 30, 16).getTime())
    expect(rows[1].lastTurnAt).toBeNull()
    expect(rows[2].errors).toEqual(['not valid JSON'])
    expect(sup.list({ domainId: 'other' })).toEqual([])
  })

  it('nextMatch finds the next minute within a week', () => {
    expect(nextMatch('30 8 * * *', at(9, 0).getTime())).toBe(at(8, 30, 16).getTime())
    expect(nextMatch('0 0 30 2 *', at(9, 0).getTime())).toBeNull()
    expect(nextMatch('nope', 0)).toBeNull()
  })
})

describe('PermaSupervisor.deliverTo (lead events wake a train lead)', () => {
  it('wakes an archived pane and types the lines; spawns + briefs a missing one first; refuses unknown or disabled ids', async () => {
    const f = fake([agent({ id: 'train-lead', lifecycle: 'on-demand' }), agent({ id: 'off', enabled: false })])
    const sup = new PermaSupervisor(f.host)
    f.panes.set('train-lead', { paneId: 'p0', tabId: 't0', sessionId: 'dead', archived: true, state: 'idle' })
    const woke = await sup.deliverTo(ROOT, DOMAIN, 'train-lead', '[lanes] 156/a delivered')
    expect(woke).toMatchObject({ ok: true, sessionId: 's-1' })
    expect(f.wakes).toEqual(['p0'])
    expect(f.deliveries).toEqual([{ sessionId: 's-1', text: '[lanes] 156/a delivered' }])

    f.panes.clear()
    const fresh = await sup.deliverTo(ROOT, DOMAIN, 'train-lead', '[lanes] 156/b passed')
    expect(fresh.ok).toBe(true)
    expect(fresh.detail).toContain('spawned+briefed')
    expect(f.deliveries.slice(-2).map((d) => d.text)).toEqual(['Lead the production line.', '[lanes] 156/b passed'])

    expect(await sup.deliverTo(ROOT, DOMAIN, 'ghost', 'x')).toMatchObject({ ok: false, detail: expect.stringContaining('no perma agent') })
    expect(await sup.deliverTo(ROOT, DOMAIN, 'off', 'x')).toMatchObject({ ok: false, detail: expect.stringContaining('disabled') })
    f.failDeliver = true
    expect((await sup.deliverTo(ROOT, DOMAIN, 'train-lead', 'x')).ok).toBe(false)
  })
})
