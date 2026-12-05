import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { HISTORY_DEEP_MS, HISTORY_REBASE_MS, InteractionStore } from './agent-interactions'
import { INTERACTION_WRITE_LOG_MAX, interactionIdsWrittenSince, interactionWrites, openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

/** 632 (release334, 12 Nov): main still stalled ~3 times a minute, 0.5–1.4 s each. 607 kept the open-hand-off history
 *  read only until the next write to the interactions table; with agents messaging, half of the 15 s hand-off-wait
 *  ticks followed a write (119 of 240 in an hour), and each of those scanned the whole table (39,142 rows, 70 MB) and
 *  decoded 6,101 records on the main thread. A write names the rows it changed: the kept read re-reads those rows and
 *  must still return exactly what a scan returns. */
const NOW = 1_800_000_000_000
const H = 3_600_000
const TICK = 15_000
const lead = { paneId: 'lead', sessionId: 'pty-lead', title: 'Lead' }
const ada = { paneId: 'ada', sessionId: 'pty-ada', title: 'Ada' }
const rec = (id: string, at: number, over: Partial<AgentInteraction> = {}): AgentInteraction =>
  ({ id, at, updatedAt: at, kind: 'message', status: 'delivered', text: `t ${id}`, truncated: false, source: lead, target: ada, ...over })

const HISTORY_SQL = /SELECT (seq, )?payload FROM interactions WHERE at >= \? OR updated_at >= \?/

/** A store on a connection whose history scans are counted (each execution of the history query, however prepared). */
async function rig(rows: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw632-')))
  const path = join(dir, 'agent-interactions.json')
  const db = openInteractionDatabase(path + '.sqlite')
  db.transaction(() => { for (const r of rows) saveInteraction(db, r) })()
  const scans = { n: 0 }
  const prepare = db.prepare.bind(db)
  db.prepare = ((sql: string) => {
    const st = prepare(sql)
    if (HISTORY_SQL.test(sql.replace(/\s+/g, ' '))) {
      const all = st.all.bind(st)
      st.all = ((...a: unknown[]) => { scans.n++; return all(...(a as [])) }) as typeof st.all
    }
    return st
  }) as typeof db.prepare
  let clock = NOW
  const store = new InteractionStore(path, () => clock, () => db)
  /** What a cold store (a new connection, no kept read) returns: the scan's answer. */
  const fresh = async (since: number) => {
    const other = new InteractionStore(path, () => clock)
    try { return await other.historySince(since) } finally { await other.dispose() }
  }
  const keptRows = () => (store as unknown as { history?: { rows: unknown[] } }).history?.rows.length ?? 0
  return { db, path, store, scans, fresh, keptRows, setClock: (t: number) => { clock = t } }
}
const ids = (rows: readonly { id: string }[]) => rows.map(r => r.id)
/** Old records far outside any horizon, then a day of traffic. */
const table = (old = 400, recent = 300) => [
  ...Array.from({ length: old }, (_, n) => rec(`old${n}`, NOW - 20 * 24 * H + n * 60_000, n % 3 === 0 ? { kind: 'delegation' } : {})),
  ...Array.from({ length: recent }, (_, n) => rec(`bg${n}`, NOW - 30 * H + n * 5 * 60_000)),
]
/** A small deterministic generator (the run must be the same on the base and on the fix). */
const rng = (seed: number) => () => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32

describe('632: a write to the interactions table re-reads the written rows, not the table', () => {
  it('an hour of 15 s ticks with a write before every tick scans once, and every tick equals a fresh read', async () => {
    const r = await rig(table())
    for (let t = 0; t < 240; t++) {
      const at = NOW + t * TICK
      r.setClock(at)
      // What agents messaging do between two ticks: a new message, its delivery, sometimes a report on an older one.
      const m = await r.store.begin({ kind: t % 4 ? 'message' : 'delegation', text: `m${t}`, source: lead, target: ada })
      await r.store.finish(m.id, 'delivered')
      if (t % 7 === 0) await r.store.noteReported([{ id: `bg${t}`, reported: { at, line: 'done' } }])
      const since = at - 24 * H
      const got = await r.store.historySince(since)
      if (t % 20 === 0 || t === 239) expect(got).toEqual(await r.fresh(since))
      expect(ids(got)).toContain(m.id)
    }
    expect(r.scans.n).toBe(1) // base (607): 240, one per tick
  })

  it('random writes and horizons: every read is the scan’s answer, in the scan’s order', async () => {
    const r = await rig(table(200, 150))
    const rand = rng(632)
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]
    const known = [...Array.from({ length: 200 }, (_, n) => `old${n}`), ...Array.from({ length: 150 }, (_, n) => `bg${n}`)]
    await r.store.historySince(NOW - 72 * H)
    let clock = NOW
    for (let step = 0; step < 400; step++) {
      clock += Math.floor(rand() * 4 * 60_000)
      r.setClock(clock)
      const op = Math.floor(rand() * 8)
      const id = pick(known)
      if (op === 0) known.push((await r.store.begin({ kind: pick(['message', 'delegation', 'review'] as const), text: `s${step}`, source: lead, target: ada })).id)
      else if (op === 1) await r.store.finish(id, pick(['delivered', 'failed'] as const), 'x').catch(() => undefined)
      else if (op === 2) await r.store.close([{ id, closed: { at: clock, by: 'delivered', evidence: 'x' } }])
      else if (op === 3) await r.store.noteReported([{ id, reported: { at: clock, line: 'done' } }])
      else if (op === 4) await r.store.markAcknowledgement(id, { state: 'acknowledged', at: clock, evidence: 'worked' })
      // An old record brought into the horizon (it enters the middle of the read, by seq), or pushed back out of it.
      else if (op === 5) saveInteraction(r.db, rec(id, NOW - 20 * 24 * H, { updatedAt: clock, text: `touched ${step}` }))
      else if (op === 6) saveInteraction(r.db, rec(id, NOW - 40 * 24 * H, { text: `aged ${step}` }))
      // A write that rolls back: the log names the row, the table did not change.
      else try { r.db.transaction(() => { saveInteraction(r.db, rec(id, clock, { text: 'never' })); throw new Error('rollback') })() } catch { /* expected */ }
      if (rand() < 0.6) {
        const since = clock - pick([72 * H, 24 * H, 6 * H, 30 * 60_000])
        expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
      }
    }
    expect(r.scans.n).toBe(1)
  })

  it('more writes between two reads than the log holds: one scan, the same records', async () => {
    const r = await rig(table(50, 50))
    const since = NOW - 72 * H
    await r.store.historySince(since)
    const before = interactionWrites(r.db)
    r.db.transaction(() => { for (let n = 0; n <= INTERACTION_WRITE_LOG_MAX; n++) saveInteraction(r.db, rec(`flood${n % 700}`, NOW - n, { text: `f${n}` })) })()
    expect(interactionIdsWrittenSince(r.db, before)).toBeUndefined()
    expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
    expect(r.scans.n).toBe(2)
    // The log reaches the new kept read again.
    saveInteraction(r.db, rec('after', NOW, { kind: 'delegation' }))
    expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
    expect(r.scans.n).toBe(2)
  })

  it('the write log names each written row once, from any earlier count', async () => {
    const r = await rig([])
    const start = interactionWrites(r.db)
    saveInteraction(r.db, rec('a', NOW)); saveInteraction(r.db, rec('b', NOW)); saveInteraction(r.db, rec('a', NOW, { text: 'again' }))
    expect(interactionIdsWrittenSince(r.db, start)).toEqual(['a', 'b'])
    expect(interactionIdsWrittenSince(r.db, start + 1)).toEqual(['b', 'a'])
    expect(interactionIdsWrittenSince(r.db, start + 3)).toEqual([])
    expect(interactionIdsWrittenSince(r.db, start + 4)).toBeUndefined() // a count this connection never reached
    expect(interactionIdsWrittenSince(new Database(':memory:'), 0)).toEqual([])
  })

  it('Agent GC’s 72 h and the hand-off waits’ 24 h share one kept read across writes', async () => {
    const r = await rig(table())
    for (let t = 0; t < 40; t++) {
      const at = NOW + t * TICK
      r.setClock(at)
      await r.store.begin({ kind: 'message', text: `m${t}`, source: lead, target: ada })
      expect(await r.store.historySince(at - 72 * H)).toEqual(await r.fresh(at - 72 * H))
      expect(await r.store.historySince(at - 24 * H)).toEqual(await r.fresh(at - 24 * H))
    }
    expect(r.scans.n).toBe(1)
  })

  it('rows that left every horizon are dropped once an hour, down to the earliest horizon asked, with no scan', async () => {
    // 80 h of traffic, one record every 10 min: with a write on every tick the kept read never restarts.
    const r = await rig(Array.from({ length: 480 }, (_, n) => rec(`x${n}`, NOW - 80 * H + n * 10 * 60_000)))
    await r.store.historySince(NOW - 72 * H)
    const start = r.keptRows()
    let kept = start
    for (let h = 1; h <= 30; h++) {
      const at = NOW + h * HISTORY_REBASE_MS
      r.setClock(at)
      await r.store.begin({ kind: 'message', text: `h${h}`, source: lead, target: ada })
      // The waits ask their 24 h on most ticks; GC asks its 72 h once in the hour. The kept read must still reach 72 h.
      for (let k = 0; k < 3; k++) expect(await r.store.historySince(at - 24 * H + k)).toEqual(await r.fresh(at - 24 * H + k))
      expect(await r.store.historySince(at - 72 * H)).toEqual(await r.fresh(at - 72 * H))
      kept = r.keptRows()
    }
    expect(r.scans.n).toBe(1)
    // 30 h later the 72 h window holds what it held at the start (6 an hour leave, 1 an hour arrives), not everything seen.
    expect(kept).toBeLessThan(start)
    expect(kept).toBe((await r.fresh(NOW + 29 * HISTORY_REBASE_MS - 72 * H)).length)
  })

  // r2 (Codex r1): the rebase used only the horizons asked before the call it ran in, so a wider read arriving first at
  // the hour was answered from rows it had just cut: Agent GC lost an open 48 h delegation for a pass (an
  // `unanswered-handoff` keep), from a read it takes as complete.
  it('a wider read that is the first at the hourly rebase keeps its own horizon', async () => {
    const r = await rig([rec('owed', NOW - 48 * H, { kind: 'delegation' }), rec('recent', NOW - H)])
    expect(ids(await r.store.historySince(NOW - 72 * H))).toEqual(['owed', 'recent'])
    r.setClock(NOW + TICK)
    expect(ids(await r.store.historySince(NOW + TICK - 24 * H))).toEqual(['recent'])
    for (const hour of [1, 2, 3]) {
      const at = NOW + hour * HISTORY_REBASE_MS
      r.setClock(at)
      const got = await r.store.historySince(at - 72 * H)
      expect(got).toEqual(await r.fresh(at - 72 * H))
      expect(ids(got)).toContain('owed')
      // The narrow reader between two hours must not narrow the next hour's first wide read either.
      r.setClock(at + TICK)
      await r.store.begin({ kind: 'message', text: `between ${hour}`, source: lead, target: ada })
      expect(await r.store.historySince(at + TICK - 24 * H)).toEqual(await r.fresh(at + TICK - 24 * H))
    }
    expect(r.scans.n).toBe(1)
  })

  it('whatever order the horizons arrive in around the hour, every read is the scan’s answer', async () => {
    const r = await rig(Array.from({ length: 300 }, (_, n) => rec(`x${n}`, NOW - 75 * H + n * 15 * 60_000, n % 5 === 0 ? { kind: 'delegation' } : {})))
    const rand = rng(6322)
    let clock = NOW
    await r.store.historySince(NOW - 72 * H)
    for (let step = 0; step < 600; step++) {
      clock += Math.floor(rand() * 25 * 60_000)
      r.setClock(clock)
      if (rand() < 0.5) await r.store.begin({ kind: 'message', text: `o${step}`, source: lead, target: ada })
      const since = clock - [72 * H, 24 * H, 24 * H, 6 * H][Math.floor(rand() * 4)]
      expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
    }
  })

  it('a record sent 30 days back and closed now enters at its place; one sent earlier does not', async () => {
    const since = NOW - 24 * H
    const r = await rig([rec('deep', since - HISTORY_DEEP_MS + H, { kind: 'delegation' }), rec('too-deep', since - HISTORY_DEEP_MS - H, { kind: 'delegation' }), ...table(20, 20)])
    expect(ids(await r.store.historySince(since))).not.toContain('deep')
    // closeMissed-style: closed without an updatedAt change.
    saveInteraction(r.db, { ...rec('deep', since - HISTORY_DEEP_MS + H, { kind: 'delegation' }), closed: { at: NOW, by: 'delivered', evidence: 'x' } })
    saveInteraction(r.db, { ...rec('too-deep', since - HISTORY_DEEP_MS - H, { kind: 'delegation' }), closed: { at: NOW, by: 'delivered', evidence: 'x' } })
    const got = await r.store.historySince(since)
    expect(got).toEqual(await r.fresh(since))
    expect(ids(got)[0]).toBe('deep')
    expect(ids(got)).not.toContain('too-deep')
    expect(r.scans.n).toBe(1)
  })

  it('callers keep the records they were given: a later write replaces a row, it does not edit it', async () => {
    const r = await rig(table(10, 10))
    const since = NOW - 72 * H
    const first = await r.store.historySince(since)
    const before = first.find(i => i.id === 'bg3')!
    const snapshot = JSON.stringify(before)
    await r.store.close([{ id: 'bg3', closed: { at: NOW, by: 'delivered', evidence: 'x' } }])
    const second = await r.store.historySince(since)
    expect(JSON.stringify(before)).toBe(snapshot)
    expect(second.find(i => i.id === 'bg3')!.closed).toBeTruthy()
    second.length = 0
    expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
  })
})
