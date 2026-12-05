// 438 r6: Quill Z.'s r5 probe (Resume must not orphan a saved row; 2 cases), adopted in the tree and adapted only in this
// header; the diff against his file is r6/quill-resume-durable.diff. Below it, the r6 cases the PM asked for.
// 438 (founder, 17 Oct: "it's impossible to get rid of these"): a failing monitor's Needs-you row. Titled by the
// monitor, one row per incident (repeats update it), cleared by the next valid run at once, and by the founder's own
// Pause monitor / Snooze 2 h / Dismiss. Live delivery over inert recording ports (a durable ledger like delivery.json).
import { describe, expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { MonitorDelivery, type DeliveryPorts, type LeadLookup } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'
import { type MonitorIncidentNotice } from '../../../shared/monitor-incident'

const MIN = 60_000
const T0 = Date.UTC(2026, 9, 17, 6, 0)
const ERROR = "Eroare în script: TimeoutExpired: Command '['docker', 'exec', '-i', '-e', 'ROURL', '-e', 'AFTERID', 'roboshop-api', 'python', '-']' timed out after 120 seconds (line 1253)"
const leads: LeadLookup = {
  permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM Roboshop', role: 'lead', enabled: true }],
  panes: () => [], paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
}
type Raise = { at: number; id: string; title: string; detail: string; monitor?: MonitorIncidentNotice }

function world(names = ['errors']) {
  let state: MonitorsState = { records: {}, previews: {} }
  let now = T0
  let outcome: 'OK' | 'ERROR' = 'ERROR'
  let saveFails: string | null = null
  let clearFails = false
  let failAfterClear = false
  let hold: Promise<void> | null = null; let release: (()=>void) | null = null
  const ledger = new Set<string>()
  /** The founder's rows, as main's toast layer holds them: identity → what it shows. */
  const rows = new Map<string, Raise>()
  const raises: Raise[] = [], clears: Array<{ at: number; id: string }> = [], updates: Raise[] = []
  const at = () => (now - T0) / MIN
  const inert: DeliveryPorts = {
    ...leads, now: () => now,
    sendLead: async (_l, _t, meta) => ({ id: meta.key, status: 'delivered' }),
    resolved: async () => {},
    raise: (r) => {
      const key = `${r.incidentId}:needs-you-raise`
      if (!ledger.has(key)) { ledger.add(key); const x = { at: at(), id: r.incidentId, title: r.title, detail: r.detail, monitor: r.monitor }; raises.push(x); rows.set(r.incidentId, x) }
      return `att:${r.incidentId}`
    },
    clear: (identity) => {
      if (clearFails) throw new Error('attention clear failed')
      const key = `${identity}:needs-you-clear`
      if (!ledger.has(key)) { ledger.add(key); clears.push({ at: at(), id: identity }); rows.delete(identity) }; if (failAfterClear) saveFails = "commit save failed"
    },
    update: (u) => { const x = { at: at(), id: u.incidentId, title: u.title, detail: u.detail, monitor: u.monitor }; updates.push(x); if (rows.has(u.incidentId)) rows.set(u.incidentId, x) },
  }
  let live = new MonitorDelivery(inert)
  const ports: MonitorsPorts = {
    roots: () => [{ projectId: 'p', projectName: 'Roboshop', root: '/p' }],
    listManifests: () => names.map(name => ({stem:name,raw:{name,title:name,script:'e.sh',schedule:{every:'30m'},tz:'UTC'}})),
    readBundle: () => ({ ok: true, hash: 'h', files: [], notPinned: [], totalBytes: 0 }),
    snapshot: () => '/snap', verifySnapshot: () => true, cronValid: () => null,
    run: async () => ({ startedAt: now, durationMs: 13_000, result: (outcome === 'ERROR'
      ? { ok: false, error: 'exit 1', stderrTail: ERROR }
      : { ok: true, truncated: [], card: { status: 'OK', summary: 'ok', periodOf: null, kpis: [], tables: [], series: [], anomalies: [], events: [], conditions: [], nextCursor: null, complete: true } }) as RunResult }),
    requestApproval: async () => ({ ok: false, error: 'unused' }),
    approvalOf: async () => ({ state: 'approved', bundleHash: 'h' }), awaitApproval: () => new Promise(() => {}),
    publish: () => {}, arrive: () => 'reports-only', health: () => {}, shadowLog: () => {},
    scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
    delivery: { dispatch: async (r, i, u) => { if (i.kind === 'needs-you-withdraw' && hold) await hold; return live.dispatch(r, i, u) }, tick: (r, m, n) => live.tick(r, m, n), ack: (r, m, id, ep, by, n) => live.ack(r, m, id, ep, by, n), leads: async () => leads },
    load: () => JSON.parse(JSON.stringify(state)), save: (s) => { if (saveFails) throw new Error(saveFails); state = JSON.parse(JSON.stringify(s)) },
    now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-17', log: { info: () => {}, warn: () => {} },
  }
  for (const name of names) state.records['p:'+name] = { ...emptyRecord('p:'+name, 'p', name), approval: { bundleHash: 'h', state: 'approved', cardId: 'card', at: T0, generation: 1 } }
  const svc = new MonitorsService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    svc, rows, raises, clears, updates,
    failCommit(value: boolean) { failAfterClear = value },
    detachHold() { hold = null },
    restart: () => { live = new MonitorDelivery(inert); return new MonitorsService(ports) },
    hold() { hold = new Promise<void>(r => { release = r }) },
    release() { hold = null; release?.() },
    failSaves(message: string | null) { saveFails = message },
    failClears(value: boolean) { clearFails = value },
    async step(minute:number,name='errors',result?:'OK'|'ERROR') {
      now=T0+minute*MIN;
      if(result){outcome=result;await svc.execute({key:'p:'+name,scheduledFor:now,generation:state.records['p:'+name].approval!.generation})}
      svc.tick();await flush();await flush();
    }, get state() { return state },
    /** Minute by minute: a run where `runs` says, a founder act where `acts` says, a delivery tick every minute. */
    async play(runs: Record<number, 'OK' | 'ERROR'>, until: number, acts: Record<number, (svc: MonitorsService) => void> = {}) {
      for (let m = Math.round(at()); m <= until; m++) {
        now = T0 + m * MIN
        if (runs[m]) { outcome = runs[m]; await svc.execute({ key: 'p:errors', scheduledFor: now, generation: state.records['p:errors'].approval!.generation }) }
        acts[m]?.(svc)
        svc.tick(); await flush(); await flush()
      }
    },
  }
}





const flush=()=>new Promise(r=>setTimeout(r,0))
const incident=(w:ReturnType<typeof world>)=>w.state.records['p:errors'].incidents['p:errors|run']
it('Resume must retain the old row identity when a failed Pause has not withdrawn it',async()=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.failClears(true)
 expect((await w.svc.founderAction('pause','p:errors|run',1)).ok).toBe(false)
 await w.step(21,'errors','OK');await w.step(60,'errors','ERROR');expect(incident(w).episode).toBe(2)
 w.svc.setPaused('p','errors',false)
 w.failClears(false);const again=w.restart();await flush();await flush()
 const retry=await again.founderAction('dismiss','p:errors|run',1)
 expect({retry,oldRow:w.rows.has('p:errors|run#1')},'Resume cancelled Pause but must not orphan the saved old row').toEqual({retry:{ok:true},oldRow:false})
})

it('control: without Resume the saved row is withdrawn after reload',async()=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.failClears(true)
 expect((await w.svc.founderAction('pause','p:errors|run',1)).ok).toBe(false)
 await w.step(21,'errors','OK');await w.step(60,'errors','ERROR');expect(incident(w).episode).toBe(2)
 w.failClears(false);const again=w.restart();await flush();await flush()
 const retry=await again.founderAction('dismiss','p:errors|run',1)
 expect({retry,oldRow:w.rows.has('p:errors|run#1')},'Resume cancelled Pause but must not orphan the saved old row').toEqual({retry:{ok:true},oldRow:false})
})

import { monitorIncidentAction, parseMonitorIncidentAction } from '../../../shared/monitor-incident'

// 438 r6 (PM ruling after Quill's r5 review): an intent holds two independent obligations, `effect` and `withdraw`. A
// Resume cancels only a pending Pause's effect; the withdraw obligation stays until the clear is confirmed; the intent
// goes when both are settled. An older episode's row is cleared by its own identity, never answered "stale episode".
describe('438 r6 · effect and withdraw are separate obligations', () => {
  it('Resume after a failed Pause, reload while the clear still fails: the withdraw obligation stays; the next reload clears it', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
    expect((await w.svc.founderAction('pause', 'p:errors|run', 1)).ok).toBe(false)
    w.svc.setPaused('p', 'errors', false)
    expect(Object.values(w.state.rowIntents ?? {}).map((i) => [i.rowId, i.verb, i.effect, i.withdraw ?? 'pending'])).toEqual([['p:errors|run#1', 'pause', 'cancelled', 'pending']])
    w.restart(); await flush(); await flush()
    expect(w.rows.has('p:errors|run#1')).toBe(true)
    expect(Object.keys(w.state.rowIntents ?? {})).toEqual(['p:errors|run#1'])
    w.failClears(false); w.restart(); await flush(); await flush()
    expect(w.rows.has('p:errors|run#1')).toBe(false)
    expect(w.state.rowIntents).toEqual({})
    expect(w.state.records['p:errors'].paused).toBe(false) // the cancelled effect never comes back
  })

  it('a Resume leaves a pending Dismiss alone: after the reload the row goes and the Dismiss holds', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
    expect((await w.svc.founderAction('dismiss', 'p:errors|run', 1)).ok).toBe(false)
    w.svc.setPaused('p', 'errors', false)
    expect(Object.values(w.state.rowIntents ?? {}).map((i) => i.effect ?? 'pending')).toEqual(['pending'])
    w.failClears(false); w.restart(); await flush(); await flush()
    expect(w.rows.size).toBe(0)
    expect(w.state.rowIntents).toEqual({})
    expect(incident(w).needsYou?.dismissed).toBe(true)
  })

  it('a withdrawal the log marks done is not cleared again: a reload only commits the effect', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
    expect((await w.svc.founderAction('pause', 'p:errors|run', 1)).ok).toBe(false)
    // As if the clear was confirmed and the effect's commit was then lost: the log says withdraw done, effect pending.
    w.state.rowIntents = { 'p:errors|run#1': { ...w.state.rowIntents!['p:errors|run#1'], withdraw: 'done' } }
    w.restart(); await flush(); await flush() // the clear still fails: it must not be tried
    expect(w.state.rowIntents).toEqual({})
    expect(w.state.records['p:errors'].paused).toBe(true)
  })

  for (const verb of ['dismiss', 'snooze'] as const) {
    it(`${verb} on an older episode's row with no pending intent clears that row by identity and leaves the newer episode alone`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
      await w.step(21, 'errors', 'OK') // the recovery's own clear fails: episode 1's row stays up, no intent anywhere
      await w.step(60, 'errors', 'ERROR')
      expect(incident(w)).toMatchObject({ episode: 2, state: 'open' })
      const episode2 = JSON.stringify(incident(w))
      w.failClears(false)
      expect(w.rows.has('p:errors|run#1')).toBe(true)
      expect(await w.svc.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: true })
      expect(w.rows.has('p:errors|run#1')).toBe(false)
      expect(w.state.rowIntents).toEqual({})
      expect(JSON.stringify(incident(w))).toBe(episode2)
    })
  }

  it('a re-raised row carries its round in its buttons, so its own Dismiss clears exactly that row', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20)
    expect((await w.svc.founderAction('snooze', 'p:errors|run', 1)).ok).toBe(true)
    await w.step(141) // the snooze ran out, still failing: round 1
    expect([...w.rows.keys()]).toEqual(['p:errors|run#1~1'])
    const raised = w.rows.get('p:errors|run#1~1')!.monitor!
    expect(raised.round).toBe(1)
    const action = monitorIncidentAction('dismiss', raised.incidentId, raised.episode, raised.round)
    expect(parseMonitorIncidentAction(action)).toEqual({ verb: 'dismiss', episode: 1, round: 1, incidentId: 'p:errors|run' })
    w.failClears(true); await w.step(142, 'errors', 'OK'); await w.step(180, 'errors', 'ERROR'); w.failClears(false)
    expect(incident(w).episode).toBe(2)
    expect(await w.svc.founderActionHandler(() => {})(action)).toBe(true)
    expect(w.rows.has('p:errors|run#1~1')).toBe(false)
  })

  it('round 0 keeps the pre-r6 action form', () => {
    expect(monitorIncidentAction('pause', 'p:errors|run', 3)).toBe('monitor-incident:pause:3:p%3Aerrors%7Crun')
    expect(parseMonitorIncidentAction('monitor-incident:pause:3:p%3Aerrors%7Crun')).toEqual({ verb: 'pause', episode: 3, incidentId: 'p:errors|run' })
  })
})
