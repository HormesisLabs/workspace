import { it, expect, vi } from 'vitest'
import { canonicalResumeRequest } from './canonical-resume-api'
import type { TabRow } from './tab-store'
import type { LeafNode } from '../../shared/splitTree'
const root = '01a0cc64-943b-7d70-ab40-b2622a457f14'
it('returns actual canonical identity/group and original pane IDs rather than new-spawn labels', () => {
  const leaf = { id: 'ravi', sessionId: 'replacement-pty', paneKind: 'codex', agentIdentity: { name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' } } as LeafNode
  const tab = { id: 'original-tab', domainId: 'hw', cwd: '/hw', group: 'Lead', tree: leaf } as TabRow
  const host = { resumeCanonicalProvider: vi.fn(() => ({ tab, leaf, resumed: true })) }
  const result = canonicalResumeRequest({ kind: 'codex', autoCommand: `codex resume ${root}` }, host)
  expect(result.response).toMatchObject({ paneId: 'ravi', tabId: 'original-tab', sessionId: 'replacement-pty', canonical: true, lead: true, agentIdentity: leaf.agentIdentity })
  expect(host.resumeCanonicalProvider).toHaveBeenCalledWith({ provider: 'codex', root })
})
it('attach never creates a second pane when a canonical record is absent', () => {
  expect(() => canonicalResumeRequest({ kind: 'claude', resumeSessionId: root, requireExistingResume: true }, { resumeCanonicalProvider: () => null })).toThrow(/existing canonical/)
})
it('a previously unseen exact root can be bound at creation without aliasing another root', () => {
  const result = canonicalResumeRequest({ kind: 'codex', resumeSessionId: root }, { resumeCanonicalProvider: () => null })
  expect(result).toMatchObject({ response: null, command: `codex resume ${root}`, intent: { root } })
})
it('ordinary launches and actual fork commands retain their independent path', () => {
  const host = { resumeCanonicalProvider: vi.fn() }
  for (const command of ['codex', `codex fork ${root}`, `claude --resume ${root} --fork-session`]) {
    expect(canonicalResumeRequest({ kind: 'codex', autoCommand: command }, host).response).toBeNull()
  }
  expect(host.resumeCanonicalProvider).not.toHaveBeenCalled()
})

it('L1 D: the resume-identity check runs before any pane is resumed, and its refusal resumes nothing', () => {
  const order: string[] = []
  const host = {
    assertResumeIdentity: vi.fn(() => { order.push('identity'); throw new ResumeConflictL1('PTY id, not a conversation') }),
    resumeCanonicalProvider: vi.fn(() => { order.push('resume'); return null }),
  }
  expect(() => canonicalResumeRequest({ kind: 'claude', resumeSessionId: root }, host)).toThrow(/PTY id/)
  expect(order).toEqual(['identity'])
})
import { ResumeConflict as ResumeConflictL1 } from './canonical-resume'

// Execute the actual registered POST callback, including its ordering around
// await/process discovery. Isolate route dependencies, not a copied handler.
import ts from 'typescript'
import { readFileSync } from 'fs'
import { join } from 'path'
import { ResumeConflict, requestedResume, resumeCommand } from './canonical-resume'
function actualCreateRoute() {
  const source = readFileSync(process.env.CANONICAL_ROUTE_SOURCE ?? join(process.cwd(), 'src/main/services/api-server.ts'), 'utf8')
  const ast = ts.createSourceFile('api-server.ts', source, ts.ScriptTarget.Latest, true)
  let callback: ts.Node | undefined
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(ast) === 'app.post' && n.arguments[0]?.getText(ast) === "'/api/panes'") callback = n.arguments[n.arguments.length - 1]
    ts.forEachChild(n, visit)
  }
  visit(ast)
  if (!callback) throw new Error('actual POST /api/panes route missing')
  const emitted = ts.transpileModule(`module.exports = ${callback.getText(ast)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const leaf = { id: 'canonical-ravi', sessionId: 'old-pty', paneKind: 'codex', codexSessionId: root, agentIdentity: { name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' } } as LeafNode
  const tab = { id: 'canonical-tab', domainId: 'hw', cwd: '/hw', group: 'Lead', tree: leaf } as TabRow
  let active = false, conflict = false, newPtys = 0, resumes = 0
  const store = {
    resumeCanonicalProvider: () => {
      if (conflict) throw new ResumeConflict('Another pane owns this root')
      const resumed = !active
      if (!active) { active = true; leaf.sessionId = `resume-${++resumes}` }
      return { tab, leaf, resumed }
    },
    addTab: () => ({ id: 'WRONG-new-tab', activePaneId: 'WRONG-new-pane' }),
    findPaneById: () => ({ leaf: { agentIdentity: { name: 'WRONG automatic', role: 'Agent', source: 'automatic' } } }),
    setTabGroup: vi.fn(),
  }
  const deps = {
    module: { exports: null as any },
    require: (name: string) => {
      if (name === './agent-adapters') return { listActiveAgentProcesses: async () => [] }
      throw new Error(`unmocked route dependency ${name}`)
    },
    canonicalResumeRequest, requestedResume, resumeCommand, ResumeConflict,
    tabStore: store, ptyManager: { create: () => `new-${++newPtys}`, kill: vi.fn() },
    fleetRequestError: () => null, FEATURES: { fleet: false },
    resolveSpawnLead: () => ({ group: 'Lead', lead: false, source: 'automatic' }),
    getDb: () => ({}), hostGovernor: () => ({ admit: () => ({ ok: true }) }),
    spawnAccountFor: () => null, callerSession: () => null,
    // Prior189 extracts only a known root, but never selects its pane.
    extractCodexResumeId: () => root, extractResumeSessionId: () => undefined,
    logger: { error: vi.fn() },
  }
  const handler = new Function(...Object.keys(deps), `${emitted}; return module.exports`)(...Object.values(deps))
  const call = async () => {
    let status = 200, body: any
    const response = { status: (n: number) => { status = n; return response }, json: (value: unknown) => { body = value } }
    await handler({ body: { kind: 'codex', cwd: '/hw', title: 'Ravi PM', group: 'Lead', autoCommand: `codex resume ${root}` } }, response)
    return { status, body }
  }
  return { call, setConflict: () => { conflict = true }, counts: () => ({ newPtys, resumes }) }
}
it('actual API repeated/concurrent same-root requests preserve the canonical pane and never enter fresh naming', async () => {
  const route = actualCreateRoute()
  const results = await Promise.all([route.call(), route.call(), route.call()])
  expect(results.every(r => r.status === 200 && r.body.paneId === 'canonical-ravi')).toBe(true)
  expect(results[0].body.agentIdentity).toMatchObject({ name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' })
  expect(route.counts()).toEqual({ newPtys: 0, resumes: 1 })
})
it('actual API reports writer conflict without entering create or automatic naming', async () => {
  const route = actualCreateRoute(); route.setConflict()
  const result = await route.call()
  expect(result).toMatchObject({ status: 409, body: { code: 'provider-root-conflict' } })
  expect(route.counts()).toEqual({ newPtys: 0, resumes: 0 })
})

it('reuse-only requests without an exact root cannot fall through to fresh creation', () => {
  expect(() => canonicalResumeRequest({ kind: 'codex', requireExistingResume: true }, { resumeCanonicalProvider: () => null })).toThrow(/exact/)
})
