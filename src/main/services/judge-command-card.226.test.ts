/**
 * 226 · the command-approval card must show the exact command, and the founder must never approve blind.
 * Runs the REAL /api/judge/request route block (transpiled from api-server.ts) over the real judge-service and
 * judge-store, with electron, provenance and UI side effects stubbed (the judge-pick-route.test.ts harness).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'

const dir = mkdtempSync(join(tmpdir(), 'hw-judge-cmd-'))
const repo = join(dir, 'repo'), userData = join(dir, 'userData')
mkdirSync(join(repo, 'tmp'), { recursive: true }); mkdirSync(userData, { recursive: true })

vi.mock('electron', () => ({ app: { getPath: () => userData }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveJudgeNotice: () => {} }))
vi.mock('./surface-service', () => ({ syncJudgeSurface: () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: () => { throw new Error('no pty in test') } } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => ({ tabId: 't', leaf: { id: 'pane-mila', sessionId: 's' } }) /* 713: the asking pane is open */, listActiveAgentPanes: () => [], getTabDomainId: () => 'hw', findPaneBySessionId: () => null, snapshot: () => ({ tabs: {} }) } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ judgePosted: async () => null, judgeDecided: async () => null }) }))
vi.mock('./permission-approvals-host', () => ({ approvals: () => ({ cardDecided: () => {} }) }))
vi.mock('./agent-provenance', () => ({
  callerProvenance: async () => ({ paneId: 'pane-mila', sessionId: 's', tabId: 't', agentName: 'Mila E. — Agent', provider: 'claude', group: 'Testing', projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: repo, git: null }),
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
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const app = { post: (_path: string, _auth: unknown, h: Handler) => { handler = h } }
  // eslint-disable-next-line no-new-func
  // 520 r2: the route resolves the token principal with secretsCaller; no token here, so no userData grant.
  new Function('app', 'requireAuth', 'resolveProjectForRequest', 'resolveCallerContext', 'postJudgeCard', 'secretsCaller', js)(
    app, () => {}, () => ({ ok: true, projectId: 'hw' }), () => ({ paneId: 'pane-mila', tabId: 't', projectId: 'hw' }), service.postJudgeCard,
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
const COMMAND = { kind: 'command', command: 'rm -rf build && git clean -fdx', tool: 'Bash', cwd: '/w/hw', intent: 'Clean the build before the release' }
const cardBody = (command: unknown) => ({ title: 'Mila E. wants to run a command', question: 'allow it?', artifacts: [command, { kind: 'markdown', text: '# The prompt', label: 'The prompt' }], choices: { approve: true, reject: true }, key: `approval:${Math.random()}`, blocking: true })
const caller = { paneId: 'pane-mila', tabId: 't', projectId: 'hw', cwd: repo }

describe('226 · the command artifact', () => {
  it('M1 · an agent cannot post a command-approval card through the API (only Workspace\'s permission path can)', async () => {
    const r = await post(cardBody(COMMAND))
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(String(r.body.error)).toMatch(/command/)
  })

  it('M2 · Workspace\'s own command card stores the exact command, tool, cwd and intent', async () => {
    const r = await service.postJudgeCard(cardBody(COMMAND), caller, { answerChannel: 'permission-hook' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card.artifacts[0]).toEqual({ kind: 'command', command: COMMAND.command, tool: 'Bash', cwd: '/w/hw', intent: COMMAND.intent })
  })

  it('M3 · a command that could not be named: Approve is refused in main (every surface), Reject still works', async () => {
    const r = await service.postJudgeCard(cardBody({ ...COMMAND, command: null }), caller, { answerChannel: 'permission-hook' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const approve = await service.decideJudge(r.card.id, { choice: 'approve' }, 'viewer')
    expect(approve.ok).toBe(false)
    if (!approve.ok) expect(approve.error).toMatch(/could not be named/)
    const reject = await service.decideJudge(r.card.id, { choice: 'reject' }, 'viewer')
    expect(reject.ok).toBe(true)
  })

  // 226-r2 · Verifier G F1: normalizeArtifact cut `command` at 16 000 characters, silently.
  it('M4 (r2) · a command longer than the card holds is never stored silently cut: it keeps its true length, and main refuses Approve', async () => {
    const long = `echo ${'A'.repeat(70_000)} ; rm -rf /private/tmp/vg226-danger-TAIL`
    const r = await service.postJudgeCard(cardBody({ ...COMMAND, command: long }), caller, { answerChannel: 'permission-hook' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const c = r.card.artifacts[0] as { command: string; total?: number }
    expect(c.total).toBe(long.length)
    expect(long.startsWith(c.command)).toBe(true)
    const approve = await service.decideJudge(r.card.id, { choice: 'approve' }, 'viewer')
    expect(approve.ok).toBe(false)
    if (!approve.ok) expect(approve.error).toMatch(/whole command/)
    expect((await service.decideJudge(r.card.id, { choice: 'reject' }, 'viewer')).ok).toBe(true)
  })

  it('M5 (r2) · a 20 000-character command is stored whole, and can be approved', async () => {
    const long = `echo ${'A'.repeat(20_000)} ; rm -rf /private/tmp/vg226-danger-TAIL`
    const r = await service.postJudgeCard(cardBody({ ...COMMAND, command: long }), caller, { answerChannel: 'permission-hook' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card.artifacts[0]).toMatchObject({ command: long })
    expect((r.card.artifacts[0] as { total?: number }).total).toBeUndefined()
    expect((await service.decideJudge(r.card.id, { choice: 'approve' }, 'viewer')).ok).toBe(true)
  })
})
