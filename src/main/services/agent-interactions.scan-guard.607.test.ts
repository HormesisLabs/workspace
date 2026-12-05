import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
// The real readInteractionRecords (agent-gc-host.ts), reading the store under test instead of the app's singleton.
let current: import('./agent-interactions').InteractionStore | undefined
vi.mock('./agent-interactions', async (orig) => ({ ...(await orig<typeof import('./agent-interactions')>()), interactions: () => current! }))
import { HISTORY_DEEP_MS, InteractionStore } from './agent-interactions'
import { readInteractionRecords } from './agent-gc-host'
import { HANDOFF_WAITS_REFRESH_MS, __resetHandoffWaits, handoffWaitsFor } from './handoff-waits-host'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import { handoffWaits, HANDOFF_WAIT_HORIZON_MS, type HandoffWaitInteraction } from '../../shared/handoff-wait'
import type { AgentInteraction } from '../../shared/agent-interactions'

/** 607 (release331 freeze, 605 cause 1): the hand-off waits refresh every 15 s and Agent GC read the open-hand-off history
 *  with a query SQLite can only answer by scanning the whole interactions table (133 MB on the founder's machine,
 *  160 ms warm, 1.8 s cold, on the main thread). The table changes only through the store's writes: a read with no write
 *  since the last one must not scan, and a read after a write returns what a fresh read returns.
 *  632: a write on the store's own connection no longer scans either: its rows are re-read by id
 *  (`agent-interactions.incremental.632.test.ts`); the counts below say 0 where 607 said 1. A foreign commit still scans. */
const NOW = 1_800_000_000_000
const H = 3_600_000
const TICK = HANDOFF_WAITS_REFRESH_MS
const lead = { paneId: 'lead', sessionId: 'pty-lead', title: 'Lead' }
const ada = { paneId: 'ada', sessionId: 'pty-ada', title: 'Ada' }
const rec = (id: string, at: number, over: Partial<AgentInteraction> = {}): AgentInteraction =>
  ({ id, at, updatedAt: at, kind: 'message', status: 'delivered', text: `t ${id}`, truncated: false, source: lead, target: ada, ...over })
const review = rec('review', NOW - 60_000, { kind: 'review', updatedAt: NOW - 59_000 })
const panes = [{ paneId: 'lead', sessionId: 'pty-lead', state: 'idle', name: 'Lead', lastAgentOutputAt: NOW - 600_000 }, { paneId: 'ada', sessionId: 'pty-ada', state: 'working', name: 'Ava V.', lastAgentOutputAt: NOW }]

const HISTORY_SQL = /SELECT (seq, )?payload FROM interactions WHERE at >= \? OR updated_at >= \?/

/** A store on a connection whose history scans are counted (each execution of the history query, however prepared). */
async function rig(rows: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw607-')))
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
  current = store
  /** What a cold store (a new connection, no kept read) returns today. */
  const fresh = async (since: number) => {
    const other = new InteractionStore(path, () => clock)
    try { return await other.historySince(since) } finally { await other.dispose() }
  }
  return { db, path, store, scans, fresh, setClock: (t: number) => { clock = t } }
}
const ids = (rows: readonly { id: string }[]) => rows.map(r => r.id)
const settle = () => new Promise(r => setTimeout(r, 0))
const background = Array.from({ length: 300 }, (_, n) => rec(`bg${n}`, NOW - 30 * H + n * 60_000))

describe('607: the open-hand-off history is scanned only after the interactions table changed', () => {
  it('a quiet hour of 15 s hand-off-wait ticks scans once, and every tick shows the same wait', async () => {
    __resetHandoffWaits()
    const r = await rig([review, ...background])
    const read = vi.fn(readInteractionRecords)
    for (let t = 0; t <= 240; t++) {
      const waits = await handoffWaitsFor(panes, NOW + t * TICK + 1, read)
      await settle()
      expect(waits.get('lead')?.on).toBe('Ava V.')
    }
    expect(read.mock.calls.length).toBeGreaterThan(200) // the 15 s refresh still runs on every tick...
    expect(r.scans.n).toBe(1) // ...but the table is scanned once (base: once per tick)
  })

  it('one write: no scan (632; 607: exactly one), the same records as a fresh read, and the wait follows it', async () => {
    __resetHandoffWaits()
    const r = await rig([review, ...background])
    for (let t = 0; t < 4; t++) { await handoffWaitsFor(panes, NOW + t * TICK + 1, readInteractionRecords); await settle() }
    expect(r.scans.n).toBe(1)
    await r.store.close([{ id: 'review', closed: { at: NOW + 4 * TICK, by: 'delivered', evidence: 'done line' } }])
    const at = NOW + 5 * TICK + 1
    await handoffWaitsFor(panes, at, readInteractionRecords); await settle()
    expect(r.scans.n).toBe(1)
    const since = at - HANDOFF_WAIT_HORIZON_MS
    const fresh = await r.fresh(since)
    expect(await r.store.historySince(since)).toEqual(fresh)
    expect(r.scans.n).toBe(1)
    const waits = await handoffWaitsFor(panes, at + 1, readInteractionRecords)
    expect(waits).toEqual(handoffWaits({ now: at + 1, panes, interactions: fresh as HandoffWaitInteraction[] }))
    expect(waits.has('lead')).toBe(false)
    for (let t = 6; t < 10; t++) { await handoffWaitsFor(panes, NOW + t * TICK + 1, readInteractionRecords); await settle() }
    expect(r.scans.n).toBe(1)
  })

  // Every way the store changes a record: the next read matches a fresh read, with no scan (632: the written rows are
  // re-read by id; 607 scanned once). The last column is the scans the next read may cost.
  const writes: Array<[string, (s: InteractionStore, db: Database.Database) => Promise<unknown>, number]> = [
    ['begin (a new message)', s => s.begin({ kind: 'delegation', text: 'new brief', source: lead, target: ada }), 0],
    ['finish (delivery outcome)', async s => { const m = await s.begin({ kind: 'message', text: 'x', source: lead, target: ada }); await s.historySince(NOW - 72 * H); return s.finish(m.id, 'failed', 'gone') }, 0],
    ['close', s => s.close([{ id: 'review', closed: { at: NOW, by: 'delivered', evidence: 'x' } }]), 0],
    ['noteReported (report, no updatedAt change)', s => s.noteReported([{ id: 'review', reported: { at: NOW, line: 'done' } }]), 0],
    ['markAcknowledgement (no updatedAt change)', s => s.markAcknowledgement('review', { state: 'acknowledged', at: NOW, evidence: 'worked' }), 0],
    ['upgradeConfirmation', async (s, db) => { saveInteraction(db, { ...review, confirmation: 'unconfirmed' }); await s.historySince(NOW - 72 * H); return s.upgradeConfirmation('review', 'transcript') }, 0],
    ['withdraw', async s => { const m = await s.begin({ kind: 'message', text: 'y', source: lead, target: ada }); await s.historySince(NOW - 72 * H); return s.withdraw(m.id, 'sender') }, 0],
    ['a direct saveInteraction on the connection', async (_s, db) => saveInteraction(db, { ...review, text: 'edited' }), 0],
    ['noticeAttempt (notices table only)', s => s.noticeAttempt('review'), 0],
    ['retainParked (retained inbox only)', s => s.retainParked('ada', 'pty-ada', { id: 'kept', text: 'k', createdAt: NOW, interactionId: 'review' }), 0],
    ['noteExplicitReply (auto-reply state only)', s => s.noteExplicitReply({ paneId: 'ada', sessionId: 'pty-ada' }, { paneId: 'lead', sessionId: 'pty-lead' }), 0],
  ]
  it.each(writes)('%s', async (_name, write, rescans) => {
    const r = await rig([review, ...background])
    const since = NOW - 72 * H
    await r.store.historySince(since)
    await write(r.store, r.db)
    const before = r.scans.n
    const got = await r.store.historySince(since + 1)
    expect(r.scans.n - before).toBe(rescans)
    expect(got).toEqual(await r.fresh(since + 1))
    await r.store.historySince(since + 2)
    expect(r.scans.n - before).toBe(rescans)
  })

  it('a later horizon served from the kept read equals a fresh read, at the 30-day edge too', async () => {
    const s1 = NOW - 72 * H
    const r = await rig([
      ...background,
      // Sent just inside 30 days before s1, closed recently: in the s1 read, out of a read 2 h later (sent > 30 days before it).
      rec('edge', s1 - HISTORY_DEEP_MS + H, { kind: 'delegation', closed: { at: NOW - H, by: 'delivered', evidence: 'x' } }),
      rec('reported-late', s1 - 5 * 24 * H, { kind: 'delegation', reported: { at: s1 + 3 * H, line: 'done' } }),
      rec('updated-late', s1 - 5 * 24 * H, { updatedAt: s1 + 30 * H }),
      rec('ages-out', s1 + H),
    ])
    expect(ids(await r.store.historySince(s1))).toContain('edge')
    for (const later of [s1 + 2 * H, s1 + 4 * H, s1 + 40 * H, NOW]) {
      const got = await r.store.historySince(later)
      expect(got).toEqual(await r.fresh(later))
    }
    expect(r.scans.n).toBe(1)
    // A wider horizon than the kept read is a real read.
    expect(await r.store.historySince(s1 - H)).toEqual(await r.fresh(s1 - H))
    expect(r.scans.n).toBe(2)
  })

  it('a write by another connection (another process) is seen: re-read once', async () => {
    const r = await rig([review, ...background])
    const since = NOW - 72 * H
    await r.store.historySince(since)
    const other = new Database(r.path + '.sqlite')
    saveInteraction(other, rec('outside', NOW, { kind: 'delegation' }))
    other.close()
    const got = await r.store.historySince(since)
    expect(ids(got)).toContain('outside')
    expect(r.scans.n).toBe(2)
  })

  it('a caller changing what it got changes nothing for the next caller', async () => {
    const r = await rig([review, ...background])
    const since = NOW - 72 * H
    const first = await r.store.historySince(since)
    first.reverse(); first.length = 3
    expect(await r.store.historySince(since)).toEqual(await r.fresh(since))
  })
})
