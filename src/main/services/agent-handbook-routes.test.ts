import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { HANDBOOK_ROLES, roleForSpawn, selectGuide } from '../../shared/agent-handbook'
import { createFirstBriefLedger, handbookDir, loadHandbook } from './agent-handbook'
import { canonicalResumeRequest } from './canonical-resume-api'
import { ResumeConflict, requestedResume } from './canonical-resume'
import { fleetRequestError, resolveSpawnLead } from './lead-spawn'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import { spawnTargetFor } from './worktree-project'

/**
 * Track 9 at the API edge: the REAL route callbacks from api-server.ts
 * (transpiled from source, same harness as canonical-resume-api.test.ts and
 * queue-input-draft-route.test.ts) with the REAL handbook. GET /api/guide is
 * what workspace.guide calls; POST /api/panes then POST /api/agents/queue-input
 * is how a lead spawns and briefs a pane.
 */

const SOURCE = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
const files = loadHandbook(handbookDir(resolve('.')))

function routeCallback(method: 'get' | 'post', path: string, bindings: Record<string, unknown>) {
  const ast = ts.createSourceFile('api-server.ts', SOURCE, ts.ScriptTarget.Latest, true)
  let callback: ts.Node | undefined
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(ast) === `app.${method}` && n.arguments[0]?.getText(ast) === `'${path}'`) callback = n.arguments[n.arguments.length - 1]
    ts.forEachChild(n, visit)
  }
  visit(ast)
  if (!callback) throw new Error(`route ${method.toUpperCase()} ${path} missing`)
  const emitted = ts.transpileModule(`module.exports = ${callback.getText(ast)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const deps = { module: { exports: null as unknown }, ...bindings }
  return new Function(...Object.keys(deps), `${emitted}; return module.exports`)(...Object.values(deps)) as (req: unknown, res: unknown) => Promise<void> | void
}

async function call(route: (req: unknown, res: unknown) => Promise<void> | void, req: Record<string, unknown>) {
  const res = { statusCode: 200, body: undefined as any, writableEnded: false,
    status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
  await route({ headers: {}, header: () => undefined, query: {}, body: {}, ...req }, res)
  return res
}

describe('GET /api/guide (workspace.guide)', () => {
  const guide = routeCallback('get', '/api/guide', { selectGuide, appHandbook: () => files })

  it('no arguments → the index', async () => {
    const res = await call(guide, {})
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, role: null, text: files.index.trimEnd() })
  })

  it.each(HANDBOOK_ROLES)('role=%s → that role', async (role) => {
    const res = await call(guide, { query: { role } })
    expect(res.statusCode).toBe(200)
    expect(res.body.text).toBe(files.roles[role].trimEnd())
  })

  it('role + section → one section; unknowns answer 404 with what exists', async () => {
    const one = await call(guide, { query: { role: 'checker', section: 'verdict' } })
    expect(one.body).toMatchObject({ ok: true, section: 'Verdict' })
    expect(one.body.text).not.toContain('## Probes')
    expect((await call(guide, { query: { role: 'boss' } })).statusCode).toBe(404)
    const missing = await call(guide, { query: { role: 'worker', section: 'nope' } })
    expect(missing.statusCode).toBe(404)
    expect(missing.body.sections).toContain('Deliver')
  })

  it('an unreadable handbook is a 500 naming it, never an empty guide', async () => {
    const broken = routeCallback('get', '/api/guide', { selectGuide, appHandbook: () => { throw new Error('ENOENT resources/agent-handbook/everyone.md') } })
    const res = await call(broken, {})
    expect(res.statusCode).toBe(500)
    expect(res.body.error).toMatch(/agent handbook unreadable: ENOENT/)
  })
})

describe('a pane spawned through Workspace gets its role guide with its first brief', () => {
  function rig(opts: { decided?: () => Promise<unknown> } = {}) {
    const firstBriefs = createFirstBriefLedger(() => files)
    let n = 0
    const panes = routeCallback('post', '/api/panes', {
      fleetRequestError, FEATURES: { fleet: false }, resolveSpawnLead, requestedResume, canonicalResumeRequest, ResumeConflict,
      tabStore: {
        addTab: (row: { sessionId: string }) => ({ id: `tab-${row.sessionId}`, activePaneId: `pane-${row.sessionId}` }),
        setTabGroup: vi.fn(), findPaneById: () => undefined, findPaneBySessionId: () => undefined,
        resumeCanonicalProvider: () => null, // an unseen conversation: resumed in a fresh pane
      },
      getDb: () => ({}), spawnAccountFor: () => ({ ok: true, id: 'acct' }), hostGovernor: () => ({ admit: () => ({ ok: true }) }),
      ptyManager: { create: () => `pty-${++n}`, kill: vi.fn() }, callerSession: () => null, logger: { error: vi.fn() },
      require: (name: string) => {
        if (name === './agent-adapters') return { listActiveAgentProcesses: async () => [] }
        throw new Error(`unmocked route dependency ${name}`)
      },
      firstBriefs, roleForSpawn,
      // 383: the route resolves a worktree caller's project and cwd; no worktree here, so nothing changes.
      spawnTargetFor, ownerForCwd: () => null,
    })
    const typed: string[] = []
    const queue = routeCallback('post', '/api/agents/queue-input', {
      requireAuth: () => {},
      tabStore: { listActiveAgentPanes: () => [] },
      interactions: () => ({ begin: async () => ({ id: 'ix-1' }), finish: async () => {} }),
      callerSession: () => 'pty-lead',
      ptyManager: {
        queueInput: (_id: string, text: string) => {
          typed.push(text)
          return { itemId: 'i', decided: opts.decided ? opts.decided() : Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) }
        },
        getAssignedClaudeSessionId: () => null,
      },
      transcriptTargetForPane: () => null, watchAgentTranscript: vi.fn(), sanitizePasteBody: (s: string) => s,
      queueInputOutcome, parkedResponse, hookSender, AgentNotReadyError: class extends Error {}, pushToast: vi.fn(),
      firstBriefs,
    })
    const spawn = async (body: Record<string, unknown>) => (await call(panes, { body: { kind: 'claude', cwd: '/proj', ...body } })).body
    const brief = (sessionId: string, prompt: string) => call(queue, { body: { sessionId, prompt } })
    return { spawn, brief, typed, firstBriefs }
  }

  it.each([
    [{ lead: true }, 'lead', '# Lead'],
    [{ group: 'Backend' }, 'worker', '# Worker'],
    [{ role: 'Reviewer' }, 'checker', '# Checker'],
    [{ role: 'Fleet monitor', agent: 'codex', kind: 'codex' }, 'monitor', '# Monitor'],
  ] as const)('spawn %o → first brief carries the %s guide, the second brief does not', async (body, role, title) => {
    const r = rig()
    const pane = await r.spawn(body)
    expect(pane).toMatchObject({ ok: true, roleGuide: role })
    await r.brief(pane.sessionId, 'Task: implement X. Brief: BRIEF.md')
    await r.brief(pane.sessionId, 'Follow-up: also Y')
    expect(r.typed[0].startsWith('Task: implement X. Brief: BRIEF.md\n\n--- Workspace role guide: ' + role)).toBe(true)
    expect(r.typed[0]).toContain(files.roles[role].trimEnd())
    expect(r.typed[0]).toContain(title)
    expect(r.typed[1]).toBe('Follow-up: also Y')
  })

  it('not for a shell, a resumed conversation or a custom launch command', async () => {
    const r = rig()
    for (const body of [{ kind: 'shell' }, { autoCommand: 'claude --resume 01a0cc64-943b-7d70-ab40-b2622a457f14' }, { autoCommand: 'claude "$(cat brief.txt)"' }]) {
      const pane = await r.spawn(body)
      expect(pane).toMatchObject({ ok: true, roleGuide: null })
      await r.brief(pane.sessionId, 'hello')
    }
    expect(r.typed).toEqual(['hello', 'hello', 'hello'])
  })

  it('a first brief that is not delivered leaves the guide owed to the next one', async () => {
    let fail = true
    const r = rig({ decided: () => (fail ? Promise.reject(new Error('agent never became ready')) : Promise.resolve({ parked: false })) })
    const pane = await r.spawn({})
    const res = await r.brief(pane.sessionId, 'first try')
    expect(res.statusCode).toBe(500)
    fail = false
    await r.brief(pane.sessionId, 'second try')
    expect(r.typed[1]).toContain('--- Workspace role guide: worker')
  })

  it('a pane Workspace did not spawn is briefed untouched', async () => {
    const r = rig()
    await r.brief('pty-human-opened', 'hello')
    expect(r.typed).toEqual(['hello'])
    expect(roleForSpawn({})).toBe('worker') // sanity: the default exists, it just was never armed
  })
})
