import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * The tick engine recomputes every domain's health on a 15s heartbeat. Health
 * is derived from tasks and signals, which mostly do NOT move between ticks —
 * so the interesting behaviour is what it does when nothing changed.
 *
 * It used to UPDATE every domain unconditionally and broadcast DOMAINS_UPDATED
 * every tick regardless: synchronous better-sqlite3 writes (plus a JSON
 * re-serialize of the health blob) storing bytes identical to what was already
 * there, and a renderer re-render of all 31 domains on a heartbeat carrying no
 * news. Both regress silently — the app stays correct while it churns — so the
 * quiet tick is pinned here, with a changed tick as the positive control that
 * proves these assertions can actually fail.
 */

interface DomainRow {
  id: string
  lastSignalAt: string | null
  pressure: number
  momentum: number
  healthStatus: string
}

let rows: DomainRow[] = []
const updates: string[] = []
const sent: string[] = []

/** Snapshots handed back one per row, in `rows` order — the engine computes per
 *  domain but doesn't pass the id into computeSnapshot, so a queue is the only
 *  honest way to line them up. */
let snapshotQueue: Array<{ total: number; momentum: number; status: string }> = []
let queueCursor = 0
let lastSnapshotArg: { lastSignalAt: string | null } | null = null

vi.mock('./database', () => ({
  domains: { id: 'id' },
  tasks: { domainId: 'domainId', status: 'status' },
  signals: { domainId: 'domainId', magnitude: 'magnitude', type: 'type', createdAt: 'createdAt' },
  getDb: () => ({
    select: () => ({
      from: () => ({
        all: () => rows,
        where: () => ({
          groupBy: () => ({ all: () => [] }),
          all: () => [],
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: (cond: { id: string }) => ({
          run: () => {
            updates.push(cond.id)
          },
        }),
      }),
    }),
  }),
}))

vi.mock('drizzle-orm', () => ({
  eq: (_col: unknown, id: string) => ({ id }),
  // `.as('count')` is chained onto sql`count(*)` in computeSnapshot; without it
  // the tick throws and the engine's own try/catch hides the failure.
  sql: Object.assign(() => ({ as: () => ({}) }), { raw: () => ({}) }),
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: (ch: string) => sent.push(ch) } }],
  },
}))

vi.mock('./pressure', () => ({
  computeSnapshot: (arg: { lastSignalAt: string | null }) => {
    lastSnapshotArg = arg
    const s = snapshotQueue[queueCursor++] ?? { total: 0, momentum: 0, status: 'ok' }
    return { pressure: { total: s.total, momentum: s.momentum }, status: s.status }
  },
}))

const { tickEngine } = await import('./tick-engine')
const tick = (): void => (tickEngine as unknown as { tick: () => void }).tick()

beforeEach(() => {
  rows = []
  updates.length = 0
  sent.length = 0
  snapshotQueue = []
  queueCursor = 0
  lastSnapshotArg = null
})

describe('tick engine', () => {
  it('a tick where nothing moved writes nothing and notifies nobody', () => {
    rows = [
      { id: 'd1', lastSignalAt: null, pressure: 5, momentum: 2, healthStatus: 'ok' },
      { id: 'd2', lastSignalAt: null, pressure: 9, momentum: 1, healthStatus: 'warn' },
    ]
    snapshotQueue = [
      { total: 5, momentum: 2, status: 'ok' },
      { total: 9, momentum: 1, status: 'warn' },
    ]
    tick()
    expect(updates).toEqual([])
    expect(sent).toEqual([])
  })

  it('POSITIVE CONTROL: a domain whose health moved is written and broadcast', () => {
    // Without this the quiet-tick test above would pass even if tick() never
    // ran at all — the engine swallows its own errors, so a broken mock would
    // look like success.
    rows = [
      { id: 'd1', lastSignalAt: null, pressure: 5, momentum: 2, healthStatus: 'ok' },
      { id: 'd2', lastSignalAt: null, pressure: 9, momentum: 1, healthStatus: 'warn' },
    ]
    snapshotQueue = [
      { total: 5, momentum: 2, status: 'ok' }, // unchanged
      { total: 40, momentum: 1, status: 'warn' }, // pressure moved
    ]
    tick()
    expect(updates).toEqual(['d2'])
    expect(sent).toEqual(['domains:updated'])
  })

  it('a status-only change still counts as news', () => {
    rows = [{ id: 'd1', lastSignalAt: '2026-01-01', pressure: 5, momentum: 2, healthStatus: 'ok' }]
    snapshotQueue = [{ total: 5, momentum: 2, status: 'stale' }]
    tick()
    expect(updates).toEqual(['d1'])
    expect(lastSnapshotArg?.lastSignalAt).toBe('2026-01-01')
  })
})
