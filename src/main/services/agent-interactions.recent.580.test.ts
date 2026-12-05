/** 580 (founder, 5 Nov: "no, no such arbitrary limit"): Home read the newest 200 receipts, so a burst pushed a wire off the
 *  map by count (measured on his ledger: that view reached back under 60 min 6.8 % of the time, 22 min at worst). `recent`
 *  keeps those 200 for the surfaces that list them, and adds every receipt inside the time window, however many. */
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

const NOW = 1_800_000_000_000
const MIN = 60_000
const base = { kind: 'message' as const, text: 'm', truncated: false, status: 'delivered' as const, source: { paneId: 'a', sessionId: 'pa', title: 'A' }, target: { paneId: 'b', sessionId: 'pb', title: 'B' } }
const rec = (id: string, at: number): AgentInteraction => ({ ...base, id, at, updatedAt: at })

async function store(rows: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw580-recent-')))
  const path = join(dir, 'agent-interactions.json')
  const db = openInteractionDatabase(path + '.sqlite')
  db.transaction(() => { for (const r of rows) saveInteraction(db, r) })()
  db.close()
  return new InteractionStore(path, () => NOW)
}

describe('580 · recent: Home reads by time, with the newest 200 as a floor', () => {
  it('a burst: every receipt inside the window comes back, more than 200, oldest first, none older', async () => {
    const since = NOW - 60 * MIN
    const s = await store([rec('old', since - MIN), ...Array.from({ length: 500 }, (_, n) => rec(`m${n}`, since + n * 1000))])
    const got = await s.recent(since)
    expect(got).toHaveLength(500)
    expect(got[0].id).toBe('m0')
    expect(got.at(-1)?.id).toBe('m499')
  })

  it('a quiet hour: the newest 200 stay, so the Work rail and the message list lose nothing', async () => {
    const since = NOW - 60 * MIN
    const s = await store([...Array.from({ length: 250 }, (_, n) => rec(`o${n}`, since - (250 - n) * MIN)), rec('fresh', NOW - MIN)])
    const got = await s.recent(since)
    expect(got).toHaveLength(200)
    expect(got.at(-1)?.id).toBe('fresh')
  })

  it('an empty ledger is an empty list', async () => {
    expect(await (await store([])).recent(NOW - 60 * MIN)).toEqual([])
  })
})
