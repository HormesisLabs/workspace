import { mkdtemp, readFile, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

const NOW = 1_800_000_000_000
const input = { kind: 'message' as const, text: 'message', source: { paneId: 'a', sessionId: 'old-a', title: 'A' }, target: { paneId: 'b', sessionId: 'old-b', title: 'B' } }
const row = (id: number, status: AgentInteraction['status'] = 'pending'): AgentInteraction => ({ ...input, id: `r${id}`, at: NOW - 86400000, updatedAt: NOW - 86400000, status, truncated: false })
async function seed(rows: AgentInteraction[], archive = '', current = false) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-sqlite-')))
  const path = join(dir, 'agent-interactions.json')
  if (current) {
    const db = openInteractionDatabase(path + '.sqlite')
    db.transaction(() => {
      for (const line of archive.split('\n').filter(Boolean)) saveInteraction(db, JSON.parse(line), true)
      for (const item of rows) saveInteraction(db, item)
    })()
    db.close()
  } else {
    await writeFile(path, JSON.stringify({ version: 1, items: rows }))
    await writeFile(path.replace('.json', '-archive.jsonl'), archive)
  }
  return { path, store: new InteractionStore(path, () => NOW) }
}

describe('499 SQLite review regressions', () => {
  it('accepts 5000 young settled records and keeps the original bytes', async () => {
    const { path, store } = await seed(Array.from({ length: 5000 }, (_, i) => row(i, 'delivered')))
    const bytes = await readFile(path)
    await expect(store.begin(input)).resolves.toMatchObject({ status: 'pending' })
    expect(await store.get('r0')).toMatchObject({ status: 'delivered' })
    expect(await store.stats()).toMatchObject({ live: 5001 })
    expect(await readFile(path + '.migrated')).toEqual(bytes)
  })
  it('imports a torn tail, then survives new writes and restart', async () => {
    const { path, store } = await seed([], JSON.stringify(row(0, 'delivered')) + '\n{"torn')
    await store.begin(input)
    await store.finish('r0', 'failed', 'later outcome')
    expect(await new InteractionStore(path).get('r0')).toMatchObject({ status: 'failed' })
  })
  it('serializes reply lookup behind another begin', async () => {
    const { store } = await seed([], JSON.stringify(row(0, 'delivered')) + '\n')
    const first = store.begin(input)
    const reply = store.begin({ ...input, kind: 'reply', replyTo: 'r0', source: input.target, target: input.source })
    await first
    await expect(reply).resolves.toMatchObject({ replyTo: 'r0' })
  })
  it('keeps parked pending reachable until explicit restart expiry with durable notices', async () => {
    const { path, store } = await seed(Array.from({ length: 5000 }, (_, i) => row(i)), '', true)
    await store.begin(input)
    expect(await store.stats()).toMatchObject({ pending: 5001 })
    expect(await store.get('r0')).toMatchObject({ status: 'pending' })
    await store.expireOrphans(NOW - 1)
    const restart = new InteractionStore(path)
    expect(await restart.get('r0')).toMatchObject({ status: 'failed' })
    expect(await restart.stats()).toMatchObject({ pending: 1, unresolvedNotices: 5000 })
    expect(await restart.notices({ limit: 100 })).toHaveLength(100)
  })
  it('newer live wins over archive and migration reruns never overwrite a later outcome', async () => {
    const live = { ...row(0, 'failed'), updatedAt: NOW - 100, error: 'newer live' }
    const { path, store } = await seed([live], JSON.stringify(row(0, 'delivered')) + '\n')
    expect(await store.get('r0')).toMatchObject({ error: 'newer live' })
    await store.finish('r0', 'delivered')
    // Simulate source files still present after the migration committed but before rename.
    await writeFile(path, JSON.stringify({ version: 1, items: [live] }))
    expect(await new InteractionStore(path).get('r0')).toMatchObject({ status: 'delivered' })
  })
  it('keeps the latest historical failure text without generating a new sender notice', async () => {
    const old = { ...row(0, 'failed'), error: 'old failure', text: 'old text' }
    const latest = { ...old, updatedAt: NOW - 1, error: 'latest failure', text: 'latest full text' }
    const { store } = await seed([latest], JSON.stringify(old) + '\n')
    expect(await store.get('r0')).toMatchObject(latest)
    expect(await store.notices()).toEqual([])
  })
  it('reconciles the whole 12 MB crash batch without duplicate ids', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ ...row(i, 'delivered'), text: 'x'.repeat(12000) }))
    const { store } = await seed(rows, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    await store.begin(input)
    expect(await store.stats()).toMatchObject({ live: 1001 })
    expect(await store.get('r0')).toBeDefined()
    expect(await store.get('r999')).toBeDefined()
  })
  it('Health counts current-build failures beyond the history tail beyond the latest 200; normal quit also persists notices', async () => {
    const { path, store } = await seed([row(0), ...Array.from({ length: 201 }, (_, i) => row(i + 1, 'delivered'))], '', true)
    await store.expireOrphans(NOW - 1)
    const sent = await store.begin(input)
    await store.finish(sent.id, 'failed', 'the app quit before this message could be delivered; resend it')
    const restart = new InteractionStore(path)
    expect(await restart.stats()).toMatchObject({ unresolvedNotices: 2, failed: 2 })
    expect(await restart.notices()).toHaveLength(2)
  })
  it('does not overwrite a finish queued ahead of the startup sweep', async () => {
    const { store } = await seed([], JSON.stringify(row(0)) + '\n')
    const done = store.finish('r0', 'delivered')
    const sweep = store.expireOrphans(NOW - 1)
    await done; await sweep
    expect(await store.get('r0')).toMatchObject({ status: 'delivered' })
    expect(await store.notices()).toEqual([])
  })
  it('pages full history and task queries including migrated archives', async () => {
    const { store } = await seed(Array.from({ length: 250 }, (_, i) => row(i, 'delivered')))
    const page = await store.list({ limit: 100 })
    const next = await store.list({ limit: 100, before: page[0].id })
    expect(page).toHaveLength(100); expect(next).toHaveLength(100)
    expect(new Set([...page, ...next].map(r => r.id)).size).toBe(200)
  })
})
