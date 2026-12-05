import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
vi.mock('electron', () => ({ app: { getPath: () => { throw new Error('use test root') } } }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn() {}, info() {} }) }))
vi.mock('./lead-ownership', () => ({ isLeadPane: () => false }))
vi.mock('./tab-store', () => ({ tabStore: {} }))
import { preserveArchiveInbox } from './pane-archive-log'
import { archiveOverride } from './archive-override'
import { resolvePaneIds } from './pane-ref'
const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
describe('630 archive history', () => {
  it('keeps full messages, ids and order in durable history across later archives', () => {
    const root = mkdtempSync(join(tmpdir(), 'hw-630-history-')); roots.push(root)
    const messages = [{ id: '1', text: 'long '.repeat(1000) }, { id: '2', text: 'cancel' }]
    const path = preserveArchiveInbox('pane', messages, root)
    preserveArchiveInbox('other', [{ text: 'later' }], root)
    const history = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(history[0]).toMatchObject({ paneId: 'pane', messages })
    expect(history[1].paneId).toBe('other')
  })
  it('propagates a failed history write so archive cannot release the pane', () => {
    const root = mkdtempSync(join(tmpdir(), 'hw-630-history-')); roots.push(root)
    writeFileSync(join(root, 'pane-archive'), 'not a directory')
    expect(() => preserveArchiveInbox('pane', [{ text: 'keep' }], root)).toThrow()
  })
  it('requires a lead and named panes, rejects policy plans and combined overrides', () => {
    const body = { paneIds: ['p'], keepUndelivered: true }
    expect(archiveOverride(body, 'caller', () => false)).toMatchObject({ ok: false, status: 403 })
    for (const bad of [{ keepUndelivered: true }, { ...body, planId: 'plan' }, { ...body, overrideKeep: 'unstaged-work' }, { ...body, keepUndelivered: 'true' }]) {
      expect(archiveOverride(bad, 'lead', () => true)).toMatchObject({ ok: false, status: 400 })
    }
    const result = archiveOverride(body, 'lead', () => true)
    expect(result).toMatchObject({ ok: true, keepUndelivered: true })
    if (!result.ok) throw Error('expected override')
    expect(result.waive?.({ code: 'pending-messages', detail: 'waiting' }, { idleMs: 0 })).toBe(true)
    expect(result.waive?.({ code: 'keep-alive', detail: 'busy' }, { idleMs: 0 })).toBe(false)
  })
})

it('630: the API keeps dry-run and mutation flags consistent and rejects a non-lead', async () => {
  const source = readFileSync('src/main/services/api-server.ts', 'utf8')
  const start = source.indexOf("  app.post('/api/agents/archive'")
  const end = source.indexOf("  app.post('/api/agents/unarchive'", start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let route: any
  let lead = true
  const evaluate = vi.fn(async (..._args: unknown[]) => [])
  const archive = vi.fn(async (..._args: unknown[]) => [])
  const deps = {
    app: { post: (_path: string, _auth: unknown, callback: unknown) => { route = callback } },
    requireAuth: () => {}, callerSession: () => 'caller',
    archiveOverride: (body: any, caller: string) => archiveOverride(body, caller, () => lead),
    evaluateArchivePanes: evaluate, archivePanesNow: archive,
    previewArchive: vi.fn(), runArchivePlan: vi.fn(),
    // 357: the route resolves pane ids against the tabs first.
    resolvePaneIds, tabStore: { list: () => [{ id: 't', tree: { kind: 'leaf', id: 'p', sessionId: 's' } }] },
  }
  new Function(...Object.keys(deps), script)(...Object.values(deps))
  const res = { status: vi.fn(function () { return res }), json: vi.fn() }
  await route({ body: { paneIds: ['p'], keepUndelivered: true } }, res)
  expect(evaluate).toHaveBeenCalledWith(['p'], 'agent', 'caller', undefined, expect.any(Function))
  expect(archive).not.toHaveBeenCalled()
  await route({ body: { paneIds: ['p'], keepUndelivered: true, dryRun: false } }, res)
  expect(archive).toHaveBeenCalledWith(['p'], 'agent', 'caller', undefined, expect.any(Function), true)
  lead = false
  await route({ body: { paneIds: ['p'], keepUndelivered: true, dryRun: false } }, res)
  expect(res.status).toHaveBeenLastCalledWith(403)
  expect(archive).toHaveBeenCalledTimes(1)
})
