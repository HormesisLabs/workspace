// Reviewer r2 probes, with file-layout/Health assertions adapted to SQLite; safety assertions preserved.
// 291: the interaction history no longer refuses every new message once it holds 5000 records.
import { mkdtemp, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { INTERACTION_CAP, InteractionStore } from './agent-interactions'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

const DAY = 24 * 60 * 60_000
const NOW = Date.UTC(2026, 9, 2)

function record(i: number, ageDays: number, status: AgentInteraction['status'] = 'delivered'): AgentInteraction {
  const at = NOW - ageDays * DAY
  return {
    id: `r${i}`, at, updatedAt: at, status, text: `m${i}`, truncated: false,
    source: { paneId: 'a' }, target: { paneId: 'b' },
  } as unknown as AgentInteraction
}

async function seeded(items: AgentInteraction[], current = false) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw291-')))
  const path = join(dir, 'agent-interactions.json')
  if (current) {
    const db = openInteractionDatabase(path + '.sqlite')
    db.transaction(() => { for (const item of items) saveInteraction(db, item) })()
    db.close()
  } else await writeFile(path, JSON.stringify({ version: 1, items }))
  return { path, store: new InteractionStore(path, () => NOW) }
}

const input = { kind: 'delegation', text: 'hello', source: { paneId: 'a' }, target: { paneId: 'b' } } as unknown as Parameters<InteractionStore['begin']>[0]

describe('499 independent safety probes', () => {
  it('retains the first archived record after recovering a torn tail', async () => {
    const { path, store } = await seeded(Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 30)))
    await writeFile(store.archivePath, '{"torn')
    await store.begin(input)
    const restarted = new InteractionStore(path, () => NOW)
    expect(await restarted.get('r0')).toBeDefined()
  })
  it('accepts a valid reply queued behind a capacity archive', async () => {
    const { store } = await seeded(Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 30)))
    await store.list()
    const first = store.begin(input)
    const reply = store.begin({ ...input, replyTo: 'r0', source: { paneId: 'b' }, target: { paneId: 'a' } } as never)
    const results = await Promise.allSettled([first, reply])
    expect(results[1].status).toBe('fulfilled')
  })
  it('keeps still-pending records live regardless of age', async () => {
    const { store } = await seeded(Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 5, 'pending')))
    await store.begin(input)
    // The live pending set is now an indexed SQL count, not a JSON file.
    expect((await store.stats()).pending).toBe(INTERACTION_CAP + 1)
  })
})

it('startup sweep terminalizes archived pending orphans too', async () => {
  const { store } = await seeded([])
  await writeFile(store.archivePath, JSON.stringify(record(0, 3, 'pending')) + '\n')
  await store.expireOrphans(NOW - 60_000)
  expect((await store.get('r0'))?.status).toBe('failed')
})

it('recovery preserves a newer live outcome after an archive succeeded but rename failed', async () => {
  const { path, store } = await seeded(Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 30)))
  await store.list()
  // Persist exactly the intermediate state: archive append succeeded; live rewrite did not.
  const archived = Array.from({ length: 1000 }, (_, i) => record(i, 30))
  await writeFile(store.archivePath, archived.map(r => JSON.stringify(r)).join('\n') + '\n')
  await store.finish('r0', 'failed', 'actual final outcome')
  expect((await store.get('r0'))?.status).toBe('failed')
  expect((await new InteractionStore(path, () => NOW).get('r0'))?.status).toBe('failed')
})

it('restart failures remain in the source read by Health when older than the live tail', async () => {
  const rows = [record(0, 3, 'pending'), ...Array.from({ length: 200 }, (_, i) => record(i + 1, 2))]
  const { store } = await seeded(rows, true)
  const expired = await store.expireOrphans(NOW - 60_000)
  expect(expired).toHaveLength(1)
  // SQL-backed Health reads durable notice obligations, independent of the history tail.
  const healthSource = (await store.notices()).map(n => n.item)
  expect((await store.stats()).unresolvedNotices).toBe(1)
  expect(healthSource.some(i => i.error?.startsWith('expired: Workspace restarted'))).toBe(true)
})

it('reconciles an entire valid crash archive batch larger than the tail window', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...record(i, 30), text: 'x'.repeat(12000) }))
  const { path, store } = await seeded(rows)
  await writeFile(store.archivePath, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  const restarted = new InteractionStore(path, () => NOW)
  await restarted.begin(input)
  // All original ids appear once in SQL; the additional message is the only new row.
  expect((await restarted.stats()).live).toBe(rows.length + 1)
})

it.runIf(process.env.HW_INTERACTION_PERF === '1')('continues accepting messages when the fail-open pending store grows well beyond the soft cap', async () => {
  const { store } = await seeded(Array.from({ length: 130000 }, (_, i) => record(i, 3, 'pending')))
  await expect(store.begin(input)).resolves.toMatchObject({ status: 'pending' })
}, 30000)
