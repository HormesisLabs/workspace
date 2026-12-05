import { beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LeafNode } from '../../../../shared/splitTree'

const fixture = vi.hoisted(() => ({ root: '', next: 0, leaves: new Map<string, any>(), writes: [] as Array<{ id: string; text: string }> }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }))
vi.mock('../../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('../../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../../memory', () => ({ memoryRequest: vi.fn() }))
vi.mock('../candidate', () => ({ computeCandidate: async () => 'fixed-candidate' }))
vi.mock('../../pty-manager', () => ({ ptyManager: {
  create: vi.fn(() => `pty-worker-${++fixture.next}`),
  typeSubmit: vi.fn(async (id: string, text: string) => { fixture.writes.push({ id, text }) }),
  // Graph briefs go through confirmed delivery (founder.139), routed through typeSubmit.
  typeSubmitWithResult(this: { typeSubmit: (id: string, t: string) => Promise<void> }, id: string, text: string) {
    return this.typeSubmit(id, text).then(() => ({ typed: true, submitted: true, method: 'bracketed-paste' as const, typedAt: Date.now() }))
  },
  tapAgentOutput: () => () => {}, clearUnsubmittedPaste: async () => false, getAssignedClaudeSessionId: () => null,
  getSession: (id: string) => fixture.leaves.has(id) ? { id } : undefined,
  listSessions: () => [...fixture.leaves.keys()].map(id => ({ id, lastOutputAt: Number.MAX_SAFE_INTEGER })),
  getAgentStates: () => ({}), kill: vi.fn(),
} }))
vi.mock('../../tab-store', () => ({ tabStore: {
  addTab: (args: { sessionId: string; paneKind: 'claude' | 'codex' }) => {
    const leaf = { id: `leaf-${args.sessionId}`, kind: 'leaf', sessionId: args.sessionId, paneKind: args.paneKind,
      claudeSessionId: `claude-conversation-${args.sessionId}`, codexSessionId: `codex-rollout-${args.sessionId}` }
    fixture.leaves.set(args.sessionId, leaf)
    return { id: `tab-${args.sessionId}`, tree: leaf }
  },
  findPaneBySessionId: (id: string) => fixture.leaves.has(id) ? { leaf: fixture.leaves.get(id) } : undefined,
  findPaneById: (id: string) => { const leaf = [...fixture.leaves.values()].find(l => l.id === id); return leaf ? { leaf } : undefined },
  setTabGroup: vi.fn(),
} }))
const roots: string[] = []
beforeEach(() => {
  vi.resetModules(); fixture.root = mkdtempSync(join(tmpdir(), 'supervisor-runner-')); roots.push(fixture.root)
  fixture.next = 0; fixture.leaves.clear(); fixture.writes.length = 0
  mkdirSync(join(fixture.root, '.hormesis/graphs'), { recursive: true })
})
afterAll(() => roots.forEach(root => rmSync(root, { recursive: true, force: true })))
const graph = (name: string, provider: 'claude' | 'codex') => writeFileSync(join(fixture.root, '.hormesis/graphs', `${name}.json`), JSON.stringify({ name, nodes: { work: { agent: provider, brief: 'Perform scoped work.' } } }))

describe('actual runner -> durable dispatcher -> provider tool response', () => {
  it.each(['claude', 'codex'] as const)('records distinct identities and wakes waiting %s lead exactly once without terminal delivery', async provider => {
    const runner = await import('../runner')
    const runtime = await import('./runtime')
    graph('parent', provider); graph('child', 'claude')
    const parent = await runner.startRun({ root: fixture.root, graph: 'parent' })
    const parentPty = 'pty-worker-1', owner = runtime.supervisorOwner(parentPty)!
    expect(new Set([owner.paneId, owner.ptyId, owner.providerSessionId]).size).toBe(3)
    const child = await runner.startRun({ root: fixture.root, graph: 'child', parentRunId: parent.runId, parentNodeId: 'work' })
    const saved = JSON.parse(readFileSync(join(fixture.root, 'graph-runs', `${child.runId}.json`), 'utf8'))
    expect(saved.supervisorOwner).toEqual(owner)
    expect(saved.parentRunId).toBe(parent.runId); expect(saved.parentNodeId).toBe('work')
    const writesBefore = fixture.writes.length
    const waiting = runtime.supervisorStore().wait(owner, new AbortController().signal, () => runtime.validateSupervisorOwner(owner))
    runner.onAgentStopped('pty-worker-2', 'Completed scoped work with evidence.')
    const delivered = await waiting
    expect(delivered.status).toBe('batch'); expect(delivered.events?.[0]).toMatchObject({ runId: child.runId, type: 'completed', owner })
    expect(runtime.supervisorStore().drain(owner).status).toBe('in_flight')
    runtime.supervisorStore().acknowledge(owner, delivered.batch!.id, delivered.batch!.ids)
    expect(runtime.supervisorStore().status(owner).pending).toBe(0)
    expect(fixture.writes).toHaveLength(writesBefore)
    runner.onAgentStopped('pty-worker-2', 'Duplicate stop')
    expect(runtime.supervisorStore().status(owner).pending).toBe(0)
  })
  it('explicit worker question metadata, failed child, and human input preserve all evidence', async () => {
    const runner = await import('../runner'), runtime = await import('./runtime')
    const { supervisorHumanInput } = await import('./human-input')
    graph('parent', 'claude'); graph('child', 'claude')
    const parent = await runner.startRun({ root: fixture.root, graph: 'parent' })
    const child = await runner.startRun({ root: fixture.root, graph: 'child', parentRunId: parent.runId, parentNodeId: 'work' })
    const owner = runtime.supervisorOwner('pty-worker-1')!, store = runtime.supervisorStore()
    store.register(owner)
    const q = runner.publishSupervisorQuestion({ runId: child.runId!, nodeId: 'work', requestKey: 'scope-question', audience: 'lead', question: 'Which acceptance criterion applies?' }, 'pty-worker-2')
    expect(q.type).toBe('question')
    expect(() => runner.publishSupervisorQuestion({ runId: child.runId!, nodeId: 'work', requestKey: 'spoof', audience: 'lead', question: 'Wrong source?' }, 'pty-worker-1')).toThrow('recorded live graph worker')
    supervisorHumanInput('pty-worker-1')
    runner.stopRun(child.runId!)
    expect(store.status(owner).status).toBe('paused')
    // stopRun's terminal snapshot is reconciled on restore, without workers/prompts.
    runner.__resetRuns(); await runner.restoreRunHistory()
    expect(store.status(owner).pending).toBe(2)
    expect(store.evidence(owner, q.id).evidence).toBe('Which acceptance criterion applies?')
  })
  it('no guessed ownership from cwd/title, closed and replacement provider sessions fail closed', async () => {
    const runtime = await import('./runtime')
    fixture.leaves.set('pty-recorded', { id: 'leaf-distinct', sessionId: 'pty-recorded', paneKind: 'codex', title: 'Lead', cwd: fixture.root })
    expect(runtime.supervisorOwner('pty-recorded')).toBeUndefined()
    const leaf = fixture.leaves.get('pty-recorded') as LeafNode
    leaf.codexSessionId = 'recorded-rollout'
    const owner = runtime.supervisorOwner('pty-recorded')!
    leaf.codexSessionId = 'replacement-rollout'
    expect(runtime.validateSupervisorOwner(owner)).toContain('stale_session')
    fixture.leaves.delete('pty-recorded')
    expect(runtime.validateSupervisorOwner(owner)).toContain('owner_closed')
  })
})
