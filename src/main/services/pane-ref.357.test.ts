/**
 * 357 (PM, 3 Dec): a lead closed its four conversation-less panes with 8-character pane ids:
 * `workspace.layout.closePane` answered ok and closed nothing; `workspace.agents.archive` answered "pane is gone or holds
 * no terminal". Both routes now take a full id or a unique prefix, and refuse an unknown or ambiguous one by name.
 * The routes are run from api-server.ts's own source (the 630 slice harness).
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
vi.mock('electron', () => ({ app: { getPath: () => { throw new Error('no electron here') } } }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn() {}, info() {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {} }))
import { MIN_PREFIX, resolveIdPrefix, resolvePaneIds, resolveTabPane } from './pane-ref'

const leaf = (id: string) => ({ kind: 'leaf' as const, id, sessionId: `pty-${id}` })
const split = (a: string, b: string) => ({ kind: 'branch' as const, id: `b-${a}`, direction: 'horizontal' as const, ratio: 0.5, a: leaf(a), b: leaf(b) })
const TABS = [
  { id: 'tab-11111111-aaaa', tree: split('b3df9c2b-1111-4000-8000-000000000001', 'b3df9c2b-2222-4000-8000-000000000002') },
  { id: 'tab-22222222-bbbb', tree: leaf('0fc4e594-3333-4000-8000-000000000003') },
] as never

describe('357: an id is a full id or a unique prefix', () => {
  it('exact, unique prefix (any case), ambiguous, unknown, too short', () => {
    const ids = ['0fc4e594-3333', 'b3df9c2b-1111', 'b3df9c2b-2222']
    expect(resolveIdPrefix('0fc4e594-3333', ids, 'pane')).toEqual({ ok: true, id: '0fc4e594-3333' })
    expect(resolveIdPrefix('0FC4E594', ids, 'pane')).toEqual({ ok: true, id: '0fc4e594-3333' })
    expect(resolveIdPrefix('b3df9c2b', ids, 'pane')).toMatchObject({ ok: false, status: 409, code: 'ambiguous-id', error: expect.stringContaining('"b3df9c2b" starts 2 pane ids (b3df9c2b-1111, b3df9c2b-2222)') })
    expect(resolveIdPrefix('dff52eab', ids, 'pane')).toMatchObject({ ok: false, status: 404, code: 'unknown-id' })
    expect(resolveIdPrefix('0fc'.padEnd(MIN_PREFIX - 1, '4'), ids, 'pane')).toMatchObject({ ok: false, status: 404, error: expect.stringContaining('at least 4 characters') })
  })
  it('closePane: the pane must be in the tab, and the refusal names the tab it is in', () => {
    expect(resolveTabPane('tab-2222', '0fc4e594', TABS)).toEqual({ ok: true, tabId: 'tab-22222222-bbbb', paneId: '0fc4e594-3333-4000-8000-000000000003' })
    expect(resolveTabPane('tab-1111', '0fc4e594', TABS)).toMatchObject({ ok: false, status: 404, error: 'pane 0fc4e594-3333-4000-8000-000000000003 is in tab tab-22222222-bbbb, not in tab tab-11111111-aaaa: nothing was closed' })
    expect(resolveTabPane('tab-', '0fc4e594', TABS)).toMatchObject({ ok: false, status: 409, code: 'ambiguous-id' })
  })
  it('archive: every id resolves, or the call is refused naming each miss', () => {
    expect(resolvePaneIds(['0fc4e594', 'b3df9c2b-1111'], TABS)).toEqual({ ok: true, paneIds: ['0fc4e594-3333-4000-8000-000000000003', 'b3df9c2b-1111-4000-8000-000000000001'] })
    expect(resolvePaneIds(['0fc4e594', 'b3df9c2b', 'dff52eab'], TABS)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/starts 2 pane ids.*; no pane has the id "dff52eab".*Nothing was archived\.$/) })
  })
})

function route(method: 'delete' | 'post', path: string, until: string, deps: Record<string, unknown>) {
  const source = readFileSync('src/main/services/api-server.ts', 'utf8')
  const start = source.indexOf(`  app.${method}('${path}'`)
  const end = source.indexOf(until, start + 1)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handler: any
  const app = { [method]: (_p: string, _auth: unknown, cb: unknown) => { handler = cb } }
  const all = { app, requireAuth: () => {}, ...deps }
  new Function(...Object.keys(all), script)(...Object.values(all))
  return async (req: unknown) => {
    const res: { status: ReturnType<typeof vi.fn<(code: number) => unknown>>; json: ReturnType<typeof vi.fn<(body: unknown) => void>> } = {
      status: vi.fn((_code: number) => res), json: vi.fn((_body: unknown) => {}),
    }
    await handler(req, res)
    return { status: res.status.mock.calls.at(-1)?.[0] ?? 200, body: res.json.mock.calls.at(-1)?.[0] }
  }
}

describe('357: DELETE /api/panes/:tabId/:paneId never answers ok for a pane it did not close', () => {
  const closePane = vi.fn(() => ({}))
  const call = route('delete', '/api/panes/:tabId/:paneId', "  app.post('/api/panes/:tabId/:paneId/size'", {
    tabStore: { list: () => TABS, closePane }, resolveTabPane,
  })
  it('a lead\'s short ids close the pane they name', async () => {
    closePane.mockClear()
    const r = await call({ params: { tabId: 'tab-2222', paneId: '0fc4e594' } })
    expect(r).toEqual({ status: 200, body: { ok: true, tabId: 'tab-22222222-bbbb', paneId: '0fc4e594-3333-4000-8000-000000000003', tabRemoved: false } })
    expect(closePane).toHaveBeenCalledWith('tab-22222222-bbbb', '0fc4e594-3333-4000-8000-000000000003')
  })
  it('an unknown or ambiguous id is refused and nothing is closed', async () => {
    closePane.mockClear()
    expect(await call({ params: { tabId: 'tab-2222', paneId: 'dff52eab' } })).toMatchObject({ status: 404, body: { code: 'unknown-id' } })
    expect(await call({ params: { tabId: 'tab-1111', paneId: 'b3df9c2b' } })).toMatchObject({ status: 409, body: { code: 'ambiguous-id' } })
    expect(await call({ params: { tabId: 'no-such-tab', paneId: '0fc4e594' } })).toMatchObject({ status: 404, body: { error: expect.stringContaining('no tab has the id "no-such-tab"') } })
    expect(closePane).not.toHaveBeenCalled()
  })
})

describe('357: POST /api/agents/archive resolves short pane ids, refuses unknown ones', () => {
  const evaluate = vi.fn(async (ids: string[]) => ids.map((paneId) => ({ paneId })))
  const archive = vi.fn(async (ids: string[]) => ids.map((paneId) => ({ paneId, outcome: 'archived' })))
  const call = route('post', '/api/agents/archive', "  app.post('/api/agents/unarchive'", {
    callerSession: () => 'caller', archiveOverride: () => ({ ok: true, waive: undefined }),
    evaluateArchivePanes: evaluate, archivePanesNow: archive, previewArchive: vi.fn(), runArchivePlan: vi.fn(),
    resolvePaneIds, tabStore: { list: () => TABS },
  })
  it('a unique prefix archives the pane it names, in a dry run and for real', async () => {
    expect((await call({ body: { paneIds: ['0fc4e594'] } })).body).toEqual({ dryRun: true, panes: [{ paneId: '0fc4e594-3333-4000-8000-000000000003' }] })
    expect((await call({ body: { paneIds: ['0fc4e594'], dryRun: false } })).body).toMatchObject({ ok: true, results: [{ paneId: '0fc4e594-3333-4000-8000-000000000003', outcome: 'archived' }] })
  })
  it('an unknown or ambiguous id refuses the call; nothing is evaluated or archived', async () => {
    evaluate.mockClear(); archive.mockClear()
    expect(await call({ body: { paneIds: ['dff52eab'], dryRun: false } })).toMatchObject({ status: 404, body: { code: 'unknown-id', error: expect.stringContaining('Nothing was archived') } })
    expect(await call({ body: { paneIds: ['0fc4e594', 'b3df9c2b'], dryRun: false } })).toMatchObject({ status: 409, body: { code: 'ambiguous-id' } })
    expect(await call({ body: { paneIds: ['dff52eab'] } })).toMatchObject({ status: 404 })
    expect(evaluate).not.toHaveBeenCalled()
    expect(archive).not.toHaveBeenCalled()
  })
})
