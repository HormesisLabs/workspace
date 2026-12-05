/**
 * §14 POST /api/judge/open: puts the pending decisions in front of the human. Runs the REAL route block
 * from api-server.ts (transpiled, like judge-pick-route.test.ts) over the real judge-service and store,
 * with electron stubbed so the window's focus and IPC send are observable.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { parseOpenSize } from '../../shared/surfaces'

const dir = mkdtempSync(join(tmpdir(), 'hw-judge-open-'))
const repo = join(dir, 'repo'), userData = join(dir, 'userData')
mkdirSync(join(repo, 'tmp'), { recursive: true }); mkdirSync(userData, { recursive: true })
const png = join(repo, 'tmp', 'a.png'); writeFileSync(png, 'PNG')

const win = { isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), webContents: { send: vi.fn() } }
vi.mock('electron', () => ({ app: { getPath: () => userData }, BrowserWindow: { getAllWindows: () => [win] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveJudgeNotice: () => {} }))
vi.mock('./surface-service', () => ({ syncJudgeSurface: () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: () => { throw new Error('no pty in test') } } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => null, listActiveAgentPanes: () => [], getTabDomainId: () => 'hw', findPaneBySessionId: () => null, snapshot: () => ({ tabs: {} }) } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ judgePosted: async () => null, judgeDecided: async () => null }) }))
vi.mock('./agent-provenance', () => ({
  callerProvenance: async () => ({ paneId: 'pane-omar', sessionId: 's', tabId: 't', agentName: 'Omar A.', provider: 'claude', group: 'Design', projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: repo, git: null }),
  callerScope: () => ({ roots: [repo], home: join(dir, 'home'), userData }),
}))

type Handler = (req: unknown, res: unknown) => unknown
let handler: Handler
let service: typeof import('./judge-service')

beforeAll(async () => {
  service = await import('./judge-service')
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/judge/open'")
  const end = source.indexOf('\n  })\n', start) + '\n  })\n'.length
  expect(start).toBeGreaterThan(0)
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const app = { post: (_path: string, _auth: unknown, h: Handler) => { handler = h } }
  // eslint-disable-next-line no-new-func
  new Function('app', 'requireAuth', 'resolveCallerContext', 'openJudgeDeck', 'parseOpenSize', js)(app, () => {}, () => ({ paneId: 'pane-omar', tabId: 't', projectId: 'hw' }), service.openJudgeDeck, parseOpenSize)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function open(body: unknown): Promise<{ status: number; body: any }> {
  let status = 200, out: unknown
  const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
  await handler({ body, header: () => null } as unknown, res)
  return { status, body: out as any }
}
const post = (title: string) => service.postJudgeCard({ title, artifacts: [{ kind: 'image', path: png }], choices: { approve: true, reject: true } }, { paneId: 'pane-omar', tabId: 't', projectId: 'hw', cwd: repo })

describe('POST /api/judge/open', () => {
  it('nothing pending: answers pending 0 and does not raise the window', async () => {
    const r = await open({})
    expect(r.body).toEqual({ ok: true, pending: 0, opened: false })
    expect(win.webContents.send).not.toHaveBeenCalled()
  })
  it('three pending: brings the window forward and asks the renderer to open the deck', async () => {
    for (const t of ['Ghost selection', 'Card icons', 'Cockpit']) expect((await post(t)).ok).toBe(true)
    const r = await open({})
    expect(r.body).toEqual({ ok: true, pending: 3, opened: true })
    expect(win.show).toHaveBeenCalled(); expect(win.focus).toHaveBeenCalled()
    expect(win.webContents.send).toHaveBeenLastCalledWith('judge:open', { cardId: null, projectId: null })
  })
  it('cardId names where the deck starts; an unknown card is a 404; projectId "current" is the caller\'s project', async () => {
    const id = service.listJudge({ state: ['pending'] })[0].id
    expect((await open({ cardId: id })).status).toBe(200)
    expect(win.webContents.send).toHaveBeenLastCalledWith('judge:open', { cardId: id, projectId: null })
    expect(await open({ cardId: 'nope' })).toEqual({ status: 404, body: { error: 'no judge card nope' } })
    expect((await open({ projectId: 'current' })).body).toEqual({ ok: true, pending: 3, opened: true })
    expect(win.webContents.send).toHaveBeenLastCalledWith('judge:open', { cardId: null, projectId: 'hw' })
  })
})

describe("P-V5: POST /api/judge/open { size: 'large' }", () => {
  it('large travels to the renderer; default keeps the exact old payload; any other size is a 400 that opens nothing', async () => {
    const id = service.listJudge({ state: ['pending'] })[0].id
    expect((await open({ cardId: id, size: 'large' })).body).toMatchObject({ ok: true, opened: true })
    expect(win.webContents.send).toHaveBeenLastCalledWith('judge:open', { cardId: id, projectId: null, size: 'large' })
    await open({ cardId: id, size: 'default' })
    expect(win.webContents.send).toHaveBeenLastCalledWith('judge:open', { cardId: id, projectId: null })
    const calls = win.webContents.send.mock.calls.length
    expect(await open({ cardId: id, size: 'huge' })).toEqual({ status: 400, body: { error: "size must be 'default' or 'large'" } })
    expect(win.webContents.send.mock.calls.length).toBe(calls)
  })
})

describe('withdrawJudge (170: the API withdraw route and the startup sweep call this)', () => {
  it('a pending card expires now with the reason in its audit; a decided or unknown one is left alone', async () => {
    const r = await post('Retract me')
    expect(r.ok).toBe(true)
    const id = r.ok ? r.card.id : ''
    const done = service.withdrawJudge([id, 'nope'], 'shipped another way')
    expect(done.map((c) => c.id)).toEqual([id])
    const card = service.getJudge(id)!
    expect(card.state).toBe('expired'); expect(card.audit.some((a) => a.event === 'expired' && /^withdrawn: shipped another way/.test(a.detail ?? ''))).toBe(true)
    expect(service.withdrawJudge([id], 'again')).toEqual([])
  })
  it('ownership (review r2): the poster, its lead, or the human may withdraw; another agent may not', async () => {
    const r = await post('Someone else\'s gate')
    const card = r.ok ? r.card : null!
    const leadOf = (paneId: string) => (paneId === 'pane-omar' ? 'pane-lead' : null)
    expect(service.mayWithdrawJudge(card, { paneId: 'pane-omar', leadOf })).toEqual({ ok: true })
    expect(service.mayWithdrawJudge(card, { paneId: 'pane-lead', leadOf })).toEqual({ ok: true })
    expect(service.mayWithdrawJudge(card, { paneId: null, leadOf })).toEqual({ ok: true })
    expect(service.mayWithdrawJudge(card, { paneId: 'pane-other', leadOf })).toMatchObject({ ok: false, error: expect.stringMatching(/posted by Omar A\.; only that pane, its lead, or the human/) })
    const ws = { ...card, provenance: { ...card.provenance, paneId: null, agentName: 'Workspace · capacity' } }
    expect(service.mayWithdrawJudge(ws, { paneId: 'pane-other', leadOf })).toMatchObject({ ok: false, error: expect.stringMatching(/Workspace itself/) })
    expect(service.mayWithdrawJudge(ws, { paneId: null, leadOf })).toEqual({ ok: true })
    expect(service.getJudge(card.id)?.state).toBe('pending') // nothing above withdrew anything
  })
})
