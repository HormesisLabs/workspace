import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

/** 624 (release332, typing slow while agents message each other): the live-slot queue reads the open review targets on
 *  every ordering, and an ordering runs on every inbox read of a queued pane. The table changes only through the store's
 *  writes (607 guard, `interactions-writer.guard.test.ts`) or another connection's commit: with neither since the kept
 *  read, the query must not run again, and after either it runs once and answers as a fresh read. */
const NOW = 1_800_000_000_000
const lead = { paneId: 'lead', sessionId: 'pty-lead', title: 'Lead' }
const rev = (id: string, target: string, over: Partial<AgentInteraction> = {}): AgentInteraction =>
  ({ id, at: NOW, updatedAt: NOW, kind: 'review', status: 'delivered', text: `review ${id}`, truncated: false, source: lead, target: { paneId: `pane-${target}`, sessionId: `pty-${target}`, title: target }, ...over })
const REVIEW_SQL = /SELECT DISTINCT json_extract\(payload, '\$\.target'\)/

async function rig(rows: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw624-')))
  const path = join(dir, 'agent-interactions.json')
  const db = openInteractionDatabase(path + '.sqlite')
  db.transaction(() => { for (const r of rows) saveInteraction(db, r) })()
  const runs = { n: 0 }
  const prepare = db.prepare.bind(db)
  db.prepare = ((sql: string) => {
    const st = prepare(sql)
    if (REVIEW_SQL.test(sql)) {
      const all = st.all.bind(st)
      st.all = ((...a: unknown[]) => { runs.n++; return all(...(a as [])) }) as typeof st.all
    }
    return st
  }) as typeof db.prepare
  const store = new InteractionStore(path, () => NOW, () => db)
  await store.list({ limit: 1 }) // open + migrate, as the app has by the time the queue asks
  return { db, path, store, runs }
}
const targets = (rows: Array<{ sessionId: string }>) => rows.map(r => r.sessionId).sort()

describe('624: open review targets are read only after the interactions table changed', () => {
  it('a hundred orderings with no write read the table once and answer the same', async () => {
    const r = await rig([rev('a', 'ada'), rev('b', 'bo'), rev('c', 'cy', { closed: { at: NOW, by: 'lead' } as never }), rev('d', 'di', { status: 'failed' })])
    const first = r.store.openReviewTargetsSync()
    for (let i = 0; i < 100; i++) expect(targets(r.store.openReviewTargetsSync())).toEqual(targets(first))
    expect(targets(first)).toEqual(['pty-ada', 'pty-bo'])
    expect(r.runs.n).toBe(1)
  })

  it('a write on this connection (a new review, a closed one) is seen at the next read, once', async () => {
    const r = await rig([rev('a', 'ada')])
    expect(targets(r.store.openReviewTargetsSync())).toEqual(['pty-ada'])
    saveInteraction(r.db, rev('e', 'eve'))
    expect(targets(r.store.openReviewTargetsSync())).toEqual(['pty-ada', 'pty-eve'])
    saveInteraction(r.db, rev('a', 'ada', { closed: { at: NOW + 1, by: 'lead' } as never }))
    expect(targets(r.store.openReviewTargetsSync())).toEqual(['pty-eve'])
    r.store.openReviewTargetsSync()
    expect(r.runs.n).toBe(3)
  })

  it('a commit by another connection (data_version) is seen too', async () => {
    const r = await rig([rev('a', 'ada')])
    expect(targets(r.store.openReviewTargetsSync())).toEqual(['pty-ada'])
    const other = openInteractionDatabase(r.path + '.sqlite')
    try { saveInteraction(other, rev('f', 'fay')) } finally { other.close() }
    expect(targets(r.store.openReviewTargetsSync())).toEqual(['pty-ada', 'pty-fay'])
    expect(r.runs.n).toBe(2)
  })

  it('before the store opened its database it answers empty, as before', () => {
    expect(new InteractionStore('/nonexistent/agent-interactions.json').openReviewTargetsSync()).toEqual([])
  })
})
