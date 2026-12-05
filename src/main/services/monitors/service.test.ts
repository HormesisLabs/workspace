import { describe, expect, it } from 'vitest'
import type { MonitorRecord } from '../../../shared/monitors'
import type { BundleResult } from './bundle'
import type { RunResult } from './engine'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'

const MANIFEST = {
  name: 'sales', title: 'Roboshop · vânzări', script: 'sales.sh', schedule: { every: '15m' }, tz: 'Europe/Bucharest',
  events: [{ id: 'new-sale', kind: 'new', title: '{lei} lei · {product}' }], conditions: [{ id: 'access', entity: 'payment' }],
}
const sample = (ids: number[], extra: Record<string, unknown> = {}) => ({ status: 'OK', kpis: [{ key: 'sales', label: 'Vânzări', value: ids.length }], events: ids.map((id) => ({ rule: 'new-sale', id: `pay:${id}`, lei: 49, product: 'Lectura lunii' })), nextCursor: `seq:${ids.at(-1) ?? 0}`, ...extra })

function rig(extraPorts: Partial<MonitorsPorts> = {}, extraManifest: Record<string, unknown> = {}) {
  let state: MonitorsState = { records: {}, previews: {} }
  let hash = 'h1'
  let now = Date.UTC(2026, 9, 5, 15, 0)
  const log: string[] = []
  const offered: Array<{ key: string; generation: number; reason: string }> = []
  // Every posted card keeps its own decision handle, so an older card can still answer late.
  const decides = new Map<string, (d: 'approved' | 'rejected' | null) => void>()
  let lastCard = ''
  let nextRun: RunResult = { ok: true, card: null as never, truncated: [] }
  const ports: MonitorsPorts = {
    roots: () => [{ projectId: 'robo', projectName: 'Roboshop', root: '/p/robo' }],
    listManifests: () => [{ stem: 'sales', raw: { ...MANIFEST, ...extraManifest } }],
    readBundle: (): BundleResult => ({ ok: true, hash, files: [{ rel: '.hormesis/monitors/sales.sh', bytes: Buffer.from('echo') }], notPinned: ['railway CLI'], totalBytes: 4 }),
    snapshot: (h) => { log.push(`snapshot:${h}`); return `/snap/${h}` },
    verifySnapshot: () => true,
    cronValid: () => null,
    run: async (i) => { log.push(`run:${i.stdin.cursor}`); return { result: nextRun, startedAt: now, durationMs: 10 } },
    requestApproval: async (r) => {
      log.push(`ask:${r.bundleHash}:${r.preview ? 'preview' : 'none'}:${r.changed}`)
      lastCard = `card-${r.bundleHash}`
      const cardId = lastCard
      return { ok: true, cardId, decided: new Promise((res) => { decides.set(cardId, res) }) }
    },
    approvalOf: async (id) => ({ state: 'pending', bundleHash: id.slice('card-'.length) }),
    awaitApproval: () => new Promise(() => {}),
    publish: (i) => { log.push(`publish:${i.card.status}`) },
    arrive: (e) => { log.push(`arrive:${e.eventIds.join(',')}`); return 'card' },
    health: (_k, code) => { log.push(`health:${code}`) },
    shadowLog: (e) => { log.push(`shadow:${e.intent.kind}`) },
    scheduler: {
      occurrencesBetween: (_s, _tz, from, _to, max) => Array.from({ length: max }, (_, i) => from + (i + 1) * 15 * 60_000),
      dueOccurrence: (_s, _tz, last, n) => (last === null || n - last >= 15 * 60_000 ? { scheduledFor: n, reason: 'schedule' } : null),
      offer: (job) => { offered.push(job) },
    },
    delivery: { dispatch: async (_r, i) => { log.push(`deliver:${i.kind}`) }, tick: () => [], ack: (r) => ({ ok: true, record: r, leaseUntil: 0 }),
      leads: async () => ({ permas: () => [], panes: () => [], paneForPerma: () => null, projectName: () => 'Roboshop' }) },
    load: () => state,
    save: (s) => { log.push('save'); state = JSON.parse(JSON.stringify(s)) },
    now: () => now,
    newId: () => 'x',
    clock: (ms) => new Date(ms).toISOString().slice(11, 16),
    periodOf: () => '2026-10-05',
    log: { info: () => {}, warn: () => {} },
  }
  Object.assign(ports, extraPorts)
  const svc = new MonitorsService(ports)
  return {
    svc, reload: () => new MonitorsService(ports), log, offered, get state() { return state },
    setHash: (h: string) => { hash = h }, advance: (min: number) => { now += min * 60_000 },
    decide: (d: 'approved' | 'rejected' | null, cardId = lastCard) => decides.get(cardId)?.(d),
    nextRun: (r: RunResult) => { nextRun = r },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

async function approve(r: ReturnType<typeof rig>) {
  await r.svc.submit('robo', 'sales')
  r.decide('approved'); await flush()
  return r.state.records['robo:sales'] as MonitorRecord
}

describe('MonitorsService', () => {
  it('validate executes nothing, changes no cursor, and binds its preview to the bundle hash; submit attaches it', async () => {
    const r = rig()
    const v = r.svc.validate('robo', 'sales', JSON.stringify(sample([4819])))
    expect(v).toMatchObject({ ok: true, previewLabel: 'Preview from supplied sample · runtime unverified', notPinned: ['railway CLI'] })
    expect(v.ok && v.wouldDo).toContain('First complete run sets the baseline · 0 arrivals')
    expect(r.log.some((l) => l.startsWith('run:'))).toBe(false)
    expect(r.state.records['robo:sales']).toBeUndefined()
    await r.svc.submit('robo', 'sales')
    expect(r.log).toContain('ask:h1:preview:false')
    expect(r.svc.validate('robo', 'sales', { status: 'NOPE' })).toMatchObject({ ok: false })
  })

  it('approval → snapshot + generation 1; a decision for an older bundle never activates the newer one', async () => {
    const r = rig()
    const rec = await approve(r)
    expect(rec.approval).toMatchObject({ state: 'approved', generation: 1, bundleHash: 'h1' })
    expect(r.log).toContain('snapshot:h1')
    r.setHash('h2'); r.svc.tick(); await flush()
    expect(r.state.records['robo:sales'].approval).toMatchObject({ state: 'pending', bundleHash: 'h2', cardId: 'card-h2' })
    expect(r.log).toContain('ask:h2:none:true')
    // The bytes change again before the founder answers: a card for h3 replaces it, then h2's card answers late.
    r.setHash('h3'); await r.svc.submit('robo', 'sales')
    expect(r.state.records['robo:sales'].approval).toMatchObject({ state: 'pending', bundleHash: 'h3', cardId: 'card-h3' })
    r.log.length = 0
    r.decide('approved', 'card-h2'); await flush()
    expect(r.state.records['robo:sales'].approval).toMatchObject({ state: 'pending', bundleHash: 'h3', generation: 2 })
    expect(r.log.filter((l) => l.startsWith('snapshot:'))).toEqual([])
    r.decide('approved', 'card-h3'); await flush()
    expect(r.state.records['robo:sales'].approval).toMatchObject({ state: 'approved', bundleHash: 'h3', generation: 3 })
  })

  it('a run saves the new record BEFORE any effect (publish, arrival, delivery)', async () => {
    const r = rig()
    const rec = await approve(r)
    r.nextRun({ ok: true, card: { status: 'OK', periodOf: null, summary: null, kpis: [], tables: [], series: [], anomalies: [], events: [{ rule: 'new-sale', id: 'pay:1', fields: {} }], conditions: [], nextCursor: 's1', complete: true }, truncated: [] })
    await r.svc.execute({ key: 'robo:sales', scheduledFor: Date.now(), generation: rec.approval!.generation }) // baseline
    r.nextRun({ ok: true, card: { status: 'OK', periodOf: null, summary: null, kpis: [], tables: [], series: [], anomalies: [], events: [{ rule: 'new-sale', id: 'pay:2', fields: {} }], conditions: [], nextCursor: 's2', complete: true }, truncated: [] })
    r.log.length = 0
    await r.svc.execute({ key: 'robo:sales', scheduledFor: Date.now(), generation: rec.approval!.generation })
    expect(r.log).toEqual(['snapshot:h1', 'run:s1', 'save', 'publish:OK', 'arrive:pay:2'])
  })

  it('a job from an older generation (paused or changed since it was queued) never runs', async () => {
    const r = rig()
    const rec = await approve(r)
    r.svc.setPaused('robo', 'sales', true)
    r.log.length = 0
    await r.svc.execute({ key: 'robo:sales', scheduledFor: Date.now(), generation: rec.approval!.generation })
    expect(r.log).toEqual([])
  })

  it('tick offers a due run through the queue; run-now uses the same queue', async () => {
    const r = rig()
    await approve(r)
    r.svc.tick()
    expect(r.offered.map((o) => o.reason)).toEqual(['schedule'])
    expect(r.svc.runNow('robo', 'sales')).toEqual({ ok: true })
    expect(r.offered.map((o) => o.reason)).toEqual(['schedule', 'run-now'])
  })

  it('shadow: the run publishes history, but the arrival is only logged for the comparison', async () => {
    const r = rig()
    ;(MANIFEST as Record<string, unknown>).shadow = true
    try {
      const rec = await approve(r)
      const ev = (id: string, cursor: string) => ({ ok: true as const, truncated: [], card: { status: 'OK' as const, periodOf: null, summary: null, kpis: [], tables: [], series: [], anomalies: [], events: [{ rule: 'new-sale', id, fields: {} }], conditions: [], nextCursor: cursor, complete: true } })
      r.nextRun(ev('pay:1', 's1')); await r.svc.execute({ key: 'robo:sales', scheduledFor: Date.now(), generation: rec.approval!.generation })
      r.nextRun(ev('pay:2', 's2')); r.log.length = 0
      await r.svc.execute({ key: 'robo:sales', scheduledFor: Date.now(), generation: rec.approval!.generation })
      expect(r.log).toEqual(['snapshot:h1', 'run:s1', 'save', 'publish:OK', 'shadow:arrive'])
    } finally { delete (MANIFEST as Record<string, unknown>).shadow }
  })
})

 describe('599 on-failure responder wiring', () => {
  it('dispatches once per incident, across ticks and reload, only after approval and without shadow effects', async () => {
    const calls: unknown[] = []
    const r = rig({ responder: { admit: () => null, spawn: async (input: unknown) => { calls.push(input); return { paneId: 'responder' } } } } as Partial<MonitorsPorts>, { onFailure: { ownerPaneId: 'owner', runbook: 'Inspect logs.' } })
    await approve(r)
    r.nextRun({ ok: false, error: 'service unavailable', stderrTail: 'connection failed' })
    await r.svc.execute({ key: 'robo:sales', scheduledFor: 0, generation: 1 })
    await r.svc.execute({ key: 'robo:sales', scheduledFor: 1, generation: 1 })
    r.svc.tick(); r.reload().tick(); await flush()
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0])).toContain('service unavailable')
    expect(r.state.records['robo:sales'].incidents['robo:sales|run']).toMatchObject({ responder: { state: 'started', paneId: 'responder' } })
  })
  it.each(['live-agent budget', 'capacity hold'])('defers on %s and retries when admission opens', async (reason) => {
    let hold: string | null = reason, starts = 0
    const r = rig({ responder: { admit: () => hold, spawn: async () => { starts++; return { paneId: 'responder' } } } } as Partial<MonitorsPorts>, { onFailure: { ownerPaneId: 'owner', runbook: 'Inspect logs.' } })
    await approve(r)
    r.nextRun({ ok: false, error: 'failed', stderrTail: '' })
    await r.svc.execute({ key: 'robo:sales', scheduledFor: 0, generation: 1 })
    expect(starts).toBe(0)
    hold = null; r.svc.tick(); await flush()
    expect(starts).toBe(1)
  })
})

it.each([{ shadow: true }, {}])('599 never launches from shadow or unapproved state (%j)', async (extra) => {
  let starts = 0
  const r = rig({ responder: { admit: () => null, spawn: async () => { starts++; return { paneId: 'p' } } } }, { ...extra, onFailure: { ownerPaneId: 'owner', runbook: 'Inspect logs.' } })
  if ('shadow' in extra) await approve(r)
  r.nextRun({ ok: false, error: 'failed', stderrTail: '' })
  await r.svc.execute({ key: 'robo:sales', scheduledFor: 0, generation: 1 })
  r.svc.tick(); await flush()
  expect(starts).toBe(0)
})
it('599 claims before an asynchronous spawn and does not retry an ambiguous failure after reload', async () => {
  let starts = 0, fail!: (e: Error) => void
  const r = rig({ responder: { admit: () => null, spawn: () => { starts++; return new Promise((_resolve, reject) => { fail = reject }) } } }, { onFailure: { ownerPaneId: 'owner', runbook: 'Inspect logs.' } })
  await approve(r)
  r.nextRun({ ok: false, error: 'failed', stderrTail: '' })
  const pending = r.svc.execute({ key: 'robo:sales', scheduledFor: 0, generation: 1 })
  await flush()
  r.svc.tick(); r.reload().tick(); await flush()
  expect(starts).toBe(1)
  fail(new Error('ambiguous transport')); await pending
  r.reload().tick(); await flush()
  expect(starts).toBe(1)
  expect(r.state.records['robo:sales'].incidents['robo:sales|run'].responder?.state).toBe('failed')
})
