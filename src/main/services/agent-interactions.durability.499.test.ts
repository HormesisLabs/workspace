import { mkdtemp, readFile, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawnSync } from 'child_process'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import { hermeticEnv } from '../../shared/hermetic-env'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { interactionSchema } from './interaction-database'

const input = { kind: 'message' as const, text: 'keep me', source: { paneId: 'a', sessionId: 'a', title: 'A' }, target: { paneId: 'b', sessionId: 'b', title: 'B' } }
async function fixture() {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-durable-')))
  const path = join(dir, 'history.json')
  return { dir, path, store: new InteractionStore(path) }
}
it('rolls back both the failure and notice when a transaction cannot commit', async () => {
  const { path, store } = await fixture()
  const item = await store.begin(input)
  const db = new Database(path + '.sqlite')
  db.exec("CREATE TRIGGER fail_notice BEFORE INSERT ON interaction_notices BEGIN SELECT RAISE(ABORT, 'injected disk failure'); END")
  await expect(store.finish(item.id, 'failed', 'quit')).rejects.toThrow('injected disk failure')
  expect(await store.get(item.id)).toMatchObject({ status: 'pending' })
  expect(await store.notices()).toEqual([])
  db.exec('DROP TRIGGER fail_notice')
  await store.finish(item.id, 'failed', 'quit')
  expect(await new InteractionStore(path).notices()).toHaveLength(1)
  db.close()
})
it('recovers a process killed inside an uncommitted SQLite transaction', async () => {
  const { path, store } = await fixture()
  const item = await store.begin(input)
  await store.dispose()
  const child = spawnSync(process.execPath, ['-e', `const D=require('better-sqlite3'); const d=new D(process.argv[1]); d.exec('BEGIN IMMEDIATE'); d.prepare('UPDATE interactions SET status=? WHERE id=?').run('failed',process.argv[2]); process.exit(91)`, path + '.sqlite', item.id], { env: hermeticEnv(process.env, { ELECTRON_RUN_AS_NODE: '1' }), encoding: 'utf8' })
  expect(child.status, child.stderr).toBe(91)
  const restart = new InteractionStore(path)
  expect(await restart.get(item.id)).toMatchObject({ status: 'pending', text: 'keep me' })
  await restart.expireOrphans(Date.now() + 1)
  expect(await restart.notices()).toHaveLength(1)
})
it('replays an interrupted migration idempotently and retains every original byte', async () => {
  const { path, store } = await fixture()
  const rows = Array.from({ length: 250 }, (_, i) => ({ ...input, id: `r${i}`, status: 'delivered', at: i, updatedAt: i, truncated: false }))
  const bytes = JSON.stringify({ version: 1, items: rows })
  await writeFile(path, bytes)
  const db = new Database(path + '.sqlite'); interactionSchema(db)
  db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON interactions WHEN NEW.id='r150' BEGIN SELECT RAISE(ABORT, 'injected migration crash'); END")
  await expect(store.list()).rejects.toThrow('injected migration crash')
  expect(await readFile(path, 'utf8')).toBe(bytes)
  expect(db.prepare('SELECT count(*) n FROM interactions').get()).toEqual({ n: 100 })
  db.exec('DROP TRIGGER fail_import')
  const restarted = new InteractionStore(path)
  expect(await restarted.stats()).toMatchObject({ live: 250 })
  expect(await readFile(path + '.migrated', 'utf8')).toBe(bytes)
  expect(await restarted.get('r150')).toMatchObject({ id: 'r150' })
  db.close()
})
it('roundtrips optional metadata and full message text, including archived reply validation', async () => {
  const { path, store } = await fixture()
  await writeFile(store.archivePath, JSON.stringify({ ...input, id: 'original', at: 1, updatedAt: 1, status: 'delivered', truncated: false }) + '\n')
  const reply = await store.begin({ ...input, text: 'x'.repeat(24000), source: input.target, target: input.source, kind: 'reply', replyTo: 'original', ...{ automaticReply: true } })
  expect(await new InteractionStore(path).get(reply.id)).toMatchObject({ automaticReply: true as const, text: 'x'.repeat(24000), truncated: false })
})
it('atomically reuses one automatic reply per original across concurrent retries and restart', async () => {
  const { path, store } = await fixture()
  const original = await store.begin(input)
  await store.finish(original.id, 'delivered')
  const reply = { ...input, source: input.target, target: input.source, kind: 'reply' as const, replyTo: original.id, automaticReply: true as const }
  const [a, b] = await Promise.all([store.begin(reply), store.begin(reply)])
  expect(b.id).toBe(a.id)
  const restart = new InteractionStore(path)
  expect((await restart.begin(reply)).id).toBe(a.id)
  expect((await restart.stats()).live).toBe(2)
})
