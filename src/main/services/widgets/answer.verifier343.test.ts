import { afterAll, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fixture = vi.hoisted(() => ({ dir: '', root: '', cards: 0, answer: null as null | ((c: unknown) => void) }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.dir } }))
vi.mock('drizzle-orm', () => ({ isNotNull: (x: unknown) => x }))
vi.mock('../database', () => ({ domains: { id: 'id', projectPath: 'path' }, getDb: () => {
  const q = { select: () => q, from: () => q, where: () => q, all: () => [{ id: 'project', p: fixture.root }] }; return q
} }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({}) }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('./runner', async (importOriginal) => ({ ...await importOriginal<typeof import('./runner')>(), runSource: vi.fn(() => { throw new Error('Unapproved script must not run') }) }))
vi.mock('../surface-service', () => ({ publish: async () => ({ ok: true, surface: { id: 'surface' } }), update: async () => ({ ok: true }) }))
vi.mock('../judge-service', () => ({
  postJudgeCard: async () => ({ ok: true, card: { id: `card-${++fixture.cards}` } }),
  awaitJudge: () => new Promise(resolve => { fixture.answer = resolve }),
}))
import { widgetsService } from './host'
afterAll(() => { if (fixture.dir) rmSync(fixture.dir, { recursive: true, force: true }) })

it('a widget text-only decision does not ask the same question again on the next tick', async () => {
  fixture.dir = mkdtempSync(join(tmpdir(), 'hw-343-verifier-widget-'))
  fixture.root = join(fixture.dir, 'project')
  const folder = join(fixture.root, '.hormesis', 'widgets')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'sample.json'), JSON.stringify({ name: 'sample', script: 'sample.mjs', intervalSec: 60, env: [], output: 'metric' }))
  writeFileSync(join(folder, 'sample.mjs'), 'console.log(JSON.stringify({value:1}))')
  const svc = widgetsService()
  expect(await svc.create({ title: 'Sample', source: 'sample' }, { paneId: 'asking-agent', projectId: 'project' })).toMatchObject({ ok: true })
  await svc.tick()
  expect(fixture.cards).toBe(1)
  fixture.answer!({ state: 'answered', decision: { choice: 'answer', comment: 'Replace this source before asking again.' } })
  await new Promise(resolve => setTimeout(resolve, 0))
  await svc.tick()
  expect(fixture.cards).toBe(1)
})
