// 438 r5: Quill Z.'s r4 boundary probe (13 cases), adopted in the tree and adapted only to typecheck (this header); the
// diff against his file is r5/quill-boundaries.diff. Below it, the r5 cases the PM asked for.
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
it.each(['dismiss','snooze','pause'] as const)('pending %s must withdraw its saved old row even after the incident advances',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.failClears(true)
 expect((await w.svc.founderAction(verb,'p:errors|run',1)).ok).toBe(false)
 await w.step(21,'errors','OK');await w.step(60,'errors','ERROR');expect(incident(w).episode).toBe(2)
 expect(w.rows.has('p:errors|run#1')).toBe(true);w.failClears(false);w.restart();await flush();await flush()
 expect(w.state.rowIntents,'replay removed the intent').toEqual({})
 expect(w.rows.has('p:errors|run#1'),'saved rowId must be cleared even when current episode differs').toBe(false)
})
it('resume during a pending pause cancels it, rather than pausing again when its withdrawal returns',async()=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.hold()
 const pause=w.svc.founderAction('pause','p:errors|run',1);await flush()
 expect(Object.keys(w.state.rowIntents??{})).toHaveLength(1)
 // r6 ruling: the Resume cancels only the Pause's effect; its withdraw obligation stays until the clear is confirmed.
 w.svc.setPaused('p','errors',false);expect(w.state.records['p:errors'].paused).toBe(false);expect(Object.values(w.state.rowIntents??{}).map(i=>[i.effect,i.withdraw??'pending'])).toEqual([['cancelled','pending']])
 w.release();await pause;expect(w.state.records['p:errors'].paused,'the newer Resume must remain effective').toBe(false);expect(w.state.rowIntents).toEqual({})
})
it.each(['dismiss','snooze','pause'] as const)('crash after %s intent save and before withdrawal recovers from disk',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.hold()
 void w.svc.founderAction(verb,'p:errors|run',1);await flush();expect(Object.keys(w.state.rowIntents??{})).toHaveLength(1)
 w.detachHold();w.restart();await flush();await flush();expect(w.rows.size).toBe(0);expect(w.state.rowIntents).toEqual({})
})
it.each(['dismiss','snooze','pause'] as const)('failed %s commit after withdrawal replays on reload',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.failCommit(true)
 await expect(w.svc.founderAction(verb,'p:errors|run',1)).rejects.toThrow('commit save failed')
 expect(w.rows.size).toBe(0);expect(Object.keys(w.state.rowIntents??{})).toHaveLength(1)
 w.failCommit(false);w.failSaves(null);w.restart();await flush();await flush();expect(w.state.rowIntents).toEqual({})
 if(verb==='pause')expect(w.state.records['p:errors'].paused).toBe(true)
 else if(verb==='dismiss')expect(incident(w).needsYou?.dismissed).toBeTruthy()
 else expect(incident(w).snoozedUntil).toBeGreaterThan(0)
})
it.each(['dismiss','snooze','pause'] as const)('two simultaneous %s clicks clear one row without leaving an intent',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.hold()
 const first=w.svc.founderAction(verb,'p:errors|run',1);const second=w.svc.founderAction(verb,'p:errors|run',1);await flush();w.release()
 expect(await Promise.all([first,second])).toEqual([{ok:true},{ok:true}]);expect(w.rows.size).toBe(0);expect(w.state.rowIntents).toEqual({});expect(w.clears.map(x=>x.id)).toEqual(['p:errors|run#1'])
})

// 438 r5 (PM rulings after Quill's r4 review): (1) a withdrawal clears the SAVED rowId, whatever the incident's current
// episode, and only a real clear (or "already gone") lets the intent go; (2) every command of a monitor is ordered: a
// Pause issued before a Resume never pauses, and its commit applies nothing the Resume cancelled.
describe('438 r5 · withdraw by the saved row; a Resume wins over an older Pause', () => {
  for (const verb of ['dismiss', 'snooze', 'pause'] as const) {
    it(`${verb}: fail, recover (its clear failing too), new episode, reload: the saved row goes, episode 2 is untouched`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
      expect((await w.svc.founderAction(verb, 'p:errors|run', 1)).ok).toBe(false)
      await w.step(21, 'errors', 'OK'); await w.step(60, 'errors', 'ERROR')
      expect(incident(w)).toMatchObject({ episode: 2, state: 'open' })
      const episode2 = JSON.stringify(incident(w))
      w.failClears(false); w.restart(); await flush(); await flush()
      expect(w.rows.has('p:errors|run#1')).toBe(false)
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
      expect(w.state.rowIntents).toEqual({})
      expect(JSON.stringify(incident(w))).toBe(episode2)
      expect(!!w.state.records['p:errors'].paused).toBe(verb === 'pause') // the monitor pause itself still holds
    })

    it(`${verb}: the same, but the clear still fails at the reload: the intent stays, and the old row's own retry withdraws it`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
      await w.svc.founderAction(verb, 'p:errors|run', 1)
      await w.step(21, 'errors', 'OK'); await w.step(60, 'errors', 'ERROR')
      const episode2 = JSON.stringify(incident(w))
      const again = w.restart(); await flush(); await flush()
      expect(w.rows.has('p:errors|run#1')).toBe(true)
      expect(Object.keys(w.state.rowIntents ?? {})).toEqual(['p:errors|run#1'])
      w.failClears(false)
      expect(await again.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: true }) // episode 1's row, not "stale episode"
      expect(w.rows.has('p:errors|run#1')).toBe(false)
      expect(w.state.rowIntents).toEqual({})
      expect(JSON.stringify(incident(w))).toBe(episode2)
    })
  }

  it('a Resume during a held Pause: the Pause answers so, nothing pauses, and the row it withdrew comes back as a new round', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.hold()
    const pause = w.svc.founderAction('pause', 'p:errors|run', 1); await flush()
    w.svc.setPaused('p', 'errors', false)
    w.release()
    expect(await pause).toEqual({ ok: false, error: 'the monitor was resumed meanwhile' })
    expect(w.state.records['p:errors'].paused).toBe(false)
    expect(w.state.rowIntents).toEqual({})
    await w.step(21)
    expect([...w.rows.keys()]).toEqual(['p:errors|run#1~1']) // still failing, not paused: the founder sees it again
  })

  it('a Pause queued behind another row action, then a Resume: the queued Pause never pauses', async () => {
    const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.hold()
    const dismiss = w.svc.founderAction('dismiss', 'p:errors|run', 1); await flush()
    w.svc.setPaused('p', 'errors', true) // an action is in flight: the Pause takes its turn after it
    w.svc.setPaused('p', 'errors', false)
    w.release()
    expect(await dismiss).toEqual({ ok: true })
    await flush(); await flush()
    expect(w.state.records['p:errors'].paused).toBe(false)
    expect(incident(w).needsYou?.dismissed).toBe(true)
    expect(w.state.rowIntents).toEqual({})
  })

  it('delivery withdraws by the saved rowId whatever the incident is now, and says when the row was already gone', async () => {
    const cleared: string[] = []
    const d = new MonitorDelivery({ ...leads, now: () => T0, sendLead: async (_l, _t, m) => ({ id: m.key, status: 'delivered' }), resolved: async () => {},
      raise: () => 'att', clear: (id) => { cleared.push(id) } })
    const rec = { ...emptyRecord('p:errors', 'p', 'errors'), incidents: {} } // the incident is gone (or moved on)
    const withdraw = { kind: 'needs-you-withdraw' as const, incidentId: 'p:errors|run', episode: 1, round: 0, rowId: 'p:errors|run#1' }
    expect(await d.dispatch(rec, withdraw, (fn) => fn(rec))).toBe('cleared')
    expect(await d.dispatch(rec, withdraw, (fn) => fn(rec))).toBe('gone')
    expect(cleared).toEqual(['p:errors|run#1'])
  })
})
