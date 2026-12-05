// 291: the interaction history no longer refuses every new message once it holds 5000 records.
import { mkdtemp, readFile, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { INTERACTION_CAP, InteractionStore, archivableIndexes } from './agent-interactions'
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

async function seeded(items: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw291-')))
  const path = join(dir, 'agent-interactions.json')
  await writeFile(path, JSON.stringify({ version: 1, items }))
  return { path, store: new InteractionStore(path, () => NOW) }
}

const input = { kind: 'delegation', text: 'hello', source: { paneId: 'a' }, target: { paneId: 'b' } } as unknown as Parameters<InteractionStore['begin']>[0]

describe('291 interaction history cap', () => {
  it('keeps all settled records queryable instead of refusing at the former cap', async () => {
    const items = Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 30 - i * (20 / INTERACTION_CAP)))
    const { path, store } = await seeded(items)
    const created = await store.begin(input)
    expect(created.status).toBe('pending')
    expect(await store.stats()).toMatchObject({ live: INTERACTION_CAP + 1 })
    expect(await store.get('r0')).toMatchObject({ id: 'r0' })
    expect(await store.get(created.id)).toMatchObject({ text: 'hello' })
    expect(JSON.parse(await readFile(path + '.migrated', 'utf8')).items).toEqual(items)
  })

  it('never archives pending records or anything touched in the last 7 days', () => {
    const items = [record(0, 30, 'pending'), record(1, 3), record(2, 30), record(3, 20)]
    expect(archivableIndexes(items, NOW, 1)).toEqual([2, 3])
  })

  it('accepts a send even when every record is too recent to move', async () => {
    const items = Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 1))
    const { store } = await seeded(items)
    await expect(store.begin(input)).resolves.toMatchObject({ status: 'pending' })
    await expect(readFile(store.archivePath, 'utf8')).rejects.toThrow()
  })

  it('checks a reply link before archiving, so an invalid reply moves nothing', async () => {
    const items = Array.from({ length: INTERACTION_CAP }, (_, i) => record(i, 30))
    const { path, store } = await seeded(items)
    await expect(store.begin({ ...input, replyTo: 'missing' } as never)).rejects.toThrow('Reply must link')
    expect(JSON.parse(await readFile(path + '.migrated', 'utf8')).items.length).toBe(INTERACTION_CAP)
    await expect(readFile(store.archivePath, 'utf8')).rejects.toThrow()
  })
})
