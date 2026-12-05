import { beforeEach, describe, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ tabs: [] as any[], spawns: [] as any[], notices: [] as any[], digests: [] as any[], sent: [] as any[], groups: [] as any[], spawnFails: false, storeThrows: false, n: 0, failModel: null as string | null, helperModels: {} as Record<string, string> }))
const find = (pred: (leaf: any) => boolean) => { if (f.storeThrows) throw new Error('store mid-restore'); const t = f.tabs.find(t => pred(t.tree)); return t && { tabId: t.id, leaf: t.tree } }
vi.mock('./tab-store', () => ({ tabStore: {
  list: () => { if (f.storeThrows) throw new Error('store mid-restore'); return f.tabs },
  findPaneById: (id: string) => find(l => l.id === id),
  findPaneBySessionId: (id: string) => find(l => l.sessionId === id),
  addTab: (p: any) => { const id = `helper-${++f.n}`; const t = { id: `${id}-tab`, domainId: p.domainId, title: p.title, tree: { kind: 'leaf', id, ...p } }; f.tabs.push(t); return { ...t, activePaneId: id } },
  setTabGroup: (tabId: string, group: string) => { f.groups.push({ tabId, group }); const t = f.tabs.find(t => t.id === tabId); if (t) t.group = group },
  removeTab: (tabId: string) => { f.tabs = f.tabs.filter(t => t.id !== tabId) },
  closePane: vi.fn(),
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  create: (p: any) => {
    if (f.spawnFails) throw new Error('budget refused')
    if (f.failModel && p.autoCommand.includes(f.failModel)) throw new Error('account at its limit')
    f.spawns.push(p); return `s-helper-${f.spawns.length}`
  },
  getSession: () => ({}), budgetHold: () => null,
  queueInput: (id: string, text: string) => { f.sent.push({ id, text }); return { decided: Promise.resolve({}), delivery: Promise.resolve({ method: 'hook' }) } }, kill: vi.fn(),
} }))
vi.mock('./database', () => ({ domains: { projectPath: 'projectPath', id: 'id' }, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ path: '/proj' }) }) }) }) }) }))
vi.mock('./toast', () => ({ pushToast: (n: any) => f.notices.push(n) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('./settings', () => ({ getHelperModelSync: (projectId: string | null) => f.helperModels[projectId ?? ''] ?? 'sonnet' }))
vi.mock('./approval-digest-host', () => ({ queueApprovalDigest: (d: any) => { f.digests.push(d); return true } }))
vi.mock('electron', () => ({ app: { getPath: () => { throw new Error('tests set the journal path') } } }))
import { attachApprovalHelper, routineOwner, routineSession, escalateHelperDecision, helperBrief, helperTurnCompleted, helperTurnFailed, isApprovalHelper, spawnProjectHelper } from './approval-helper-host'
import { PROJECT_HELPER } from './approval-helper'
import { helperDecisions, setHelperDecisionPath } from './approval-decisions'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { trackTempDir } from '../test-support/temp-dirs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pane = (id: string, over: any = {}, tab: any = {}) => ({ id: `${id}-tab`, title: id, domainId: 'p', group: null, ...tab, tree: { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', cwd: '/owned', agentIdentity: { name: id, role: 'Agent', source: 'automatic' }, ...over } })
const fableLead = () => pane('lena', { model: 'claude-fable-5-1', agentIdentity: { name: 'Lena', role: 'Lead', source: 'user' } }, { group: 'Lead' })
const ref = (id: string) => ({ paneId: id, sessionId: `s-${id}`, name: id })
const flush = () => new Promise(r => setTimeout(r, 0))
let project = 0
beforeEach(() => {
  // A fresh project id per test: the once-per-project spawn memory is per run (module state).
  const p = `p${++project}`
  f.tabs = [fableLead()].map(t => ({ ...t, domainId: p }))
  f.spawns = []; f.notices = []; f.digests = []; f.sent = []; f.groups = []; f.spawnFails = false; f.storeThrows = false; f.failModel = null; f.helperModels = {}
  setHelperDecisionPath(join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-505-decisions-'))), 'approvals', 'helper-decisions.jsonl'))
})
const add = (t: any) => { f.tabs.push({ ...t, domainId: f.tabs[0].domainId }) }

describe('505 a Fable lead\'s own helper', () => {
  it('concurrent spawn/promotion attaches once; re-promotion reuses it; Sonnet by default, side role, filed in the lead\'s group', async () => {
    await Promise.all([attachApprovalHelper('lena'), attachApprovalHelper('lena')])
    await attachApprovalHelper('lena')
    expect(f.spawns).toHaveLength(1)
    expect(f.spawns[0]).toMatchObject({ autoCommand: 'claude --model claude-sonnet-5-5', demand: 'spawn', cwd: '/proj' }) // the project's folder, not the lead's checkout
    expect(f.tabs[1].tree).toMatchObject({ approvalHelperFor: 'lena', spawnedByPaneId: 'lena', model: 'claude-sonnet-5-5', agentRole: 'Approvals helper' })
    expect(f.groups).toEqual([{ tabId: f.tabs[1].id, group: 'Lead' }])
    expect(routineOwner(ref('lena'))).toMatchObject({ paneId: f.tabs[1].tree.id, sessionId: 's-helper-1' })
    expect(helperBrief('s-helper-1', 'ask')).toContain('Codex native reviewers and classifier denials stay authoritative')
    expect(helperBrief('s-lena', 'ask')).toBe('ask')
  })
  it('other models never get one at spawn/promotion', async () => {
    f.tabs[0].tree.model = 'opus'
    await attachApprovalHelper('lena')
    expect(f.spawns).toHaveLength(0)
  })
  it('a helper restoring is reused (never a second session) and the lead keeps its items meanwhile, with no notice', async () => {
    await attachApprovalHelper('lena')
    f.tabs[1].tree.restoring = true
    await attachApprovalHelper('lena')
    expect(f.spawns).toHaveLength(1)
    expect(routineOwner(ref('lena'))).toEqual(ref('lena'))
    await flush()
    expect(f.spawns).toHaveLength(1)
    expect(f.notices).toHaveLength(0)
  })
  it('the link follows a rotated lead to its successor', async () => {
    await attachApprovalHelper('lena')
    const helperId = f.tabs[1].tree.id
    f.tabs[0].tree.archived = { at: 1, reason: 'retire', rotatedTo: { paneId: 'vera2', at: 2 } }
    add(pane('vera2', { model: 'claude-fable-5-1', agentIdentity: { name: 'Lena', role: 'Lead', source: 'user' } }, { group: 'Lead' }))
    expect(routineOwner(ref('vera2')).paneId).toBe(helperId)
  })
})

describe('505 widened: any Fable/Codex owner → an approvals helper; the project helper is spawned once', () => {
  it.each([
    ['Codex lead', { paneKind: 'codex', agentIdentity: { name: 'Q', role: 'Lead', source: 'user' } }, { group: 'Lead' }, true],
    ['Codex reviewer', { paneKind: 'codex', agentIdentity: { name: 'Q', role: 'Reviewer', source: 'automatic' } }, {}, true],
    ['Fable integrator', { model: 'fable' }, {}, true],
    ['Opus lead', { model: 'opus', agentIdentity: { name: 'O', role: 'Lead', source: 'user' } }, { group: 'Lead' }, false],
    ['Sonnet worker', { model: 'claude-sonnet-5-5' }, {}, false],
  ])('%s with no helper in the project', async (_what, over, tab, spawns) => {
    f.tabs = [{ ...pane('owner', over, tab), domainId: f.tabs[0].domainId }]
    expect(routineOwner(ref('owner'))).toEqual(ref('owner')) // this item keeps today's route while the helper starts
    expect(routineOwner(ref('owner'))).toEqual(ref('owner'))
    await flush(); await flush()
    expect(f.spawns).toHaveLength(spawns ? 1 : 0)
    if (!spawns) return
    expect(f.spawns[0]).toMatchObject({ cwd: '/proj', autoCommand: 'claude --model claude-sonnet-5-5' })
    expect(f.tabs[1].tree).toMatchObject({ approvalHelperFor: PROJECT_HELPER, model: 'claude-sonnet-5-5', agentRole: 'Approvals helper' })
    expect(f.tabs[1].tree.spawnedByPaneId).toBeUndefined()
    expect(f.groups.at(-1)).toMatchObject({ group: 'Ops' })
    expect(f.notices.map(n => n.title)).toEqual(['Approvals helper started'])
    expect(routineOwner(ref('owner')).paneId).toBe(f.tabs[1].tree.id)
    expect(f.spawns).toHaveLength(1)
  })
  it('a failed start is said once and never retried in this run (no spawn loop)', async () => {
    f.tabs = [{ ...pane('codex', { paneKind: 'codex' }), domainId: f.tabs[0].domainId }]
    f.spawnFails = true
    for (let i = 0; i < 5; i++) { routineOwner(ref('codex')); await flush(); await flush() }
    expect(f.notices.map(n => n.title)).toEqual(['Approvals helper missing'])
    f.spawnFails = false
    routineOwner(ref('codex')); await flush()
    expect(f.spawns).toHaveLength(0)
  })
  it('spawnProjectHelper twice for one project starts one helper', async () => {
    await Promise.all([spawnProjectHelper(f.tabs[0].domainId, 'lena'), spawnProjectHelper(f.tabs[0].domainId, 'lena')])
    expect(f.spawns).toHaveLength(1)
  })
  it('a helper that appeared meanwhile: nothing started, no "started" notice', async () => {
    add(pane('lead-helper', { model: 'opus', approvalHelperFor: 'lena' }))
    await spawnProjectHelper(f.tabs[0].domainId, 'lena')
    expect(f.spawns).toHaveLength(0)
    expect(f.notices).toEqual([])
  })
  it('no loop: a helper\'s own route is itself, and it never triggers a spawn', async () => {
    add(pane('ph', { model: 'opus', approvalHelperFor: PROJECT_HELPER }))
    expect(isApprovalHelper('ph')).toBe(true)
    expect(isApprovalHelper('lena')).toBe(false)
    expect(routineOwner(ref('ph'))).toEqual(ref('ph'))
    await flush()
    expect(f.spawns).toHaveLength(0)
  })
  it('fails open: a store that throws keeps the owner\'s route', () => {
    f.storeThrows = true
    expect(routineOwner(ref('lena'))).toEqual(ref('lena'))
    expect(routineSession('s-lena')).toBe('s-lena')
  })
})

describe('505 real decisions escalate (batched) to the owning lead; the helper stays the coordinator', () => {
  it('only an Opus helper may escalate; its attached lead gets it, told to answer the helper', async () => {
    await attachApprovalHelper('lena')
    expect(escalateHelperDecision('s-lena', { key: 'scope', reason: 'Choose scope A or B' })).toMatchObject({ ok: false })
    expect(escalateHelperDecision('s-helper-1', { key: 'scope', reason: 'Choose scope A or B' })).toMatchObject({ ok: true })
    expect(f.digests[0]).toMatchObject({ lead: 's-lena', id: `helper:${f.tabs[1].tree.id}:scope` })
    expect(f.digests[0].text).toContain(`workspace.agents.queueInput({ paneId: "${f.tabs[1].tree.id}"`)
    expect(escalateHelperDecision('s-helper-1', { key: '', reason: '' })).toMatchObject({ ok: false })
  })
  it('a project helper escalates to the named Fable/Codex owner of its project, else the project lead; never another helper or project', () => {
    add(pane('ph', { model: 'opus', approvalHelperFor: PROJECT_HELPER }))
    add(pane('codexrev', { paneKind: 'codex' }))
    add(pane('other-helper', { model: 'opus', approvalHelperFor: 'lena' }))
    f.tabs.push({ ...pane('elsewhere', { paneKind: 'codex' }), domainId: 'another' })
    const ask = (owner?: string) => escalateHelperDecision('s-ph', { key: 'k', reason: 'r', ...(owner ? { owner } : {}) }).ok
    expect(ask('codexrev')).toBe(true)
    expect(f.digests.at(-1).lead).toBe('s-codexrev')
    expect(ask()).toBe(true)
    expect(f.digests.at(-1).lead).toBe('s-lena')
    expect(ask('other-helper')).toBe(false)
    expect(ask('elsewhere')).toBe(false)
  })
})

describe('505 delivery-watch: a Fable/Codex LEAD\'s notices go to its helper; a worker\'s own stay its own', () => {
  it('lead → helper', async () => {
    await attachApprovalHelper('lena')
    const { tellSender } = await import('./delivery-plumbing')
    await tellSender({ event: 'message-not-delivered', senderSessionId: 's-lena', text: 'Delivery failed' })
    expect(f.sent.map(s => s.id)).toEqual(['s-helper-1'])
    expect(f.sent[0].text).toContain('Delivery failed')
  })
  it('a Codex worker keeps its own delivery notice', async () => {
    add(pane('ph', { model: 'opus', approvalHelperFor: PROJECT_HELPER }))
    add(pane('codexw', { paneKind: 'codex' }))
    const { tellSender } = await import('./delivery-plumbing')
    await tellSender({ event: 'message-not-delivered', senderSessionId: 's-codexw', text: 'Delivery failed' })
    expect(f.sent.map(s => s.id)).toEqual(['s-codexw'])
  })
})

describe('505 review F3: an accepted helper decision is recorded before it is accepted', () => {
  it('the full decision is written down and listed for its owner, whatever the digest does', async () => {
    await attachApprovalHelper('lena')
    const reason = `Choose scope A or B. ${'context '.repeat(450)}END`
    expect(escalateHelperDecision('s-helper-1', { key: 'scope', reason })).toMatchObject({ ok: true })
    const [d] = helperDecisions({ ownerPaneId: 'lena' })
    expect(d).toMatchObject({ key: 'scope', reason, owner: { paneId: 'lena' }, helper: { paneId: f.tabs[1].tree.id } })
    expect(f.digests).toHaveLength(1)
  })
  it('no record, no acceptance: a journal that cannot be written refuses the escalation and queues nothing', async () => {
    await attachApprovalHelper('lena')
    const blocker = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-505-decisions-'))), 'file')
    writeFileSync(blocker, 'not a folder')
    setHelperDecisionPath(join(blocker, 'approvals', 'helper-decisions.jsonl'))
    expect(escalateHelperDecision('s-helper-1', { key: 'scope', reason: 'Choose' })).toMatchObject({ ok: false, status: 503 })
    expect(f.digests).toHaveLength(0)
  })
})

describe('T-65DHC7 the helper model is a setting: Sonnet by default, Opus as the option, Opus once when Sonnet cannot run', () => {
  const helper = () => f.tabs.find(t => t.tree.approvalHelperFor)!.tree
  it('a project override is respected (Opus), and routing treats Sonnet and Opus helpers alike', async () => {
    f.helperModels[f.tabs[0].domainId] = 'opus'
    await attachApprovalHelper('lena')
    expect(f.spawns.map(s => s.autoCommand)).toEqual(['claude --model claude-opus-5-5'])
    expect(helper().model).toBe('claude-opus-5-5')
    expect(routineOwner(ref('lena')).paneId).toBe(helper().id)
    expect(f.notices).toEqual([])
  })
  it('a Sonnet helper that cannot start is started on Opus once, with a visible note', async () => {
    f.failModel = 'claude-sonnet-5-5'
    await attachApprovalHelper('lena')
    expect(f.spawns.map(s => s.autoCommand)).toEqual(['claude --model claude-opus-5-5'])
    expect(helper()).toMatchObject({ approvalHelperFor: 'lena', model: 'claude-opus-5-5' })
    expect(f.notices.map(n => n.title)).toEqual(['Approvals helper on Opus'])
    expect(f.notices[0].detail).toContain('account at its limit')
    expect(routineOwner(ref('lena')).paneId).toBe(helper().id)
  })
  it('a Sonnet helper whose first turn fails is replaced on Opus, once; no loop', async () => {
    await attachApprovalHelper('lena')
    const sonnet = helper()
    expect(helperTurnFailed(sonnet.sessionId, 'rate_limit')).toBe(true)
    expect(f.tabs.some(t => t.tree.id === sonnet.id)).toBe(false) // closed: two helpers on one lead would read as ambiguous
    expect(f.spawns.map(s => s.autoCommand)).toEqual(['claude --model claude-sonnet-5-5', 'claude --model claude-opus-5-5'])
    expect(helper()).toMatchObject({ approvalHelperFor: 'lena', spawnedByPaneId: 'lena', model: 'claude-opus-5-5' })
    expect(f.tabs.find(t => t.tree.id === helper().id).group).toBe('Lead')
    expect(f.notices.map(n => n.title)).toEqual(['Approvals helper on Opus'])
    expect(routineOwner(ref('lena')).paneId).toBe(helper().id)
    // The Opus helper failing too changes nothing (Opus is the last step), and the Sonnet fallback is never repeated.
    expect(helperTurnFailed(helper().sessionId, 'rate_limit')).toBe(false)
    expect(f.spawns).toHaveLength(2)
  })
  // T-FSEMWE (the agent's 505b review §2, the agent's ruling): a StopFailure before the helper's first completed turn is a start
  // failure, whatever its class: Opus once. After a completed turn the model has proven it runs here, so no class swaps
  // it: a limit is the account's (placement, auto-switch), anything else is that turn's. The classes Claude's StopFailure
  // hook forwards (hook-toast-script: the error class only).
  const CLASSES = ['rate_limit', 'billing_error', 'authentication_failed', 'invalid_request', 'server_error', 'overloaded', 'max_output_tokens', 'unknown']
  it.each(CLASSES)('first turn: %s before any completed turn falls back to Opus, once', async error => {
    await attachApprovalHelper('lena')
    expect(helperTurnFailed(helper().sessionId, error)).toBe(true)
    expect(f.spawns.map(s => s.autoCommand)).toEqual(['claude --model claude-sonnet-5-5', 'claude --model claude-opus-5-5'])
    expect(f.notices.map(n => n.title)).toEqual(['Approvals helper on Opus'])
  })
  it.each(CLASSES)('mid-life: %s after a completed turn keeps the working Sonnet helper', async error => {
    await attachApprovalHelper('lena')
    const sonnet = helper()
    helperTurnCompleted(sonnet.sessionId)
    expect(helperTurnFailed(sonnet.sessionId, error)).toBe(false)
    expect(f.spawns).toHaveLength(1)
    expect(helper()).toMatchObject({ id: sonnet.id, model: 'claude-sonnet-5-5' })
    expect(f.notices).toEqual([])
  })
  it('a completed turn is the helper\'s own: another pane\'s Stop does not make a helper\'s first failure mid-life', async () => {
    await attachApprovalHelper('lena')
    helperTurnCompleted('s-lena')
    expect(helperTurnFailed(helper().sessionId, 'invalid_request')).toBe(true)
  })
  it('the hooks route records a completed turn only for a Stop from the pane\'s own session', () => {
    const source = readFileSync(join(__dirname, 'api-server.ts'), 'utf8')
    const foreign = source.indexOf("suppressed: 'foreign-session'")
    const done = source.indexOf('helperTurnCompleted(')
    expect(foreign).toBeGreaterThan(0)
    expect(done).toBeGreaterThan(foreign)
    expect(source.slice(source.lastIndexOf("body.kind === 'stop'", done), done)).not.toContain('app.post(')
  })
  it('only a helper falls back: a Fable lead\'s own failure is not a helper\'s', async () => {
    expect(helperTurnFailed('s-lena', 'rate_limit')).toBe(false)
    expect(f.spawns).toHaveLength(0)
  })
  it('a Sonnet helper may escalate a real decision; a pane on another model marked as a helper may not', async () => {
    add(pane('sh', { model: 'claude-sonnet-5-5', approvalHelperFor: 'lena' }))
    expect(escalateHelperDecision('s-sh', { key: 'scope', reason: 'needs the lead' })).toMatchObject({ ok: true })
    add(pane('fh', { model: 'claude-fable-5-1', approvalHelperFor: PROJECT_HELPER }))
    expect(escalateHelperDecision('s-fh', { key: 'scope', reason: 'needs the lead' })).toMatchObject({ ok: false, status: 403 })
  })
})
