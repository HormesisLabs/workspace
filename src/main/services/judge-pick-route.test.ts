/**
 * judge-pick (founder A/B render): POST /api/judge/request with the documented
 * pick forms reaches the store as a pick card, and the decision comes back as
 * pick "A". Runs the REAL route block from api-server.ts (transpiled, like
 * agents-routes.test.ts) over the real judge-service and judge-store, with
 * electron, provenance and the UI side effects stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'

const dir = mkdtempSync(join(tmpdir(), 'hw-judge-pick-'))
const repo = join(dir, 'repo'), userData = join(dir, 'userData')
mkdirSync(join(repo, 'tmp'), { recursive: true }); mkdirSync(userData, { recursive: true })
const png = join(repo, 'tmp', 'a.png'); writeFileSync(png, 'PNG')

vi.mock('electron', () => ({ app: { getPath: () => userData }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveJudgeNotice: () => {} }))
vi.mock('./surface-service', () => ({ syncJudgeSurface: () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: () => { throw new Error('no pty in test') } } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => null, listActiveAgentPanes: () => [], getTabDomainId: () => 'hw', findPaneBySessionId: () => null, snapshot: () => ({ tabs: {} }) } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ judgePosted: async () => null, judgeDecided: async () => null }) }))
vi.mock('./agent-provenance', () => ({
  callerProvenance: async () => ({ paneId: 'pane-ben', sessionId: 's', tabId: 't', agentName: 'Ben G.', provider: 'claude', group: 'Design', projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: repo, git: null }),
  callerScope: () => ({ roots: [repo], home: join(dir, 'home'), userData }),
}))

type Handler = (req: unknown, res: unknown) => unknown
let handler: Handler
let service: typeof import('./judge-service')

beforeAll(async () => {
  service = await import('./judge-service')
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/judge/request'")
  const end = source.indexOf('\n  })\n', start) + '\n  })\n'.length
  expect(start).toBeGreaterThan(0)
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const app = { post: (_path: string, _auth: unknown, h: Handler) => { handler = h } }
  // eslint-disable-next-line no-new-func
  // 520 r2: the route resolves the token principal with secretsCaller; no token here, so no userData grant.
  new Function('app', 'requireAuth', 'resolveProjectForRequest', 'resolveCallerContext', 'postJudgeCard', 'secretsCaller', js)(
    app, () => {}, () => ({ ok: true, projectId: 'hw' }), () => ({ paneId: 'pane-ben', tabId: 't', projectId: 'hw' }), service.postJudgeCard,
    () => ({ paneId: null, sessionId: null, projectId: null }),
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function post(body: unknown): Promise<{ status: number; body: any }> {
  let status = 200, out: unknown
  const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
  await handler({ body, header: () => null } as unknown, res)
  return { status, body: out as any }
}

describe('POST /api/judge/request — pick choices', () => {
  const artifacts = [{ kind: 'image', path: png }]

  it('[{ pick: { options: ["A","B"] } }] (the form that failed on 153) posts a pick card; the decision returns as pick "A"', async () => {
    const r = await post({ title: 'Home render A/B', artifacts, choices: [{ pick: { options: ['A', 'B'] } }] })
    expect(r.body?.error ?? '').toBe('')
    expect(r.status).toBe(200)
    const card = service.getJudge(r.body.cardId)!
    expect(card.choices).toEqual({ approve: false, reject: false, pick: ['A', 'B'] })
    const d = await service.decideJudge(card.id, { choice: 'pick', pick: 'A' }, 'viewer')
    expect(d.ok && d.card.decision).toMatchObject({ choice: 'pick', pick: 'A' })
  })

  it('shorthand ["A","B"] and object pick: { options } post too; junk is a 400 naming the accepted forms', async () => {
    const short = await post({ title: 'Short', artifacts, choices: ['A', 'B'] })
    expect(short.status).toBe(200)
    expect(service.getJudge(short.body.cardId)!.choices.pick).toEqual(['A', 'B'])
    const obj = await post({ title: 'Obj', artifacts, choices: { pick: { options: ['Left', 'Right'] } } })
    expect(obj.status).toBe(200)
    // 234: a card offering picks is pick-only unless it asks for Approve / Reject too.
    expect(service.getJudge(obj.body.cardId)!.choices).toEqual({ approve: false, reject: false, pick: ['Left', 'Right'] })
    const bad = await post({ title: 'Bad', artifacts, choices: [{ nope: true }] })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toMatch(/unknown choice.*pick/)
  })
})
